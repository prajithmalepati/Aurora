//! The address the user typed. Every request stays on its origin (scheme, host,
//! port); private addresses are fine, since that is where such servers live.
//! This is separate from the add-on rules, which refuse them.

use std::net::IpAddr;

use reqwest::Url;

use super::Error;

/// A server address with nothing secret in it.
#[derive(Debug, Clone)]
pub struct Address(Url);

impl Address {
    pub fn parse(typed: &str) -> Result<Self, Error> {
        let url = Url::parse(typed.trim()).map_err(|_| Error::BadAddress("That is not a web address"))?;
        if !matches!(url.scheme(), "http" | "https") {
            return Err(Error::BadAddress("The address has to start with http:// or https://"));
        }
        if url.host_str().is_none_or(str::is_empty) || url.port() == Some(0) {
            return Err(Error::BadAddress("That is not a web address"));
        }
        if !url.username().is_empty() || url.password().is_some() {
            return Err(Error::BadAddress("Leave the user name and password out of the address"));
        }
        if url.query().is_some() || url.fragment().is_some() {
            return Err(Error::BadAddress("The address cannot contain ? or #"));
        }
        Ok(Self(url))
    }

    /// Without a trailing slash.
    pub fn as_str(&self) -> &str {
        self.0.as_str().trim_end_matches('/')
    }

    pub fn host(&self) -> Option<String> {
        self.0.host_str().map(str::to_string)
    }

    /// Whether a sign-in sent here cannot be read on the way: by https, or not
    /// leaving home. The window has the same rule in `homeNetwork.ts`.
    pub fn is_protected(&self) -> bool {
        self.0.scheme() == "https" || self.host().is_some_and(|host| is_at_home(&host))
    }

    /// `<address>/<parts>`, without a query.
    pub(crate) fn endpoint(&self, parts: &[&str]) -> Url {
        let mut url = self.0.clone();
        // http(s) addresses always have path segments.
        if let Ok(mut path) = url.path_segments_mut() {
            path.pop_if_empty().extend(parts);
        }
        url
    }

    /// Where to go after a redirect from `from`: the new path on the same
    /// origin with the query `from` had. Anything else in `location` is dropped.
    pub(crate) fn follow(&self, from: &Url, location: &str) -> Result<Url, Error> {
        let target = from
            .join(location)
            .map_err(|_| Error::NotSubsonic("it sent an unreadable redirect"))?;
        if target.origin() != self.0.origin() {
            return Err(Error::Unreachable("it redirects to a different address"));
        }
        let mut next = from.clone();
        next.set_path(target.path());
        Ok(next)
    }
}

/// Whether a host is this computer or in the home network, by its name or number.
pub fn is_at_home(host: &str) -> bool {
    let name = host.trim_matches(['[', ']']).trim_end_matches('.').to_ascii_lowercase();
    match name.parse::<IpAddr>().map(|ip| ip.to_canonical()) {
        Ok(IpAddr::V4(ip)) => {
            let [a, b, ..] = ip.octets();
            // 100.64.0.0/10 is what private networks such as Tailscale use
            ip.is_loopback() || ip.is_private() || ip.is_link_local() || (a == 100 && (64..128).contains(&b))
        }
        Ok(IpAddr::V6(ip)) => {
            let first = ip.segments()[0];
            ip.is_loopback() || first & 0xfe00 == 0xfc00 || first & 0xffc0 == 0xfe80
        }
        Err(_) => {
            !name.contains('.')
                || [".local", ".lan", ".home", ".internal", ".home.arpa", ".localhost", ".localdomain"]
                    .iter().any(|end| name.ends_with(end))
        }
    }
}
