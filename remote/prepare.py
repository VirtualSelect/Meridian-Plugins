"""Assemble the pinned MeridianRemote source tree without modifying upstream sources."""
import argparse
import hashlib
from pathlib import Path
import shutil
import tarfile
import urllib.request

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
SOURCES = (
    ("rustdesk", "c8fcee54fa301850cbe22190e0c2dc38ba4f67bf",
     "4e0b89393efe1464f068a3e48efe6b03ac46903586a93aa4f1b89906247095b5", "."),
    ("hbb_common", "4aa4ed26519b15ede45ca3fa5b955c687b4cd3ae",
     "b787fdf02a5c8b9254e7c85211e8f3dc3385ea158132d812c46a171efa55460d", "libs/hbb_common"),
)


def extract(cache, target):
    cache.mkdir(exist_ok=True, parents=True)
    for project, revision, expected, directory in SOURCES:
        archive = cache / (project + ".tar.gz")
        if not archive.exists():
            url = f"https://codeload.github.com/rustdesk/{project}/tar.gz/{revision}"
            with urllib.request.urlopen(url, timeout=90) as response:
                content = response.read()
            if hashlib.sha256(content).hexdigest() != expected:
                raise ValueError("Unexpected upstream download " + project)
            archive.write_bytes(content)
        if hashlib.sha256(archive.read_bytes()).hexdigest() != expected:
            raise ValueError("Incorrect source digest " + project)
        with tarfile.open(archive, "r:gz") as source:
            for member in source:
                if not member.isfile():
                    continue
                relative = Path(member.name).relative_to(f"{project}-{revision}")
                if ".." in relative.parts:
                    raise ValueError(member.name)
                dest = target / directory / relative
                dest.parent.mkdir(parents=True, exist_ok=True)
                with source.extractfile(member) as stream, dest.open("xb") as output:
                    shutil.copyfileobj(stream, output)
                if member.mode & 0o111:
                    dest.chmod(0o755)


def install_quality(target, replace):
    (target / "src/meridian").mkdir(exist_ok=True)
    shutil.copyfile(HERE / "quality.rs", target / "src/meridian/quality.rs")
    for name in ("meridian_quality.dart", "meridian_quality_widget.dart"):
        shutil.copyfile(HERE / name, target / "flutter/lib" / name)
    (target / "flutter/test").mkdir(exist_ok=True)
    shutil.copyfile(HERE / "meridian_quality_test.dart", target / "flutter/test/meridian_quality_test.dart")

    # Only the OS endpoint of the selected, connected socket may be probed.
    # Wrapped transports (proxies, WebSocket, WebRTC) intentionally have no fallback address.
    tcp = "libs/hbb_common/src/tcp.rs"
    replace(tcp, "pub trait TcpStreamTrait: AsyncRead + AsyncWrite + Unpin {}", """
pub trait TcpStreamTrait: AsyncRead + AsyncWrite + Unpin {
    fn meridian_tcp_addr(&self) -> Option<SocketAddr> where Self: 'static;
}""")
    replace(tcp, "impl<R: AsyncRead + AsyncWrite + Unpin> TcpStreamTrait for R {}", """
impl<R: AsyncRead + AsyncWrite + Unpin> TcpStreamTrait for R {
    fn meridian_tcp_addr(&self) -> Option<SocketAddr> where Self: 'static {
        (self as &dyn std::any::Any).downcast_ref::<tokio::net::TcpStream>()?.peer_addr().ok()
    }
}""")
    kcp = "src/kcp_stream.rs"
    replace(kcp, "pub struct KcpStream {", """pub struct KcpStream {
    pub(crate) meridian_addr: Option<SocketAddr>,""")
    field = "                    stop_sender: Some(stop_sender),"
    replace(kcp, field, field + "\n                    meridian_addr: udp_socket.peer_addr().ok(),", expected=2)

    io = "src/client/io_loop.rs"
    replace(io, "                let mut fps_instant = Instant::now();", """
                let mut fps_instant = Instant::now();
                let mut probe_addr = if is_secured && self.handler.is_default() && !config::Config::is_proxy() {
                    match (&peer, &kcp) {
                        (_, Some(stream)) => stream.meridian_addr,
                        (Stream::Tcp(tcp), None) => tcp.0.get_ref().0.as_ref().meridian_tcp_addr(),
                        _ => None,
                    }
                } else { None };
                let mut probe = None;""")
    replace(io, "    frame_count: Arc<RwLock<usize>>,", """    frame_count: Arc<RwLock<usize>>,
    received: usize,""")
    replace(io, "            frame_count: frame_count.clone(),", """            frame_count: frame_count.clone(),
            received: 0,""")
    replace(io, "                frame_count: Default::default(),", """                frame_count: Default::default(),
                received: 0,""")
    replace(io, "                    if Self::contains_key_frame(&vf) {", """                    thread.received += 1;
                    if Self::contains_key_frame(&vf) {""")
    replace(io, '                            let speed = format!("{:.2}kB/s", speed as f32 / 1024 as f32);',
            '''                            let bytes_per_second = speed;
                            let speed = format!("{:.2}kB/s", speed as f32 / 1024 as f32);''')
    replace(io, """                            let fps = self.video_threads.iter().map(|(k, v)| {
                                // Correcting the inaccuracy of status_timer
                                (k.clone(), (*v.frame_count.read().unwrap() as i32) * 1000 / elapsed as i32)
                            }).collect::<HashMap<usize, i32>>();
                            self.video_threads.iter().for_each(|(_, v)| {
                                *v.frame_count.write().unwrap() = 0;
                            });""", """                            if self.is_connected {
                                if let Some(addr) = probe_addr.take() {
                                    probe = crate::meridian::quality::Probe::start(addr.ip());
                                }
                            }
                            let mut frames = HashMap::new();
                            let mut fps = HashMap::new();
                            for (&display, video) in self.video_threads.iter_mut() {
                                // Read and clear under the same lock so no decoded frame can be lost.
                                let decoded = std::mem::take(&mut *video.frame_count.write().unwrap());
                                let received = std::mem::take(&mut video.received);
                                frames.insert(display, (received, decoded));
                                fps.insert(display, crate::meridian::quality::fps(decoded, elapsed));
                            }
                            let sample = serde_json::json!({
                                "ms": elapsed as u64,
                                "bytes": bytes_per_second,
                                "frames": frames,
                                "probe": if self.is_connected {
                                    probe.as_ref().map(|p| p.sample()).unwrap_or("unavailable")
                                } else { "" }
                            }).to_string();""")
    replace(io, "                                speed: Some(speed),", """                                speed: Some(speed),
                                meridian_sample: sample,""")
    replace("src/client/helper.rs", "pub struct QualityStatus {", """pub struct QualityStatus {
    pub meridian_sample: String,""")
    replace("src/flutter.rs", '                ("speed", &status.speed.map_or(NULL, |it| it)),',
            '''                ("speed", &status.speed.map_or(NULL, |it| it)),
                ("meridian_sample", &status.meridian_sample),''')


def customize(target):
    def replace(file, original, replacement, expected=1):
        path = target / file
        content = path.read_text(encoding="utf-8")
        if content.count(original) != expected:
            raise ValueError(f"Upstream source mismatch in {file}: {original[:60]}")
        path.write_text(content.replace(original, replacement), encoding="utf-8", newline="\n")

    assets = ROOT / "remote" / "assets"
    shutil.copyfile(ROOT / "remote" / "meridian.rs", target / "src/meridian.rs")
    install_quality(target, replace)
    for icon in ("flutter/windows/runner/resources/app_icon.ico", "flutter/assets/icon.ico",
                 "res/icon.ico", "res/tray-icon.ico"):
        shutil.copyfile(assets / "Meridian.ico", target / icon)
    shutil.copyfile(assets / "icon.svg", target / "flutter/assets/icon.svg")
    for asset in ("icon.png", "logo.png"):
        shutil.copyfile(assets / "meridian.png", target / "flutter/assets" / asset)
    replace("flutter/windows/runner/main.cpp", 'std::wstring app_name = L"RustDesk";',
            'std::wstring app_name = L"MeridianRemote";')
    config = "libs/hbb_common/src/config.rs"
    replace(config, 'RwLock::new("RustDesk".to_owned());', '''RwLock::new("MeridianRemote".to_owned());
    static ref MERIDIAN_PROFILE: &'static str = {
        let saved = |name: &str| directories_next::ProjectDirs::from("", "", name)
            .map(|project| patch(project.config_dir().to_path_buf())
                 .join(format!("{}.toml", name)).is_file())
            .unwrap_or(false);
        if !saved("MeridianRemote") && saved("WorkbenchRemote") {
            "WorkbenchRemote"
        } else {
            "MeridianRemote"
        }
    };''')
    replace(config, 'format!("{}{}", *APP_NAME.read().unwrap(), suffix)',
            'format!("{}{}", *MERIDIAN_PROFILE, suffix)')
    replace(config, 'ProjectDirs::from("", &org, &APP_NAME.read().unwrap())',
            'ProjectDirs::from("", &org, *MERIDIAN_PROFILE)')
    for suffix in ("ab", "group"):
        replace(config, 'format!("{}_' + suffix + '", APP_NAME.read().unwrap().clone())',
                'format!("{}_' + suffix + '", *MERIDIAN_PROFILE)')
    replace("src/lib.rs", "pub mod core_main;", "pub mod core_main;\n#[cfg(windows)]\nmod meridian;")
    replace("src/core_main.rs", "    let mut args = Vec::new();", '''
    #[cfg(windows)]
    match std::env::args().nth(1).as_deref() {
        Some("--pwb") | Some("--pwb-probe") => {
            crate::meridian::run(std::env::args().nth(1).as_deref() == Some("--pwb-probe"));
            return None;
        }
        Some("--connect") | Some("--file-transfer") => {
            let id = std::env::args().nth(2)?;
            if std::env::args().len() != 3 { return None; }
            crate::meridian::claim_window(&id)?;
        }
        Some("--server") | Some("--service") | Some("--cm") | Some("--check-hwcodec-config") => {}
        _ => return None,
    }
    let mut args = Vec::new();''')
    # Keep each ticketed session in the child process owned by the controller.
    # Flutter reads its original --connect / --file-transfer arguments directly.
    replace("src/core_main.rs",
            '        return core_main_invoke_new_connection(std::env::args()).map(CoreMainAction::StartUi);',
            '        return Some(CoreMainAction::StartUi(Vec::new()));')
    replace("flutter/windows/runner/main.cpp",
            '  HWND hwnd = ::FindWindowW(getWindowClassName(), app_name.c_str());',
            '  HWND hwnd = nullptr;')
    replace("src/ipc.rs", '                if name == "id" {\n                    value = Some(Config::get_id());', '''
                if name.starts_with("pwb-") {
                    value = crate::meridian::query(&name);
                } else if name == "id" {
                    value = Some(Config::get_id());''')
    replace("src/ipc.rs", '                } else if name == "voice-call-input" {\n                    crate::audio_service', '''
                } else if name == "pwb-metrics" {
                    crate::meridian::telemetry(&value);
                    return;
                } else if name == "pwb-presence" {
                    crate::meridian::presence(&value);
                    return;
                } else if name == "voice-call-input" {
                    crate::audio_service''')
    mediator = "src/rendezvous_mediator.rs"
    replace(mediator, '    pub async fn start_all() {', '''    pub async fn start_all() {
        while Config::get_option("custom-rendezvous-server").is_empty() ||
            Config::get_option("key").is_empty() {
            sleep(0.5).await;
        }''')
    replace(mediator, '''        crate::hbbs_http::sync::start();
        #[cfg(target_os = "windows")]
        if crate::platform::is_installed() && crate::is_server() {
            crate::updater::start_auto_update();
        }''', '        crate::meridian::start_presence();')
    replace(mediator, '        let start_lan_listening = crate::platform::is_installed();',
            '        let start_lan_listening = false;')
    replace(mediator, '                && !crate::platform::installing_service()',
            '''                && !Config::get_option("custom-rendezvous-server").is_empty()
                && !Config::get_option("key").is_empty()
                && !crate::platform::installing_service()''')
    connection = "src/server/connection.rs"
    replace(connection, "    tx_to_cm: mpsc::UnboundedSender<ipc::Data>,", """
    tx_to_cm: mpsc::UnboundedSender<ipc::Data>,
    pwb_disconnect: mpsc::UnboundedSender<ipc::Data>,""")
    replace(connection, "            tx_to_cm,", """
            tx_to_cm,
            pwb_disconnect: tx_from_cm_holder.clone(),""")
    replace(connection, '            if !self.check_login_scope(&lr).await {', '''
            let permitted = match lr.union.as_ref() {
                None => true,
                Some(login_request::Union::FileTransfer(_)) =>
                    Config::get_option(keys::OPTION_ENABLE_FILE_TRANSFER) == "Y",
                _ => false,
            };
            if !permitted ||
                !crate::meridian::incoming(self.inner.id, &lr.my_id, &self.pwb_disconnect) {
                self.send_login_error("设备已占用或未授权远程桌面").await;
                return false;
            }
            if !self.check_login_scope(&lr).await {''')
    replace(connection, '            active_conns_lock.retain(|&c| c != self.0);',
            '''            active_conns_lock.retain(|&c| c != self.0);
            crate::meridian::release(self.0);''')
    replace(connection, '        self.lr.trusted_device_v2_token.clear();\n        self.authorized = true;',
            '''        if !crate::meridian::incoming(self.inner.id, &self.lr.my_id, &self.pwb_disconnect) {
            return false;
        }
        self.lr.trusted_device_v2_token.clear();
        self.authorized = true;''')
    replace(connection, '                            log::info!("Change permission {} -> {}", name, enabled);', '''
                            let permission = match name.as_str() {
                                "keyboard" => keys::OPTION_ENABLE_KEYBOARD,
                                "clipboard" => keys::OPTION_ENABLE_CLIPBOARD,
                                "file" => keys::OPTION_ENABLE_FILE_TRANSFER,
                                _ => "",
                            };
                            if enabled && (permission.is_empty() || Config::get_option(permission) != "Y") {
                                continue;
                            }''')
    replace(connection, '        use hbb_common::rendezvous_proto::control_permissions::Permission;', '''
        if !matches!(enable_prefix_option, keys::OPTION_ENABLE_KEYBOARD |
            keys::OPTION_ENABLE_CLIPBOARD | keys::OPTION_ENABLE_FILE_TRANSFER) ||
            Config::get_option(enable_prefix_option) != "Y" { return false; }
        use hbb_common::rendezvous_proto::control_permissions::Permission;''')
    replace(connection, '        self.file && self.enable_file_transfer',
            '        self.file && self.clipboard && self.enable_file_transfer')
    for signature, metric in [
        ("fn set_peer_info(&self, pi: &PeerInfo) {", '{"connected": true}'),
        ("fn set_connection_type(&self, is_secured: bool, direct: bool, stream_type: &str) {", '{"direct": direct}'),
        ("fn update_quality_status(&self, status: QualityStatus) {",
         '{"fps": status.fps.values().copied().max(), "delay": status.delay}'),
    ]:
        replace("src/flutter.rs", signature, signature + "\n        crate::meridian::report(serde_json::json!(" + metric + "));" )
    runner = "flutter/windows/runner/Runner.rc"
    for old, new in [('"RustDesk Remote Desktop"', '"Meridian Remote Desktop"'),
                     ('"RustDesk"', '"Meridian"'), ('"rustdesk.exe"', '"MeridianRemote.exe"'),
                     ('"rustdesk"', '"MeridianRemote"')]:
        replace(runner, old, new)
    main = "flutter/lib/main.dart"
    replace(main, '    runMainApp(true);', '    runMainApp(false);')
    replace(main, '  await initEnv(kAppTypeMain);\n  checkUpdate();\n  // trigger connection status updater',
            '  await initEnv(kAppTypeMain);\n  // trigger connection status updater')
    replace(main, '''      windowManager.show();
      windowManager.focus();
      // Move registration of active main window here to prevent from async visible check.
      rustDeskWinManager.registerActiveWindow(kWindowMainId);''', '      exit(1);')
    replace(main, '  final hide = await bind.cmGetConfig(name: "hide_cm") == \'true\';', '  const hide = false;')
    tabs = "flutter/lib/desktop/pages/remote_tab_page.dart"
    replace(tabs, "import 'dart:convert';", "import 'dart:convert';\nimport 'dart:io' show exit;")
    replace(tabs, '.setTitle(getWindowNameWithId(id));', ".setTitle('Meridian · $id');")
    file_tabs = "flutter/lib/desktop/pages/file_manager_tab_page.dart"
    replace(file_tabs, "import 'dart:convert';", "import 'dart:convert';\nimport 'dart:io' show exit;")
    replace(file_tabs, '.setTitle(getWindowNameWithId(id));', ".setTitle('Meridian · 文件传输 · $id');")
    replace(file_tabs, '      WindowController.fromWindowId(windowId()).close();',
            '      WindowController.fromWindowId(windowId()).close().whenComplete(() => exit(0));')
    replace(tabs, "      loopCloseWindow();", "      await loopCloseWindow();\n      exit(0);")
    replace("flutter/lib/desktop/pages/server_page.dart", "                  client.name,\n                  style: TextStyle(",
            "                  'Meridian · ${client.name}',\n                  style: TextStyle(")
    quality = "flutter/lib/models/model.dart"
    replace(quality, "import 'dart:convert';", "import 'dart:convert';\nimport '../meridian_quality.dart';")
    replace(quality, '  final _data = QualityMonitorData();', '''
  var _data = QualityMonitorData();
  var link = MeridianQuality();
  final _linkClock = Stopwatch()..start();
  bool meridianAutoQuality = false;
  String? _lastAppliedQuality;
  DateTime? _lastAdjustment;

  void resetMeridianQuality([bool? direct, String? transport]) {
    _data = QualityMonitorData();
    link = MeridianQuality(direct: direct, transport: transport);
    _lastAppliedQuality = null;
    _lastAdjustment = null;
    notifyListeners();
  }

  void _adjustMeridianQuality() {
    final session = parent.target?.sessionId;
    if (!meridianAutoQuality || session == null) return;
    final choice = link.autoQuality();
    if (choice == null || choice == _lastAppliedQuality) return;
    final now = DateTime.now();
    if (_lastAdjustment != null && now.difference(_lastAdjustment!).inSeconds < 8) return;
    _lastAppliedQuality = choice;
    _lastAdjustment = now;
    bind.sessionSetImageQuality(sessionId: session, value: choice);
  }

  void setMeridianAutoQuality(bool enabled) {
    meridianAutoQuality = enabled;
    _lastAppliedQuality = null;
    _lastAdjustment = null;
    _adjustMeridianQuality();
  }''')
    replace(quality, '    _direct = direct;',
            '    _direct = direct;\n    parent.target?.qualityMonitorModel.resetMeridianQuality(direct, streamType);')
    replace(quality, '    bind.sessionReconnect(sessionId: sessionId, forceRelay: forceRelay);',
            '''    _direct = null;
    parent.target?.qualityMonitorModel.resetMeridianQuality();
    bind.sessionReconnect(sessionId: sessionId, forceRelay: forceRelay);''')
    replace(quality, "  updateQualityStatus(Map<String, dynamic> evt) {", """
  updateQualityStatus(Map<String, dynamic> evt) {
    final pi = parent.target?.ffiModel.pi;
    final selected = pi?.currentDisplay;
    link.update(evt, selected == kAllDisplayValue ? null : selected,
        _linkClock.elapsedMilliseconds);
    link.resolution = pi?.getCurDisplays()
        .map((screen) => '${screen.width} × ${screen.height}').join(' / ');
    if (evt['delay'] != null && evt['delay'] != '') _adjustMeridianQuality();""")
    overlay = "flutter/lib/common/widgets/overlay.dart"
    replace(overlay, """                      // let delay be 0 if fps is 0
                      _row(
                          "Delay",
                          "${qualityMonitorModel.data.delay == null ? '-' : (qualityMonitorModel.data.fps ?? "").replaceAll(' ', '').replaceAll('0', '').isEmpty ? 0 : qualityMonitorModel.data.delay}ms",""",
            """                      _row('信号', qualityMonitorModel.link.label),
                      _row('探测丢包', qualityMonitorModel.link.lossText),
                      _row('抖动', qualityMonitorModel.link.jitter == null
                          ? '—' : '${qualityMonitorModel.link.jitter} ms'),
                      _row(
                          "Delay",
                          qualityMonitorModel.link.latency == null ? '—' : '${qualityMonitorModel.link.latency} ms',""")
    menu = "flutter/lib/common/widgets/toolbar.dart"
    replace(menu, '''  final groupValue =
      await bind.sessionGetImageQuality(sessionId: ffi.sessionId) ?? '';
  onChanged(String? value) async {
    if (value == null) return;''', '''
  const auto = 'pwb-auto';
  final model = ffi.qualityMonitorModel;
  final groupValue = model.meridianAutoQuality ? auto :
      (await bind.sessionGetImageQuality(sessionId: ffi.sessionId) ?? '');
  onChanged(String? value) async {
    if (value == null) return;
    model.setMeridianAutoQuality(value == auto);
    if (value == auto) return;''')
    replace(menu, "        child: Text(translate('Good image quality')),", '''
        child: const Text('自动'),
        value: auto,
        groupValue: groupValue,
        onChanged: onChanged),
    TRadioMenu<String>(
        child: const Text('高清'),''')
    replace(menu, "        child: Text(translate('Optimize reaction time')),", "        child: const Text('流畅'),")
    replace(menu, "        child: Text(translate('Balanced')),", "        child: const Text('均衡'),")
    toolbar = "flutter/lib/desktop/widgets/remote_toolbar.dart"
    replace(toolbar, "import 'dart:convert';", "import 'dart:convert';\nimport '../../meridian_quality_widget.dart';")
    replace(toolbar, "    toolbarItems.add(_PinMenu(state: widget.state));", '''
    toolbarItems.add(_PinMenu(state: widget.state));
    toolbarItems.add(MeridianQualityButton(
      changes: widget.ffi.qualityMonitorModel,
      read: () => widget.ffi.qualityMonitorModel.link,
      horizontal: isHorizontal,
    ));''')
    replace(toolbar, '''    toolbarItems.add(_ChatMenu(id: widget.id, ffi: widget.ffi));
    if (!isWeb) {
      toolbarItems.add(_VoiceCallMenu(id: widget.id, ffi: widget.ffi));
    }
    if (!isWeb) toolbarItems.add(_RecordMenu());''', '')
    for file in ("BUILD.md", "prepare.py", "service.py", "meridian.rs"):
        shutil.copyfile(HERE / file, target / ("Meridian-" + file))


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument("target", type=Path)
    args.add_argument("--bindings", action="store_true", help="extract unmodified sources for the Linux code generator")
    args.add_argument("--cache", type=Path, default=ROOT / "dist/remote-source")
    options = args.parse_args()
    options.target.mkdir(parents=True)
    extract(options.cache, options.target)
    if not options.bindings:
        customize(options.target)
    print("Prepared MeridianRemote from RustDesk 1.5.5", options.target)
