//! The address of a service the user chose in place of the usual one. Plain
//! http is for this computer and the home network only: what is sent there
//! could be read on its way through the internet.

pub use crate::subsonic::address::is_at_home;
use crate::subsonic::{Address, Error};

pub const NEEDS_HTTPS: &str = "An address outside your home network has to start with https://";

/// The address without a trailing slash, or why it cannot be used.
pub fn parse(typed: &str) -> Result<String, &'static str> {
    match Address::parse(typed) {
        Ok(address) if address.is_protected() => Ok(address.as_str().to_string()),
        Ok(_) => Err(NEEDS_HTTPS),
        Err(Error::BadAddress(why)) => Err(why),
        Err(_) => Err("That is not a web address"),
    }
}

#[cfg(test)]
mod tests {
    use super::{NEEDS_HTTPS, parse};

    #[test]
    fn https_goes_anywhere_and_http_stays_at_home() {
        for address in [
            "https://listens.example.com", "https://8.8.8.8/lb", "http://localhost:8000", "http://127.0.0.1:8000",
            "http://192.168.1.20", "http://10.0.0.2", "http://172.31.255.1", "http://100.100.1.1", "http://nas",
            "http://nas.local:4533", "http://music.home.arpa", "http://x.localhost:8000", "http://nas.localdomain", "http://[::1]:4533", "http://[fd12::1]", "http://[fe80::1]",
        ] {
            assert_eq!(parse(address).as_deref(), Ok(address));
        }
        for address in [
            "http://listens.example.com", "http://8.8.8.8", "http://172.32.0.1", "http://100.128.0.1",
            "http://[2001:db8::1]", "http://192.168.1.20.example.com",
            "http://localhost.example.com", "http://xlocalhost.example", "http://x.localhost.example.com",
        ] {
            assert_eq!(parse(address), Err(NEEDS_HTTPS), "{address}");
        }
    }

    #[test]
    fn what_is_no_plain_address_is_refused() {
        for address in ["", "listens.example.com", "ftp://nas", "file:///etc", "https://me@example.com", "https://me:pw@example.com", "https://example.com/?a=1"] {
            assert!(parse(address).is_err(), "{address}");
        }
        assert_eq!(parse(" https://Example.com/lb/ ").as_deref(), Ok("https://example.com/lb"));
    }
}
