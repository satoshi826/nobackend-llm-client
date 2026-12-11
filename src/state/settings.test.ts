import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, settingsFrom } from './settings';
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
  it('read anything but an object as the defaults', () => {
    expect(settingsFrom(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(settingsFrom('settings')).toEqual(DEFAULT_SETTINGS);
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
