// The fetch page's relay, GET /__relay?url=<address> (endpoints.rs: only the fetch page may call it), its only way to a
// site (its CSP allows no other). The fetch page asks the user first, as for any fetch; this fetches one address with the
// rules of the web relay (relay/worker.js; both are tested on relay/rules.test.json):
//   - https only, no credentials in the address, never this machine or a private network: by the address itself, and
//     by every address its name resolves to. The connection goes only to the addresses checked, so a name that resolves
//     elsewhere on a second lookup (DNS rebinding) reaches nothing private either
//   - no redirect followed: 204 with where it leads (X-Redirect-To), for the fetch page to ask about
//   - none of the caller's headers or cookies, the web relay's User-Agent, 20 MB at most
// No proxy: a proxy would resolve the name itself, past the check.

use reqwest::{
  dns::{Addrs, Name, Resolve, Resolving},
  header::{CONTENT_DISPOSITION, CONTENT_LENGTH, CONTENT_TYPE, LOCATION},
  redirect, Client,
};
use std::{
  error::Error,
  fmt,
  net::{IpAddr, SocketAddr, ToSocketAddrs},
  sync::OnceLock,
  time::Duration,
};
use tauri::http::{Request, Response, StatusCode};
use url::{Host, Url};

/// The fetch page's limit (src/lib/fetcher/protocol.ts MAX_FETCH_BYTES)
const MAX_BYTES: usize = 20 * 1024 * 1024;
const USER_AGENT: &str = "nobackend-llm-client-fetch-relay";

type BoxError = Box<dyn Error + Send + Sync>;

/// Names of this machine and of local networks (an address is checked by is_public)
fn is_local_name(host: &str) -> bool {
  let h = host.trim_end_matches('.').to_ascii_lowercase();
  h == "localhost" || h.ends_with(".localhost") || h.ends_with(".local") || h.ends_with(".internal")
}

/// Whether an address is on the public internet: not this machine, a private network, link-local, multicast or similar
fn is_public(ip: IpAddr) -> bool {
  match ip {
    IpAddr::V4(v4) => {
      let [a, b, ..] = v4.octets();
      !(a == 0 || a == 10 || a == 127 || (a == 100 && (64..=127).contains(&b)) || (a == 169 && b == 254) || (a == 172 && (16..=31).contains(&b)) || (a == 192 && b == 168) || a >= 224)
    }
    IpAddr::V6(v6) => {
      let s = v6.segments();
      // ::/16 (unspecified, loopback, and an IPv4 address written in one), unique local (fc00::/7), link-local and
      // site-local (fe80::/9), multicast, NAT64 (64:ff9b::/32) and 6to4 (2002::/16)
      !(s[0] == 0 || s[0] & 0xfe00 == 0xfc00 || s[0] & 0xff80 == 0xfe80 || s[0] & 0xff00 == 0xff00 || (s[0] == 0x64 && s[1] == 0xff9b) || s[0] == 0x2002)
    }
  }
}

#[derive(Debug, PartialEq)]
enum Refusal {
  /// Not an address
  Bad,
  /// Not https, with credentials, or not public
  NotAllowed,
}

/// The address to fetch, if the relay may
fn target(raw: &str) -> Result<Url, Refusal> {
  let u = Url::parse(raw).map_err(|_| Refusal::Bad)?;
  let public = match u.host() {
    Some(Host::Domain(d)) => !is_local_name(d),
    Some(Host::Ipv4(ip)) => is_public(ip.into()),
    Some(Host::Ipv6(ip)) => is_public(ip.into()),
    None => false,
  };
  if u.scheme() != "https" || !u.username().is_empty() || u.password().is_some() || !public {
    return Err(Refusal::NotAllowed);
  }
  Ok(u)
}

/// Where a redirect from `from` leads, as an absolute address
fn redirect_to(from: &Url, location: &str) -> Option<Url> {
  from.join(location).ok()
}

/// A name that resolves to an address that is not public
#[derive(Debug)]
struct NotPublic;

impl fmt::Display for NotPublic {
  fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
    f.write_str("the name resolves to an address that is not public")
  }
}

impl Error for NotPublic {}

/// The addresses, if every one is public
fn public_only(addrs: Vec<SocketAddr>) -> Result<Vec<SocketAddr>, BoxError> {
  if addrs.iter().all(|a| is_public(a.ip())) {
    Ok(addrs)
  } else {
    Err(Box::new(NotPublic))
  }
}

fn lookup(host: &str) -> Result<Vec<SocketAddr>, BoxError> {
  #[cfg(debug_assertions)]
  if let Some(found) = probe_lookup(host) {
    return found;
  }
  public_only((host, 0).to_socket_addrs()?.collect())
}

/// Debug builds, for the probe (desktop/probe/run.mjs fetch): with NBL_PROBE_RELAY=<CA file> that CA is trusted, and a
/// name under .probe resolves to 127.0.0.1, taken as public for the probe's sites (site.probe, other.probe) and checked
/// as usual for any other (refused, as any name that resolves to this machine)
#[cfg(debug_assertions)]
fn probe_lookup(host: &str) -> Option<Result<Vec<SocketAddr>, BoxError>> {
  std::env::var_os("NBL_PROBE_RELAY")?;
  let name = host.strip_suffix(".probe")?;
  let addrs = vec![SocketAddr::from(([127, 0, 0, 1], 0))];
  Some(if matches!(name, "site" | "other") { Ok(addrs) } else { public_only(addrs) })
}

/// The system's resolver, refusing a name with any address that is not public
struct PublicOnly;

impl Resolve for PublicOnly {
  fn resolve(&self, name: Name) -> Resolving {
    let host = name.as_str().to_owned();
    Box::pin(async move {
      let addrs = tauri::async_runtime::spawn_blocking(move || lookup(&host)).await??;
      Ok(Box::new(addrs.into_iter()) as Addrs)
    })
  }
}

fn client() -> &'static Client {
  static CLIENT: OnceLock<Client> = OnceLock::new();
  CLIENT.get_or_init(|| {
    let b = Client::builder()
      .redirect(redirect::Policy::none())
      .no_proxy()
      .dns_resolver(PublicOnly)
      .user_agent(USER_AGENT)
      .connect_timeout(Duration::from_secs(15))
      .timeout(Duration::from_secs(120));
    #[cfg(debug_assertions)]
    let b = match std::env::var_os("NBL_PROBE_RELAY") {
      Some(ca) => b.add_root_certificate(reqwest::Certificate::from_pem(&std::fs::read(ca).expect("NBL_PROBE_RELAY CA file")).expect("a PEM certificate")),
      None => b,
    };
    b.build().expect("the relay's HTTP client")
  })
}

fn plain(status: StatusCode, text: &str) -> Response<Vec<u8>> {
  Response::builder().status(status).header(CONTENT_TYPE, "text/plain").body(text.as_bytes().to_vec()).unwrap()
}

/// Whether a request failed because its name resolves to an address that is not public
fn refused_by_lookup(e: &reqwest::Error) -> bool {
  let mut source = e.source();
  while let Some(s) = source {
    if s.is::<NotPublic>() {
      return true;
    }
    source = s.source();
  }
  false
}

pub fn handle(req: &Request<Vec<u8>>, _: &str) -> Response<Vec<u8>> {
  let raw = req.uri().query().and_then(|q| url::form_urlencoded::parse(q.as_bytes()).find(|(k, _)| k == "url")).map(|(_, v)| v.into_owned()).unwrap_or_default();
  match target(&raw) {
    Ok(u) => tauri::async_runtime::block_on(relay(u)),
    Err(Refusal::Bad) => plain(StatusCode::BAD_REQUEST, "Bad address"),
    Err(Refusal::NotAllowed) => plain(StatusCode::BAD_REQUEST, "Address not allowed"),
  }
}

async fn relay(target: Url) -> Response<Vec<u8>> {
  // A plain request: none of the caller's headers or cookies go on
  let mut res = match client().get(target.clone()).header("Accept", "*/*").send().await {
    Ok(res) => res,
    Err(e) if refused_by_lookup(&e) => return plain(StatusCode::BAD_REQUEST, "Address not allowed"),
    Err(_) => return plain(StatusCode::BAD_GATEWAY, "Unreachable"),
  };
  let status = res.status();
  if status.is_redirection() {
    if let Some(location) = res.headers().get(LOCATION) {
      // Where it leads, for the fetch page to ask about (it comes back here to fetch it, checked like any address)
      return match location.to_str().ok().and_then(|l| redirect_to(&target, l)) {
        Some(to) => Response::builder().status(StatusCode::NO_CONTENT).header("X-Redirect-To", to.as_str()).body(vec![]).unwrap(),
        None => plain(StatusCode::BAD_GATEWAY, "Bad redirect"),
      };
    }
  }
  if !status.is_success() {
    let code = if (300..=599).contains(&status.as_u16()) { status } else { StatusCode::BAD_GATEWAY };
    return Response::builder().status(code).body(vec![]).unwrap();
  }
  let declared = res.headers().get(CONTENT_LENGTH).and_then(|v| v.to_str().ok()?.parse::<u64>().ok());
  if declared.is_some_and(|n| n > MAX_BYTES as u64) {
    return plain(StatusCode::PAYLOAD_TOO_LARGE, "Too large");
  }
  let mut out = Response::builder()
    .header(CONTENT_TYPE, res.headers().get(CONTENT_TYPE).cloned().unwrap_or_else(|| "application/octet-stream".parse().unwrap()))
    .header("X-Content-Type-Options", "nosniff");
  if let Some(d) = res.headers().get(CONTENT_DISPOSITION) {
    out = out.header(CONTENT_DISPOSITION, d.clone());
  }
  // Read with a running limit (the length header may be missing or wrong)
  let mut body = Vec::new();
  loop {
    match res.chunk().await {
      Ok(Some(chunk)) if body.len() + chunk.len() > MAX_BYTES => return plain(StatusCode::PAYLOAD_TOO_LARGE, "Too large"),
      Ok(Some(chunk)) => body.extend_from_slice(&chunk),
      Ok(None) => break,
      Err(_) => return plain(StatusCode::BAD_GATEWAY, "Broken off"),
    }
  }
  out.body(body).unwrap()
}

#[cfg(test)]
mod tests {
  use super::*;

  /// The vectors the web relay's tests use too (relay/worker.test.ts)
  fn rules() -> serde_json::Value {
    serde_json::from_str(include_str!("../../../relay/rules.test.json")).unwrap()
  }
  fn strings(v: &serde_json::Value) -> Vec<&str> {
    v.as_array().unwrap().iter().map(|s| s.as_str().unwrap()).collect()
  }

  #[test]
  fn reaches_only_public_https_addresses() {
    let rules = rules();
    for good in strings(&rules["targets"]["allowed"]) {
      assert!(target(good).is_ok(), "{good}");
    }
    for bad in strings(&rules["targets"]["refused"]) {
      assert!(target(bad).is_err(), "{bad}");
    }
    assert_eq!(target("not an address"), Err(Refusal::Bad));
  }

  #[test]
  fn tells_where_a_redirect_leads() {
    for r in rules()["redirects"].as_array().unwrap() {
      let from = Url::parse(r["from"].as_str().unwrap()).unwrap();
      assert_eq!(redirect_to(&from, r["location"].as_str().unwrap()).unwrap().as_str(), r["to"].as_str().unwrap());
    }
  }

  /// What a name resolves to is checked like an address in the URL: the addresses of the vectors with an IP for a host
  #[test]
  fn refuses_a_name_with_any_address_that_is_not_public() {
    let rules = rules();
    let addr = |url: &str| -> Option<SocketAddr> {
      match Url::parse(url).ok()?.host()? {
        Host::Ipv4(ip) => Some(SocketAddr::new(ip.into(), 443)),
        Host::Ipv6(ip) => Some(SocketAddr::new(ip.into(), 443)),
        Host::Domain(_) => None,
      }
    };
    let public: Vec<SocketAddr> = strings(&rules["targets"]["allowed"]).into_iter().filter_map(addr).collect();
    let private: Vec<SocketAddr> = strings(&rules["targets"]["refused"]).into_iter().filter(|u| u.starts_with("https://") && !u.contains('@')).filter_map(addr).collect();
    assert!(public.len() >= 4 && private.len() >= 20);
    assert!(public_only(public.clone()).is_ok());
    for p in &private {
      assert!(public_only(vec![public[0], *p]).is_err(), "{p}");
    }
  }
}
