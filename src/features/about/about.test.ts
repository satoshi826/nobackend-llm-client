import { afterEach, describe, expect, it } from 'vitest';
import './index';
import { ABOUT_APP, browserName } from './tool';
import { ABOUT_APP_TEXT } from './text';
import { contributedTools } from '../../state/tool-registry';
import { DEFAULT_SETTINGS, settings, textSettings } from '../../state/settings';
import { LOAD_TOOLS, stepTools } from '../../lib/tools/deferred';
import { estimateTokens } from '../../lib/chat/context';
import type { Conversation, MessageRecord } from '../../lib/db/schema';
import type { ModelInfo } from '../../lib/providers/types';

const model = { providerId: 'venice', id: 'mock-model', capabilities: { tools: true, vision: true } } as ModelInfo;
const history = [{ role: 'user', parts: [{ type: 'text', text: 'my private question' }] }] as unknown as MessageRecord[];
textSettings.value.value = { instructions: 'my own instructions' };
const ctx = { conv: { id: 'c-about' } as Conversation, messageId: 'm', model, history };
const step = (loaded: string[] = []) => stepTools(contributedTools(ctx), new Set(loaded));

afterEach(() => {
  settings.value = DEFAULT_SETTINGS;
});

describe('about_app', () => {
  it('is neither listed nor callable while the setting is off, even in a chat that loaded it', () => {
    expect(contributedTools(ctx).map((x) => x.name)).not.toContain(ABOUT_APP);
    const { sent, callable } = step([ABOUT_APP]);
    expect(sent.map((x) => x.name)).not.toContain(ABOUT_APP);
    expect(callable.map((x) => x.name)).not.toContain(ABOUT_APP);
    expect(sent.find((x) => x.name === LOAD_TOOLS)?.description ?? '').not.toContain(ABOUT_APP);
  });

  it('is a line in load_tools once turned on, and sent in full once loaded', () => {
    settings.value = { ...DEFAULT_SETTINGS, appInfoTools: true };
    const none = step();
    expect(none.sent.map((x) => x.name)).not.toContain(ABOUT_APP);
    const load = none.sent.find((x) => x.name === LOAD_TOOLS)!;
    expect(load.description).toContain(`- ${ABOUT_APP}: `);
    expect(load.parameters).toMatchObject({ properties: { names: { items: { enum: expect.arrayContaining([ABOUT_APP]) } } } });
    expect(none.callable.map((x) => x.name)).toContain(ABOUT_APP);
    expect(step([ABOUT_APP]).sent.map((x) => x.name)).toContain(ABOUT_APP);
  });

  it('answers with the fixed text and this session’s facts, and nothing of the user’s', async () => {
    settings.value = { ...DEFAULT_SETTINGS, appInfoTools: true };
    const tool = contributedTools(ctx).find((x) => x.name === ABOUT_APP)!;
    const out = await tool.execute(tool.prepare({}), {} as never);
    expect(out.content.startsWith(ABOUT_APP_TEXT)).toBe(true);
    expect(out.content).toContain('## This session');
    expect(out.content).toContain('- App: development build');
    expect(out.content).toMatch(/^- Setup: standard /m);
    expect(out.content).toContain('- Model: mock-model (venice); images: yes; tools: yes');
    expect(out.content).not.toMatch(/my private question|my own instructions/);
    expect(out.media).toBeUndefined();
    // The fixed text stays short: about 300 to 500 tokens
    expect(estimateTokens(ABOUT_APP_TEXT)).toBeGreaterThan(300);
    expect(estimateTokens(ABOUT_APP_TEXT)).toBeLessThan(500);
  });
});

describe('browserName', () => {
  it('takes the brand from the client hints, else the name from the user agent', () => {
    const brands = [{ brand: 'Not_A Brand', version: '8' }, { brand: 'Chromium', version: '142' }, { brand: 'Google Chrome', version: '142' }];
    expect(browserName({ userAgent: '', userAgentData: { brands, platform: 'macOS' } })).toBe('Google Chrome 142 on macOS');
    expect(browserName({ userAgent: '', userAgentData: { brands: brands.slice(0, 2) } })).toBe('Chromium 142');
    expect(browserName({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:145.0) Gecko/20100101 Firefox/145.0' })).toBe('Firefox 145');
    expect(browserName({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1' })).toBe('Safari 18');
    expect(browserName({ userAgent: 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0' })).toBe('Edge 142');
    expect(browserName({ userAgent: 'curl/8' })).toBe('unknown');
  });
});
