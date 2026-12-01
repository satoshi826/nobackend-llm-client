// The native endpoints: everything the shell does for a page beyond serving its files, in one table. The pages get no
// Tauri IPC, so this table is the whole native surface a page can reach.
//
// An endpoint lives at a path under /__ of the one page that uses it, and answers that page only:
//   - no Origin header, or exactly that page's origin. WebKit sends none on a page's requests to its own origin, and
//     sends the page's origin on every request to another one, straight to the shell without a CORS preflight (another
//     page: app://<page>.nbl.localhost; the sandbox and srcdoc frames: "null"). A page's script cannot set Origin
//   - X-NBL-Native: 1, which a navigation, a frame, an <img> or a form cannot carry (they send no Origin either)
// Paths under /__ are never files (the build writes none; site.rs serves no name starting with _).
//
// A page calls one with fetch('/__name', { headers: { 'X-NBL-Native': '1' } }); its CSP's connect-src needs 'self'.

use crate::Page;
use tauri::http::{Request, Response, StatusCode};

pub const HEADER: &str = "X-NBL-Native";

/// Answers a request that passed the check; gets the request and its path past the endpoint's prefix
pub type Handler = fn(&Request<Vec<u8>>, &str) -> Response<Vec<u8>>;

pub struct Endpoint {
  /// The page whose origin may call it, and which serves it
  pub page: Page,
  pub method: &'static str,
  /// The path, or with a trailing '/' every path under it
  pub path: &'static str,
  pub handle: Handler,
}

/// Every endpoint
fn table() -> Vec<Endpoint> {
  #[allow(unused_mut)]
  let mut all: Vec<Endpoint> = vec![
    // The fetch page's one way to the web (its CSP allows no other)
    Endpoint { page: Page::Fetch, method: "GET", path: "/__relay", handle: crate::relay::handle },
  ];
  // The app's Files folder
  all.extend(crate::files::endpoints());
  #[cfg(debug_assertions)]
  all.extend(crate::probe::endpoints());
  all
}

pub fn is_endpoint(path: &str) -> bool {
  path.starts_with("/__")
}

pub fn handle(page: Page, req: &Request<Vec<u8>>) -> Response<Vec<u8>> {
  let res = match refusal(page, req) {
    Some(status) => status_only(status),
    None => route(&table(), page, req),
  };
  #[cfg(debug_assertions)]
  println!(
    "[endpoint] {} {} {} origin={:?} sec-fetch-site={:?} {HEADER}={:?} -> {}",
    page.name(),
    req.method(),
    req.uri().path(),
    header(req, "Origin"),
    header(req, "Sec-Fetch-Site"),
    header(req, HEADER),
    res.status().as_u16()
  );
  res
}

fn header<'a>(req: &'a Request<Vec<u8>>, name: &str) -> Option<&'a str> {
  req.headers().get(name).and_then(|v| v.to_str().ok())
}

/// The common check of every endpoint: why the request is refused, if it is
fn refusal(page: Page, req: &Request<Vec<u8>>) -> Option<StatusCode> {
  if header(req, "Origin").is_some_and(|o| o != page.origin()) || header(req, HEADER) != Some("1") {
    return Some(StatusCode::FORBIDDEN);
  }
  None
}

fn route(table: &[Endpoint], page: Page, req: &Request<Vec<u8>>) -> Response<Vec<u8>> {
  let path = req.uri().path();
  let matches = |e: &&Endpoint| e.page == page && (e.path == path || (e.path.ends_with('/') && path.starts_with(e.path)));
  let mut found = table.iter().filter(matches).peekable();
  if found.peek().is_none() {
    return status_only(StatusCode::NOT_FOUND);
  }
  let Some(e) = found.find(|e| e.method == req.method()) else { return status_only(StatusCode::METHOD_NOT_ALLOWED) };
  let mut res = (e.handle)(req, &path[e.path.len().min(path.len())..]);
  // Nothing an endpoint answers is kept by the WebView's cache
  res.headers_mut().insert("Cache-Control", "no-store".parse().unwrap());
  res
}

fn status_only(status: StatusCode) -> Response<Vec<u8>> {
  Response::builder().status(status).header("Cache-Control", "no-store").body(vec![]).unwrap()
}

#[cfg(test)]
mod tests {
  use super::*;

  fn ok(_: &Request<Vec<u8>>, rest: &str) -> Response<Vec<u8>> {
    Response::new(rest.as_bytes().to_vec())
  }
  const TABLE: &[Endpoint] = &[
    Endpoint { page: Page::Vault, method: "GET", path: "/__thing/", handle: ok },
    Endpoint { page: Page::Vault, method: "PUT", path: "/__thing/", handle: ok },
  ];

  fn req(method: &str, url: &str, headers: &[(&str, &str)]) -> Request<Vec<u8>> {
    let mut b = Request::builder().method(method).uri(url);
    for (n, v) in headers {
      b = b.header(*n, *v);
    }
    b.body(vec![]).unwrap()
  }
  const NATIVE: (&str, &str) = (HEADER, "1");

  #[test]
  fn answers_only_its_own_page_with_the_header() {
    let (vault, app) = (Page::Vault.origin(), Page::App.origin());
    let url = "x://vault.nbl.localhost/__thing/a";
    assert_eq!(refusal(Page::Vault, &req("GET", url, &[NATIVE])), None, "same-origin GET without Origin");
    assert_eq!(refusal(Page::Vault, &req("PUT", url, &[NATIVE, ("Origin", &vault)])), None);
    for (what, headers) in [
      ("no header", vec![("Origin", vault.as_str())]),
      ("another page", vec![NATIVE, ("Origin", app.as_str())]),
      ("the sandbox", vec![NATIVE, ("Origin", "null")]),
      ("a web site", vec![NATIVE, ("Origin", "https://example.com")]),
      ("a wrong header value", vec![(HEADER, "yes")]),
    ] {
      let h: Vec<(&str, &str)> = headers.iter().map(|(n, v)| (*n, *v)).collect();
      assert_eq!(refusal(Page::Vault, &req("GET", url, &h)), Some(StatusCode::FORBIDDEN), "{what}");
    }
  }

  #[test]
  fn routes_by_page_path_and_method() {
    let res = route(TABLE, Page::Vault, &req("PUT", "x://vault.nbl.localhost/__thing/venice", &[]));
    assert_eq!((res.status(), res.body().as_slice()), (StatusCode::OK, b"venice".as_slice()));
    assert_eq!(res.headers().get("Cache-Control").unwrap(), "no-store");
    assert_eq!(route(TABLE, Page::Vault, &req("POST", "x://vault.nbl.localhost/__thing/a", &[])).status(), StatusCode::METHOD_NOT_ALLOWED);
    assert_eq!(route(TABLE, Page::App, &req("GET", "x://app.nbl.localhost/__thing/a", &[])).status(), StatusCode::NOT_FOUND);
    assert_eq!(route(TABLE, Page::Vault, &req("GET", "x://vault.nbl.localhost/__other", &[])).status(), StatusCode::NOT_FOUND);
  }
}
