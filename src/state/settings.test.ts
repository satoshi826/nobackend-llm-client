import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { codeLanguages, DEFAULT_SETTINGS, modelNetwork, settingsFrom, switchLanguage } from './settings';
import { PRESETS } from '../lib/providers/registry';
import { PASSTHROUGH_HEADERS } from '../lib/vault/protocol';

describe('stored settings', () => {
  it('start with no provider for a fresh install', () => {
    expect(settingsFrom({}).enabledProviders).toEqual([]);
  });
  it('keep what was stored and fill the rest from the defaults', () => {
    expect(settingsFrom({ enabledProviders: ['openrouter'] }).enabledProviders).toEqual(['openrouter']);
    expect(settingsFrom({ toolPermissions: { web_search: 'allow' } }).toolPermissions).toEqual({ ...DEFAULT_SETTINGS.toolPermissions, web_search: 'allow' });
  });
  it('read a field of another type as its default, keeping the rest', () => {
    const s = settingsFrom({ theme: 'neon', language: 'en', maxToolSteps: '9', temperature: null, enabledProviders: ['venice', 1], modelFilters: ['free', 'cheap'], toolPermissions: { web_search: 'allow', fetch_url: 'maybe' }, background: { kind: 'solid', dim: 'dark' } });
    expect(s).toMatchObject({ theme: DEFAULT_SETTINGS.theme, language: 'en', maxToolSteps: DEFAULT_SETTINGS.maxToolSteps, temperature: null, enabledProviders: ['venice'], modelFilters: ['free'] });
    expect(s.toolPermissions).toEqual({ ...DEFAULT_SETTINGS.toolPermissions, web_search: 'allow' });
    expect(s.background).toMatchObject({ kind: 'solid', dim: 0.45 });
  });
  it("keep the fonts' family names, trimmed, and the app's own for anything else", () => {
    expect(settingsFrom({})).toMatchObject({ bodyFont: '', codeFont: '' });
    expect(settingsFrom({ bodyFont: ' Hiragino Mincho ProN ', codeFont: 'Menlo' })).toMatchObject({ bodyFont: 'Hiragino Mincho ProN', codeFont: 'Menlo' });
    expect(settingsFrom({ bodyFont: 3, codeFont: null })).toMatchObject({ bodyFont: '', codeFont: '' });
  });
  it('read anything but an object as the defaults', () => {
    expect(settingsFrom(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(settingsFrom('settings')).toEqual(DEFAULT_SETTINGS);
  });
});

describe('the languages models run code in', () => {
  const withCode = (run_code: 'ask' | 'deny', runJavaScript: boolean, runPython: boolean) => ({ ...DEFAULT_SETTINGS, runJavaScript, runPython, toolPermissions: { ...DEFAULT_SETTINGS.toolPermissions, run_code } });
  it('are those turned on', () => {
    expect(codeLanguages(DEFAULT_SETTINGS)).toEqual(['javascript', 'python']);
    expect(codeLanguages(withCode('ask', true, false))).toEqual(['javascript']);
    expect(codeLanguages(withCode('ask', false, true))).toEqual(['python']);
  });
  it('turn off one at a time; the last one on turns the permission to "Don\'t use" instead, both back on for later', () => {
    expect(switchLanguage(withCode('ask', true, true), 'python', false)).toEqual({ runPython: false });
    expect(switchLanguage(withCode('ask', true, false), 'python', true)).toEqual({ runPython: true });
    const off = { ...withCode('ask', true, false), ...switchLanguage(withCode('ask', true, false), 'javascript', false) };
    expect(off).toMatchObject({ runJavaScript: true, runPython: true, toolPermissions: { run_code: 'deny' } });
    expect(codeLanguages(off)).toEqual([]);
    expect(codeLanguages({ ...off, toolPermissions: { ...off.toolPermissions, run_code: 'ask' } })).toEqual(['javascript', 'python']);
  });
  it('are none while models may not run code', () => {
    expect(codeLanguages(withCode('deny', true, true))).toEqual([]);
  });
});

// docs/principles.md §2: a page and the user's Run take the sandbox's network (B) alone; a model's code needs the code
// permission, models' use of the web (A) and B; curl A and B; the web tools A
describe("what a model reaches of the network, by models' use of the web and Settings → Running code", () => {
  const cases = [
    // A, code permission, B → models run code, the network of their code and curl
    [true, 'ask', 'allowlist', true, 'allowlist'],
    [true, 'ask', 'web', true, 'web'],
    [true, 'ask', 'none', true, 'none'],
    [true, 'deny', 'allowlist', false, 'allowlist'],
    [false, 'ask', 'allowlist', true, 'webOff'],
    [false, 'ask', 'web', true, 'webOff'],
    [false, 'ask', 'none', true, 'webOff'],
    [false, 'deny', 'web', false, 'webOff']
  ] as const;
  it.each(cases)('use of the web %s, code %s, network %s', (modelWeb, run_code, sandboxNetwork, runs, network) => {
    const s = { ...DEFAULT_SETTINGS, modelWeb, sandboxNetwork, toolPermissions: { ...DEFAULT_SETTINGS.toolPermissions, run_code } };
    expect(codeLanguages(s).length > 0).toBe(runs);
    expect(modelNetwork(s)).toBe(network);
  });
  it('is on by default, and kept as stored', () => {
    expect(DEFAULT_SETTINGS.modelWeb).toBe(true);
    expect(settingsFrom({ modelWeb: false }).modelWeb).toBe(false);
    expect(settingsFrom({ modelWeb: 'no' }).modelWeb).toBe(true);
  });
});

describe('provider-specific behaviour lives in presets', () => {
  it('Venice builds its own request options', () => {
    const v = PRESETS.venice!;
    expect(v.nativeWebSearch?.supports('m')).toBe(true);
    expect(v.requestOptions?.({ purpose: 'chat', webSearch: 'auto', settings: { includeSystemPrompt: false } })).toEqual({ include_venice_system_prompt: false, enable_web_search: 'auto' });
    expect(v.requestOptions?.({ purpose: 'chat', webSearch: 'off', settings: { includeSystemPrompt: true } })).toEqual({ include_venice_system_prompt: true });
    expect(v.requestOptions?.({ purpose: 'summary', webSearch: 'off', settings: {} })).toMatchObject({ strip_thinking_response: true });
  });
  it('OpenRouter has no Venice options, only its own routing', () => {
    const opts = PRESETS.openrouter!.requestOptions?.({ purpose: 'chat', webSearch: 'off', settings: { includeSystemPrompt: true, noLowBits: false, cheapest: true } });
    expect(opts).toEqual({ data_collection: 'deny', sort: 'price' });
  });
  it('the vault passes through headers declared by presets', () => {
    expect(PASSTHROUGH_HEADERS).toContain('x-venice-balance-usd');
    expect(PASSTHROUGH_HEADERS).toContain('content-type');
    expect(PASSTHROUGH_HEADERS).not.toContain('set-cookie');
  });
});
