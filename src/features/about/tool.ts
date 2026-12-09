// about_app: what app the model runs in and how it works (text.ts), with a few facts of this session. It holds no key,
// no conversation or file content and no setting with the user's own text
import type { ModelInfo } from '../../lib/providers/types';
import type { Tool } from '../../lib/tools/types';
import { vaultIsolated } from '../../lib/vault/client';
import { FETCH_ORIGIN } from '../../lib/fetcher/config';
import { APP_BUILD, isDevBuild, shortCommit } from '../../state/version';
import { ABOUT_APP_TEXT } from './text';
import { t } from './messages';

export const ABOUT_APP = 'about_app';

// In this order: Edge and Opera also say Chrome, and Chrome also says Safari
const UA_NAMES: [string, RegExp][] = [
  ['Edge', /Edg\/(\d+)/],
  ['Opera', /OPR\/(\d+)/],
  ['Firefox', /Firefox\/(\d+)/],
  ['Chrome', /Chrome\/(\d+)/],
  ['Safari', /Version\/(\d+).*Safari\//]
];

/** The browser's name and major version, from its client hints where it gives them, else from its user agent */
export function browserName(nav: Pick<Navigator, 'userAgent'> & { userAgentData?: { brands?: { brand: string; version: string }[]; platform?: string } }): string {
  const d = nav.userAgentData;
  const brand = d?.brands?.find((b) => !/not.?a.?brand|chromium/i.test(b.brand)) ?? d?.brands?.find((b) => /chromium/i.test(b.brand));
  if (brand) return `${brand.brand} ${brand.version}${d?.platform ? ` on ${d.platform}` : ''}`;
  for (const [name, re] of UA_NAMES) {
    const m = re.exec(nav.userAgent);
    if (m) return `${name} ${m[1]}`;
  }
  return 'unknown';
}

function setup(): string {
  const fetchIsolated = typeof location !== 'undefined' && FETCH_ORIGIN !== location.origin;
  if (vaultIsolated && fetchIsolated) return 'strict (the key vault and the fetch page on origins of their own)';
  if (!vaultIsolated && !fetchIsolated) return "standard (the key vault and the fetch page on the app's origin)";
  return vaultIsolated ? "the key vault on its own origin, the fetch page on the app's" : "the fetch page on its own origin, the key vault on the app's";
}

/** The facts of this session the text cannot know */
function sessionFacts(model: ModelInfo | undefined): string {
  const caps = model?.capabilities;
  return [
    '## This session',
    `- App: ${isDevBuild ? 'development build' : `version ${APP_BUILD.version}, commit ${shortCommit(APP_BUILD.commit)}${APP_BUILD.builtAt ? `, built ${APP_BUILD.builtAt.slice(0, 10)}` : ''}`}`,
    `- Setup: ${setup()}`,
    `- Browser: ${typeof navigator !== 'undefined' ? browserName(navigator as Parameters<typeof browserName>[0]) : 'unknown'}`,
    `- Model: ${model ? `${model.id} (${model.providerId}); images: ${caps?.vision ? 'yes' : 'no'}; tools: ${caps?.tools ? 'yes' : 'no'}` : 'unknown'}`
  ].join('\n');
}

export function makeAboutAppTool(model: ModelInfo | undefined): Tool<Record<string, never>> {
  return {
    name: ABOUT_APP,
    get label() {
      return t('aboutApp');
    },
    description: 'Tells you what app you are running in and how it works (a browser-only client: data, keys, sandbox, web fetches, tool permissions, limits), with this session\'s version, setup, browser and model. Call it when the user asks about this app or for ideas to improve it.',
    deferred: 'what app you run in and how it works, to answer questions about it or suggest improvements',
    parameters: { type: 'object', properties: {} },
    risk: 'read',
    defaultPermission: 'allow',
    parallel: true,
    summarize: () => '',
    prepare: () => ({}),
    execute: async () => ({ content: `${ABOUT_APP_TEXT}\n\n${sessionFacts(model)}` })
  };
}
