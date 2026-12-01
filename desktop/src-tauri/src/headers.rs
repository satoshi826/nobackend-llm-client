// The _headers file the web build writes (Cloudflare's format, csp.config.ts): each rule is a path pattern (`*` matches
// anything) and the headers it adds. Every matching rule applies in order; a header set twice is joined with ", ", as
// Cloudflare does (scripts/serve-with-headers.mjs is the same reading for local checks).

pub struct Rule {
  pattern: String,
  headers: Vec<(String, String)>,
}

pub fn parse(text: &str) -> Vec<Rule> {
  let mut rules: Vec<Rule> = vec![];
  for line in text.lines() {
    let t = line.trim();
    if t.is_empty() || t.starts_with('#') {
      continue;
    }
    if !line.starts_with(char::is_whitespace) {
      rules.push(Rule { pattern: t.to_string(), headers: vec![] });
    } else if let (Some(rule), Some((name, value))) = (rules.last_mut(), t.split_once(':')) {
      rule.headers.push((name.trim().to_string(), value.trim().to_string()));
    }
  }
  rules
}

fn matches(pattern: &str, path: &str) -> bool {
  match pattern.split_once('*') {
    None => pattern == path,
    Some((head, tail)) => path.starts_with(head) && path.len() >= head.len() + tail.len() && matches_rest(tail, &path[head.len()..]),
  }
}

fn matches_rest(pattern: &str, rest: &str) -> bool {
  if pattern.is_empty() {
    return true;
  }
  (0..=rest.len()).filter(|&i| rest.is_char_boundary(i)).any(|i| matches(pattern, &rest[i..]))
}

pub fn for_path(rules: &[Rule], path: &str) -> Vec<(String, String)> {
  let mut out: Vec<(String, String)> = vec![];
  for rule in rules.iter().filter(|r| matches(&r.pattern, path)) {
    for (name, value) in &rule.headers {
      match out.iter_mut().find(|(n, _)| n.eq_ignore_ascii_case(name)) {
        Some((_, v)) => *v = format!("{v}, {value}"),
        None => out.push((name.clone(), value.clone())),
      }
    }
  }
  out
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn applies_every_matching_rule() {
    let rules = parse("/*\n  X-A: 1\n/\n  CSP: app\n/sandbox/*\n  CSP: box\n");
    assert_eq!(for_path(&rules, "/"), vec![("X-A".into(), "1".into()), ("CSP".into(), "app".into())]);
    assert_eq!(for_path(&rules, "/sandbox/"), vec![("X-A".into(), "1".into()), ("CSP".into(), "box".into())]);
    assert_eq!(for_path(&rules, "/assets/a.js"), vec![("X-A".into(), "1".into())]);
  }
}
