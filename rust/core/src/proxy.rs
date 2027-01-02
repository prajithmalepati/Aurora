//! The proxy a listener named, and the one place where a client for requests is made: [`internet`] or a
//! [`Client`] that is kept, and [`direct`]. Clippy refuses every other way (`clippy.toml`).
//! With one set, a request goes through it or fails: there is no second try
//! without it. Only this computer and the home network are asked directly.

use std::io;
use std::net::{IpAddr, SocketAddr, ToSocketAddrs};
use std::path::Path;
use std::sync::{Arc, Mutex, RwLock};

use percent_encoding::{NON_ALPHANUMERIC, percent_decode_str, utf8_percent_encode};
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::{ClientBuilder, Url, blocking};

use crate::home_address::is_at_home;
use crate::scrobble::secrets;

const WRONG: &str = "The address has to look like socks5://127.0.0.1:9050 or http://proxy.example.com:8080";

/// No `Debug`: it holds the password.
#[derive(Clone)]
pub struct Proxy {
    /// With the sign-in, as the clients take it. `socks5h`: the proxy looks names up.
    address: String,
    /// As the listener typed it, without the sign-in.
    shown: String,
    host: String,
    signs_in: bool,
}

impl Proxy {
    /// A client that cannot read its proxy's address goes around it without a
    /// word, so nothing unusual is let through here.
    pub fn parse(typed: &str, name: &str, password: &str) -> Result<Self, &'static str> {
        let (scheme, rest) = typed.trim().split_once("://").ok_or(WRONG)?;
        let (scheme, shown, usual) = match scheme.to_ascii_lowercase().as_str() {
            "socks5" | "socks5h" => ("socks5h", "socks5", 1080),
            "http" => ("http", "http", 80),
            "https" => ("https", "https", 443),
            _ => return Err(WRONG),
        };
        // an address leaves out the port that is usual for its scheme: read as both, neither is lost
        let read = |scheme: &str| Url::parse(&format!("{scheme}://{rest}")).map_err(|_| WRONG);
        let (url, other) = (read("http")?, read("https")?);
        if !url.username().is_empty() || url.password().is_some() {
            return Err("Type the name and password in their own fields, not in the address");
        }
        let host = url.host_str().unwrap_or("");
        let is_number = host.trim_matches(['[', ']']).parse::<IpAddr>().is_ok();
        let is_name = !host.is_empty() && host.bytes().all(|b| b.is_ascii_alphanumeric() || b"-._".contains(&b));
        let port = url.port().or(other.port()).unwrap_or(usual);
        if !(is_number || is_name) || port == 0 || url.path() != "/" || url.query().is_some() || url.fragment().is_some() {
            return Err(WRONG);
        }
        if name.is_empty() && !password.is_empty() {
            return Err("Type the name that belongs to the password");
        }
        // SOCKS has one byte for the length of each
        if name.len() > 255 || password.len() > 255 {
            return Err("The name or the password is too long");
        }
        let plain = |text: &str| utf8_percent_encode(text, NON_ALPHANUMERIC).to_string();
        let sign_in = if name.is_empty() { String::new() } else { format!("{}:{}@", plain(name), plain(password)) };
        Ok(Self {
            address: format!("{scheme}://{sign_in}{host}:{port}"),
            shown: format!("{shown}://{host}:{port}"),
            host: host.to_string(),
            signs_in: !name.is_empty(),
        })
    }

    /// One from `secrets.json`, unless somebody changed it there into what `parse` would not have made.
    fn kept(address: &str) -> Option<Self> {
        let (scheme, rest) = address.split_once("://")?;
        let (sign_in, place) = rest.rsplit_once('@').unwrap_or(("", rest));
        let (name, password) = sign_in.split_once(':').unwrap_or((sign_in, ""));
        let plain = |text| percent_decode_str(text).decode_utf8().ok();
        let proxy = Self::parse(&format!("{scheme}://{place}"), &plain(name)?, &plain(password)?).ok()?;
        (proxy.address == address).then_some(proxy)
    }

    /// Without the sign-in.
    pub fn shown(&self) -> &str {
        &self.shown
    }

    /// With the sign-in, for a program that goes online for Aurora. Not to be put where others can read it.
    pub fn for_program(&self) -> &str {
        &self.address
    }

    pub fn signs_in(&self) -> bool {
        self.signs_in
    }
}

#[derive(Clone)]
pub enum Way {
    Direct,
    Through(Proxy),
    /// `secrets.json` cannot be read, so whether there is a proxy is not known: nothing goes online.
    Nowhere,
}

/// Nobody can listen on port 0.
const NOBODY: &str = "http://127.0.0.1:0";

/// The way of this process, and how often it has changed.
static WAY: RwLock<(u64, Way)> = RwLock::new((0, Way::Direct));

fn take(way: Way) {
    let mut now = WAY.write().unwrap_or_else(|e| e.into_inner());
    *now = (now.0 + 1, way);
}

pub fn way() -> Way {
    WAY.read().unwrap_or_else(|e| e.into_inner()).1.clone()
}

/// Whether requests to the outside may not go there directly.
pub fn is_set() -> bool {
    !matches!(way(), Way::Direct)
}

/// Takes the setting from `secrets.json`. To be called before anything goes online.
pub fn load(secrets: &Path) {
    take(match secrets::proxy(secrets) {
        Ok(None) => Way::Direct,
        Ok(Some(address)) => Proxy::kept(&address).map_or(Way::Nowhere, Way::Through),
        Err(_) => Way::Nowhere,
    });
}

/// Keeps the setting; from the next request on it holds. Where it cannot be kept, nothing changes.
pub fn keep(secrets: &Path, proxy: Option<Proxy>) -> io::Result<()> {
    // the file and the memory change together
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    secrets::update(secrets, |s| s.proxy = proxy.as_ref().map(|p| p.address.clone()))?;
    take(proxy.map_or(Way::Direct, Way::Through));
    Ok(())
}

/// Looks up the proxy itself and names at home. A name that only sounds like
/// home, and leads out of it, is not connected to.
struct HomeOnly {
    proxy: String,
}

impl Resolve for HomeOnly {
    fn resolve(&self, name: Name) -> Resolving {
        let name = name.as_str().to_string();
        let is_proxy = name.eq_ignore_ascii_case(&self.proxy);
        Box::pin(async move {
            let found = tokio::task::spawn_blocking(move || (name.as_str(), 0u16).to_socket_addrs()).await??;
            let found: Vec<SocketAddr> = found.filter(|a| is_proxy || is_at_home(&a.ip().to_string())).collect();
            if found.is_empty() {
                return Err("this name is not at home".into());
            }
            Ok(Box::new(found.into_iter()) as Addrs)
        })
    }
}

type Route = (reqwest::Proxy, Arc<HomeOnly>);

/// What a client is given, and which setting that is.
fn route() -> (u64, Option<Route>) {
    let now = WAY.read().unwrap_or_else(|e| e.into_inner());
    let (address, host) = match &now.1 {
        Way::Direct => return (now.0, None),
        Way::Through(proxy) => (proxy.address.clone(), proxy.host.clone()),
        Way::Nowhere => (NOBODY.to_string(), String::new()),
    };
    let proxy = reqwest::Proxy::custom(move |url: &Url| {
        let outside = url.host_str().is_none_or(|host| !is_at_home(host));
        outside.then(|| address.clone())
    });
    (now.0, Some((proxy, Arc::new(HomeOnly { proxy: host }))))
}

/// Windows, when it judges a certificate, asks the issuer about it over the
/// internet, and knows nothing of this proxy. So it is judged here: by the roots
/// Mozilla trusts and those this computer does. Android's own judge is written in
/// Java and ends every secure connection of an app that has not set it up.
#[cfg(any(windows, target_os = "android"))]
fn roots() -> Vec<reqwest::Certificate> {
    static ROOTS: std::sync::OnceLock<Vec<reqwest::Certificate>> = std::sync::OnceLock::new();
    let roots = ROOTS.get_or_init(|| {
        let own = rustls_native_certs::load_native_certs().certs;
        let mut readable = rustls::RootCertStore::empty();
        let all = webpki_root_certs::TLS_SERVER_ROOT_CERTS.iter().chain(&own);
        // one that cannot be read would keep the client from being built
        all.filter(|root| readable.add((*root).clone()).is_ok())
            .filter_map(|root| reqwest::Certificate::from_der(root).ok())
            .collect()
    });
    roots.clone()
}

#[expect(clippy::disallowed_methods, reason = "behind the doors")]
fn bare() -> ClientBuilder {
    let builder = reqwest::Client::builder();
    #[cfg(target_os = "android")]
    let builder = builder.tls_certs_only(roots());
    builder
}

/// The door to the internet, for one request: a client with these settings and
/// the listener's proxy, if there is one. That comes last, as it replaces a
/// resolver and every other proxy.
pub fn internet(settings: impl FnOnce(ClientBuilder) -> ClientBuilder) -> reqwest::Result<reqwest::Client> {
    with(settings(bare()), route().1).build()
}

/// The door to this computer and the home network: never through a proxy, the
/// system's own included.
pub fn direct() -> ClientBuilder {
    bare().no_proxy()
}

fn with(builder: ClientBuilder, route: Option<Route>) -> ClientBuilder {
    let Some((proxy, names)) = route else { return builder };
    #[cfg(windows)]
    let builder = builder.tls_certs_only(roots());
    builder.no_proxy().proxy(proxy).dns_resolver(names)
}

/// As [`internet`], for a thread that may wait.
pub(crate) fn internet_blocking(
    settings: impl FnOnce(blocking::ClientBuilder) -> blocking::ClientBuilder,
) -> reqwest::Result<blocking::Client> {
    #[expect(clippy::disallowed_methods, reason = "behind the doors")]
    let builder = settings(blocking::Client::builder());
    #[cfg(target_os = "android")]
    let builder = builder.tls_certs_only(roots());
    let Some((proxy, names)) = route().1 else { return builder.build() };
    #[cfg(windows)]
    let builder = builder.tls_certs_only(roots());
    builder.no_proxy().proxy(proxy).dns_resolver(names).build()
}

type Settings = dyn Fn(ClientBuilder) -> ClientBuilder + Send + Sync;

/// The door to the internet, for a client that is kept. It is made anew after the setting has changed, so that
/// the next request takes the new way and no connection of the old one.
pub struct Client {
    settings: Box<Settings>,
    built: Mutex<(u64, reqwest::Client)>,
}

impl Client {
    pub fn new(settings: impl Fn(ClientBuilder) -> ClientBuilder + Send + Sync + 'static) -> reqwest::Result<Self> {
        let built = Mutex::new(Self::build(&settings)?);
        Ok(Self { settings: Box::new(settings), built })
    }

    fn build(settings: &dyn Fn(ClientBuilder) -> ClientBuilder) -> reqwest::Result<(u64, reqwest::Client)> {
        let (at, route) = route();
        Ok((at, with(settings(bare()), route).build()?))
    }

    /// For one request; not to be held on to.
    pub fn now(&self) -> reqwest::Result<reqwest::Client> {
        let mut built = self.built.lock().unwrap_or_else(|e| e.into_inner());
        let at = WAY.read().unwrap_or_else(|e| e.into_inner()).0;
        if built.0 != at {
            *built = Self::build(&self.settings)?;
        }
        Ok(built.1.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::Proxy;

    #[cfg(windows)]
    #[test]
    fn windows_is_not_asked_to_judge_a_certificate() {
        let roots = super::roots();
        assert!(roots.len() > 100, "{}", roots.len());
        assert!(super::bare().tls_certs_only(roots).build().is_ok());
    }

    fn address(typed: &str) -> Result<String, &'static str> {
        Proxy::parse(typed, "", "").map(|p| p.address)
    }

    #[test]
    fn the_proxy_looks_names_up_and_the_port_is_always_said() {
        for (typed, kept) in [
            ("socks5://127.0.0.1:9050", "socks5h://127.0.0.1:9050"),
            (" SOCKS5h://Proxy.Example.com/ ", "socks5h://proxy.example.com:1080"),
            ("socks5://proxy.example.com:80", "socks5h://proxy.example.com:80"),
            ("socks5://proxy.example.com:443", "socks5h://proxy.example.com:443"),
            ("http://proxy.example.com", "http://proxy.example.com:80"),
            ("http://nas:443", "http://nas:443"),
            ("https://proxy.example.com", "https://proxy.example.com:443"),
            ("https://[2001:db8::1]:8443", "https://[2001:db8::1]:8443"),
            ("http://bücher.example:1", "http://xn--bcher-kva.example:1"),
        ] {
            assert_eq!(address(typed).as_deref(), Ok(kept), "{typed}");
        }
        assert_eq!(Proxy::parse("socks5://nas:1", "", "").map(|p| p.shown).as_deref(), Ok("socks5://nas:1"));
    }

    #[test]
    fn what_a_client_might_not_read_is_refused() {
        for typed in [
            "", "127.0.0.1:9050", "socks4://127.0.0.1", "ftp://nas", "http://", "http://nas:0", "http://nas:70000",
            "http://nas/way", "http://nas?a=1", "http://nas#a", "http://me@nas", "http://me:pw@nas", "http://a{b}",
            "http://a\"b", "http://a'b", "socks5://a b",
        ] {
            assert!(address(typed).is_err(), "{typed}");
        }
        assert!(Proxy::parse("http://nas", "", "pw").is_err());
        assert!(Proxy::parse("http://nas", &"n".repeat(256), "").is_err());
    }

    #[test]
    fn a_sign_in_comes_back_from_the_file_as_it_was() {
        for (name, password) in [("", ""), ("me", ""), ("me", "pw"), ("m:e@x", "p%41 ß:@/?#[]\"")] {
            let made = Proxy::parse("socks5://nas", name, password).unwrap();
            let kept = Proxy::kept(&made.address).unwrap();
            assert_eq!((kept.address, kept.host, kept.signs_in), (made.address, "nas".into(), !name.is_empty()));
            assert!(name.is_empty() || !made.shown.contains("me"));
        }
        for broken in ["", "nas", "socks5://nas:1080", "http://nas", "http://a b@nas:80", "socks5h://nas:1080/x"] {
            assert!(Proxy::kept(broken).is_none(), "{broken}");
        }
    }
}
