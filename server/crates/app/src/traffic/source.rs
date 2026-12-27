//! Resolve the socket peer before any authentication middleware. Only the
//! explicitly configured final hop may speak for a client. No implicit
//! private, link-local, container or loopback trust.
use axum::{
    extract::{ConnectInfo, Request},
    http::HeaderMap,
};
use ipnet::IpNet;
use std::net::{IpAddr, SocketAddr};

pub(super) struct Source {
    method: Method,
    proxies: Vec<IpNet>,
}
enum Method {
    Direct,
    Xff,
    Real,
}

impl Source {
    pub(super) fn new(method: &str, cidrs: &str) -> Result<Self, &'static str> {
        let method = match method {
            "direct" => Method::Direct,
            "xff" => Method::Xff,
            "realip" => Method::Real,
            _ => return Err("Expected direct, xff or realip in service.ipextractionmethod"),
        };
        let mut proxies = Vec::new();
        if !cidrs.trim().is_empty() {
            for segment in cidrs.split(',') {
                let net = segment
                    .trim()
                    .parse::<IpNet>()
                    .map_err(|_| "Invalid CIDR in service.trustedproxies")?;
                if net.prefix_len() == 0
                    || net.addr() != net.network()
                    || net.addr() != net.addr().to_canonical()
                    || proxies.len() >= 256
                {
                    return Err(
                        "Use specific canonical proxy CIDRs, not catch-all or mapped networks",
                    );
                }
                proxies.push(net);
            }
        }
        if !matches!(method, Method::Direct) && proxies.is_empty() {
            return Err("Forwarded IP extraction requires explicit service.trustedproxies CIDRs");
        }
        Ok(Self { method, proxies })
    }
    fn trusted(&self, address: IpAddr) -> bool {
        self.proxies.iter().any(|net| net.contains(&address))
    }
    pub(super) fn description(&self) -> &'static str {
        match self.method {
            Method::Direct => "direct TCP peer",
            Method::Xff => "explicit proxy CIDRs, X-Forwarded-For from the right",
            Method::Real => "explicit proxy CIDRs, requires overwritten X-Real-IP",
        }
    }
    pub(super) fn normalize(&self, req: &mut Request) {
        let Some(peer) = req
            .extensions()
            .get::<ConnectInfo<SocketAddr>>()
            .map(|p| p.0)
        else {
            return;
        };
        let raw = peer.ip().to_canonical();
        let addr = self.forwarded(req.headers(), raw).unwrap_or(raw);
        if addr != peer.ip() {
            req.extensions_mut()
                .insert(ConnectInfo(SocketAddr::new(addr, peer.port())));
        }
    }
    fn forwarded(&self, headers: &HeaderMap, peer: IpAddr) -> Option<IpAddr> {
        if matches!(self.method, Method::Direct) || !self.trusted(peer) {
            return None;
        }
        match self.method {
            Method::Direct => None,
            Method::Real => {
                let mut lines = headers.get_all("x-real-ip").iter();
                let address = literal(lines.next()?.to_str().ok()?)?;
                lines.next().is_none().then_some(address)
            }
            Method::Xff => {
                // Duplicated field lines may be joined in inconsistent order
                // by intermediaries. Reject them instead of picking a winner.
                let mut lines = headers.get_all("x-forwarded-for").iter();
                let line = lines.next()?.to_str().ok()?;
                if lines.next().is_some() || line.len() > 4096 {
                    return None;
                }
                let mut hops = line.rsplit(',');
                for _ in 0..32 {
                    let address = literal(hops.next()?)?;
                    if !self.trusted(address) {
                        return Some(address);
                    }
                    if hops.clone().next().is_none() {
                        return Some(address);
                    }
                }
                None
            }
        }
    }
}

fn literal(value: &str) -> Option<IpAddr> {
    let value = value.trim();
    let address = value
        .strip_prefix('[')
        .and_then(|v| v.strip_suffix(']'))
        .unwrap_or(value);
    let ip = address.parse::<IpAddr>().ok()?.to_canonical();
    (!ip.is_unspecified() && !ip.is_multicast()).then_some(ip)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_trusted_peer_can_forward_and_the_first_non_proxy_wins() {
        let local = "127.0.0.1".parse().unwrap();
        let unknown = "10.0.0.8".parse().unwrap();
        let cidrs = "127.0.0.1/32, 10.1.0.0/16";
        let mut h = HeaderMap::new();
        h.insert(
            "x-forwarded-for",
            "203.0.113.1, [::ffff:10.0.0.8],10.1.3.8".parse().unwrap(),
        );
        let proxy = Source::new("xff", cidrs).unwrap();
        assert_eq!(proxy.forwarded(&h, local), Some(unknown));
        assert_eq!(proxy.forwarded(&h, unknown), None);
        assert!(
            Source::new("direct", cidrs)
                .unwrap()
                .forwarded(&h, local)
                .is_none()
        );
        h.append("x-forwarded-for", "203.0.113.2".parse().unwrap());
        assert_eq!(proxy.forwarded(&h, local), None);
        for bad in [
            "203.0.113.1,",
            "203.0.113.1, invalid,10.1.2.3",
            "203.0.113.1, ::",
        ] {
            h.insert("x-forwarded-for", bad.parse().unwrap());
            assert_eq!(proxy.forwarded(&h, local), None)
        }
    }
    #[test]
    fn real_ip_must_be_single_and_explicit() {
        let mut h = HeaderMap::new();
        let proxy = Source::new("realip", "::1/128").unwrap();
        let local = "::1".parse().unwrap();
        h.insert("x-real-ip", "[2001:db8::8]".parse().unwrap());
        assert_eq!(
            proxy.forwarded(&h, local),
            Some("2001:db8::8".parse().unwrap())
        );
        assert!(proxy.forwarded(&h, "127.0.0.1".parse().unwrap()).is_none());
        h.append("x-real-ip", "192.0.2.9".parse().unwrap());
        assert!(proxy.forwarded(&h, local).is_none());
        for cidrs in [
            "",
            "::/0",
            "0.0.0.0/0",
            "::ffff:10.0.0.1/128",
            "not-an-ip",
            "10.0.0.1/24",
        ] {
            assert!(Source::new("xff", cidrs).is_err())
        }
    }
}
