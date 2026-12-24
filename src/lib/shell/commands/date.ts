// date, as GNU coreutils prints and reads dates: now, a date given with -d (ISO dates and times, @EPOCH, words such as
// tomorrow, relative items such as "2 weeks ago" or "next monday") or a file's time (-r), in +FORMAT or one of the
// formats -I, -R and --rfc-3339 name, in the zone TZ names (an IANA name, or POSIX's NAME±H) or else the runtime's own
// (in the browser, the user's). It never sets the clock.
import type { Command, CommandContext } from '../types';
import { resolvePath, strerror } from '../args';
import { usageError } from '../io';

// ---- Time zones ----

/** A zone: its offset from UTC (minutes east) at a moment, and its abbreviation then */
interface Zone {
  offset(ms: number): number;
  abbr(ms: number): string;
}

/** Abbreviations tzdata gives zones that Intl names only by their offset ('GMT+9'), by offset in minutes */
const CET = { 60: 'CET', 120: 'CEST' };
const ABBRS: Record<string, Record<number, string>> = {
  'Asia/Tokyo': { 540: 'JST' },
  'Asia/Seoul': { 540: 'KST' },
  'Asia/Shanghai': { 480: 'CST' },
  'Asia/Taipei': { 480: 'CST' },
  'Asia/Hong_Kong': { 480: 'HKT' },
  'Asia/Kolkata': { 330: 'IST' },
  'Asia/Calcutta': { 330: 'IST' },
  'Australia/Sydney': { 600: 'AEST', 660: 'AEDT' },
  'Australia/Melbourne': { 600: 'AEST', 660: 'AEDT' },
  ...Object.fromEntries(['Berlin', 'Paris', 'Madrid', 'Rome', 'Amsterdam', 'Brussels', 'Vienna', 'Stockholm', 'Oslo', 'Copenhagen', 'Warsaw', 'Prague', 'Zurich', 'Budapest'].map((c) => [`Europe/${c}`, CET]))
};

/** An offset as tzdata names a zone that has no abbreviation: +09, +0530, -03 */
const numericAbbr = (min: number) => {
  const a = Math.abs(min);
  return `${min < 0 ? '-' : '+'}${pad2(Math.floor(a / 60))}${a % 60 ? pad2(a % 60) : ''}`;
};
const pad2 = (n: number) => String(n).padStart(2, '0');

function fixedZone(min: number, name: string): Zone {
  return { offset: () => min, abbr: () => name };
}

/** An IANA zone (undefined: the runtime's own), or undefined when Intl does not know it */
function intlZone(name: string | undefined): Zone | undefined {
  let parts: Intl.DateTimeFormat;
  let short: Intl.DateTimeFormat;
  try {
    parts = new Intl.DateTimeFormat('en-US', { timeZone: name, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    short = new Intl.DateTimeFormat('en-US', { timeZone: name, timeZoneName: 'short' });
  } catch {
    return undefined;
  }
  const id = parts.resolvedOptions().timeZone;
  const offset = (ms: number) => {
    const f: Record<string, number> = {};
    for (const p of parts.formatToParts(new Date(ms))) if (p.type !== 'literal') f[p.type] = Number(p.value);
    const wall = Date.UTC(f.year ?? 1970, (f.month ?? 1) - 1, f.day ?? 1, f.hour ?? 0, f.minute ?? 0, f.second ?? 0);
    return Math.round((wall - (ms - (((ms % 1000) + 1000) % 1000))) / 60000);
  };
  return {
    offset,
    abbr(ms) {
      const min = offset(ms);
      const known = ABBRS[id]?.[min];
      if (known) return known;
      const n = short.formatToParts(new Date(ms)).find((p) => p.type === 'timeZoneName')?.value ?? '';
      if (n === 'GMT' && min === 0 && /^(Etc\/)?(UTC|UCT|Universal|Zulu)$/.test(id)) return 'UTC';
      return /^[A-Z]{2,5}$/.test(n) ? n : numericAbbr(min);
    }
  };
}

export const UTC = fixedZone(0, 'UTC');

/** The zone TZ names: UTC, an IANA name, POSIX's NAME[±H[:MM]] (east of UTC is minus there); else the runtime's */
function zoneOf(tz: string | undefined, utc: boolean): Zone {
  if (utc) return UTC;
  if (tz === undefined || tz === '') return intlZone(undefined) ?? UTC;
  const iana = intlZone(tz.replace(/^:/, ''));
  if (iana) return iana;
  const m = /^([A-Za-z]{3,})(?:([+-]?)(\d{1,2})(?::(\d{2}))?)?/.exec(tz);
  if (!m) return UTC;
  const west = (Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0)) * (m[2] === '-' ? -1 : 1);
  return fixedZone(-west, m[1] ?? 'UTC');
}

// ---- Wall-clock fields ----

/** A moment as a zone's clock shows it */
interface Fields {
  y: number;
  /** 1-12 */
  mo: number;
  d: number;
  h: number;
  mi: number;
  s: number;
  /** Milliseconds */
  ms: number;
}

export const fieldsOf = (ms: number, zone: Zone): Fields => {
  const t = new Date(ms + zone.offset(ms) * 60000);
  return { y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate(), h: t.getUTCHours(), mi: t.getUTCMinutes(), s: t.getUTCSeconds(), ms: t.getUTCMilliseconds() };
};

/** The moment a clock in `zone` (or at a fixed offset) shows these fields; months and days past their end carry over */
function momentOf(f: Fields, zone: Zone, offset?: number): number {
  const d = new Date(0);
  d.setUTCFullYear(f.y, f.mo - 1, f.d);
  d.setUTCHours(f.h, f.mi, f.s, f.ms);
  const wall = d.getTime();
  if (offset !== undefined) return wall - offset * 60000;
  const guess = wall - zone.offset(wall) * 60000;
  return wall - zone.offset(guess) * 60000;
}

const daysIn = (y: number, mo: number) => new Date(Date.UTC(y, mo, 0)).getUTCDate();

// ---- Reading a date (-d) ----

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const UNITS: Record<string, keyof Rel | [keyof Rel, number]> = { year: 'y', month: 'mo', fortnight: ['d', 14], week: ['d', 7], day: 'd', hour: 'h', minute: 'mi', min: 'mi', second: 's', sec: 's' };
const UNIT = '(years?|months?|fortnights?|weeks?|days?|hours?|minutes?|mins?|seconds?|secs?)\\b';

interface Rel {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  s: number;
}

/** A date as -d reads it, at `now` in `zone`: the moment (ms), or undefined when it is not one */
function readDate(input: string, now: number, zone: Zone): number | undefined {
  const s = input.trim().toLowerCase();
  const epoch = /^@\s*([+-]?\d+(?:\.\d+)?)$/.exec(s);
  if (epoch) return Math.floor(Number(epoch[1]) * 1000);
  let date: { y: number; mo: number; d: number } | undefined;
  let time: { h: number; mi: number; s: number; ms: number } | undefined;
  let offset: number | undefined;
  let weekday: { day: number; ord: number } | undefined;
  const rel: Rel = { y: 0, mo: 0, d: 0, h: 0, mi: 0, s: 0 };
  const today = fieldsOf(now, zone);
  const year = (t: string | undefined) => (t === undefined ? today.y : t.length <= 2 ? Number(t) + (Number(t) < 69 ? 2000 : 1900) : Number(t));
  const setDate = (y: number, mo: number, d: number) => {
    if (date || mo < 1 || mo > 12 || d < 1 || d > daysIn(y, mo)) return false;
    date = { y, mo, d };
    return true;
  };
  const setTime = (h: number, mi: number, sec: number, frac: string | undefined, ampm: string | undefined) => {
    if (time || mi > 59 || sec > 60) return false;
    if (ampm) {
      if (h < 1 || h > 12) return false;
      h = (h % 12) + (ampm.startsWith('p') ? 12 : 0);
    } else if (h > 23) return false;
    time = { h, mi, s: sec, ms: frac ? Math.floor(Number(`0.${frac}`) * 1000) : 0 };
    return true;
  };
  const AMPM = '(?:\\s*([ap])\\.?m\\.?\\b)?';
  const ZONE = '(?:\\s*(z\\b|utc\\b|gmt\\b|ut\\b|[+-]\\d{2}(?::?\\d{2})?(?!\\d)))?';
  const setZone = (z: string | undefined) => {
    if (z === undefined) return true;
    if (offset !== undefined) return false;
    const m = /^([+-])(\d{2}):?(\d{2})?$/.exec(z);
    offset = m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) : 0;
    return true;
  };
  let rest = s;
  const take = (re: RegExp) => {
    const m = re.exec(rest);
    if (m) rest = rest.slice(m[0].length);
    return m;
  };
  for (;;) {
    rest = rest.replace(/^[\s,]+/, '');
    if (!rest) break;
    let m: RegExpExecArray | null;
    if ((m = take(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?!\d)(?:t(?=\d))?/))) {
      if (!setDate(Number(m[1]), Number(m[2]), Number(m[3]))) return undefined;
    } else if ((m = take(/^(\d{4})(\d{2})(\d{2})(?!\d)/))) {
      if (!setDate(Number(m[1]), Number(m[2]), Number(m[3]))) return undefined;
    } else if ((m = take(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?(?![\d/])/))) {
      if (!setDate(year(m[3]), Number(m[1]), Number(m[2]))) return undefined;
    } else if ((m = take(new RegExp(`^(\\d{1,2}):(\\d{2})(?::(\\d{2})(?:[.,](\\d+))?)?${AMPM}${ZONE}`)))) {
      if (!setTime(Number(m[1]), Number(m[2]), Number(m[3] ?? 0), m[4], m[5]) || !setZone(m[6])) return undefined;
    } else if ((m = take(new RegExp(`^(\\d{1,2})\\s*([ap])\\.?m\\.?\\b${ZONE}`)))) {
      if (!setTime(Number(m[1]), 0, 0, undefined, m[2]) || !setZone(m[3])) return undefined;
    } else if ((m = take(/^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:\s+(\d{1,2})(?!\d|:)(?:(?:\s*,\s*|\s+)(\d{4})(?![\d:]))?)?/))) {
      if (m[2] === undefined || !setDate(year(m[3]), MONTHS.indexOf(m[1] ?? '') + 1, Number(m[2]))) return undefined;
    } else if ((m = take(/^(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:\s+(\d{4})(?![\d:]))?/))) {
      if (!setDate(year(m[3]), MONTHS.indexOf(m[2] ?? '') + 1, Number(m[1]))) return undefined;
    } else if ((m = take(new RegExp(`^([+-]?\\s*\\d+|next|last|this)?\\s*${UNIT}(\\s+ago\\b)?`)))) {
      const n = m[1] === undefined ? 1 : m[1] === 'next' ? 1 : m[1] === 'last' ? -1 : m[1] === 'this' ? 0 : Number(m[1].replace(/\s/g, ''));
      const unit = UNITS[(m[2] ?? '').replace(/s$/, '')];
      if (!unit) return undefined;
      const [k, times] = Array.isArray(unit) ? unit : [unit, 1];
      rel[k] += n * times * (m[3] ? -1 : 1);
    } else if ((m = take(/^(next|last|this)?\s*(sun|mon|tue|wed|thu|fri|sat)[a-z]*\.?(?![a-z])/))) {
      if (weekday) return undefined;
      weekday = { day: DAYS.indexOf(m[2] ?? ''), ord: m[1] === 'next' ? 1 : m[1] === 'last' ? -1 : 0 };
    } else if ((m = take(/^(now|today|yesterday|tomorrow)\b/))) {
      rel.d += m[1] === 'yesterday' ? -1 : m[1] === 'tomorrow' ? 1 : 0;
    } else if ((m = take(/^(z|utc|gmt|ut)\b/))) {
      if (!setZone(m[1])) return undefined;
    } else if (date && !time && (m = take(/^(\d{1,2})(?![\d:])/))) {
      if (!setTime(Number(m[1]), 0, 0, undefined, undefined)) return undefined;
    } else return undefined;
  }
  // An empty date is today's start; a date or a day of the week alone starts at midnight; words alone keep the time
  const f: Fields = { ...today };
  if (date) Object.assign(f, date);
  if (!s || date || weekday) Object.assign(f, { h: 0, mi: 0, s: 0, ms: 0 });
  if (time) Object.assign(f, time);
  if (weekday && !date) {
    const w = new Date(Date.UTC(f.y, f.mo - 1, f.d)).getUTCDay();
    const ahead = (weekday.day - w + 7) % 7;
    f.d += weekday.ord > 0 ? ahead || 7 : weekday.ord < 0 ? -((w - weekday.day + 7) % 7 || 7) : ahead;
  }
  f.y += rel.y;
  f.mo += rel.mo;
  f.d += rel.d;
  return momentOf(f, zone, offset) + ((rel.h * 60 + rel.mi) * 60 + rel.s) * 1000;
}

// ---- Printing a date (+FORMAT) ----

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** The ISO 8601 week-numbering year and week of a day */
function isoWeek(y: number, mo: number, d: number): { year: number; week: number } {
  const t = new Date(Date.UTC(y, mo - 1, d));
  const wd = (t.getUTCDay() + 6) % 7;
  t.setUTCDate(t.getUTCDate() - wd + 3);
  // The week's Thursday: its year is the week's, and its day of that year counts the weeks
  const year = t.getUTCFullYear();
  return { year, week: 1 + Math.floor((t.getTime() - Date.UTC(year, 0, 1)) / 86400000 / 7) };
}

const zoneText = (min: number, colons: number) => {
  const a = Math.abs(min);
  const sign = min < 0 ? '-' : '+';
  const [h, m] = [pad2(Math.floor(a / 60)), pad2(a % 60)];
  if (colons === 0) return `${sign}${h}${m}`;
  if (colons === 1) return `${sign}${h}:${m}`;
  if (colons === 2) return `${sign}${h}:${m}:00`;
  return a % 60 ? `${sign}${h}:${m}` : `${sign}${h}`;
};

/** A moment in strftime's FORMAT, as GNU date prints it (the flags - _ 0 ^ # and a width; E and O are ignored) */
export function formatDate(format: string, ms: number, zone: Zone): string {
  const f = fieldsOf(ms, zone);
  const off = zone.offset(ms);
  const wday = new Date(Date.UTC(f.y, f.mo - 1, f.d)).getUTCDay();
  const yday = Math.round((Date.UTC(f.y, f.mo - 1, f.d) - Date.UTC(f.y, 0, 1)) / 86400000);
  const h12 = f.h % 12 || 12;
  const ns = f.ms * 1_000_000;
  let out = '';
  for (let i = 0; i < format.length; i++) {
    const c = format[i];
    if (c !== '%') {
      out += c;
      continue;
    }
    const m = /^([-_0^#+]*)(\d*)([EO]?)(:{0,3})(.)?/s.exec(format.slice(i + 1));
    const [all = '', flags = '', widthText = '', , colons = '', conv] = m ?? [];
    if (conv === undefined) {
      out += format.slice(i);
      break;
    }
    i += all.length;
    const width = widthText ? Number(widthText) : undefined;
    const num = (v: number, w: number, padChar = '0') => {
      const p = flags.includes('-') ? '' : flags.includes('_') ? ' ' : flags.includes('0') || flags.includes('+') ? '0' : padChar;
      const digits = String(Math.abs(v));
      const sign = v < 0 ? '-' : '';
      return p ? sign + digits.padStart((width ?? w) - sign.length, p) : sign + digits;
    };
    const str = (v: string, swapLower = false) => {
      let t = flags.includes('^') ? v.toUpperCase() : flags.includes('#') ? (swapLower ? v.toLowerCase() : v.toUpperCase()) : v;
      if (width && !flags.includes('-')) t = t.padStart(width, flags.includes('0') ? '0' : ' ');
      return t;
    };
    const sub = (fmt: string) => str(formatDate(fmt, ms, zone));
    switch (colons ? `${colons}${conv}` : conv) {
      case 'a': out += str(DAY_NAMES[wday]?.slice(0, 3) ?? ''); break;
      case 'A': out += str(DAY_NAMES[wday] ?? ''); break;
      case 'b': case 'h': out += str(MONTH_NAMES[f.mo - 1]?.slice(0, 3) ?? ''); break;
      case 'B': out += str(MONTH_NAMES[f.mo - 1] ?? ''); break;
      case 'c': out += sub('%a %b %e %H:%M:%S %Y'); break;
      case 'C': out += num(Math.floor(f.y / 100), 2); break;
      case 'd': out += num(f.d, 2); break;
      case 'D': case 'x': out += sub('%m/%d/%y'); break;
      case 'e': out += num(f.d, 2, ' '); break;
      case 'F': out += sub('%Y-%m-%d'); break;
      case 'g': out += num(isoWeek(f.y, f.mo, f.d).year % 100, 2); break;
      case 'G': out += num(isoWeek(f.y, f.mo, f.d).year, 4); break;
      case 'H': out += num(f.h, 2); break;
      case 'I': out += num(h12, 2); break;
      case 'j': out += num(yday + 1, 3); break;
      case 'k': out += num(f.h, 2, ' '); break;
      case 'l': out += num(h12, 2, ' '); break;
      case 'm': out += num(f.mo, 2); break;
      case 'M': out += num(f.mi, 2); break;
      case 'n': out += '\n'; break;
      case 'N':
        // Digits of the second, as many as the width (9 by default); no flag drops its zeros
        out += String(ns).padStart(9, '0').slice(0, width ?? 9);
        break;
      case 'p': out += str(f.h < 12 ? 'AM' : 'PM', true); break;
      case 'P': out += str(f.h < 12 ? 'am' : 'pm'); break;
      case 'q': out += num(Math.ceil(f.mo / 3), 1); break;
      case 'r': out += sub('%I:%M:%S %p'); break;
      case 'R': out += sub('%H:%M'); break;
      case 's': out += num(Math.floor(ms / 1000), 1); break;
      case 'S': out += num(f.s, 2); break;
      case 't': out += '\t'; break;
      case 'T': case 'X': out += sub('%H:%M:%S'); break;
      case 'u': out += num(wday || 7, 1); break;
      case 'U': out += num(Math.floor((yday + 7 - wday) / 7), 2); break;
      case 'V': out += num(isoWeek(f.y, f.mo, f.d).week, 2); break;
      case 'w': out += num(wday, 1); break;
      case 'W': out += num(Math.floor((yday + 7 - ((wday + 6) % 7)) / 7), 2); break;
      case 'y': out += num(((f.y % 100) + 100) % 100, 2); break;
      case 'Y': out += num(f.y, 4); break;
      case 'z': case ':z': case '::z': case ':::z': out += zoneText(off, colons.length); break;
      case 'Z': out += str(zone.abbr(ms), true); break;
      case '%': out += '%'; break;
      default: out += `%${all}`;
    }
  }
  return out;
}

// ---- The command ----

const ISO_FORMATS: Record<string, string> = { date: '%F', hours: '%FT%H%:z', minutes: '%FT%H:%M%:z', seconds: '%FT%T%:z', ns: '%FT%T,%N%:z' };
const RFC3339_FORMATS: Record<string, string> = { date: '%F', seconds: '%F %T%:z', ns: '%F %T.%N%:z' };

/** An argument of --iso-8601 or --rfc-3339 as GNU takes it: a word of `valid`, or the start of only one */
function pick(ctx: CommandContext, option: string, arg: string, valid: Record<string, string>): string | Promise<number> {
  const words = Object.keys(valid);
  const found = words.includes(arg) ? [arg] : words.filter((w) => arg && w.startsWith(arg));
  const [one] = found;
  if (one !== undefined && found.length === 1) return valid[one] ?? '';
  const list = (option === '--iso-8601' ? ['hours', 'minutes', 'date', 'seconds', 'ns'] : words).map((w) => `  - '${w}'`).join('\n');
  return usageError(ctx, `${found.length ? 'ambiguous' : 'invalid'} argument '${arg}' for '${option}'\nValid arguments are:\n${list}`);
}

const date: Command = {
  name: 'date',
  summary:
    'print the date and time (now, -d STRING: an ISO date or time, @EPOCH, now, today, tomorrow, yesterday, "2 weeks ago", "next monday", "2026-12-12 +3 days"; -r FILE: its time) in +FORMAT (%Y-%m-%d %H:%M:%S %s %a %b %j %V %z %Z …), -I[date|hours|minutes|seconds|ns], -R or --rfc-3339=date|seconds|ns; -u for UTC, else the zone TZ names (an IANA name) or the user\'s. It does not set the clock',
  usage: 'date [-u] [-d STRING | -r FILE] [-I[FMT] | -R | --rfc-3339=FMT | +FORMAT]',
  async run(ctx) {
    let utc = false;
    let given: string | undefined;
    let reference: string | undefined;
    const formats: string[] = [];
    const operands: string[] = [];
    const argv = ctx.argv.slice(1).values();
    for (const a of argv) {
      if (a === '--') {
        operands.push(...argv);
        break;
      }
      if (a.startsWith('--')) {
        const [name = '', value] = a.slice(2).split(/=(.*)/s, 2);
        const long = ['date', 'reference', 'utc', 'universal', 'iso-8601', 'rfc-3339', 'rfc-email', 'rfc-2822', 'set', 'file', 'debug', 'help', 'version'].filter((l) => l.startsWith(name));
        const opt = long.includes(name) ? name : long.length === 1 ? long[0] : undefined;
        if (!name || !opt) return usageError(ctx, long.length > 1 ? `option '${a}' is ambiguous` : `unrecognized option '${a}'`);
        const arg = () => value ?? argv.next().value;
        if (opt === 'date' || opt === 'reference') {
          const v = arg();
          if (v === undefined) return usageError(ctx, `option '--${opt}' requires an argument`);
          if (opt === 'date') given = v;
          else reference = v;
        } else if (opt === 'utc' || opt === 'universal') utc = true;
        else if (opt === 'rfc-email' || opt === 'rfc-2822') formats.push('%a, %d %b %Y %H:%M:%S %z');
        else if (opt === 'iso-8601') {
          const p = value === undefined ? ISO_FORMATS.date ?? '' : pick(ctx, '--iso-8601', value, ISO_FORMATS);
          if (typeof p !== 'string') return p;
          formats.push(p);
        } else if (opt === 'rfc-3339') {
          if (value === undefined) return usageError(ctx, "option '--rfc-3339' requires an argument");
          const p = pick(ctx, '--rfc-3339', value, RFC3339_FORMATS);
          if (typeof p !== 'string') return p;
          formats.push(p);
        } else return refuse(ctx, opt === 'set' ? 'setting the clock' : `--${opt}`);
        continue;
      }
      if (!a.startsWith('-') || a === '-') {
        operands.push(a);
        continue;
      }
      for (let j = 1; j < a.length; j++) {
        const c = a[j] ?? '';
        const restOf = () => (j + 1 < a.length ? a.slice(j + 1) : argv.next().value);
        if (c === 'u') utc = true;
        else if (c === 'R') formats.push('%a, %d %b %Y %H:%M:%S %z');
        else if (c === 'd' || c === 'r') {
          const v = restOf();
          if (v === undefined) return usageError(ctx, `option requires an argument -- '${c}'`);
          if (c === 'd') given = v;
          else reference = v;
          break;
        } else if (c === 'I') {
          const v = a.slice(j + 1);
          const p = v ? pick(ctx, '--iso-8601', v, ISO_FORMATS) : (ISO_FORMATS.date ?? '');
          if (typeof p !== 'string') return p;
          formats.push(p);
          break;
        } else if (c === 's') return refuse(ctx, 'setting the clock');
        else if (c === 'f') return refuse(ctx, '-f (dates from a file; give each with -d)');
        else return usageError(ctx, `invalid option -- '${c}'`);
      }
    }
    const [first, extra] = operands;
    if (first !== undefined && !first.startsWith('+')) {
      if (extra !== undefined) return usageError(ctx, `extra operand '${extra}'`);
      return refuse(ctx, 'setting the clock (to print a date, give +FORMAT, and -d STRING for another date)');
    }
    if (extra !== undefined) return usageError(ctx, `extra operand '${extra}'`);
    if (first !== undefined) formats.push(first.slice(1));
    if (formats.length > 1) {
      await ctx.stderr.write('date: multiple output formats specified\n');
      return 1;
    }
    if (given !== undefined && reference !== undefined) return usageError(ctx, 'the options to specify dates for printing are mutually exclusive');
    const zone = zoneOf(ctx.env.get('TZ'), utc);
    let ms = Date.now();
    if (given !== undefined) {
      const read = readDate(given, ms, zone);
      if (read === undefined || !Number.isFinite(read)) {
        await ctx.stderr.write(`date: invalid date '${given}'\n`);
        return 1;
      }
      ms = read;
    } else if (reference !== undefined) {
      try {
        const st = await ctx.fs.stat(resolvePath(ctx.cwd, reference));
        if (!st) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        ms = st.mtime;
      } catch (e) {
        await ctx.stderr.write(`date: ${reference}: ${strerror(e)}\n`);
        return 1;
      }
    }
    await ctx.stdout.write(`${formatDate(formats[0] ?? '%a %b %e %H:%M:%S %Z %Y', ms, zone)}\n`);
    return 0;
  }
};

async function refuse(ctx: CommandContext, what: string): Promise<number> {
  await ctx.stderr.write(`date: not supported in this shell: ${what}\n`);
  return 1;
}

export const DATE_COMMANDS: Command[] = [date];
