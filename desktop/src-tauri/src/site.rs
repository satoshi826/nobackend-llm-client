// The pages' files: the web build (desktop/build-web.mjs) in web/<page>/ of the app's resources, each served with the
// headers of its build's _headers (CSP among them), as a web host would.

use crate::{headers, text, Page};
use std::{
  fs,
  path::{Path, PathBuf},
};
use tauri::http::{Request, Response, StatusCode};

struct Site {
  page: Page,
  root: PathBuf,
  rules: Vec<headers::Rule>,
}

pub struct Sites {
  sites: Vec<Site>,
  /// The sandbox page is served only while WebRTC is off in every frame (macos::webview_configuration): without that
  /// switch it could reach any address, so its features fail instead
  sandbox: bool,
}

impl Sites {
  pub fn load(web: &Path, sandbox: bool) -> Sites {
    let sites = Page::ALL
      .into_iter()
      .map(|page| {
        let root = web.join(page.name());
        let rules = headers::parse(&fs::read_to_string(root.join("_headers")).unwrap_or_default());
        Site { page, root, rules }
      })
      .collect();
    Sites { sites, sandbox }
  }

  pub fn serve(&self, page: Page, req: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let path = req.uri().path();
    let head = req.method() == "HEAD";
    if req.method() != "GET" && !head {
      return Response::builder().status(StatusCode::METHOD_NOT_ALLOWED).header("Allow", "GET, HEAD").body(vec![]).unwrap();
    }
    let site = self.sites.iter().find(|s| s.page == page).expect("every page is loaded");
    if page == Page::App && !self.sandbox && path.starts_with("/sandbox/") {
      return error_page(StatusCode::NOT_FOUND, path);
    }
    let Some((file, served)) = file_for(&site.root, path) else { return error_page(StatusCode::NOT_FOUND, path) };
    let Ok(body) = fs::read(&file) else { return error_page(StatusCode::INTERNAL_SERVER_ERROR, path) };
    let mut res = Response::builder().header("Content-Type", content_type(&served));
    // Rules match the path asked for (/, /sandbox/), as on the web hosts
    for (name, value) in headers::for_path(&site.rules, path) {
      res = res.header(name, value);
    }
    res.body(if head { vec![] } else { body }).unwrap()
  }
}

/// Every kind of file the web build writes, and the usual web types beside them (each page is sent with nosniff)
fn content_type(path: &str) -> &'static str {
  let ext = path.rsplit_once('.').map_or("", |(_, e)| e).to_ascii_lowercase();
  match ext.as_str() {
    "html" => "text/html; charset=utf-8",
    "js" | "mjs" => "text/javascript; charset=utf-8",
    "css" => "text/css; charset=utf-8",
    "json" | "map" => "application/json",
    "webmanifest" => "application/manifest+json",
    "txt" => "text/plain; charset=utf-8",
    "md" => "text/markdown; charset=utf-8",
    "xml" => "application/xml",
    "svg" => "image/svg+xml",
    "png" => "image/png",
    "jpg" | "jpeg" => "image/jpeg",
    "gif" => "image/gif",
    "webp" => "image/webp",
    "avif" => "image/avif",
    "ico" => "image/x-icon",
    "woff2" => "font/woff2",
    "woff" => "font/woff",
    "ttf" => "font/ttf",
    "otf" => "font/otf",
    "wasm" => "application/wasm",
    "pdf" => "application/pdf",
    // pdf.js character maps (bcmap) and anything else: bytes, never run or shown as a page
    _ => "application/octet-stream",
  }
}

/// The file for a request path: index.html for a folder; none for anything leaving the root, hidden (_headers), or not
/// there. No fallback page: the app routes by #, so no other path is a page
fn file_for(root: &Path, path: &str) -> Option<(PathBuf, String)> {
  let mut parts = vec![];
  for seg in path.split('/').filter(|s| !s.is_empty()) {
    let seg = percent_decode(seg)?;
    if seg == "." || seg == ".." || seg.contains(['/', '\\', '\0']) || seg.starts_with('_') {
      return None;
    }
    parts.push(seg);
  }
  let mut file = root.to_path_buf();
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

/// A page saying what went wrong, in the system's language: only a missing or broken install shows one, since the
/// app never links to a path that is not in its build
fn error_page(status: StatusCode, path: &str) -> Response<Vec<u8>> {
  let t = text::get();
  let (title, body) = if status == StatusCode::NOT_FOUND { (t.not_found_title, t.not_found) } else { (t.unreadable_title, t.unreadable) };
  let path = path.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;");
  let html = format!(
    "<!doctype html><html lang=\"{lang}\"><meta charset=\"utf-8\"><meta name=\"color-scheme\" content=\"light dark\"><title>{title}</title>\
     <body style=\"font:15px/1.6 -apple-system,system-ui,sans-serif;max-width:36em;margin:15vh auto;padding:0 24px;color:CanvasText;background:Canvas\">\
     <h1 style=\"font-size:20px\">{title}</h1><p>{body}</p></body></html>",
    lang = t.lang,
    body = body.replace("{path}", &format!("<code>{path}</code>")),
  );
  Response::builder()
    .status(status)
    .header("Content-Type", "text/html; charset=utf-8")
    .header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'")
    .header("X-Content-Type-Options", "nosniff")
    .body(html.into_bytes())
    .unwrap()
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn serves_files_inside_the_root_only() {
    let root = std::env::temp_dir().join(format!("nbl-site-test-{}", std::process::id()));
    fs::create_dir_all(root.join("sandbox")).unwrap();
    fs::write(root.join("index.html"), "app").unwrap();
    fs::write(root.join("sandbox/index.html"), "box").unwrap();
    fs::write(root.join("_headers"), "").unwrap();
    assert_eq!(file_for(&root, "/").map(|f| f.1), Some("/index.html".into()));
    assert_eq!(file_for(&root, "/sandbox/").map(|f| f.1), Some("/sandbox/index.html".into()));
    assert_eq!(file_for(&root, "/sandbox").map(|f| f.1), Some("/sandbox/index.html".into()));
    for path in ["/_headers", "/../index.html", "/%2e%2e/index.html", "/a%2f..%2findex.html", "/missing.js", "/%zz"] {
      assert_eq!(file_for(&root, path), None, "{path}");
    }
    fs::remove_dir_all(root).unwrap();
  }

  #[test]
  fn names_every_type_the_build_writes() {
    assert_eq!(content_type("/assets/a.js"), "text/javascript; charset=utf-8");
    assert_eq!(content_type("/manifest.webmanifest"), "application/manifest+json");
    assert_eq!(content_type("/pdfjs/cmaps/UniJIS-UTF16-H.bcmap"), "application/octet-stream");
    assert_eq!(content_type("/licenses.md"), "text/markdown; charset=utf-8");
    assert_eq!(content_type("/pdfjs/cmaps/LICENSE"), "application/octet-stream");
  }
}
