// Development only (debug builds): NBL_PROBE=<script> runs a script in every frame (desktop/probe/), which reports to
// the app's /__probe/report endpoint (printed here) and may end the app with /__probe/exit

use crate::{endpoints::Endpoint, Page};
use std::{fs, sync::OnceLock};
use tauri::{http::Response, AppHandle, Listener, LogicalSize, Manager, WebviewWindowBuilder};

static APP: OnceLock<AppHandle> = OnceLock::new();

pub fn attach<'a>(app: &tauri::App, b: WebviewWindowBuilder<'a, tauri::Wry, tauri::App>) -> WebviewWindowBuilder<'a, tauri::Wry, tauri::App> {
  let Ok(path) = std::env::var("NBL_PROBE") else { return b };
  let _ = APP.set(app.handle().clone());
  // Whether a page got an IPC call through (desktop/probe/probe.js tries from every frame)
  app.listen_any("probe-ipc", |e| println!("[ipc-event] {}", e.payload()));
  let scenario = std::env::var("NBL_SCENARIO").unwrap_or_default();
  let js = fs::read_to_string(&path).expect("NBL_PROBE script");
  let collector = std::env::var("NBL_COLLECTOR").unwrap_or_default();
  // The window may sit behind others while the probe drives it: keep its timers running
  b.background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
    .initialization_script_for_all_frames(format!("window.__NBL_SCENARIO = {scenario:?}; window.__NBL_COLLECTOR = {collector:?};\n{js}"))
}

fn text(body: impl Into<Vec<u8>>) -> Response<Vec<u8>> {
  Response::builder().header("Content-Type", "text/plain").body(body.into()).unwrap()
}

/// The probe's own endpoints, through the same table and check as the real ones: the report and exit of the app, and on
/// every page one that only answers (to see the check refuse the other pages)
pub fn endpoints() -> Vec<Endpoint> {
  let mut all = vec![
    Endpoint {
      page: Page::App,
      method: "POST",
      path: "/__probe/report",
      handle: |req, _| {
        println!("[report] {}", String::from_utf8_lossy(req.body()));
        text("ok")
      },
    },
    Endpoint { page: Page::App, method: "GET", path: "/__probe/exit", handle: |_, _| std::process::exit(0) },
    // The window's size, and setting one before quitting the way the user does (so the shell keeps it)
    Endpoint {
      page: Page::App,
      method: "GET",
      path: "/__probe/window",
      handle: |_, _| {
        let w = APP.get().and_then(|a| a.get_webview_window("main")).unwrap();
        let size = w.inner_size().unwrap().to_logical::<f64>(w.scale_factor().unwrap());
        text(format!("{}x{}", size.width, size.height))
      },
    },
    Endpoint {
      page: Page::App,
      method: "POST",
      path: "/__probe/window",
      handle: |req, _| {
        let body = String::from_utf8_lossy(req.body()).to_string();
        let (w, h) = body.split_once('x').unwrap();
        let app = APP.get().unwrap();
        app.get_webview_window("main").unwrap().set_size(LogicalSize::new(w.parse::<f64>().unwrap(), h.parse::<f64>().unwrap())).unwrap();
        let app = app.clone();
        std::thread::spawn(move || {
          std::thread::sleep(std::time::Duration::from_millis(500));
          app.exit(0);
        });
        text("ok")
      },
    },
  ];
  // Another program in the Files folder (NBL_FILES): a file written, read, a link made, as the app does not
  all.extend([
    Endpoint {
      page: Page::App,
      method: "GET",
      path: "/__probe/disk",
      handle: |req, _| text(fs::read_to_string(outside_path(req)).unwrap_or_else(|_| "(none)".into())),
    },
    Endpoint {
      page: Page::App,
      method: "POST",
      path: "/__probe/disk",
      handle: |req, _| {
        let p = outside_path(req);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, req.body()).unwrap();
        text("ok")
      },
    },
    Endpoint {
      page: Page::App,
      method: "POST",
      path: "/__probe/symlink",
      handle: |req, _| {
        let _ = std::os::unix::fs::symlink(crate::files::query(req, "to").unwrap(), outside_path(req));
        text("ok")
      },
    },
  ]);
  for page in Page::ALL {
    all.push(Endpoint { page, method: "GET", path: "/__probe/ping", handle: |req, _| text(format!("pong {}", req.uri().host().unwrap_or(""))) });
    all.push(Endpoint { page, method: "POST", path: "/__probe/ping", handle: |req, _| text(format!("pong {}", req.uri().host().unwrap_or(""))) });
  }
  all
}

/// A path in the Files folder, as another program names it
fn outside_path(req: &tauri::http::Request<Vec<u8>>) -> std::path::PathBuf {
  std::path::Path::new(&std::env::var_os("NBL_FILES").unwrap()).join(crate::files::query(req, "path").unwrap())
}

/// Pages for the probe: some whose only policy is a header (to tell header from <meta> enforcement apart), and a blank
/// one with no policy on every host (requests from a page of each origin, unhindered by the pages' CSPs)
pub fn page(path: &str) -> Option<Response<Vec<u8>>> {
  let header = match path {
    "/__probe/header-only" => ("Content-Security-Policy", "script-src 'none'"),
    "/__probe/fa-none" => ("Content-Security-Policy", "frame-ancestors 'none'"),
    "/__probe/xfo-deny" => ("X-Frame-Options", "DENY"),
    "/__probe/blank" => return Some(Response::builder().header("Content-Type", "text/html").body(b"<!doctype html><title>probe</title>".to_vec()).unwrap()),
    _ => return None,
  };
  let page = format!("<!doctype html><p>{path}</p><script>top.postMessage({{__nblProbe: JSON.stringify({{kind: 'header-test', page: '{path}', inlineScript: 'ran'}})}}, '*')</script>");
  Some(Response::builder().header("Content-Type", "text/html").header(header.0, header.1).body(page.into_bytes()).unwrap())
}
