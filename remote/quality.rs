//! Per-window link samples. No identifiers, input events or screen content leave this module.
use std::{
    ffi::c_void,
    net::{IpAddr, Ipv4Addr},
    sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, TryRecvError},
    thread,
    time::{Duration, Instant},
};

const INTERVAL: Duration = Duration::from_secs(2);
const TIMEOUT_MS: u32 = 1000;
const IP_REQ_TIMED_OUT: u32 = 11010;

// Idle intervals must stay zero. A slow tick with a single decoded frame must
// not masquerade as an empty interval in the decoder's congestion controller.
pub fn fps(decoded: usize, elapsed_ms: u128) -> i32 {
    if decoded == 0 || elapsed_ms == 0 {
        return 0;
    }
    ((decoded as u128 * 1000 + elapsed_ms / 2) / elapsed_ms).clamp(1, i32::MAX as u128) as i32
}

#[link(name = "iphlpapi")]
extern "system" {
    fn IcmpCreateFile() -> *mut c_void;
    fn IcmpCloseHandle(handle: *mut c_void) -> i32;
    fn IcmpSendEcho(
        handle: *mut c_void,
        destination: u32,
        request: *const u8,
        request_size: u16,
        options: *const c_void,
        reply: *mut ReplyBuffer,
        reply_size: u32,
        timeout: u32,
    ) -> u32;
}

// ICMP_ECHO_REPLY and ICMP_ECHO_REPLY32 share the address and status prefix.
// Reserve space for both layouts, the payload and ICMP error data, without reading pointers.
#[repr(C, align(8))]
struct ReplyBuffer {
    address: u32,
    status: u32,
    rest: [u8; 248],
}

fn echo(ip: Ipv4Addr) -> &'static str {
    let handle = unsafe { IcmpCreateFile() };
    if handle.is_null() || handle as isize == -1 {
        return "unavailable";
    }
    let data = b"Meridian";
    let destination = u32::from_ne_bytes(ip.octets());
    let mut reply = ReplyBuffer {
        address: 0,
        status: 0,
        rest: [0; 248],
    };
    // Synchronous call on a worker. All buffers live through the call.
    let count = unsafe {
        IcmpSendEcho(
            handle,
            destination,
            data.as_ptr(),
            data.len() as u16,
            std::ptr::null(),
            &mut reply,
            std::mem::size_of::<ReplyBuffer>() as u32,
            TIMEOUT_MS,
        )
    };
    let status = if count == 0 {
        std::io::Error::last_os_error().raw_os_error().unwrap_or(-1) as u32
    } else {
        reply.status
    };
    unsafe { IcmpCloseHandle(handle) };
    match status {
        0 if count > 0 && reply.address == destination => "ok",
        IP_REQ_TIMED_OUT => "timeout",
        _ => "unavailable",
    }
}

pub struct Probe {
    // Dropping this sender wakes the worker, including on reconnect and error paths.
    _stop: Sender<()>,
    samples: Receiver<&'static str>,
}

impl Probe {
    pub fn start(addr: IpAddr) -> Option<Self> {
        let ip = match addr {
            IpAddr::V4(v4) => v4,
            IpAddr::V6(v6) => v6.to_ipv4_mapped()?,
        };
        if ip.is_unspecified() || ip.is_multicast() || ip.is_broadcast() || ip.is_loopback() {
            return None;
        }
        let (stop, closed) = mpsc::channel();
        let (out, samples) = mpsc::sync_channel(1);
        thread::Builder::new()
            .name("link-quality".into())
            .spawn(move || loop {
                let start = Instant::now();
                let result = echo(ip);
                if out.send(result).is_err() || result == "unavailable" {
                    break;
                }
                let delay = INTERVAL.saturating_sub(start.elapsed());
                if !matches!(closed.recv_timeout(delay), Err(RecvTimeoutError::Timeout)) {
                    break;
                }
            })
            .ok()?;
        Some(Self {
            _stop: stop,
            samples,
        })
    }

    pub fn sample(&self) -> &'static str {
        match self.samples.try_recv() {
            Ok(value) => value,
            Err(TryRecvError::Empty) => "",
            Err(TryRecvError::Disconnected) => "unavailable",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delayed_tick_keeps_a_real_frame() {
        assert_eq!(fps(0, 1000), 0);
        assert_eq!(fps(1, 1001), 1);
        assert_eq!(fps(30, 1004), 30);
        assert_eq!(fps(30, 2000), 15);
    }

    #[test]
    fn rejects_non_peer_addresses() {
        for address in [
            "0.0.0.0",
            "127.0.0.1",
            "::1",
            "224.0.0.1",
            "255.255.255.255",
        ] {
            assert!(Probe::start(address.parse().unwrap()).is_none());
        }
    }

    #[test]
    fn consumes_each_sample_only_once() {
        let (stop, _closed) = mpsc::channel();
        let (out, samples) = mpsc::sync_channel(1);
        let probe = Probe {
            _stop: stop,
            samples,
        };
        out.send("ok").unwrap();
        assert_eq!(probe.sample(), "ok");
        assert_eq!(probe.sample(), "");
        out.send("timeout").unwrap();
        assert_eq!(probe.sample(), "timeout");
        drop(out);
        assert_eq!(probe.sample(), "unavailable");
    }

    #[test]
    fn loopback_echo_uses_the_windows_reply_status() {
        assert_eq!(echo(Ipv4Addr::LOCALHOST), "ok");
    }
}
