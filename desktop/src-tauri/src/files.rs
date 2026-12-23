// The Files folder: the app's Files tab as one real folder on disk (~/Documents/nobackend-llm-client/), reached by the
// app page only, through its endpoints here (src/lib/db/file-store.desktop.ts calls them). The page names a file by
// its path in the app ('trip/notes.md'): relative, '/' between names, compared in NFC with case folded
// (src/lib/paths.ts pathKey). Here:
//   - Nothing outside the folder is reached: a path is names (none empty, '.', '..' or with NUL), joined to the folder
//     one at a time, and a symbolic link is neither followed nor listed
//   - A name finds the entry of its folder that is the same name under the app's folding, however it is spelled on
//     disk (a Mac may give NFD; 'Notes.md' is 'notes.md'). Where several are (a case-sensitive disk), the first in byte
//     order is the one, and the others are not listed. A new name is written in NFC, never beside one it folds to: one
//     path, one file, on any disk
//   - The system's own files (.DS_Store and the like) and folders whose name starts with '.' (.git) are neither listed
//     nor written
//   - A write says what it replaces: If-Match with the version it read, or If-None-Match: * for a new file; it is
//     refused (412) otherwise, so a change made outside the app is never written over
//   - Removing moves to the Trash
//   - Changes made outside the app are told by a long poll (changes?after=), and read again with list
//
//   GET  /__files/list                  {root, at, files: [{path, size, mtime, version}]}
//   GET  /__files/changes?after=<at>    {at}: once a change after `at` has settled, or after POLL with none
//   GET  /__files/read?path=[&limit=]   the bytes (at most MAX_READ, or the first `limit`); ETag: its version
//   PUT  /__files/write?path=           the body as its content; If-Match / If-None-Match: *; ETag: the new version
//   POST /__files/move?from=&to=        a file, or a folder ('a/' to 'b/c/'), to a path that is free
//   POST /__files/trash                 a JSON array of paths, to the Trash (one that is not there is skipped)
//   POST /__files/reveal?path=          shows it in the Finder (no path: the folder itself)

use crate::{endpoints::Endpoint, Page};
use notify::{EventKind, RecursiveMode, Watcher};
use std::{
  collections::HashSet,
  fs,
  io::{self, Read},
  os::unix::fs::MetadataExt,
  path::{Path, PathBuf},
  sync::{
    atomic::{AtomicU64, Ordering},
    Condvar, Mutex, OnceLock,
  },
  time::{Duration, Instant},
};
use tauri::{
  http::{Request, Response, StatusCode},
  Url,
};

/// What one read gives at most (src/lib/db/files.ts MAX_FILE_BYTES)
const MAX_READ: u64 = 30 * 1024 * 1024;
/// How many folders deep the app's paths go (src/lib/paths.ts MAX_FOLDERS): nothing deeper is listed
const MAX_FOLDERS: usize = 7;
/// How long a poll for changes waits when there is none
const POLL: Duration = Duration::from_secs(25);
/// A change is told once no other came for this long (a save is several events), or after SETTLE_MAX
const SETTLE: Duration = Duration::from_millis(150);
const SETTLE_MAX: Duration = Duration::from_secs(1);
/// The start of the names of the shell's temporary files (a write lands under one, then takes the file's name)
const TEMP: &str = ".nbl-";

type Answer<T> = Result<T, StatusCode>;

pub fn endpoints() -> Vec<Endpoint> {
  vec![
    Endpoint { page: Page::App, method: "GET", path: "/__files/list", handle: |_, _| reply(handle_list()) },
    Endpoint { page: Page::App, method: "GET", path: "/__files/changes", handle: |req, _| reply(handle_changes(req)) },
    Endpoint { page: Page::App, method: "GET", path: "/__files/read", handle: |req, _| reply(handle_read(req)) },
    Endpoint { page: Page::App, method: "PUT", path: "/__files/write", handle: |req, _| reply(handle_write(req)) },
    Endpoint { page: Page::App, method: "POST", path: "/__files/move", handle: |req, _| reply(handle_move(req)) },
    Endpoint { page: Page::App, method: "POST", path: "/__files/trash", handle: |req, _| reply(handle_trash(req)) },
    Endpoint { page: Page::App, method: "POST", path: "/__files/reveal", handle: |req, _| reply(handle_reveal(req)) },
  ]
}

// ---- The folder ----

static ROOT: OnceLock<PathBuf> = OnceLock::new();

/// The Files folder, made when missing, as its real path (where the system tells its changes)
fn root() -> Answer<&'static Path> {
  if let Some(r) = ROOT.get() {
    return Ok(r);
  }
  let dir = folder_setting();
  fs::create_dir_all(&dir).map_err(io_status)?;
  let real = fs::canonicalize(&dir).map_err(io_status)?;
  Ok(ROOT.get_or_init(|| real))
}

fn folder_setting() -> PathBuf {
  // Development: another folder (desktop/probe/run.mjs uses a temporary one)
  #[cfg(debug_assertions)]
  if let Some(dir) = std::env::var_os("NBL_FILES") {
    return dir.into();
  }
  home().join("Documents/nobackend-llm-client")
}

fn home() -> PathBuf {
  std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default()
}

// ---- Names and paths ----

/// The system's own files and the shell's temporary ones: never listed, never written
fn is_system_name(name: &str) -> bool {
  matches!(name, ".DS_Store" | ".localized" | "Icon\r" | ".Trashes" | ".fseventsd" | ".Spotlight-V100" | ".TemporaryItems" | ".DocumentRevisions-V100")
    || name.starts_with("._")
    || name.starts_with(TEMP)
}

/// A folder of tools (.git, .vscode): neither listed nor written
fn is_dot_folder(name: &str) -> bool {
  name.starts_with('.')
}

fn nfc(s: &str) -> String {
  if s.is_ascii() {
    s.to_string()
  } else {
    crate::macos::nfc(s)
  }
}

/// A name as the app compares it (pathKey)
fn fold(s: &str) -> String {
  nfc(s).to_lowercase()
}

/// A path's names, or why it is refused. A folder's path ends with '/'
fn names(path: &str) -> Answer<Vec<&str>> {
  let folder = path.ends_with('/');
  let all: Vec<&str> = path.strip_suffix('/').unwrap_or(path).split('/').collect();
  let bad = |(i, &n): (usize, &&str)| {
    matches!(n, "" | "." | "..") || n.contains('\0') || is_system_name(n) || ((i + 1 < all.len() || folder) && is_dot_folder(n))
  };
  if all.iter().enumerate().any(bad) {
    return Err(StatusCode::BAD_REQUEST);
  }
  Ok(all)
}

/// The entry of `dir` that is `name` in the app: the first in byte order of those that fold to it
fn find(dir: &Path, name: &str) -> Answer<Option<String>> {
  let want = fold(name);
  let mut best: Option<String> = None;
  for e in fs::read_dir(dir).map_err(io_status)? {
    let Ok(n) = e.map_err(io_status)?.file_name().into_string() else { continue };
    if !is_system_name(&n) && best.as_ref().is_none_or(|b| n < *b) && fold(&n) == want {
      best = Some(n);
    }
  }
  Ok(best)
}

/// Where a path is: its folder on disk, and its last name as the disk has it (with what it is), or in NFC when there
/// is none. Its folders are made (in NFC) when `make`; else a missing one is NOT_FOUND
struct Place {
  dir: PathBuf,
  name: String,
  found: Option<fs::Metadata>,
}

impl Place {
  fn path(&self) -> PathBuf {
    self.dir.join(&self.name)
  }
}

fn place(root: &Path, names: &[&str], make: bool) -> Answer<Place> {
  let (last, folders) = names.split_last().ok_or(StatusCode::BAD_REQUEST)?;
  let mut dir = root.to_path_buf();
  for name in folders {
    match find(&dir, name)? {
      Some(n) => {
        dir.push(n);
        let m = fs::symlink_metadata(&dir).map_err(io_status)?;
        if m.is_symlink() {
          return Err(StatusCode::FORBIDDEN);
        }
        if !m.is_dir() {
          return Err(StatusCode::CONFLICT);
        }
      }
      None if make => {
        dir.push(nfc(name));
        fs::create_dir(&dir).map_err(io_status)?;
      }
      None => return Err(StatusCode::NOT_FOUND),
    }
  }
  Ok(match find(&dir, last)? {
    Some(name) => {
      let m = fs::symlink_metadata(dir.join(&name)).map_err(io_status)?;
      if m.is_symlink() {
        return Err(StatusCode::FORBIDDEN);
      }
      Place { dir, name, found: Some(m) }
    }
    None => Place { dir, name: nfc(last), found: None },
  })
}

/// A file's version: it changes with any write to it (a new inode, time or size)
fn version(m: &fs::Metadata) -> String {
  format!("{}-{}.{:09}-{}", m.ino(), m.mtime(), m.mtime_nsec(), m.size())
}

/// Folders a removal or a move left empty go too (the app has no empty folders), up to the Files folder
fn drop_empty_folders(root: &Path, mut dir: &Path) {
  while dir != root && dir.starts_with(root) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    let names: Vec<_> = entries.filter_map(|e| e.ok()).map(|e| e.file_name()).collect();
    if names.iter().any(|n| !n.to_str().is_some_and(is_system_name)) {
      return;
    }
    for n in &names {
      let _ = fs::remove_file(dir.join(n));
    }
    if fs::remove_dir(dir).is_err() {
      return;
    }
    let Some(up) = dir.parent() else { return };
    dir = up;
  }
}

// ---- Operations (on any folder: the tests give their own) ----

struct Listed {
  path: String,
  size: u64,
  mtime: i64,
  version: String,
}

fn list(root: &Path) -> Vec<Listed> {
  let mut out = vec![];
  walk(root, "", 0, &mut out);
  out
}

fn walk(dir: &Path, prefix: &str, depth: usize, out: &mut Vec<Listed>) {
  let Ok(entries) = fs::read_dir(dir) else { return };
  let mut names: Vec<String> = entries.filter_map(|e| e.ok()?.file_name().into_string().ok()).filter(|n| !is_system_name(n)).collect();
  names.sort();
  let mut seen = HashSet::new();
  for n in names {
    // One name in the app: the first in byte order
    if !seen.insert(fold(&n)) {
      continue;
    }
    let p = dir.join(&n);
    let Ok(m) = fs::symlink_metadata(&p) else { continue };
    let path = format!("{prefix}{}", nfc(&n));
    if m.is_dir() && !is_dot_folder(&n) && depth < MAX_FOLDERS {
      walk(&p, &format!("{path}/"), depth + 1, out);
    } else if m.is_file() {
      out.push(Listed { path, size: m.size(), mtime: m.mtime() * 1000 + m.mtime_nsec() / 1_000_000, version: version(&m) });
    }
  }
}

fn read(root: &Path, path: &str, limit: Option<u64>) -> Answer<(Vec<u8>, String)> {
  let p = place(root, &names(path)?, false)?;
  if !p.found.as_ref().is_some_and(|m| m.is_file()) {
    return Err(StatusCode::NOT_FOUND);
  }
  let file = fs::File::open(p.path()).map_err(io_status)?;
  let m = file.metadata().map_err(io_status)?;
  if limit.is_none() && m.size() > MAX_READ {
    return Err(StatusCode::PAYLOAD_TOO_LARGE);
  }
  let max = limit.unwrap_or(MAX_READ).min(m.size());
  let mut bytes = Vec::with_capacity(max as usize);
  file.take(max).read_to_end(&mut bytes).map_err(io_status)?;
  Ok((bytes, version(&m)))
}

/// What a write replaces: the content of this version, or nothing (a new file)
#[derive(Debug, PartialEq)]
enum Replaces {
  Version(String),
  Nothing,
}

/// Moves it to a path nothing is at
fn name_new(from: &Path, to: &Path) -> Answer<()> {
  crate::macos::rename_to_free(from, to).map_err(|e| if e.kind() == io::ErrorKind::AlreadyExists { StatusCode::PRECONDITION_FAILED } else { io_status(e) })
}

static TEMPS: AtomicU64 = AtomicU64::new(0);

fn write(root: &Path, path: &str, body: &[u8], replaces: Replaces) -> Answer<String> {
  let names = names(path)?;
  let found = match place(root, &names, false) {
    Ok(p) => p.found,
    Err(StatusCode::NOT_FOUND) => None,
    Err(e) => return Err(e),
  };
  let holds = match (&replaces, &found) {
    (Replaces::Nothing, None) => true,
    (Replaces::Version(v), Some(m)) => m.is_file() && version(m) == *v,
    _ => false,
  };
  if !holds {
    return Err(StatusCode::PRECONDITION_FAILED);
  }
  let target = place(root, &names, true)?;
  let to = target.path();
  // Written beside it, then given its name: the file is never half written
  let temp = target.dir.join(format!("{TEMP}{}-{}.tmp", std::process::id(), TEMPS.fetch_add(1, Ordering::Relaxed)));
  fs::write(&temp, body).map_err(io_status)?;
  let done = match replaces {
    Replaces::Nothing => name_new(&temp, &to),
    Replaces::Version(v) => fs::symlink_metadata(&to).map_err(io_status).and_then(|m| {
      if version(&m) != v {
        return Err(StatusCode::PRECONDITION_FAILED);
      }
      fs::set_permissions(&temp, m.permissions()).map_err(io_status)?;
      fs::rename(&temp, &to).map_err(io_status)
    }),
  };
  let _ = fs::remove_file(&temp);
  done?;
  Ok(version(&fs::symlink_metadata(&to).map_err(io_status)?))
}

fn move_to(root: &Path, from: &str, to: &str) -> Answer<()> {
  let folder = from.ends_with('/');
  if folder != to.ends_with('/') {
    return Err(StatusCode::BAD_REQUEST);
  }
  let (from_names, to_names) = (names(from)?, names(to)?);
  let src = place(root, &from_names, false)?;
  let Some(m) = src.found.as_ref().filter(|m| m.is_dir() == folder) else { return Err(StatusCode::NOT_FOUND) };
  // Free, or the same entry under another spelling (a change of case only)
  let same = |d: &fs::Metadata| d.ino() == m.ino() && d.dev() == m.dev();
  match place(root, &to_names, false) {
    Ok(Place { found: Some(d), .. }) if !same(&d) => return Err(StatusCode::PRECONDITION_FAILED),
    Ok(_) | Err(StatusCode::NOT_FOUND) => {}
    Err(e) => return Err(e),
  }
  if folder && fold(to).starts_with(&fold(from)) {
    return Err(StatusCode::CONFLICT);
  }
  let dst = place(root, &to_names, true)?;
  let to = dst.dir.join(nfc(to_names.last().unwrap()));
  // The disk may take for one name what the app takes for two (ſ and s), and another program may have made one since
  if fs::symlink_metadata(&to).is_ok_and(|d| same(&d)) {
    fs::rename(src.path(), to).map_err(io_status)?;
  } else {
    name_new(&src.path(), &to)?;
  }
  drop_empty_folders(root, &src.dir);
  Ok(())
}

/// Each file to the Trash; returns where each went (a file that is not there: nowhere, '')
fn trash(root: &Path, paths: &[String]) -> Answer<Vec<String>> {
  let mut went = vec![];
  for path in paths {
    let p = match place(root, &names(path)?, false) {
      Ok(p) if p.found.as_ref().is_some_and(|m| m.is_file()) => p,
      Ok(_) | Err(StatusCode::NOT_FOUND) => {
        went.push(String::new());
        continue;
      }
      Err(e) => return Err(e),
    };
    let to = crate::macos::trash(&p.path()).map_err(|_e| {
      #[cfg(debug_assertions)]
      println!("[files] trash {path}: {_e}");
      StatusCode::INTERNAL_SERVER_ERROR
    })?;
    #[cfg(debug_assertions)]
    println!("[files] trashed {path} -> {}", to.display());
    went.push(to.to_string_lossy().into_owned());
    drop_empty_folders(root, &p.dir);
  }
  Ok(went)
}

// ---- Changes made outside the app ----

/// A count of the changes seen since the start, and the watcher that counts them
struct Changes {
  at: Mutex<u64>,
  moved: Condvar,
  watcher: Mutex<Option<notify::RecommendedWatcher>>,
}

static CHANGES: OnceLock<Changes> = OnceLock::new();

/// The count of changes, the folder watched from the first call on
fn changes(root: &'static Path) -> &'static Changes {
  let c = CHANGES.get_or_init(|| Changes { at: Mutex::new(0), moved: Condvar::new(), watcher: Mutex::new(None) });
  let mut w = c.watcher.lock().unwrap();
  if w.is_none() {
    let mut watcher = notify::recommended_watcher(move |e: notify::Result<notify::Event>| {
      if e.is_ok_and(|e| tells(root, &e)) {
        let c = CHANGES.get().unwrap();
        *c.at.lock().unwrap() += 1;
        c.moved.notify_all();
      }
    })
    .expect("a file watcher");
    match watcher.watch(root, RecursiveMode::Recursive) {
      Ok(()) => *w = Some(watcher),
      Err(_e) => {
        #[cfg(debug_assertions)]
        println!("[files] cannot watch {root:?}: {_e}");
      }
    }
  }
  drop(w);
  c
}

/// Whether an event may change what list gives: not a read, and on a path the app lists
fn tells(root: &Path, e: &notify::Event) -> bool {
  !matches!(e.kind, EventKind::Access(_))
    && e.paths.iter().any(|p| {
      let Ok(rel) = p.strip_prefix(root) else { return false };
      let parts: Vec<_> = rel.iter().filter_map(|n| n.to_str()).collect();
      !parts.iter().enumerate().any(|(i, n)| is_system_name(n) || (i + 1 < parts.len() && is_dot_folder(n)))
    })
}

/// The count once it is past `after` and has settled, or as it is after POLL
fn changes_after(c: &Changes, after: u64) -> u64 {
  let end = Instant::now() + POLL;
  let mut at = c.at.lock().unwrap();
  while *at <= after {
    let left = end.saturating_duration_since(Instant::now());
    if left.is_zero() {
      return *at;
    }
    at = c.moved.wait_timeout(at, left).unwrap().0;
  }
  let settle_end = Instant::now() + SETTLE_MAX;
  loop {
    let seen = *at;
    at = c.moved.wait_timeout(at, SETTLE).unwrap().0;
    if *at == seen || Instant::now() > settle_end {
      return *at;
    }
  }
}

// ---- The endpoints ----

fn handle_list() -> Answer<Response<Vec<u8>>> {
  let root = root()?;
  // Counted before the listing: a change made while it is read is told after it
  let at = *changes(root).at.lock().unwrap();
  let files: Vec<_> = objc2::rc::autoreleasepool(|_| list(root))
    .into_iter()
    .map(|f| serde_json::json!({ "path": f.path, "size": f.size, "mtime": f.mtime, "version": f.version }))
    .collect();
  json(serde_json::json!({ "root": shown(root), "at": at, "files": files }))
}

fn handle_changes(req: &Request<Vec<u8>>) -> Answer<Response<Vec<u8>>> {
  let after = query(req, "after").and_then(|a| a.parse().ok()).ok_or(StatusCode::BAD_REQUEST)?;
  json(serde_json::json!({ "at": changes_after(changes(root()?), after) }))
}

fn handle_read(req: &Request<Vec<u8>>) -> Answer<Response<Vec<u8>>> {
  let path = query(req, "path").ok_or(StatusCode::BAD_REQUEST)?;
  let limit = query(req, "limit").and_then(|l| l.parse().ok());
  let (bytes, v) = objc2::rc::autoreleasepool(|_| read(root()?, &path, limit))?;
  Ok(Response::builder().header("Content-Type", "application/octet-stream").header("ETag", v).body(bytes).unwrap())
}

fn handle_write(req: &Request<Vec<u8>>) -> Answer<Response<Vec<u8>>> {
  let path = query(req, "path").ok_or(StatusCode::BAD_REQUEST)?;
  let header = |n: &str| req.headers().get(n).and_then(|v| v.to_str().ok());
  let replaces = match (header("If-Match"), header("If-None-Match")) {
    (Some(v), None) => Replaces::Version(v.to_string()),
    (None, Some("*")) => Replaces::Nothing,
    _ => return Err(StatusCode::PRECONDITION_REQUIRED),
  };
  let v = objc2::rc::autoreleasepool(|_| write(root()?, &path, req.body(), replaces))?;
  Ok(Response::builder().header("ETag", v).body(vec![]).unwrap())
}

fn handle_move(req: &Request<Vec<u8>>) -> Answer<Response<Vec<u8>>> {
  let (from, to) = (query(req, "from").ok_or(StatusCode::BAD_REQUEST)?, query(req, "to").ok_or(StatusCode::BAD_REQUEST)?);
  objc2::rc::autoreleasepool(|_| move_to(root()?, &from, &to))?;
  Ok(Response::new(vec![]))
}

fn handle_trash(req: &Request<Vec<u8>>) -> Answer<Response<Vec<u8>>> {
  let paths: Vec<String> = serde_json::from_slice(req.body()).map_err(|_| StatusCode::BAD_REQUEST)?;
  json(serde_json::json!(objc2::rc::autoreleasepool(|_| trash(root()?, &paths))?))
}

fn handle_reveal(req: &Request<Vec<u8>>) -> Answer<Response<Vec<u8>>> {
  let root = root()?;
  let path = query(req, "path").filter(|p| !p.is_empty());
  let target = match &path {
    Some(p) => objc2::rc::autoreleasepool(|_| place(root, &names(p)?, false))?.path(),
    None => root.to_path_buf(),
  };
  if !target.exists() {
    return Err(StatusCode::NOT_FOUND);
  }
  #[cfg(debug_assertions)]
  if std::env::var_os("NBL_PROBE").is_some() {
    println!("[reveal] {target:?}");
    return Ok(Response::new(vec![]));
  }
  // The folder opens; a file shows selected in its folder
  let mut open = std::process::Command::new("open");
  if path.is_some() {
    open.arg("-R");
  }
  open.arg(&target).spawn().map_err(io_status)?;
  Ok(Response::new(vec![]))
}

/// The folder as the user knows it: ~/Documents/… under the home folder
fn shown(root: &Path) -> String {
  let home = fs::canonicalize(home()).unwrap_or_else(|_| home());
  match root.strip_prefix(&home) {
    Ok(rel) => format!("~/{}", rel.display()),
    Err(_) => root.display().to_string(),
  }
}

pub(crate) fn query(req: &Request<Vec<u8>>, name: &str) -> Option<String> {
  let url = Url::parse(&format!("x:/?{}", req.uri().query()?)).ok()?;
  url.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned())
}

fn json(v: serde_json::Value) -> Answer<Response<Vec<u8>>> {
  Ok(Response::builder().header("Content-Type", "application/json").body(v.to_string().into_bytes()).unwrap())
}

fn reply(r: Answer<Response<Vec<u8>>>) -> Response<Vec<u8>> {
  r.unwrap_or_else(|status| Response::builder().status(status).body(vec![]).unwrap())
}

fn io_status(e: io::Error) -> StatusCode {
  match e.kind() {
    io::ErrorKind::NotFound => StatusCode::NOT_FOUND,
    io::ErrorKind::AlreadyExists => StatusCode::PRECONDITION_FAILED,
    _ => {
      #[cfg(debug_assertions)]
      println!("[files] {e}");
      StatusCode::INTERNAL_SERVER_ERROR
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  /// A Files folder of its own for a test, removed after
  struct Folder(PathBuf);
  impl Folder {
    fn new(name: &str) -> Folder {
      let dir = std::env::temp_dir().join(format!("nbl-files-{name}-{}", std::process::id()));
      let _ = fs::remove_dir_all(&dir);
      fs::create_dir_all(&dir).unwrap();
      Folder(fs::canonicalize(dir).unwrap())
    }
    fn put(&self, path: &str, text: &str) {
      let p = self.0.join(path);
      fs::create_dir_all(p.parent().unwrap()).unwrap();
      fs::write(p, text).unwrap();
    }
    fn text(&self, path: &str) -> String {
      fs::read_to_string(self.0.join(path)).unwrap()
    }
    fn paths(&self) -> Vec<String> {
      list(&self.0).into_iter().map(|f| f.path).collect()
    }
  }
  impl Drop for Folder {
    fn drop(&mut self) {
      let _ = fs::remove_dir_all(&self.0);
    }
  }

  #[test]
  fn refuses_paths_that_leave_the_folder_or_name_what_it_does_not_list() {
    for bad in ["", "/etc/passwd", "../x", "a/../../x", "a//b", "./a", "a/./b", "a\0b", ".DS_Store", "a/.nbl-1.tmp", ".git/config", "a/.hidden/b.md", ".git/"] {
      assert_eq!(names(bad).err(), Some(StatusCode::BAD_REQUEST), "{bad:?}");
    }
    assert_eq!(names("trip/notes.md").unwrap(), vec!["trip", "notes.md"]);
    assert_eq!(names("trip/").unwrap(), vec!["trip"]);
    assert_eq!(names(".gitignore").unwrap(), vec![".gitignore"]);
  }

  #[test]
  fn does_not_follow_a_link_out_of_the_folder() {
    let f = Folder::new("link");
    let outside = Folder::new("link-outside");
    outside.put("secret.txt", "secret");
    std::os::unix::fs::symlink(&outside.0, f.0.join("out")).unwrap();
    std::os::unix::fs::symlink(outside.0.join("secret.txt"), f.0.join("s.txt")).unwrap();
    assert_eq!(read(&f.0, "out/secret.txt", None).err(), Some(StatusCode::FORBIDDEN));
    assert_eq!(read(&f.0, "s.txt", None).err(), Some(StatusCode::FORBIDDEN));
    assert_eq!(write(&f.0, "out/new.txt", b"x", Replaces::Nothing).err(), Some(StatusCode::FORBIDDEN));
    assert!(f.paths().is_empty(), "links are not listed");
    assert!(!outside.0.join("new.txt").exists());
  }

  #[test]
  fn finds_a_name_however_the_disk_spells_it() {
    let f = Folder::new("fold");
    // NFD, as Finder names it, and another case
    f.put("\u{30AB}\u{3099}/Notes.md", "one");
    assert_eq!(f.paths(), vec!["\u{30AC}/Notes.md"], "listed in NFC");
    let (text, v) = read(&f.0, "\u{30AC}/notes.MD", None).unwrap();
    assert_eq!(text, b"one");
    write(&f.0, "\u{30AC}/notes.md", b"two", Replaces::Version(v)).unwrap();
    assert_eq!(f.text("\u{30AB}\u{3099}/Notes.md"), "two", "written in place, keeping its name on disk");
    assert_eq!(write(&f.0, "\u{30AC}/NOTES.md", b"x", Replaces::Nothing).err(), Some(StatusCode::PRECONDITION_FAILED), "a new file never beside one it folds to");
  }

  #[test]
  fn lists_one_of_the_names_the_app_sees_as_one() {
    // A case-sensitive disk can hold both; the first in byte order is the one
    let mut seen = HashSet::new();
    let kept: Vec<_> = ["A.md", "B", "a.md", "b"].into_iter().filter(|n| seen.insert(fold(n))).collect();
    assert_eq!(kept, vec!["A.md", "B"]);
  }

  #[test]
  fn lists_files_with_versions_without_the_systems_files_or_dot_folders() {
    let f = Folder::new("list");
    f.put("a.md", "a");
    f.put("t/b.txt", "bb");
    f.put(".gitignore", "x");
    f.put(".DS_Store", "x");
    f.put(".git/config", "x");
    f.put("1/2/3/4/5/6/7/deep.md", "x");
    f.put("1/2/3/4/5/6/7/8/deeper.md", "x");
    let mut paths = f.paths();
    paths.sort();
    assert_eq!(paths, vec![".gitignore", "1/2/3/4/5/6/7/deep.md", "a.md", "t/b.txt"]);
    let b = list(&f.0).into_iter().find(|x| x.path == "t/b.txt").unwrap();
    assert_eq!(b.size, 2);
    assert_eq!(b.version, read(&f.0, "t/b.txt", None).unwrap().1);
  }

  #[test]
  fn writes_only_over_the_version_it_read() {
    let f = Folder::new("write");
    let v1 = write(&f.0, "n/notes.md", b"one", Replaces::Nothing).unwrap();
    assert_eq!(f.text("n/notes.md"), "one");
    assert_eq!(write(&f.0, "n/notes.md", b"again", Replaces::Nothing).err(), Some(StatusCode::PRECONDITION_FAILED));
    let v2 = write(&f.0, "n/notes.md", b"two", Replaces::Version(v1.clone())).unwrap();
    // Changed outside the app: the version the app read is no longer there
    std::thread::sleep(Duration::from_millis(5));
    f.put("n/notes.md", "outside");
    assert_eq!(write(&f.0, "n/notes.md", b"three", Replaces::Version(v2)).err(), Some(StatusCode::PRECONDITION_FAILED));
    assert_eq!(write(&f.0, "n/notes.md", b"three", Replaces::Version(v1)).err(), Some(StatusCode::PRECONDITION_FAILED));
    assert_eq!(f.text("n/notes.md"), "outside");
    assert_eq!(write(&f.0, "gone.md", b"x", Replaces::Version("1-2-3".into())).err(), Some(StatusCode::PRECONDITION_FAILED));
    assert_eq!(write(&f.0, "n/notes.md/x.md", b"x", Replaces::Nothing).err(), Some(StatusCode::CONFLICT), "a file is no folder");
    assert!(fs::read_dir(f.0.join("n")).unwrap().all(|e| !e.unwrap().file_name().to_string_lossy().starts_with(TEMP)), "no temporary file left");
  }

  #[test]
  fn keeps_a_files_permissions_when_it_is_written() {
    use std::os::unix::fs::PermissionsExt;
    let f = Folder::new("mode");
    let v = write(&f.0, "run.sh", b"#!/bin/sh", Replaces::Nothing).unwrap();
    // A change of mode is no change of version
    fs::set_permissions(f.0.join("run.sh"), fs::Permissions::from_mode(0o755)).unwrap();
    write(&f.0, "run.sh", b"#!/bin/sh\necho", Replaces::Version(v)).unwrap();
    assert_eq!(fs::metadata(f.0.join("run.sh")).unwrap().permissions().mode() & 0o777, 0o755);
  }

  #[test]
  fn moves_files_and_folders_to_free_paths_and_drops_folders_left_empty() {
    let f = Folder::new("move");
    f.put("a/x.md", "x");
    f.put("a/.DS_Store", "");
    f.put("b.md", "b");
    move_to(&f.0, "a/x.md", "c/d/x.md").unwrap();
    assert_eq!(f.text("c/d/x.md"), "x");
    assert!(!f.0.join("a").exists(), "a folder left with only the system's files goes");
    assert_eq!(move_to(&f.0, "b.md", "c/d/X.md").err(), Some(StatusCode::PRECONDITION_FAILED), "taken");
    move_to(&f.0, "b.md", "B.md").unwrap();
    assert_eq!(f.paths().into_iter().filter(|p| p.ends_with(".md") && !p.contains('/')).collect::<Vec<_>>(), vec!["B.md"], "a change of case");
    move_to(&f.0, "c/", "e/f/").unwrap();
    assert_eq!(f.text("e/f/d/x.md"), "x");
    assert_eq!(move_to(&f.0, "e/", "e/g/").err(), Some(StatusCode::CONFLICT), "not into itself");
    assert_eq!(move_to(&f.0, "e/", "B.md").err(), Some(StatusCode::BAD_REQUEST), "a folder stays a folder");
    assert_eq!(move_to(&f.0, "nothing.md", "z.md").err(), Some(StatusCode::NOT_FOUND));
  }

  #[test]
  fn a_move_replaces_nothing_the_disk_has_under_another_spelling() {
    let f = Folder::new("spelling");
    f.put("secret.txt", "theirs");
    f.put("m.txt", "m");
    // APFS takes the long s for an s; the app does not
    assert_eq!(move_to(&f.0, "m.txt", "\u{17f}ecret.txt").err(), Some(StatusCode::PRECONDITION_FAILED));
    assert_eq!((f.text("secret.txt"), f.text("m.txt")), ("theirs".into(), "m".into()));
    fs::create_dir(f.0.join("strasse")).unwrap();
    f.put("d/x.md", "x");
    assert_eq!(move_to(&f.0, "d/", "stra\u{df}e/").err(), Some(StatusCode::PRECONDITION_FAILED), "an empty folder too");
  }

  #[test]
  fn tells_changes_to_listed_paths_only() {
    let root = Path::new("/r");
    let event = |p: &str| notify::Event::new(EventKind::Any).add_path(PathBuf::from(p));
    assert!(tells(root, &event("/r/a/b.md")));
    assert!(tells(root, &event("/r/a")));
    for quiet in ["/r/.DS_Store", "/r/a/.nbl-1-2.tmp", "/r/.git/index", "/elsewhere/x.md"] {
      assert!(!tells(root, &event(quiet)), "{quiet}");
    }
    assert!(!tells(root, &notify::Event::new(EventKind::Access(notify::event::AccessKind::Any)).add_path("/r/a.md".into())));
  }

  #[test]
  fn a_poll_answers_once_a_change_has_settled() {
    let c: &'static Changes = Box::leak(Box::new(Changes { at: Mutex::new(3), moved: Condvar::new(), watcher: Mutex::new(None) }));
    assert_eq!(changes_after(c, 2), 3, "a change it has not seen: at once");
    std::thread::spawn(move || {
      std::thread::sleep(Duration::from_millis(50));
      *c.at.lock().unwrap() += 1;
      c.moved.notify_all();
    });
    let t = Instant::now();
    assert_eq!(changes_after(c, 3), 4);
    assert!(t.elapsed() >= SETTLE);
  }
}
