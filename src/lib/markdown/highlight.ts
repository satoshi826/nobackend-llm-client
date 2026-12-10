// Lazy-loaded highlight.js chunk (registers only commonly used languages)
import hljs from 'highlight.js/lib/core';
import type { LanguageFn } from 'highlight.js';
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import csharp from 'highlight.js/lib/languages/csharp';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import go from 'highlight.js/lib/languages/go';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import kotlin from 'highlight.js/lib/languages/kotlin';
import markdown from 'highlight.js/lib/languages/markdown';
import php from 'highlight.js/lib/languages/php';
import python from 'highlight.js/lib/languages/python';
import ruby from 'highlight.js/lib/languages/ruby';
import rust from 'highlight.js/lib/languages/rust';
import sql from 'highlight.js/lib/languages/sql';
import swift from 'highlight.js/lib/languages/swift';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';
import powershell from 'highlight.js/lib/languages/powershell';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import ini from 'highlight.js/lib/languages/ini';

const langs: Record<string, LanguageFn> = {
  bash, c, cpp, csharp, css, diff, go, java, javascript, json, kotlin, markdown, php, python, ruby, rust, sql, swift, typescript, xml, yaml, powershell, dockerfile, ini
};
for (const [name, def] of Object.entries(langs)) hljs.registerLanguage(name, def);
// Names a code block or a file's extension may give a language by
const aliases: Record<string, string> = {
  sh: 'bash', shell: 'bash', zsh: 'bash', js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript',
  mts: 'typescript', cts: 'typescript', tsx: 'typescript', py: 'python', html: 'xml', htm: 'xml', svg: 'xml', yml: 'yaml', md: 'markdown',
  rs: 'rust', h: 'c', 'c++': 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', cs: 'csharp', kt: 'kotlin', kts: 'kotlin', rb: 'ruby',
  ps1: 'powershell', toml: 'ini', patch: 'diff'
};

/** The code highlighted as the language a name or file extension stands for; null when it stands for none */
export function highlightAs(code: string, lang: string): string | null {
  const l = aliases[lang] ?? lang;
  if (!l || !hljs.getLanguage(l)) return null;
  try {
    return hljs.highlight(code, { language: l, ignoreIllegals: true }).value;
  } catch {
    return null;
  }
}

/** A code block highlighted as its language, or as the one it looks like when it names none it knows */
export function highlight(code: string, lang: string): string | null {
  const known = highlightAs(code, lang);
  if (known !== null || code.length >= 20000) return known;
  try {
    return hljs.highlightAuto(code).value;
  } catch {
    return null;
  }
}
