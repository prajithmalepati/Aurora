//! The address of a service the user chose in place of the usual one. Plain
//! http is for this computer and the home network only: what is sent there
//! could be read on its way through the internet. `atHome` in the window's
//! `homeNetwork.ts` draws the same line.

use std::net::IpAddr;

use reqwest::Url;

use crate::subsonic::{Address, Error};

/// The address without a trailing slash, or why it cannot be used.
pub fn parse(typed: &str) -> Result<String, &'static str> {
    let address = Address::parse(typed).map_err(|e| match e {
        Error::BadAddress(why) => why,
        _ => "That is not a web address",
    })?;
    let url = Url::parse(address.as_str()).map_err(|_| "That is not a web address")?;
    if url.scheme() == "http" && !url.host_str().is_some_and(at_home) {
        return Err("Use https:// for an address on the internet. http:// is only for this computer and your home network");
    }
    Ok(address.as_str().to_string())
}

fn at_home(host: &str) -> bool {
    let name = host.trim_start_matches('[').trim_end_matches(']').trim_end_matches('.');
    match name.parse::<IpAddr>() {
        Ok(IpAddr::V4(ip)) => {
            let [a, b, ..] = ip.octets();
            // 100.64.0.0/10: networks of one's own such as Tailscale
            ip.is_loopback() || ip.is_private() || ip.is_link_local() || (a == 100 && (64..128).contains(&b))
        }
        Ok(IpAddr::V6(ip)) => {
            let first = ip.segments()[0];
            ip.is_loopback() || (first & 0xFE00) == 0xFC00 || (first & 0xFFC0) == 0xFE80
        }
        Err(_) => {
            !name.contains('.')
                || [".local", ".lan", ".home", ".internal", ".home.arpa"].iter().any(|end| name.ends_with(end))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::parse;

    #[test]
    fn https_goes_anywhere_and_http_stays_at_home() {
        for address in [
            "https://listens.example.com", "https://8.8.8.8/lb", "http://localhost:8000", "http://127.0.0.1:8000",
            "http://192.168.1.20", "http://10.0.0.2", "http://172.31.255.1", "http://100.100.1.1", "http://nas",
            "http://nas.local:4533", "http://music.home.arpa", "http://[::1]:4533", "http://[fd12::1]", "http://[fe80::1]",
        ] {
            assert_eq!(parse(address).as_deref(), Ok(address));
        }
        for address in [
            "http://listens.example.com", "http://8.8.8.8", "http://172.32.0.1", "http://100.128.0.1",
            "http://[2001:db8::1]", "http://192.168.1.20.example.com",
        ] {
            assert!(parse(address).unwrap_err().starts_with("Use https://"), "{address}");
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
