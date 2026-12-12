// date where scripts/shell-diff cannot compare it with the real one: what depends on the moment, the zones the
// reference system has no files for, a file's time, and what it refuses
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COMMANDS, makeShell, MemoryFs } from '..';

const shell = makeShell({ commands: COMMANDS, missing: () => undefined, limits: { stdout: 8000, stderr: 2000, buffer: 1 << 20 } });

async function sh(line: string, env: Record<string, string> = { TZ: 'UTC' }, fs = new MemoryFs()) {
  if (!(await fs.stat('/w'))) await fs.mkdir('/w');
  const r = await shell.run(line, { fs, cwd: '/w', env, signal: new AbortController().signal });
  const dec = new TextDecoder();
  return { out: dec.decode(r.stdout), err: dec.decode(r.stderr), code: r.code };
}

describe('date', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // A Saturday
    vi.setSystemTime(new Date('2026-12-12T07:22:01.250Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('prints now, and reads words and relative items from it as GNU date does', async () => {
    expect((await sh('date')).out).toBe('Sat Dec 12 07:22:01 UTC 2026\n');
    expect((await sh('date +%s.%N')).out).toBe('1797060121.250000000\n');
    const at = async (s: string) => (await sh(`date -d '${s}' '+%F %T %a'`)).out.trim();
    expect(await at('now')).toBe('2026-12-12 07:22:01 Sat');
    expect(await at('today')).toBe('2026-12-12 07:22:01 Sat');
    expect(await at('yesterday')).toBe('2026-12-11 07:22:01 Fri');
    expect(await at('tomorrow')).toBe('2026-12-13 07:22:01 Sun');
    expect(await at('')).toBe('2026-12-12 00:00:00 Sat');
    expect(await at('2 days')).toBe('2026-12-14 07:22:01 Mon');
    expect(await at('-1 day')).toBe('2026-12-11 07:22:01 Fri');
    expect(await at('1 day 2 hours ago')).toBe('2026-12-13 05:22:01 Sun');
    expect(await at('next day')).toBe('2026-12-13 07:22:01 Sun');
    expect(await at('last week')).toBe('2026-12-05 07:22:01 Sat');
    expect(await at('10:00')).toBe('2026-12-12 10:00:00 Sat');
    expect(await at('10:00 tomorrow')).toBe('2026-12-13 10:00:00 Sun');
  });

  it('takes a day of the week as the next one, today counting but for next and last', async () => {
    const at = async (s: string) => (await sh(`date -d '${s}' '+%F %T'`)).out.trim();
    expect(await at('monday')).toBe('2026-12-14 00:00:00');
    expect(await at('saturday')).toBe('2026-12-12 00:00:00');
    expect(await at('this sat')).toBe('2026-12-12 00:00:00');
    expect(await at('next saturday')).toBe('2026-12-19 00:00:00');
    expect(await at('last saturday')).toBe('2026-12-05 00:00:00');
    expect(await at('next monday')).toBe('2026-12-14 00:00:00');
    expect(await at('last friday')).toBe('2026-12-11 00:00:00');
    expect(await at('monday 10:00')).toBe('2026-12-14 10:00:00');
  });

  it('prints and reads in the zone TZ names, else the runtime’s own', async () => {
    expect((await sh('date', { TZ: 'Asia/Tokyo' })).out).toBe('Sat Dec 12 16:22:01 JST 2026\n');
    expect((await sh('date -d "2026-12-12 10:00" +"%F %T %Z %z %s"', { TZ: 'Asia/Tokyo' })).out).toBe('2026-12-12 10:00:00 JST +0900 1797037200\n');
    expect((await sh('date -d "2026-07-01 12:00" +"%T %Z %:z"; date -d "2026-01-01 12:00" +"%T %Z %:z"', { TZ: 'America/New_York' })).out).toBe('12:00:00 EDT -04:00\n12:00:00 EST -05:00\n');
    expect((await sh('date -d @0 +%Z%z', { TZ: 'Europe/Berlin' })).out).toBe('CET+0100\n');
    expect((await sh('date -d 2026-12-12 +%Z%z', { TZ: 'Asia/Kathmandu' })).out).toBe('+0545+0545\n');
    expect((await sh('date -u -d "2026-12-12 10:00"', { TZ: 'Asia/Tokyo' })).out).toBe('Sat Dec 12 10:00:00 UTC 2026\n');
    // A day that a zone's clock skips or repeats still names one moment
    expect((await sh('date -d "2026-03-08 12:00 +1 day" -Iseconds', { TZ: 'America/New_York' })).out).toBe('2026-03-09T12:00:00-04:00\n');
    const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect((await sh('date -d @0 +%z', {})).out).toBe((await sh('date -d @0 +%z', { TZ: own })).out);
  });

  it('prints a file’s time with -r', async () => {
    const fs = new MemoryFs({ '/w/a.txt': 'x' });
    const r = await sh('date -r a.txt +%s; date -r none', { TZ: 'UTC' }, fs);
    expect(r.out).toMatch(/^\d+\n$/);
    expect(r.err).toBe('date: none: No such file or directory\n');
    expect(r.code).toBe(1);
  });

  it('never sets the clock, and says how to print another date instead', async () => {
    for (const line of ['date -s "2026-01-01"', 'date 12121200', 'date --set=now']) {
      const r = await sh(line);
      expect(r, line).toMatchObject({ out: '', code: 1 });
      expect(r.err, line).toMatch(/^date: not supported in this shell: setting the clock/);
    }
    expect((await sh('date 12121200')).err).toMatch(/give \+FORMAT, and -d STRING/);
  });

  it('says in its help which forms it takes', async () => {
    const r = await sh('date --help');
    expect(r.out).toMatch(/^Usage: date \[-u\]/);
    expect(r.out).toMatch(/next monday/);
  });
});
