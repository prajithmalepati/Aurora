//! Which addresses an add-on may not lead to.

use std::net::{IpAddr, Ipv6Addr};

// ── SSRF Defense ──────────────────────────────────────────────────────

/// CGNAT 100.64.0.0/10 — the Tailscale range.
/// Not covered by `is_private()`.
const CGNAT_PREFIX: [u8; 4] = [100, 64, 0, 0];
const CGNAT_MASK: u32 = 0xFFC0_0000; // /10

/// Check if an IP address is private/reserved/unspecified/multicast.
/// Handles IPv4-mapped IPv6 addresses by unwrapping to the mapped IPv4.
pub fn is_private_ip(ip: IpAddr) -> bool {
    // Unwrap IPv4-mapped IPv6 → evaluate the mapped IPv4
    let ip = match ip {
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => IpAddr::V4(v4),
            None => IpAddr::V6(v6),
        },
        v4 => v4,
    };

    match ip {
        IpAddr::V4(v4) => {
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_unspecified()
                || v4.is_multicast()
                || is_cgnat_v4(v4)
                || v4.octets()[0] == 0   // 0.0.0.0/8 (current network)
                || v4.octets()[0] >= 240 // 240.0.0.0/4 (reserved/future)
        }
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || is_ipv6_link_local(v6)
                || is_ipv6_unique_local(v6)
                || is_ipv6_reserved(v6)
                || is_ipv6_private_special(v6)
        }
    }
}

/// CGNAT 100.64.0.0/10 check.
fn is_cgnat_v4(ip: std::net::Ipv4Addr) -> bool {
    let addr = u32::from_be_bytes(ip.octets());
    let net = u32::from_be_bytes(CGNAT_PREFIX);
    (addr & CGNAT_MASK) == (net & CGNAT_MASK)
}

/// fe80::/10 — IPv6 link-local.
fn is_ipv6_link_local(ip: Ipv6Addr) -> bool {
    (ip.segments()[0] & 0xFFC0) == 0xFE80
}

/// fc00::/7 — IPv6 unique local (ULA).
fn is_ipv6_unique_local(ip: Ipv6Addr) -> bool {
    (ip.segments()[0] & 0xFE00) == 0xFC00
}

/// Everything outside 2000::/3, the global unicast range: loopback, v4-compatible, discard (100::/8),
/// NAT64 (64:ff9b::/32) and all that IANA has not given out.
fn is_ipv6_reserved(ip: Ipv6Addr) -> bool {
    let s0 = ip.segments()[0];
    !(0x2000..0x4000).contains(&s0)
}

/// Addresses within 2000::/3 that lead nowhere public.
fn is_ipv6_private_special(ip: Ipv6Addr) -> bool {
    let s0 = ip.segments()[0];
    let s1 = ip.segments()[1];
    // 2001:db8::/32 — documentation range (RFC 3849)
    (s0 == 0x2001 && s1 == 0x0DB8)
    // 2002::/16 — 6to4 tunneling (RFC 3056)
    || s0 == 0x2002
    // 2001:10::/28 — ORCHID (RFC 4843)
    || (s0 == 0x2001 && (s1 & 0xFFF0) == 0x0010)
    // 2001::/32 — Teredo tunneling (RFC 4380)
    || (s0 == 0x2001 && s1 == 0)
    // 3fff::/20 — documentation range (RFC 9637)
    || (s0 == 0x3fff && (s1 & 0xF000) == 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_private_ip_gaps() {
        let reject_cases: &[&str] = &[
            "0.0.0.0",
            "::ffff:127.0.0.1",
            "::ffff:169.254.169.254",
            "::",
            "100.64.0.1",
            "100.100.100.100",
            "127.0.0.1",
            "10.1.2.3",
            "192.168.1.1",
            "169.254.0.1",
            "172.16.0.1",
            "fc00::1",
            "fe80::1",
            "::1",
            "224.0.0.1",
            "255.255.255.255",
            // v6-compatible embedding (::/8)
            "::127.0.0.1",
            "::10.0.0.1",
            // NAT64 (64:ff9b::/96)
            "64:ff9b::7f00:1",
            "64:ff9b::10.0.0.1",
            // NAT64 neighbor
            "64:ff9c::1",
            // documentation range (2001:db8::/32)
            "2001:db8::1",
            "2001:db8:abcd::1",
            // 6to4 (2002::/16)
            "2002::1",
            // RFC 6666 discard (100::/64)
            "100::1",
            // ORCHID (2001:10::/28)
            "2001:10::1",
            // Teredo (2001::/32)
            "2001::1",
            // IANA reserved (>=4000::)
            "4000::1",
            "5f00::1",
            "a000::1",
            // RFC 9637: 3fff::/20 documentation range
            "3fff::1",
        ];
        for ip_str in reject_cases {
            let ip: IpAddr = ip_str.parse().unwrap();
            assert!(is_private_ip(ip), "should reject: {ip_str}");
        }
    }

    #[test]
    fn test_public_ips_pass() {
        let pass_cases: &[&str] = &[
            "8.8.8.8",
            "::ffff:8.8.8.8",
            "2606:4700::1111",
            "1.1.1.1",
            "93.184.216.34",
            // 6bone (3ffe::/16) is global
            "3ffe::1",
            // RFC 9637: outside 3fff::/20 (first nibble of s1 > 0)
            "3fff:1000::1",
        ];
        for ip_str in pass_cases {
            let ip: IpAddr = ip_str.parse().unwrap();
            assert!(!is_private_ip(ip), "should pass: {ip_str}");
        }
    }
}
