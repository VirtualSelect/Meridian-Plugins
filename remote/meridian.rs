//! Windows-only adapter for the Meridian build of RustDesk.
use crate::ipc;
use hbb_common::config::{self, Config};
use hbb_common::tokio::sync::mpsc::UnboundedSender;
use serde_json::{json, Value};
use std::{
    env,
    fs::{self, OpenOptions},
    io::{BufRead, BufReader, Write},
    os::windows::io::AsRawHandle,
    process::{Child, Command},
    sync::{Mutex, Once},
    thread,
    time::Duration,
};

type Result<T> = std::result::Result<T, &'static str>;

#[link(name = "kernel32")]
extern "system" {
    fn GetNamedPipeServerProcessId(handle: *mut std::ffi::c_void, pid: *mut u32) -> i32;
}

#[link(name = "user32")]
extern "system" {
    fn GetWindowThreadProcessId(window: usize, pid: *mut u32) -> u32;
}

fn prompt_owner() -> usize {
    let window = env::var("PWB_HOST_WINDOW")
        .ok()
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(0);
    let expected = env::var("PWB_HOST_PID")
        .ok()
        .and_then(|s| s.parse::<u32>().ok());
    let mut pid = 0;
    if window != 0
        && unsafe { GetWindowThreadProcessId(window, &mut pid) } != 0
        && expected == Some(pid)
    {
        return window;
    }
    0
}

#[repr(C)]
struct Prompt {
    size: u32,
    parent: usize,
    message: *const u16,
    caption: *const u16,
    banner: usize,
}

#[link(name = "credui")]
extern "system" {
    fn CredUIPromptForCredentialsW(
        info: *const Prompt,
        target: *const u16,
        reserved: usize,
        error: u32,
        user: *mut u16,
        user_len: u32,
        password: *mut u16,
        password_len: u32,
        remember: *mut i32,
        flags: u32,
    ) -> u32;
}

fn password() -> Result<String> {
    let wide = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<_>>();
    let title = wide("Meridian · 远程桌面");
    let hint = wide("为本机设置独立远控密码，至少 10 位。请勿输入 Windows 登录密码。");
    let target = wide("MeridianRemote");
    let prompt = Prompt {
        size: std::mem::size_of::<Prompt>() as u32,
        parent: prompt_owner(),
        message: hint.as_ptr(),
        caption: title.as_ptr(),
        banner: 0,
    };
    let mut user = wide("本机远程桌面");
    user.resize(514, 0);
    let mut secret = [0u16; 256];
    let mut remember = 0;
    // Generic credentials, always prompt, keep the username, never persist in Credential Manager.
    let result = unsafe {
        CredUIPromptForCredentialsW(
            &prompt,
            target.as_ptr(),
            0,
            0,
            user.as_mut_ptr(),
            user.len() as u32,
            secret.as_mut_ptr(),
            secret.len() as u32,
            &mut remember,
            0x40000 | 0x80 | 0x100000 | 0x2,
        )
    };
    let length = secret.iter().position(|n| *n == 0).unwrap_or(0);
    let value = String::from_utf16(&secret[..length]);
    secret.fill(0);
    if result != 0 {
        return Err("cancelled");
    }
    value
        .ok()
        .filter(|s| s.chars().count() >= 10)
        .ok_or("password")
}

// Runs in RustDesk's server process. Inbound requests and outbound reservations
// contend for one slot, including the interval spent waiting for user approval.
struct Session {
    incoming: Option<i32>,
    disconnect: Option<UnboundedSender<ipc::Data>>,
    ticket: Option<String>,
    peer: String,
    connected: bool,
    route: String,
    latency: i64,
    fps: i64,
}

impl Session {
    const fn new() -> Self {
        Self {
            incoming: None,
            disconnect: None,
            ticket: None,
            peer: String::new(),
            connected: false,
            route: String::new(),
            latency: 0,
            fps: 0,
        }
    }

    fn accept(&mut self, id: i32, peer: &str, sender: &UnboundedSender<ipc::Data>) -> bool {
        if !self.peer.is_empty() {
            return self.incoming == Some(id) && self.peer == peer && self.disconnect.is_some();
        }
        self.peer = peer.to_owned();
        self.incoming = Some(id);
        self.disconnect = Some(sender.clone());
        true
    }
}

static SESSION: Mutex<Session> = Mutex::new(Session::new());

pub fn incoming(id: i32, peer: &str, sender: &UnboundedSender<ipc::Data>) -> bool {
    Config::get_option("pwb-access") == "Y"
        && valid_id(peer)
        && SESSION.lock().unwrap().accept(id, peer, sender)
}

pub fn release(id: i32) {
    let mut state = SESSION.lock().unwrap();
    if state.incoming == Some(id) {
        *state = Session::new();
    }
}

fn valid_id(id: &str) -> bool {
    (6..=16).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit())
}

fn online() -> bool {
    config::get_online_state() > 0 && Config::get_key_confirmed()
}

pub fn query(name: &str) -> Option<String> {
    let mut state = SESSION.lock().unwrap();
    if let Some(id) = name.strip_prefix("pwb-reserve-") {
        if !valid_id(id) || !state.peer.is_empty() {
            return Some("busy".into());
        }
        state.peer = id.to_owned();
        let ticket = uuid::Uuid::new_v4().to_string();
        state.ticket = Some(ticket.clone());
        return Some(ticket);
    }
    if let Some(claim) = name.strip_prefix("pwb-claim-") {
        let (id, ticket) = claim.split_once('-')?;
        if state.peer != id || state.ticket.as_deref() != Some(ticket) {
            return None;
        }
        state.ticket = None;
        return Some("ok".into());
    }
    match name {
        "pwb-status" => {
            let incoming = state.incoming.is_some();
            let connected = if incoming {
                !crate::server::AUTHED_CONNS.lock().unwrap().is_empty()
            } else {
                state.connected
            };
            Some(
                json!({
                    "id": Config::get_id(), "online": online(), "incoming": incoming,
                    "busy": !state.peer.is_empty(), "peer": state.peer, "connected": connected,
                    "route": state.route, "latency": state.latency, "fps": state.fps
                })
                .to_string(),
            )
        }
        "pwb-disconnect" => {
            // Use the same close path as the confirmation window, including before approval.
            // Keep the slot occupied until ConnectionID drops and refuse late approvals.
            if let Some(sender) = state.disconnect.take() {
                let _ = sender.send(ipc::Data::Close);
            }
            Some("ok".into())
        }
        "pwb-release" => {
            if state.incoming.is_none() {
                *state = Session::new();
            }
            Some("ok".into())
        }
        _ => None,
    }
}

pub fn telemetry(value: &str) {
    let Ok(data) = serde_json::from_str::<Value>(value) else {
        return;
    };
    let mut state = SESSION.lock().unwrap();
    if state.incoming.is_some() || state.peer.is_empty() {
        return;
    }
    if let Some(direct) = data["direct"].as_bool() {
        state.route = if direct { "direct" } else { "relay" }.into();
    }
    if let Some(fps) = data["fps"].as_i64() {
        state.fps = fps;
        state.latency = data["delay"].as_i64().unwrap_or(0);
    }
    if data["connected"] == true {
        state.connected = true;
    }
}

pub fn report(data: Value) {
    use std::sync::{mpsc, OnceLock};
    static REPORTS: OnceLock<mpsc::SyncSender<String>> = OnceLock::new();
    let sender = REPORTS.get_or_init(|| {
        let (sender, receiver) = mpsc::sync_channel(8);
        thread::spawn(move || {
            for value in receiver {
                let _ = ipc::set_config("pwb-metrics", value);
            }
        });
        sender
    });
    let _ = sender.try_send(data.to_string());
}

// Only the service's write-only status credential is persisted in its own profile.
pub fn presence(value: &str) {
    let file = Config::file().with_extension("presence");
    if value == "null" {
        let _ = fs::remove_file(file);
    } else if value.len() < 12288 {
        let _ = fs::write(file, value);
    }
}

pub fn start_presence() {
    static WATCH: Once = Once::new();
    WATCH.call_once(|| {
        thread::spawn(|| loop {
            if let Ok(bytes) = fs::read(Config::file().with_extension("presence")) {
                if let Ok(profile) = serde_json::from_slice::<Value>(&bytes) {
                    let _ = send_presence(&profile);
                }
            }
            thread::sleep(Duration::from_secs(10));
        });
    });
}

fn send_presence(profile: &Value) -> Option<()> {
    let address = profile["address"].as_str()?;
    let pem = profile["certificate"].as_str()?;
    let token = profile["token"].as_str()?;
    if !address.starts_with("https://") || token.len() != 43 {
        return None;
    }
    let cert = reqwest::Certificate::from_pem(pem.as_bytes()).ok()?;
    let client = reqwest::blocking::ClientBuilder::new()
        .use_rustls_tls()
        .tls_built_in_root_certs(false)
        .add_root_certificate(cert)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(5))
        .build()
        .ok()?;
    let response = client
        .post(format!("{address}/device/v1/presence"))
        .header("Origin", address)
        .bearer_auth(token)
        .json(&json!({"online": online()}))
        .send()
        .ok()?;
    if response.status().as_u16() == 403 {
        return None;
    }
    Some(())
}

fn read(name: &str) -> Result<String> {
    ipc::get_config(name).ok().flatten().ok_or("service")
}

pub fn claim_window(id: &str) -> Option<()> {
    let ticket = env::var("PWB_WINDOW_TICKET").ok()?;
    env::remove_var("PWB_WINDOW_TICKET");
    if !valid_id(id) || uuid::Uuid::parse_str(&ticket).is_err() {
        return None;
    }
    (read(&format!("pwb-claim-{id}-{ticket}")).ok()? == "ok").then_some(())
}

fn configure(data: &Value) -> Result<()> {
    let host = data["server"]["host"].as_str().ok_or("configuration")?;
    let key = data["server"]["key"].as_str().ok_or("configuration")?;
    if host.is_empty()
        || !host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
        || key.len() != 44
    {
        return Err("configuration");
    }
    let access = data["access"] == true;
    let unattended = access && data["unattended"] == true;
    if unattended && read("permanent-password-set")? != "Y" {
        return Err("password");
    }
    let mut options = ipc::get_options();
    for (name, value) in [
        ("custom-rendezvous-server", host),
        ("key", key),
        ("access-mode", "custom"),
        ("pwb-access", if access { "Y" } else { "N" }),
        (
            "approve-mode",
            if unattended { "password" } else { "click" },
        ),
        ("verification-method", "use-permanent-password"),
        (
            "enable-keyboard",
            if data["keyboard"] == true { "Y" } else { "N" },
        ),
        ("enable-clipboard", "N"),
        ("enable-file-transfer", "N"),
        ("enable-tunnel", "N"),
        ("enable-terminal", "N"),
        ("enable-remote-restart", "N"),
        ("enable-audio", "N"),
        ("enable-record-session", "N"),
        ("enable-block-input", "N"),
        ("enable-privacy-mode", "N"),
        ("allow-hide-cm", "N"),
        ("enable-lan-discovery", "N"),
        ("enable-auto-update", "N"),
        ("stop-service", "N"),
    ] {
        options.insert(name.into(), value.into());
    }
    options.insert("relay-server".into(), format!("{host}:21117"));
    ipc::set_options(options).map_err(|_| "configuration")?;
    ipc::set_config("pwb-presence", data["presence"].to_string()).map_err(|_| "service")?;
    Ok(())
}

struct Controller {
    window: Option<Child>,
}

impl Controller {
    fn command(&mut self, name: &str, data: &Value) -> Result<Value> {
        if let Some(child) = self.window.as_mut() {
            if child.try_wait().ok().flatten().is_some() {
                self.window = None;
                read("pwb-release")?;
            }
        }
        match name {
            "getStatus" | "getIdentity" | "getSession" => {
                return serde_json::from_str(&read("pwb-status")?).map_err(|_| "service");
            }
            "setUnattended" => {
                let secret = if data["enabled"] == true {
                    password()?
                } else {
                    String::new()
                };
                ipc::set_permanent_password(secret).map_err(|_| "password")?;
            }
            "configure" => configure(data)?,
            "connect" => {
                let id = data["id"]
                    .as_str()
                    .filter(|s| valid_id(s))
                    .ok_or("configuration")?;
                if self.window.is_some() {
                    return Err("busy");
                }
                let path = env::current_exe().map_err(|_| "service")?;
                let ticket = read(&format!("pwb-reserve-{id}"))?;
                if ticket == "busy" {
                    return Err("busy");
                }
                match Command::new(path)
                    .env("PWB_WINDOW_TICKET", ticket)
                    .args(["--connect", id])
                    .spawn()
                {
                    Ok(window) => self.window = Some(window),
                    Err(_) => {
                        let _ = read("pwb-release");
                        return Err("offline");
                    }
                }
            }
            "disconnect" => {
                self.close_window();
                read("pwb-disconnect")?;
            }
            _ => return Err("unsupported"),
        }
        Ok(json!({}))
    }

    fn close_window(&mut self) {
        if let Some(mut window) = self.window.take() {
            let _ = window.kill();
            let _ = window.wait();
            let _ = read("pwb-release");
        }
    }
}

impl Drop for Controller {
    fn drop(&mut self) {
        self.close_window();
    }
}

pub fn run(probe: bool) -> Option<()> {
    let pipe_name = env::var("PWB_PIPE").ok()?;
    let token = env::var("PWB_PIPE_TOKEN").ok()?;
    let owner: u32 = env::var("PWB_PIPE_OWNER").ok()?.parse().ok()?;
    for key in ["PWB_PIPE", "PWB_PIPE_TOKEN", "PWB_PIPE_OWNER"] {
        env::remove_var(key);
    }
    if !pipe_name.starts_with("pwb-") || !pipe_name[4..].bytes().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let mut pipe = OpenOptions::new()
        .read(true)
        .write(true)
        .open(format!(r"\\.\pipe\{pipe_name}"))
        .ok()?;
    let mut actual = 0;
    if unsafe { GetNamedPipeServerProcessId(pipe.as_raw_handle(), &mut actual) } == 0
        || actual != owner
    {
        return None;
    }
    let mut controller = Controller { window: None };
    if !probe {
        if !crate::platform::is_self_service_running() {
            thread::spawn(|| crate::start_server(true, false));
        }
        for _ in 0..40 {
            if read("pwb-status").is_ok() {
                break;
            }
            thread::sleep(Duration::from_millis(100));
        }
    }
    writeln!(
        pipe,
        "{}",
        json!({"pid": std::process::id(), "protocol": 1, "token": token})
    )
    .ok()?;
    let mut reader = BufReader::new(pipe.try_clone().ok()?);
    loop {
        let mut buffer = String::new();
        let count = reader.read_line(&mut buffer).ok()?;
        if count == 0 || count > 16384 {
            break;
        }
        let message: Value = serde_json::from_str(&buffer).ok()?;
        let seq = message["seq"].as_u64()?;
        let name = message["operation"].as_str()?;
        let result = if probe {
            if name != "getStatus" {
                return None;
            }
            Ok(json!({"healthy": true}))
        } else {
            controller.command(name, &message["data"])
        };
        let response = match result {
            Ok(value) => json!({"seq": seq, "result": value}),
            Err(reason) => json!({"seq": seq, "error": reason}),
        };
        writeln!(pipe, "{}", response).ok()?;
    }
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use hbb_common::tokio::sync::mpsc::unbounded_channel;

    #[test]
    fn disconnect_pending_and_claim_only_one_window() {
        let (sender, mut events) = unbounded_channel();
        {
            let mut slot = SESSION.lock().unwrap();
            assert!(slot.accept(7, "12345678", &sender));
            assert!(!slot.accept(7, "12345679", &sender));
            assert!(!slot.accept(8, "12345678", &sender));
        }
        assert_eq!(query("pwb-reserve-12345678").as_deref(), Some("busy"));
        query("pwb-disconnect");
        assert!(matches!(events.try_recv(), Ok(ipc::Data::Close)));
        assert!(!SESSION.lock().unwrap().accept(7, "12345678", &sender));
        release(7);
        let ticket = query("pwb-reserve-12345678").unwrap();
        assert!(query(&format!("pwb-claim-12345679-{ticket}")).is_none());
        let claim = format!("pwb-claim-12345678-{ticket}");
        assert_eq!(query(&claim).as_deref(), Some("ok"));
        assert!(query(&claim).is_none());
        assert!(!SESSION.lock().unwrap().accept(8, "12345678", &sender));
        query("pwb-release");
        assert!(SESSION.lock().unwrap().peer.is_empty());
    }
}
