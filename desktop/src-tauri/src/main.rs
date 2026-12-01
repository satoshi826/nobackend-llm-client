// The desktop shell: serves the web build (desktop/build-web.mjs) from its own scheme, one origin per page kind
// (nbl://app.nbl.localhost, nbl://vault.…, nbl://fetch.…: the strict setup), with each page's headers from its
// build's _headers (CSP among them). Pages get no native API: no commands, no capabilities, no plugins.
// Navigation anywhere else is refused, links to http(s) open in the default browser.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod headers;

use std::{collections::HashMap, fs, path::PathBuf, sync::OnceLock};
use tauri::{
  http::{Request, Response, StatusCode},
  webview::{DownloadEvent, NewWindowResponse},
  Manager, Url, WebviewUrl, WebviewWindowBuilder,
};

const SCHEME: &str = "nbl";
const HOSTS: [&str; 3] = ["app", "vault", "fetch"];
/// The pages' hosts are <page>.nbl.localhost: one site with three origins, as the strict setup's subdomains of one
/// domain. With hosts of different sites WebKit treats the vault frame as a third party and keeps its storage in
/// memory only (the keys were gone after a restart)
const DOMAIN: &str = "nbl.localhost";

/// Which page a host serves: app, vault or fetch
fn page_of(host: &str) -> Option<&'static str> {
  let name = host.strip_suffix(DOMAIN)?.strip_suffix('.')?;
  HOSTS.into_iter().find(|h| *h == name)
}

/// One host's files and the header rules of its _headers
struct Site {
  root: PathBuf,
  rules: Vec<headers::Rule>,
}

fn content_type(path: &str) -> &'static str {
  match path.rsplit('.').next().unwrap_or("") {
    "html" => "text/html; charset=utf-8",
    "js" | "mjs" => "text/javascript",
    "css" => "text/css",
    "json" => "application/json",
    "svg" => "image/svg+xml",
    "png" => "image/png",
    "woff2" => "font/woff2",
    "webmanifest" => "application/manifest+json",
    "txt" | "md" => "text/plain; charset=utf-8",
    _ => "application/octet-stream",
  }
}

/// The file for a request path: index.html for a folder; none for anything leaving the root or not there (no fallback
/// page: the app routes by #, so no other path is a page)
fn file_for(root: &PathBuf, path: &str) -> Option<(PathBuf, String)> {
  let mut parts = vec![];
  for seg in path.split('/').filter(|s| !s.is_empty()) {
    let seg = percent_decode(seg)?;
    if seg == "." || seg == ".." || seg.contains('/') || seg.contains('\\') || seg.starts_with('_') {
      return None;
    }
    parts.push(seg);
  }
  let mut file = root.clone();
  parts.iter().for_each(|p| file.push(p));
  let mut served = format!("/{}", parts.join("/"));
  if file.is_dir() {
    file.push("index.html");
    served = format!("{}/index.html", served.trim_end_matches('/'));
  }
  file.is_file().then_some((file, served))
}

fn percent_decode(s: &str) -> Option<String> {
  let b = s.as_bytes();
  let mut out = Vec::with_capacity(b.len());
  let mut i = 0;
  while i < b.len() {
    if b[i] == b'%' {
      let h = std::str::from_utf8(b.get(i + 1..i + 3)?).ok()?;
      out.push(u8::from_str_radix(h, 16).ok()?);
      i += 3;
    } else {
      out.push(b[i]);
      i += 1;
    }
  }
  String::from_utf8(out).ok()
}

static SITES: OnceLock<HashMap<&'static str, Site>> = OnceLock::new();

fn serve(req: &Request<Vec<u8>>) -> Response<Vec<u8>> {
  let uri = req.uri();
  let not_found = || Response::builder().status(StatusCode::NOT_FOUND).body(vec![]).unwrap();
  let Some(site) = uri.host().and_then(page_of).and_then(|p| SITES.get()?.get(p)) else { return not_found() };
  #[cfg(debug_assertions)]
  if let Some(r) = probe::route(uri.path(), req) {
    return r;
  }
  #[cfg(debug_assertions)]
  println!("[serve] {uri}");
  let Some((file, served)) = file_for(&site.root, uri.path()) else { return not_found() };
  let Ok(body) = fs::read(&file) else { return not_found() };
  let mut res = Response::builder().header("Content-Type", content_type(&served));
  // Rules match the path asked for (/, /sandbox/), as on the web hosts
  for (name, value) in headers::for_path(&site.rules, uri.path()) {
    res = res.header(name, value);
  }
  res.body(body).unwrap()
}

/// Pages stay on our scheme's hosts; frames may also be about:blank / about:srcdoc (the sandbox writes its page itself)
fn may_navigate(url: &Url) -> bool {
  let ok = match url.scheme() {
    SCHEME => url.host_str().and_then(page_of).is_some(),
    "about" => matches!(url.path(), "blank" | "srcdoc"),
    _ => false,
  };
  #[cfg(debug_assertions)]
  println!("[nav] {} {url}", if ok { "allow" } else { "deny" });
  ok
}

fn open_outside(url: &Url) {
  #[cfg(debug_assertions)]
  if std::env::var_os("NBL_PROBE").is_some() {
    return println!("[open-outside] {url}");
  }
  if matches!(url.scheme(), "http" | "https") {
    #[cfg(target_os = "macos")]
    let _ = std::process::Command::new("open").arg(url.as_str()).spawn();
  }
}

fn main() {
  tauri::Builder::default()
    .register_uri_scheme_protocol(SCHEME, |_ctx, req| serve(&req))
    .setup(|app| {
      let web = app.path().resource_dir()?.join("web");
      let sites = HOSTS.map(|h| {
        let root = web.join(h);
        let rules = headers::parse(&fs::read_to_string(root.join("_headers")).unwrap_or_default());
        (h, Site { root, rules })
      });
      let _ = SITES.set(sites.into_iter().collect());

      let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::CustomProtocol(format!("{SCHEME}://app.{DOMAIN}/").parse()?))
        .title("nobackend-llm-client")
        .with_webview_configuration(macos::webview_configuration())
        .inner_size(1280.0, 860.0)
        .on_navigation(|url| may_navigate(url) || {
          // A link to the web (answers open them in a new tab): to the default browser. Frames never get here with
          // one: the pages' CSPs (frame-src, form-action) refuse those first
          open_outside(url);
          false
        })
        .on_new_window(|url, _| {
          #[cfg(debug_assertions)]
          println!("[new-window] {url}");
          open_outside(&url);
          NewWindowResponse::Deny
        })
        // Without a handler WebKit drops every download (backups, files saved from the app)
        .on_download(|_, event| {
          match event {
            DownloadEvent::Requested { destination, .. } => {
              if let Some(name) = destination.file_name().map(|n| n.to_owned()) {
                *destination = dirs_download().join(name);
              }
            }
            #[cfg(debug_assertions)]
            DownloadEvent::Finished { path, success, .. } => println!("[download] success={success} {path:?}"),
            _ => {}
          }
          true
        });
      #[cfg(debug_assertions)]
      let builder = probe::attach(app, builder);
      builder.build()?;
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while running the app");
}

#[cfg(target_os = "macos")]
mod macos {
  use objc2::{msg_send, rc::Retained, runtime::NSObjectProtocol, sel, MainThreadMarker};
  use objc2_web_kit::WKWebViewConfiguration;

  /// WebKit preferences with no public switch, set through WKPreferences' private setters (checked to exist first)
  pub fn webview_configuration() -> Retained<WKWebViewConfiguration> {
    let mtm = MainThreadMarker::new().expect("main thread");
    let config = unsafe { WKWebViewConfiguration::new(mtm) };
    let prefs = unsafe { config.preferences() };
    // WebRTC off: peer connections reach any address and no CSP stops them in WebKit (docs/security.md §4); this
    // removes RTCPeerConnection from every frame
    if prefs.respondsToSelector(sel!(_setPeerConnectionEnabled:)) {
      let _: () = unsafe { msg_send![&prefs, _setPeerConnectionEnabled: false] };
    }
    // The vault and the fetch page are frames of another origin: under WebKit's default (block third-party storage)
    // their IndexedDB and localStorage live in memory only, so saved keys were gone after a restart. All our frames are
    // our own pages, so allow it (private _setStorageBlockingPolicy:, 0 = allow all)
    if prefs.respondsToSelector(sel!(_setStorageBlockingPolicy:)) {
      let _: () = unsafe { msg_send![&prefs, _setStorageBlockingPolicy: 0isize] };
    }
    config
  }
}

fn dirs_download() -> PathBuf {
  #[cfg(debug_assertions)]
  if let Some(dir) = std::env::var_os("NBL_DOWNLOADS") {
    return dir.into();
  }
  std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default().join("Downloads")
}

/// Development only: NBL_PROBE=<script> runs a script in every frame (desktop/probe/), which reports to
/// nbl://app/__report (printed here) and may end the app with nbl://app/__exit
#[cfg(debug_assertions)]
mod probe {
  use super::*;

  pub fn attach<'a, R: tauri::Runtime, M: Manager<R> + tauri::Listener<R>>(app: &M, b: WebviewWindowBuilder<'a, R, M>) -> WebviewWindowBuilder<'a, R, M> {
    let Ok(path) = std::env::var("NBL_PROBE") else { return b };
    // Whether a page got an IPC call through (desktop/probe/probe.js tries from every frame)
    app.listen_any("probe-ipc", |e| println!("[ipc-event] {}", e.payload()));
    let scenario = std::env::var("NBL_SCENARIO").unwrap_or_default();
    let js = fs::read_to_string(&path).expect("NBL_PROBE script");
    let collector = std::env::var("NBL_COLLECTOR").unwrap_or_default();
    // The window may sit behind others while the probe drives it: keep its timers running
    b.background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
      .initialization_script_for_all_frames(format!(
      "window.__NBL_SCENARIO = {scenario:?}; window.__NBL_COLLECTOR = {collector:?};\n{js}"
    ))
  }

  pub fn route(path: &str, req: &Request<Vec<u8>>) -> Option<Response<Vec<u8>>> {
    match path {
      "/__report" => {
        println!("[report] {}", String::from_utf8_lossy(req.body()));
        Some(Response::builder().header("Content-Type", "text/plain").body(b"ok".to_vec()).unwrap())
      }
      "/__exit" => std::process::exit(0),
      // Pages whose only policy is a header, to tell header from <meta> enforcement apart
      "/__header-only" | "/__fa-none" | "/__xfo-deny" => {
        let (name, value) = match path {
          "/__header-only" => ("Content-Security-Policy", "script-src 'none'"),
          "/__fa-none" => ("Content-Security-Policy", "frame-ancestors 'none'"),
          _ => ("X-Frame-Options", "DENY"),
        };
        let page = format!("<!doctype html><p>{path}</p><script>top.postMessage({{__nblProbe: JSON.stringify({{kind: 'header-test', page: '{path}', inlineScript: 'ran'}})}}, '*')</script>");
        Some(Response::builder().header("Content-Type", "text/html").header(name, value).body(page.into_bytes()).unwrap())
      }
      _ => None,
    }
  }
}
