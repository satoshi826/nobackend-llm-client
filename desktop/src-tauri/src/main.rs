// The desktop shell: serves the web build (desktop/build-web.mjs) from its own scheme, one origin per page
// (<scheme>://app.nbl.localhost, vault.…, fetch.…: the strict setup), with each page's headers from its build's
// _headers (site.rs). Pages get no Tauri API: no commands, no capabilities, no plugins of theirs. What the shell does
// for a page is in one table (endpoints.rs). Navigation anywhere else is refused; links to http(s) open in the
// default browser.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(not(target_os = "macos"))]
compile_error!("the desktop shell is built for macOS only for now");

mod endpoints;
mod files;
mod headers;
mod macos;
#[cfg(debug_assertions)]
mod probe;
mod relay;
mod site;
mod text;

use std::{
  path::{Path, PathBuf},
  sync::OnceLock,
};
use tauri::{
  http::{Request, Response},
  webview::{DownloadEvent, NewWindowResponse},
  Manager, Url, WebviewUrl, WebviewWindowBuilder,
};

/// The scheme and domain of the pages' addresses (scripts/variants.ts builds the web app for the same). Fixed for good:
/// a page's origin names its data, so changing either would leave the user's data behind
pub const SCHEME: &str = "app";
/// The pages' hosts are <page>.nbl.localhost: one site with three origins, as the strict setup's subdomains of one
/// domain
pub const DOMAIN: &str = "nbl.localhost";

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Page {
  App,
  Vault,
  Fetch,
}

impl Page {
  pub const ALL: [Page; 3] = [Page::App, Page::Vault, Page::Fetch];

  pub fn name(self) -> &'static str {
    match self {
      Page::App => "app",
      Page::Vault => "vault",
      Page::Fetch => "fetch",
    }
  }

  pub fn of_host(host: &str) -> Option<Page> {
    let name = host.strip_suffix(DOMAIN)?.strip_suffix('.')?;
    Page::ALL.into_iter().find(|p| p.name() == name)
  }

  pub fn origin(self) -> String {
    format!("{SCHEME}://{}.{DOMAIN}", self.name())
  }
}

static SITES: OnceLock<site::Sites> = OnceLock::new();

fn respond(req: &Request<Vec<u8>>) -> Response<Vec<u8>> {
  let path = req.uri().path();
  let (Some(page), Some(sites)) = (req.uri().host().and_then(Page::of_host), SITES.get()) else {
    return Response::builder().status(404).body(vec![]).unwrap();
  };
  #[cfg(debug_assertions)]
  if let Some(r) = probe::page(path) {
    return r;
  }
  if endpoints::is_endpoint(path) {
    return endpoints::handle(page, req);
  }
  sites.serve(page, req)
}

/// Pages stay on our scheme's hosts; frames may also be about:blank / about:srcdoc (the sandbox writes its page itself)
fn may_navigate(url: &Url) -> bool {
  let ok = match url.scheme() {
    SCHEME => url.host_str().and_then(Page::of_host).is_some(),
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
    let _ = std::process::Command::new("open").arg(url.as_str()).spawn();
  }
}

/// Where a download goes: ~/Downloads, under its own name, numbered when that name is taken ("a (1).txt")
fn download_path(name: &std::ffi::OsStr) -> PathBuf {
  let dir = downloads_dir();
  let name = Path::new(name);
  let (stem, ext) = (name.file_stem().unwrap_or_default().to_string_lossy(), name.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default());
  (0..)
    .map(|n| dir.join(if n == 0 { format!("{stem}{ext}") } else { format!("{stem} ({n}){ext}") }))
    .find(|p| !p.exists())
    .unwrap()
}

fn downloads_dir() -> PathBuf {
  #[cfg(debug_assertions)]
  if let Some(dir) = std::env::var_os("NBL_DOWNLOADS") {
    return dir.into();
  }
  std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default().join("Downloads")
}

fn main() {
  tauri::Builder::default()
    // One app at a time: a second would share the pages' data with the first, as two tabs do. Opening it again brings
    // the running one forward (registered first, so the second stops before anything else starts)
    .plugin(tauri_plugin_single_instance::init(|app, _, _| {
      if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.set_focus();
      }
    }))
    // The window's size and place are kept between runs
    .plugin(
      tauri_plugin_window_state::Builder::default()
        .with_state_flags(tauri_plugin_window_state::StateFlags::SIZE | tauri_plugin_window_state::StateFlags::POSITION | tauri_plugin_window_state::StateFlags::MAXIMIZED)
        .build(),
    )
    // Files are read off the main thread (and the endpoints of later versions wait on the keychain and the network)
    .register_asynchronous_uri_scheme_protocol(SCHEME, |_ctx, req, responder| {
      tauri::async_runtime::spawn_blocking(move || responder.respond(respond(&req)));
    })
    // The menu is Tauri's standard one on macOS (app, File, Edit with copy and paste, View, Window, Help)
    .setup(|app| {
      let t = text::get();
      // Below Safari 26's WebKit the pages lose Trusted Types: refuse to run rather than run with less protection
      let webkit = macos::webkit_version();
      #[cfg(debug_assertions)]
      println!("[webkit] {webkit:?} (minimum {})", macos::MIN_WEBKIT);
      if webkit.is_none_or(|v| v < macos::MIN_WEBKIT) {
        let found = webkit.map_or("?".into(), |v| v.to_string());
        macos::alert(t.webkit_title, &t.webkit.replace("{found}", &found), true);
        std::process::exit(1);
      }
      let (config, webrtc_off) = macos::webview_configuration();
      let web = app.path().resource_dir()?.join("web");
      let _ = SITES.set(site::Sites::load(&web, webrtc_off));

      let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::CustomProtocol(Page::App.origin().parse()?))
        .title("nobackend-llm-client")
        .with_webview_configuration(config)
        .inner_size(1280.0, 860.0)
        .min_inner_size(360.0, 480.0)
        .on_navigation(|url| {
          may_navigate(url) || {
            // A link to the web (answers open them in a new tab): to the default browser. Frames never get here with
            // one: the pages' CSPs (frame-src, form-action) refuse those first
            open_outside(url);
            false
          }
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
                *destination = download_path(&name);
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
      // Without the WebRTC switch the sandbox page is not served (site.rs): say why its features fail, once a run
      if !webrtc_off {
        macos::alert(t.sandbox_title, t.sandbox, false);
      }
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while running the app");
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn knows_the_pages_by_host_only() {
    assert_eq!(Page::of_host("vault.nbl.localhost"), Some(Page::Vault));
    assert_eq!(Page::of_host("app.nbl.localhost"), Some(Page::App));
    for host in ["nbl.localhost", "x.nbl.localhost", "vault.nbl.localhost.evil", "vaultnbl.localhost", "vault"] {
      assert_eq!(Page::of_host(host), None, "{host}");
    }
  }

  #[test]
  fn numbers_a_download_whose_name_is_taken() {
    let dir = std::env::temp_dir().join(format!("nbl-dl-test-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::env::set_var("NBL_DOWNLOADS", &dir);
    assert_eq!(download_path("a.txt".as_ref()), dir.join("a.txt"));
    std::fs::write(dir.join("a.txt"), "").unwrap();
    std::fs::write(dir.join("a (1).txt"), "").unwrap();
    assert_eq!(download_path("a.txt".as_ref()), dir.join("a (2).txt"));
    std::fs::write(dir.join("backup"), "").unwrap();
    assert_eq!(download_path("backup".as_ref()), dir.join("backup (1)"));
    std::fs::remove_dir_all(dir).unwrap();
  }
}
