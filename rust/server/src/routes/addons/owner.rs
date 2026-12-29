//! Whose request it is: the one address on this computer or on the home network
//! an add-on may reach, and the header the user gave it.

use std::net::{IpAddr, Ipv4Addr, UdpSocket};

use aurora_core::home_address::is_at_home;
use aurora_core::proxy;
use reqwest::header::{HeaderName, HeaderValue};

const LOCALHOST_HOSTNAMES: &[&str] = &["localhost", "127.0.0.1", "::1"];

pub(super) fn is_localhost_name(name: &str) -> bool {
    LOCALHOST_HOSTNAMES.contains(&name)
}

/// Where an address that passed the check is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Place {
    Remote,
    Loopback,
    /// On the home network, with the user's yes.
    Home,
}

/// True for the loopback hosts the dev allow-list permits. IPv6 literals are
/// matched on the parsed address, so `[::1]` (the form the url crate yields)
/// is recognised.
pub(super) fn is_allowed_loopback(host: &url::Host<&str>) -> bool {
    match host {
        url::Host::Domain(d) => is_localhost_name(d),
        url::Host::Ipv4(ip) => *ip == Ipv4Addr::LOCALHOST,
        url::Host::Ipv6(ip) => ip.is_loopback() && ip.to_string() == "::1",
    }
}

/// The loopback address an addon was registered with. Addons are third party,
/// so this is the only thing on this machine their URLs may reach.
#[derive(Debug, Clone, PartialEq, Eq)]
struct LoopbackOrigin {
    host: url::Host<String>,
    port: u16,
}

/// The origin of `url` when it names a loopback host, else `None`.
fn loopback_origin(url: &url::Url) -> Option<LoopbackOrigin> {
    let host = url.host()?;
    if !is_allowed_loopback(&host) {
        return None;
    }
    Some(LoopbackOrigin { host: host.to_owned(), port: url.port_or_known_default()? })
}

/// The home network's own ranges. Not link-local, not a carrier's, not an IPv4
/// address written as IPv6.
fn is_home(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => ip.is_private(),
        IpAddr::V6(ip) => (ip.segments()[0] & 0xFE00) == 0xFC00,
    }
}

/// Only an address of this computer can be listened on; nothing is sent.
fn is_this_computer(ip: IpAddr) -> bool {
    UdpSocket::bind((ip, 0)).is_ok()
}

/// The address `url` spells out, when it is `http://` at another device at home.
/// A name does not count: it can point elsewhere tomorrow.
fn home_address(url: &url::Url) -> Option<IpAddr> {
    let ip = match url.host()? {
        url::Host::Ipv4(ip) => IpAddr::V4(ip),
        url::Host::Ipv6(ip) => IpAddr::V6(ip),
        url::Host::Domain(_) => return None,
    };
    (url.scheme() == "http" && is_home(ip) && !is_this_computer(ip)).then_some(ip)
}

/// What to ask the user before an add-on at home is let in.
pub(super) struct AtHome {
    pub address: IpAddr,
    /// The add-on's address with the number in place of a name.
    pub base_url: String,
}

/// `Some` when `base_url` is `http://` at a device at home, by number or by name.
pub(super) async fn at_home(base_url: &str) -> Option<AtHome> {
    let mut url = url::Url::parse(base_url).ok()?;
    if let Some(address) = home_address(&url) {
        return Some(AtHome { address, base_url: base_url.to_string() });
    }
    let name = match url.host()? {
        url::Host::Domain(name) if url.scheme() == "http" && !is_localhost_name(name) => name.to_string(),
        _ => return None,
    };
    // to look it up would tell who asks
    if proxy::is_set() && !is_at_home(&name) {
        return None;
    }
    let mut found = tokio::net::lookup_host((name.as_str(), 0u16)).await.ok()?.map(|a| a.ip());
    let address = found.find(|ip| is_home(*ip) && !is_this_computer(*ip))?;
    url.set_ip_host(address).ok()?;
    Some(AtHome { address, base_url: url.to_string().trim_end_matches('/').to_string() })
}

/// An add-on as far as its requests go.
pub(super) struct Owner {
    origin: url::Origin,
    loopback: Option<LoopbackOrigin>,
    /// The user said yes to an address at home.
    home: bool,
    key: Option<(HeaderName, HeaderValue)>,
}

impl Owner {
    pub(crate) fn new(base_url: &str, home: bool, key: Option<(HeaderName, HeaderValue)>) -> Option<Self> {
        let url = url::Url::parse(base_url).ok()?;
        Some(Owner { origin: url.origin(), loopback: loopback_origin(&url), home, key })
    }

    /// Scheme, host and port are the add-on's.
    fn has(&self, url: &url::Url) -> bool {
        self.origin.is_tuple() && self.origin == url.origin()
    }

    pub(crate) fn owns_loopback(&self, url: &url::Url) -> bool {
        self.loopback.is_some() && loopback_origin(url) == self.loopback
    }

    pub(crate) fn owns_at_home(&self, url: &url::Url) -> bool {
        self.home && self.has(url) && home_address(url).is_some()
    }

    /// The user's header, for the add-on's own address only, and no more once a
    /// request has been elsewhere: `own` goes with it from redirect to redirect.
    pub(crate) fn key_for(&self, url: &str, own: &mut bool) -> Option<&(HeaderName, HeaderValue)> {
        *own = *own && url::Url::parse(url).is_ok_and(|url| self.has(&url));
        self.key.as_ref().filter(|_| *own)
    }
}

/// Names that would change the request itself, or what is said about where it comes from.
const FORBIDDEN: &[&str] = &[
    "host", "connection", "keep-alive", "te", "trailer", "transfer-encoding", "upgrade", "expect", "range",
    "cookie", "cookie2", "set-cookie", "set-cookie2", "origin", "referer", "via", "forwarded", "date", "http2-settings",
    "max-forwards", "pragma", "cache-control", "warning", "x-real-ip", "x-original-url", "x-rewrite-url",
    "x-http-method", "x-http-method-override", "x-method-override", "user-agent",
];
const FORBIDDEN_STARTS: &[&str] =
    &["content-", "if-", "accept", "proxy-", "sec-", "access-control-", "x-forwarded-", "x-aurora-"];

/// The user's header, or why it cannot be sent.
pub(super) fn header(name: &str, value: &str) -> Result<(HeaderName, HeaderValue), &'static str> {
    let bad_name = "This name cannot be used. Take the one the add-on asks for, such as X-Api-Key";
    // some servers read `_` as `-`
    let plain = name.to_ascii_lowercase().replace('_', "-");
    if name.len() > 100 || FORBIDDEN.contains(&plain.as_str()) || FORBIDDEN_STARTS.iter().any(|s| plain.starts_with(s)) {
        return Err(bad_name);
    }
    let name = HeaderName::from_bytes(name.as_bytes()).map_err(|_| bad_name)?;
    if value.trim().is_empty() || value.len() > 4096 || !value.bytes().all(|b| (0x20..0x7F).contains(&b)) {
        return Err("The value must be one line of plain letters, digits and signs");
    }
    let mut value = HeaderValue::from_str(value).map_err(|_| "This value cannot be used")?;
    value.set_sensitive(true);
    Ok((name, value))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_private_ranges_are_home() {
        for ip in ["10.1.2.3", "172.16.0.9", "172.31.255.1", "192.168.1.20", "fd12::1", "fc00::1"] {
            assert!(is_home(ip.parse().unwrap()), "{ip}");
        }
        for ip in [
            "127.0.0.1", "169.254.169.254", "169.254.1.1", "100.64.0.1", "172.32.0.1", "0.0.0.0", "224.0.0.1",
            "255.255.255.255", "192.0.2.1", "8.8.8.8", "::1", "::", "fe80::1", "ff02::1", "::ffff:192.168.1.20",
            "64:ff9b::192.168.1.20", "2606:4700::1111",
        ] {
            assert!(!is_home(ip.parse().unwrap()), "{ip}");
        }
    }

    #[test]
    fn this_computer_is_not_another_device_at_home() {
        assert!(is_this_computer("127.0.0.1".parse().unwrap()));
        assert!(!is_this_computer("10.255.254.253".parse().unwrap()));
        // the address this machine has on its network, if it has one; connecting UDP sends nothing
        let own = UdpSocket::bind("0.0.0.0:0").and_then(|s| s.connect("10.255.254.253:9").and_then(|()| s.local_addr()));
        if let Ok(own) = own {
            assert!(is_this_computer(own.ip()));
            assert_eq!(home_address(&url::Url::parse(&format!("http://{}:8000", own.ip())).unwrap()), None);
        }
    }

    #[test]
    fn the_key_goes_to_the_add_on_and_not_past_a_redirect_elsewhere() {
        let owner = Owner::new("https://addon.example/v1", false, header("X-Api-Key", "k").ok()).unwrap();
        for (url, sent) in [
            ("https://addon.example/v1/search", true),
            ("https://addon.example:443/other", true),
            ("http://addon.example/", false),
            ("https://addon.example:8443/", false),
            ("https://cdn.addon.example/", false),
            ("https://addon.example.evil.example/", false),
            ("not an address", false),
        ] {
            assert_eq!(owner.key_for(url, &mut true).is_some(), sent, "{url}");
        }
        let mut own = true;
        let way = ["https://addon.example/a", "https://cdn.example/a", "https://addon.example/b"];
        assert_eq!(way.map(|url| owner.key_for(url, &mut own).is_some()), [true, false, false]);
    }

    #[test]
    fn a_header_that_changes_the_request_is_refused() {
        for name in [
            "Host", "content-length", "Content_Length", "Transfer-Encoding", "Connection", "Range", "If-Range", "Cookie",
            "Set-Cookie", "Origin", "Referer", "TE", "Upgrade", "Expect", "Proxy-Authorization", "Sec-Fetch-Site",
            "X-Forwarded-For", "X-HTTP-Method-Override", "Accept-Encoding", "X-Aurora-Token", "", "a b", "a:b", "a\r\nb", "é",
        ] {
            assert!(header(name, "v").is_err(), "{name:?}");
        }
        for value in ["", "  ", "a\nb", "a\rb", "a\r\nHost: x", "a\0b", "é", "a\tb"] {
            assert!(header("X-Api-Key", value).is_err(), "{value:?}");
        }
        for name in ["Authorization", "X-Api-Key", "x_token"] {
            let (_, value) = header(name, "Bearer abc").unwrap();
            assert!(!format!("{value:?}").contains("abc"));
        }
    }
}
