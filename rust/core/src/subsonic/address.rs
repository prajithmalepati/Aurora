//! The address the user typed. Every request stays on its origin (scheme, host,
//! port); private addresses are fine, since that is where such servers live.
//! This is separate from the add-on rules, which refuse them.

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

    /// `<address>/rest/<name>`, without a query.
    pub(super) fn endpoint(&self, name: &str) -> Url {
        let mut url = self.0.clone();
        // http(s) addresses always have path segments.
        if let Ok(mut path) = url.path_segments_mut() {
            path.pop_if_empty().extend(["rest", name]);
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
