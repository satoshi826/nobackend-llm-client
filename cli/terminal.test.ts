import { PassThrough, Writable } from 'node:stream';
import { afterEach, expect, it } from 'vitest';
import { answerText, Terminal, visible } from './terminal';

let terminal: Terminal | undefined;
afterEach(() => terminal?.close());

function open() {
  let screen = '';
  const out = () => Object.assign(new Writable({ write: (c, _, done) => ((screen += String(c)), done()) }), { isTTY: true });
  const stdin = Object.assign(new PassThrough(), { isTTY: true });
  terminal = new Terminal({ stdin, stdout: out(), stderr: out() }, () => undefined);
  return { stdin, terminal, asked: () => expect.poll(() => screen, { interval: 5 }).toContain('\x1b[0J> ') };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const QUESTION = { lines: [{ text: 'Delete it all' }], choices: [{ key: 'y', label: 'Run' }, { key: 'n', label: 'Deny' }], own: '' };

it('takes no answer typed before the question was on the screen, nor while keys still come', async () => {
  const { stdin, terminal, asked } = open();
  await wait(10);
  // In the input's buffer as the question comes
  stdin.write('y\r');
  let reply: unknown;
  const answered = terminal.ask(QUESTION, new AbortController().signal).then((r) => (reply = r));
  for (let i = 0; i < 4; i++) {
    await wait(80);
    stdin.write('y\r');
  }
  await asked();
  await wait(20);
  expect(reply).toBeUndefined();
  stdin.write('n\r');
  await answered;
  expect(reply).toEqual({ key: 'n' });
});

it('counts that time from the end of printing', async () => {
  const { stdin, terminal } = open();
  await wait(10);
  const answered = terminal.ask(QUESTION, new AbortController().signal);
  // As a long question holds everything up while it is printed
  for (const end = Date.now() + 400; Date.now() < end; );
  setImmediate(() => stdin.write('y\r'));
  expect(await Promise.race([answered, wait(350).then(() => 'waits')])).toBe('waits');
});

it('ends a question with the answer it belongs to', async () => {
  const { terminal } = open();
  const stop = new AbortController();
  const answered = terminal.ask(QUESTION, stop.signal);
  await wait(10);
  stop.abort();
  expect(await answered).toBeNull();
});

it('takes a pasted message whole, and waits for the end of its last line', async () => {
  const { stdin, terminal } = open();
  const message = terminal.message();
  await wait(10);
  stdin.write('one\rtwo\rthr');
  expect(await Promise.race([message, wait(100).then(() => 'waits')])).toBe('waits');
  stdin.write('ee\r');
  expect(await message).toBe('one\ntwo\nthree');
});

it('shows what is not seen in what the user decides by, and leaves an answer as it is written', () => {
  const text = 'a\u200bb\u2028c\u{e0041}\ufeff\u00ad\u202e\x1b[2K';
  expect(visible(text)).toBe('a<U+200B>b<U+2028>c<U+E0041><U+FEFF><U+00AD><U+202E>␛[2K');
  expect(answerText(text)).toBe('a\u200bb\u2028c\u{e0041}\ufeff\u00ad<U+202E>␛[2K');
  const emoji = '❤️ 👩‍💻 🏳️‍🌈 👍🏽';
  expect(visible(emoji)).toBe(emoji);
  expect(visible('🙂\u200d\u200d')).toBe('🙂\u200d<U+200D>');
});
