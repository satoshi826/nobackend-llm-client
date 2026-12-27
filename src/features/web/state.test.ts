import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { contributedTools, permissionOf, type ToolProviderContext } from '../../state/tool-registry';
import { DEFAULT_SETTINGS, settings } from '../../state/settings';
import type { Conversation } from '../../lib/db/schema';
import type { ModelInfo } from '../../lib/providers/types';
import { fake } from '../../test-fakes';
import { searchRouteFor } from './state';
import { webSearchTool } from './tools';

const conv = fake<Conversation>({ id: 'c', providerId: 'venice', modelId: 'm', tags: [] });
const ctx: ToolProviderContext = { conv, messageId: '', model: fake<ModelInfo>({ capabilities: { tools: true } }), history: [] };
const names = () => contributedTools(ctx).map((t) => t.name);

beforeEach(() => {
  settings.value = DEFAULT_SETTINGS;
});

describe("the web, by models' use of it (Settings → Web)", () => {
  it('offers fetch_url while models may use the web, and no web tool nor search route while they may not', () => {
    expect(names()).toContain('fetch_url');
    settings.value = { ...DEFAULT_SETTINGS, modelWeb: false };
    expect(names()).not.toContain('fetch_url');
    expect(names()).not.toContain('web_search');
    expect(searchRouteFor('venice', 'm')).toBeNull();
  });

  it('refuses a call of a reply that began before it was turned off', () => {
    const offered = [...contributedTools(ctx), webSearchTool].filter((x) => ['web_search', 'fetch_url'].includes(x.name));
    const answers = () => offered.map((x) => permissionOf(x, {}));
    expect(answers()).not.toContain('deny');
    settings.value = { ...DEFAULT_SETTINGS, modelWeb: false };
    expect(new Set(answers())).toEqual(new Set(['deny']));
  });
});
