// What the shell asks of macOS and WebKit directly: the WebView's settings, the WebKit version, the language, alerts,
// the Trash, and Unicode's composed form

use objc2::{msg_send, rc::Retained, runtime::NSObjectProtocol, sel, ClassType, MainThreadMarker};
use objc2_app_kit::{NSAlert, NSAlertStyle};
use objc2_foundation::{NSBundle, NSFileManager, NSLocale, NSString, NSURL};
use std::ffi::{c_char, c_int, c_uint, CString};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::{fs, io};
use objc2_web_kit::{WKWebView, WKWebViewConfiguration};

/// Safari 26.0's WebKit (build 20622.1.22), the first with Trusted Types: below it the pages' CSP loses that layer
pub const MIN_WEBKIT: u32 = 622;

/// The WebKit the app runs on, as its major version (622 for Safari 26.0). Its bundle version carries the macOS release
/// in front (20622.1.22 on macOS 15), and a Safari update on an older macOS brings a newer WebKit with it
pub fn webkit_version() -> Option<u32> {
  // Development: pose as another version (desktop/probe/run.mjs)
  #[cfg(debug_assertions)]
  if let Some(v) = std::env::var_os("NBL_PROBE_WEBKIT") {
    return parse_webkit_version(&v.to_string_lossy());
  }
  let bundle = unsafe { NSBundle::bundleForClass(WKWebView::class()) };
  let version = bundle.objectForInfoDictionaryKey(&NSString::from_str("CFBundleVersion"))?.downcast::<NSString>().ok()?;
  parse_webkit_version(&version.to_string())
}

fn parse_webkit_version(version: &str) -> Option<u32> {
  version.split('.').next()?.parse::<u32>().ok().map(|n| n % 1000)
}

/// The WebView's settings that have no public switch, set through WKPreferences' private setters (each checked to
/// exist first). Returns whether WebRTC is off
pub fn webview_configuration() -> (Retained<WKWebViewConfiguration>, bool) {
  let mtm = MainThreadMarker::new().expect("main thread");
  let config = unsafe { WKWebViewConfiguration::new(mtm) };
  let prefs = unsafe { config.preferences() };
  // WebRTC off: peer connections reach any address and no CSP stops them in WebKit (docs/security.md §4); this
  // removes RTCPeerConnection from every frame
  let webrtc_switch = prefs.respondsToSelector(sel!(_setPeerConnectionEnabled:));
  #[cfg(debug_assertions)]
  let webrtc_switch = webrtc_switch && std::env::var_os("NBL_PROBE_NO_WEBRTC_SWITCH").is_none();
  if webrtc_switch {
    let _: () = unsafe { msg_send![&prefs, _setPeerConnectionEnabled: false] };
  }
  // The vault and the fetch page are frames of another origin: under WebKit's default (block third-party storage)
  // their IndexedDB and localStorage live in memory only, so saved keys were gone after a restart. All our frames are
  // our own pages, so allow it (private _setStorageBlockingPolicy:, 0 = allow all)
  if prefs.respondsToSelector(sel!(_setStorageBlockingPolicy:)) {
    let _: () = unsafe { msg_send![&prefs, _setStorageBlockingPolicy: 0isize] };
  }
  (config, webrtc_switch)
}

/// The user's first preferred language (ja-JP, en-US, zh-Hans-CN…)
pub fn preferred_language() -> Option<String> {
  NSLocale::preferredLanguages().firstObject().map(|l| l.to_string())
}

/// A modal alert on the main thread, before or beside the window
pub fn alert(title: &str, text: &str, critical: bool) {
  #[cfg(debug_assertions)]
  if std::env::var_os("NBL_PROBE").is_some() {
    return println!("[alert] {title}: {text}");
  }
  let mtm = MainThreadMarker::new().expect("main thread");
  let alert = NSAlert::new(mtm);
  alert.setMessageText(&NSString::from_str(title));
  alert.setInformativeText(&NSString::from_str(text));
  alert.setAlertStyle(if critical { NSAlertStyle::Critical } else { NSAlertStyle::Warning });
  alert.runModal();
}

/// Move a file to the Trash (the Finder can put it back); returns where it went
pub fn trash(path: &Path) -> Result<PathBuf, String> {
  let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
  let mut went: Option<Retained<NSURL>> = None;
  NSFileManager::defaultManager().trashItemAtURL_resultingItemURL_error(&url, Some(&mut went)).map_err(|e| e.localizedDescription().to_string())?;
  Ok(went.and_then(|u| u.path()).map(|p| PathBuf::from(p.to_string())).unwrap_or_default())
}

/// Renames to a path nothing is at, as the disk compares names: AlreadyExists else, with nothing replaced. A disk that
/// cannot check and rename in one step (exFAT) checks just before
pub fn rename_to_free(from: &Path, to: &Path) -> io::Result<()> {
  extern "C" {
    fn renamex_np(from: *const c_char, to: *const c_char, flags: c_uint) -> c_int;
  }
  const RENAME_EXCL: c_uint = 4;
  const ENOTSUP: i32 = 45;
  let c = |p: &Path| CString::new(p.as_os_str().as_bytes());
  let (from_c, to_c) = (c(from)?, c(to)?);
  if unsafe { renamex_np(from_c.as_ptr(), to_c.as_ptr(), RENAME_EXCL) } == 0 {
    return Ok(());
  }
  let e = io::Error::last_os_error();
  if e.raw_os_error() != Some(ENOTSUP) {
    return Err(e);
  }
  if fs::symlink_metadata(to).is_ok() {
    return Err(io::ErrorKind::AlreadyExists.into());
  }
  fs::rename(from, to)
}

/// A text in Unicode's composed form (NFC), as the app compares names
pub fn nfc(s: &str) -> String {
  NSString::from_str(s).precomposedStringWithCanonicalMapping().to_string()
}

#[cfg(test)]
mod tests {
  #[test]
  fn reads_the_webkit_major_version_past_the_macos_prefix() {
    assert_eq!(super::parse_webkit_version("20622.1.22"), Some(622));
    assert_eq!(super::parse_webkit_version("22625.1.29.11.28"), Some(625));
    assert_eq!(super::parse_webkit_version("19618.3.11.11.5"), Some(618));
    assert_eq!(super::parse_webkit_version(""), None);
  }
}
