// Image providers other than Venice: model mapping, request bodies, costs
import { describe, expect, it } from 'vitest';
import { mapOpenRouterImageModel, openrouterImageProvider, pricingFromEndpoints } from './providers/openrouter';
import { buildGenerateBody, buildMultiEditBody, mapImageModel } from './providers/venice';
import { mapNanoImageModel, mapTogetherImageModel, nanogptImageProvider, togetherImageProvider } from './providers/hosts';
import lists from './fixtures/model-lists.json';
import { buildGeminiImageBody, geminiImageProvider, mapGeminiImageModel } from './providers/gemini';
import { buildOpenAIImageBody, mapOpenAIImageModel, openAISize, openaiImageProvider } from './providers/openai';
import { extrasFor, generationCost, hasOption, referencesUnpriced as unpriced, referenceTrouble, sizeOf } from './providers/common';
import { fitSize } from './fit';
import type { ImageParams } from '../records';
import type { Transport } from '../../../lib/providers/types';
import type { Connection } from '../api';
import { fieldsOf, listOf } from '../../../lib/parse';
import { near } from '../../../test-fakes';

const params = (extra: Partial<ImageParams> = {}): ImageParams => ({ op: 'generate', providerId: 'x', model: 'm', prompt: '猫', variants: 1, safeMode: false, format: 'png', ...extra });
const png = 'iVBORw0KGgo=';
const cfg = (baseUrl: string): Connection => ({ id: 'p', baseUrl });
/** A number close to n, as an expectation's field (vitest types its matchers as any) */
function recorder(reply: (url: string, body: Record<string, unknown>) => unknown) {
  const calls: { url: string; body: Record<string, unknown>; auth: unknown }[] = [];
  const t: Transport = {
    async fetch(url, init, auth) {
      const body = fieldsOf(init.body ? JSON.parse(String(init.body)) : undefined);
      calls.push({ url, body, auth });
      return new Response(JSON.stringify(reply(url, body)), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  };
  return { t, calls };
}

describe('OpenRouter image provider', () => {
  it('maps models with their supported parameters', () => {
    const m = mapOpenRouterImageModel({ id: 'a/b', name: 'B', supported_parameters: { resolution: { type: 'enum', values: ['1K', '2K'] }, seed: { type: 'boolean' }, aspect_ratio: { type: 'enum', values: ['1:1', '16:9', 'auto'] } } })!;
    expect(m.constraints.sizes.map((s) => s.id)).toEqual(['1:1 1K', '1:1 2K', '16:9 1K', '16:9 2K']);
    expect(m.constraints.defaultSize).toBe('1:1 1K');
    expect(hasOption(m, 'seed')).toBe(true);
    expect(hasOption(m, 'negativePrompt')).toBe(false);
  });
  it('reads the per-image price from the endpoints list', () => {
    expect(pricingFromEndpoints({ endpoints: [{ pricing: [{ billable: 'input_text', unit: 'token', cost_usd: 0.000001 }, { billable: 'output_image', unit: 'image', cost_usd: 0.05 }] }] })).toEqual({ generation: 0.05 });
    expect(pricingFromEndpoints({ endpoints: [{ pricing: [{ billable: 'output_image', unit: 'megapixel', cost_usd: 0.02 }] }] })).toEqual({});
  });
  it('makes one request per image and adds up the reported cost', async () => {
    const { t, calls } = recorder(() => ({ data: [{ b64_json: png, media_type: 'image/png' }], usage: { cost: 0.04 } }));
    const r = await openrouterImageProvider.generate(params({ providerId: 'openrouter', model: 'a/b', variants: 2, aspectRatio: '16:9', seed: 7 }), undefined, { config: cfg('https://or/api/v1'), settings: {}, auth: { keyId: 'openrouter' }, transport: t });
    expect(calls.map((c) => c.url)).toEqual(['https://or/api/v1/images', 'https://or/api/v1/images']);
    expect(calls[0]!.body).toMatchObject({ model: 'a/b', prompt: '猫', response_format: 'b64_json', aspect_ratio: '16:9', seed: 7 });
    expect(calls[1]!.body.seed).toBe(8);
    expect(r.images).toHaveLength(2);
    expect(r.costUsd).toBeCloseTo(0.08);
  });
});

describe("OpenRouter images follow the connection's routing", () => {
  it('deny data collection always, and keep to endpoints that keep no data and take the cheapest when the connection says so', async () => {
    const send = async (settings: Record<string, boolean>) => {
      const { t, calls } = recorder(() => ({ data: [{ b64_json: png }] }));
      await openrouterImageProvider.generate(params({ model: 'a/b' }), undefined, { config: cfg('https://or/api/v1'), settings, auth: undefined, transport: t });
      return calls[0]!.body.provider;
    };
    expect(await send({})).toEqual({ data_collection: 'deny' });
    // Quantization is a choice of text models' endpoints only
    expect(await send({ noLowBits: true, cheapest: true })).toEqual({ data_collection: 'deny', sort: 'price' });
    expect(await send({ zdr: true })).toEqual({ data_collection: 'deny', zdr: true });
  });
});

describe('Gemini image provider', () => {
  it('lists only image models, with sizes on Gemini 3', () => {
    expect(mapGeminiImageModel({ name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] })).toBeNull();
    const flash = mapGeminiImageModel({ name: 'models/gemini-2.5-flash-image', displayName: 'Flash Image', supportedGenerationMethods: ['generateContent'] })!;
    expect(flash.constraints.sizes.every((s) => !s.tier)).toBe(true);
    expect(flash.pricing.generation).toBe(0.039);
    const nano = mapGeminiImageModel({ name: 'models/gemini-nano-banana-3', supportedGenerationMethods: ['generateContent'] })!;
    expect(generationCost(params({ model: nano.id, size: '1:1 4K' }), nano)).toBeCloseTo(0.113);
    const lite = mapGeminiImageModel({ name: 'models/gemini-3.1-flash-lite-image', supportedGenerationMethods: ['generateContent'] })!;
    expect(generationCost(params({ model: lite.id, size: '1:1 1K' }), lite)).toBeCloseTo(0.0336);
    const pro = mapGeminiImageModel({ name: 'models/gemini-3-pro-image-preview', supportedGenerationMethods: ['generateContent'] })!;
    expect(pro.constraints.sizes.filter((s) => s.aspect === '1:1').map((s) => s.tier)).toEqual(['1K', '2K', '4K']);
    expect(generationCost(params({ model: pro.id, size: '16:9 4K', variants: 2 }), pro)).toBeCloseTo(0.48);
  });
  it('asks for images only, with aspect ratio, size and seed', () => {
    expect(buildGeminiImageBody(params({ model: 'gemini-3-pro-image', aspectRatio: '16:9', resolution: '2K' }), 5)).toEqual({
      contents: [{ role: 'user', parts: [{ text: '猫' }] }],
      generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '16:9', imageSize: '2K' }, seed: 5 },
      store: false
    });
    expect(fieldsOf(buildGeminiImageBody(params({ model: 'gemini-2.5-flash-image', resolution: '2K' })).generationConfig).imageConfig).toBeUndefined();
  });
  it('skips thought images', async () => {
    const { t } = recorder(() => ({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: png }, thought: true }, { inlineData: { mimeType: 'image/png', data: png } }] } }] }));
    const r = await geminiImageProvider.generate(params({ model: 'gemini-2.5-flash-image' }), undefined, { config: cfg('https://g/v1beta'), settings: {}, auth: { keyId: 'gemini' }, transport: t });
    expect(r.images).toHaveLength(1);
  });
});

describe('OpenAI image provider', () => {
  it('maps GPT Image and ignores other models (DALL·E is shut down)', () => {
    for (const id of ['gpt-4o', 'dall-e-3']) expect(mapOpenAIImageModel({ id })).toBeNull();
    const gpt = mapOpenAIImageModel({ id: 'gpt-image-2' })!;
    expect([...new Set(gpt.constraints.sizes.map((s) => s.aspect))]).toEqual(['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16']);
    expect(gpt.constraints).toMatchObject({ defaultSize: '1:1 medium', tierLabel: 'quality' });
    expect(gpt.constraints.sizes.filter((s) => s.aspect === '1:1').map((s) => s.tier)).toEqual(['low', 'medium', 'high']);
    // GPT Image 2.5 and 2.6 take two more quality levels
    for (const id of ['gpt-image-2.5-flare', 'gpt-image-2.6-sunburst']) expect(mapOpenAIImageModel({ id })!.constraints.sizes.filter((s) => s.aspect === '1:1').map((s) => s.tier)).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
  });
  it('maps aspect ratios to sizes', () => {
    const gpt = mapOpenAIImageModel({ id: 'gpt-image-2' })!;
    expect(openAISize(params({ model: 'gpt-image-2', size: '3:2 high' }), gpt)).toEqual({ size: '1536x1024', quality: 'high' });
    // A custom size in multiples of 16 for the other aspect ratios; an aspect ratio the model has not, the square
    expect(openAISize(params({ model: 'gpt-image-2', size: '16:9 medium' }), gpt).size).toBe('1536x864');
    expect(openAISize(params({ model: 'gpt-image-2', aspectRatio: '21:9' })).size).toBe('1024x1024');
  });
  it('prices the current GPT Image models from the table, and leaves the others unknown', () => {
    const cost = (model: string, size: string) => generationCost(params({ model, size }), mapOpenAIImageModel({ id: model })!);
    expect(generationCost(params({ model: 'gpt-image-2', size: '1:1 high', variants: 2 }), mapOpenAIImageModel({ id: 'gpt-image-2' })!)).toBeCloseTo(0.422);
    expect(cost('gpt-image-2', '3:2 low')).toBeCloseTo(0.005);
    expect(cost('gpt-image-2-2026-04-21', '2:3 medium')).toBeCloseTo(0.041);
    // The table prices the three standard sizes only
    expect(cost('gpt-image-2', '16:9 medium')).toBeUndefined();
    expect(cost('gpt-image-2.6-sunburst', '1:1 max')).toBeCloseTo(0.21072, 5);
    expect(cost('gpt-image-2.5-flare', '3:2 low')).toBeCloseTo(0.00474, 5);
    // Shut down, or not in the table: no price rather than another model's
    for (const model of ['gpt-image-1', 'gpt-image-1.5', 'gpt-image-1-mini', 'gpt-image-9']) expect(cost(model, '1:1 medium')).toBeUndefined();
  });
  it('builds the body, with n for the images made in one request', async () => {
    expect(buildOpenAIImageBody(params({ model: 'gpt-image-2', resolution: 'low', format: 'webp' }), 2)).toEqual({ model: 'gpt-image-2', prompt: '猫', n: 2, size: '1024x1024', quality: 'low', output_format: 'webp' });
    const { t, calls } = recorder(() => ({ data: [{ b64_json: png }, { b64_json: png }] }));
    const r = await openaiImageProvider.generate(params({ model: 'gpt-image-2', variants: 2 }), undefined, { config: cfg('https://oa/v1'), settings: {}, auth: { keyId: 'openai' }, transport: t });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://oa/v1/images/generations');
    expect(r.images).toHaveLength(2);
  });
});

describe('Together image provider', () => {
  it("offers each FLUX model what the parameters guide's table says it takes, and sends only that", async () => {
    const model = (id: string) => mapTogetherImageModel({ id, type: 'image' })!;
    expect(model('black-forest-labs/FLUX.1-schnell')).toMatchObject({ options: ['seed', 'negativePrompt'], extras: [{ key: 'steps', max: 12, default: 4 }] });
    expect(model('black-forest-labs/FLUX.2-flex')).toMatchObject({ options: ['seed'], extras: [{ key: 'steps', default: 20 }, { key: 'guidance', default: 3.5 }] });
    expect(model('black-forest-labs/FLUX.2-pro').extras).toBeUndefined();
    expect(model('ByteDance-Seed/Seedream-4.0').options).toBeUndefined();
    const { t, calls } = recorder(() => ({ data: [{ b64_json: png }] }));
    const send = (id: string, extra?: object) =>
      togetherImageProvider.generate(params({ model: id, seed: 7, negativePrompt: 'dogs', extra }), model(id), { config: cfg('https://tg/v1'), settings: {}, auth: undefined, transport: t });
    await send('black-forest-labs/FLUX.1-schnell', { steps: 6 });
    expect(calls[0]!.body).toMatchObject({ seed: 7, negative_prompt: 'dogs', steps: 6 });
    await send('black-forest-labs/FLUX.2-dev', { guidance: 5 });
    expect(calls[1]!.body).toMatchObject({ seed: 7, guidance_scale: 5 });
    expect(calls[1]!.body).not.toHaveProperty('negative_prompt');
    await send('ByteDance-Seed/Seedream-4.0');
    expect(calls[2]!.body).not.toHaveProperty('seed');
  });
});

describe('image sizes', () => {
  const m = mapOpenAIImageModel({ id: 'gpt-image-2' })!;
  it('finds a size by id, by aspect ratio and tier, by aspect in the default tier, else the default', () => {
    expect(sizeOf(m, { size: '3:2 low' })?.id).toBe('3:2 low');
    expect(sizeOf(m, { aspectRatio: '2:3', resolution: 'high' })?.id).toBe('2:3 high');
    // A tier of another model (Venice's "2K") falls back to this model's default tier
    expect(sizeOf(m, { size: '2:3 2K', aspectRatio: '2:3', resolution: '2K' })?.id).toBe('2:3 medium');
    expect(sizeOf(m, { aspectRatio: '21:9' })?.id).toBe('1:1 medium');
  });
});

describe('reference images a model takes in, read from its list', () => {
  const byId = <T extends { id: string }>(list: (T | null)[]) => new Map(list.filter((m): m is T => !!m).map((m) => [m.id, m]));
  it('Venice: edit models need content references (their own count, else 3, 1 when they cannot combine); some image models take style references', () => {
    const edit = byId(lists.veniceInpaint.map((r) => mapImageModel(r)));
    expect(edit.get('gpt-image-2-edit')).toMatchObject({ references: { content: { max: 16, required: true } }, pricing: { generation: 0.34, perReference: { usd: near(0.0092), included: 1 } } });
    expect(edit.get('gpt-image-2-edit')?.constraints.sizes.find((s) => s.id === '1:1 2K')?.price).toBe(0.52);
    expect(edit.get('seedream-v5-5-edit')?.pricing.perReference).toMatchObject({ included: 0 });
    expect(edit.get('firered-image-edit')).toMatchObject({ references: { content: { max: 3 } }, constraints: { defaultSize: 'auto' } });
    expect(edit.get('luma-uni-1-edit')?.references).toEqual({ content: { max: 1, required: true } });
    const image = byId(lists.veniceImage.map((r) => mapImageModel(r)));
    expect(image.get('krea-v2-large')?.references).toEqual({ style: { max: 3, strength: true } });
    expect(image.get('luma-uni-1')?.references).toEqual({ style: { max: 3 } });
  });
  it('OpenRouter: the input_references range (a minimum of one: it needs one); a price per input image from the endpoints', () => {
    const m = byId(lists.openrouter.map((r) => mapOpenRouterImageModel(r)));
    expect(m.get('bytedance-seed/seedream-5-5')?.references).toEqual({ content: { max: 10 } });
    expect(m.get('krea/k3-edit')?.references).toEqual({ content: { max: 8, required: true } });
    expect(m.get('recraft/recraft-v4.1-flash')?.references).toBeUndefined();
    expect(pricingFromEndpoints(lists.openrouterEndpoints['bytedance-seed/seedream-5-5'])).toEqual({ generation: 0.02, perReference: { usd: 0.008, included: 0 } });
    // By size: not known before
    expect(pricingFromEndpoints(lists.openrouterEndpoints['black-forest-labs/flux.2-flex'])).toEqual({ referencesUnpriced: true });
  });
  it('NanoGPT: image_to_image with its count, style-reference models, those that need an image, and prices with references', () => {
    const m = byId(lists.nanogpt.map((r) => mapNanoImageModel(r)));
    expect(m.get('nano-banana-2')?.references).toEqual({ content: { max: 14 } });
    // No price with references in the list: what they add is unknown, not nothing
    expect(m.get('nano-banana-2')?.pricing).toEqual({ referencesUnpriced: true });
    expect(m.get('qwen-image-2.1/edit')?.pricing).toEqual({ referencesUnpriced: true });
    expect(m.get('flux-2-flex')?.references).toBeUndefined();
    expect(m.get('flux-2-flex')?.pricing).toEqual({});
    expect(m.get('recraft-ai/recraft-v4-style/text-to-image')?.references).toEqual({ style: { max: 10 } });
    expect(m.get('flux-2-flex-image-to-image')).toMatchObject({ references: { content: { max: 1, required: true } }, pricing: { withReferences: 0.12 } });
    expect(m.get('qwen-image-2.1/edit')?.references).toEqual({ content: { max: 10, required: true } });
  });
  it('OpenAI and Gemini: by id, with what references cost unknown (billed by tokens)', () => {
    expect(mapOpenAIImageModel({ id: 'gpt-image-2' })).toMatchObject({ references: { content: { max: 16 } }, pricing: { referencesUnpriced: true } });
    const gemini = (id: string) => mapGeminiImageModel({ name: `models/${id}`, supportedGenerationMethods: ['generateContent'] })!;
    expect(gemini('gemini-2.5-flash-image')).toMatchObject({ references: { content: { max: 3 } }, pricing: { generation: 0.039, referencesUnpriced: true } });
    expect(gemini('gemini-3-pro-image').references).toEqual({ content: { max: 14 } });
  });
});

describe('requests made from reference images', () => {
  const ref = (type = 'image/png') => ({ image: new Blob(['abc'], { type }), role: 'content' as const });
  const data = 'data:image/png;base64,YWJj';
  it('OpenAI: GPT Image takes them at /images/edits as data: URLs, with n, size and quality', async () => {
    const m = mapOpenAIImageModel({ id: 'gpt-image-2' })!;
    const { t, calls } = recorder(() => ({ data: [{ b64_json: png }, { b64_json: png }] }));
    await openaiImageProvider.generate(params({ model: 'gpt-image-2', variants: 2, size: '3:2 high' }), m, { config: cfg('https://oa/v1'), settings: {}, auth: { keyId: 'openai' }, transport: t }, [ref(), ref('image/webp')]);
    expect(calls[0]!.url).toBe('https://oa/v1/images/edits');
    expect(calls[0]!.body).toMatchObject({ model: 'gpt-image-2', n: 2, size: '1536x1024', quality: 'high', images: [{ image_url: data }, { image_url: 'data:image/webp;base64,YWJj' }] });
    expect(calls[0]!.body).not.toHaveProperty('store');
  });
  it('OpenAI: is told not to keep an edit, for the model whose edits it keeps', async () => {
    const m = mapOpenAIImageModel({ id: 'gpt-image-2.6-sunburst' })!;
    const { t, calls } = recorder(() => ({ data: [{ b64_json: png }] }));
    await openaiImageProvider.generate(params({ model: m.id }), m, { config: cfg('https://oa/v1'), settings: {}, auth: { keyId: 'openai' }, transport: t }, [ref()]);
    expect(calls[0]!.body).toMatchObject({ store: false });
  });
  it('Gemini: inline before the prompt, in order', () => {
    const body = buildGeminiImageBody(params({ model: 'gemini-3-pro-image' }), undefined, undefined, [{ mimeType: 'image/png', data: 'AA' }, { mimeType: 'image/jpeg', data: 'BB' }]);
    expect(fieldsOf(listOf(body.contents)[0]).parts).toEqual([{ inlineData: { mimeType: 'image/png', data: 'AA' } }, { inlineData: { mimeType: 'image/jpeg', data: 'BB' } }, { text: '猫' }]);
  });
  it('OpenRouter: as input_references in every request', async () => {
    const { t, calls } = recorder(() => ({ data: [{ b64_json: png }] }));
    await openrouterImageProvider.generate(params({ model: 'a/b', variants: 2 }), undefined, { config: cfg('https://or/api/v1'), settings: {}, auth: undefined, transport: t }, [ref(), ref()]);
    expect(calls).toHaveLength(2);
    for (const c of calls) expect(c.body.input_references).toEqual([{ type: 'image_url', image_url: { url: data } }, { type: 'image_url', image_url: { url: data } }]);
  });
  it('NanoGPT: one as imageDataUrl, several as imageDataUrls, strength only for a model that takes it', async () => {
    const nano = (sp: Record<string, unknown> = {}) => mapNanoImageModel({ id: 'm', architecture: { input_modalities: ['text', 'image'] }, capabilities: { image_to_image: true }, supported_parameters: { max_input_images: 4, ...sp } })!;
    const { t, calls } = recorder(() => ({ data: [{ b64_json: png }] }));
    const ctx = { config: cfg('https://nano/api/v1'), settings: {}, auth: undefined, transport: t };
    const { nanogptImageProvider } = await import('./providers/hosts');
    await nanogptImageProvider.generate(params({ strength: 0.3 }), nano(), ctx, [ref()]);
    await nanogptImageProvider.generate(params({ strength: 0.3 }), nano({ strength: { type: 'number' } }), ctx, [ref(), ref()]);
    expect(calls[0]!.body).toMatchObject({ imageDataUrl: data });
    expect(calls[0]!.body).not.toHaveProperty('strength');
    expect(calls[1]!.body).toMatchObject({ imageDataUrls: [data, data], strength: 0.3 });
  });
  it('estimates what references add: a price with references, those beyond the included ones; unknown ones are flagged', () => {
    const cost = generationCost;
    const refs = (n: number) => Array.from({ length: n }, (_, i) => ({ fileId: `f${i}`, role: 'content' as const }));
    const venice = mapImageModel(lists.veniceInpaint[0])!;
    expect(cost(params({ size: '1:1 1K', references: refs(3), variants: 2 }), venice)).toBeCloseTo((0.34 + 2 * 0.0092) * 2);
    const nano = mapNanoImageModel(lists.nanogpt[3])!;
    expect(cost(params({ references: refs(1) }), nano)).toBeCloseTo(0.12);
    const gpt = mapOpenAIImageModel({ id: 'gpt-image-2' })!;
    expect(unpriced(params({ references: refs(1) }), gpt)).toBe(true);
    expect(unpriced(params(), gpt)).toBe(false);
  });
  it('says why a model cannot take the references attached', () => {
    const venice = mapImageModel(lists.veniceInpaint[3])!;
    expect(referenceTrouble(venice, 2)?.message).toBe('このモデルは参照画像を 1 枚まで使えます。');
    expect(referenceTrouble(venice, 0)?.message).toBe('このモデルには参照画像が要ります。');
    const none = mapNanoImageModel(lists.nanogpt[1])!;
    expect(referenceTrouble(none, 1)?.message).toBe('このモデルは参照画像を使えません。');
    expect(referenceTrouble(none, 0)).toBeUndefined();
  });
});

describe("a model's own settings, read from its list", () => {
  const byId = <T extends { id: string }>(list: (T | null)[]) => new Map(list.filter((m): m is T => !!m).map((m) => [m.id, m]));
  const venice = byId(lists.veniceImage.map((r) => mapImageModel(r)));
  it('Venice: steps, quality levels priced by resolution, a transparent background, the prompt optimization; edit models take no steps', () => {
    const gpt = venice.get('gpt-image-2')!;
    expect(gpt.extras).toEqual([
      { key: 'steps', kind: 'range', min: 1, max: 50, step: 1, default: 20 },
      { key: 'quality', kind: 'choice', values: ['low', 'medium', 'high'], default: 'high', prices: { high: { '1K': 0.26, '2K': 0.5, '4K': 0.83 }, low: { '1K': 0.02, '2K': 0.03, '4K': 0.05 }, medium: { '1K': 0.07, '2K': 0.13, '4K': 0.21 } } }
    ]);
    expect(venice.get('seedream-v5-5')?.extras).toContainEqual({ key: 'background', kind: 'choice', values: ['transparent'] });
    expect(venice.get('qwen-image-3')?.extras).toContainEqual({ key: 'promptRewrite', kind: 'switch', default: true });
    expect(venice.get('krea-v2-large')?.extras).toEqual([{ key: 'steps', kind: 'range', min: 1, max: 50, step: 1, default: 20 }]);
    const edit = mapImageModel(lists.veniceInpaint[0])!;
    expect(edit.extras?.map((s) => s.key)).toEqual(['quality']);
    // The quality chosen sets the price of the size's tier
    expect(generationCost(params({ size: '1:1 2K' }), gpt)).toBeCloseTo(0.5);
    expect(generationCost(params({ size: '1:1 2K', extra: { quality: 'low' }, variants: 2 }), gpt)).toBeCloseTo(0.06);
  });
  it('Venice: sends them in each endpoint\'s words, steps only to /image/generate', () => {
    const extra = { steps: 30, quality: 'low', background: 'transparent', promptRewrite: false };
    expect(buildGenerateBody(params({ extra }), venice.get('gpt-image-2'))).toMatchObject({ steps: 30, quality: 'low', transparent_background: true, disable_prompt_optimization_thinking: true });
    const edit = buildMultiEditBody(params({ extra }), mapImageModel(lists.veniceInpaint[0])!, ['AA']);
    expect(edit).toMatchObject({ quality: 'low', transparent_background: true, disable_prompt_optimization_thinking: true });
    expect(edit).not.toHaveProperty('steps');
    expect(buildGenerateBody(params(), venice.get('gpt-image-2'))).not.toHaveProperty('steps');
  });
  it('NanoGPT: steps, guidance, quality, background and prompt expansion where a model lists them', async () => {
    const nano = byId(lists.nanogpt.map((r) => mapNanoImageModel(r)));
    expect(nano.get('moss-image')?.extras).toEqual([
      { key: 'steps', kind: 'range', min: 1, max: 100, step: 1, default: 50 },
      { key: 'guidance', kind: 'range', min: 0, max: 10, step: 0.5, default: 3 },
      { key: 'promptRewrite', kind: 'switch', default: true }
    ]);
    expect(nano.get('kitani/morgana-v1.2')?.extras).toEqual([{ key: 'quality', kind: 'choice', values: ['low', 'medium', 'high'], default: 'medium' }]);
    expect(nano.get('nano-banana-2')?.extras).toBeUndefined();
    expect(mapNanoImageModel({ id: 'g', architecture: { input_modalities: ['text'] }, supported_parameters: { background: ['auto', 'opaque', 'transparent'] } })?.extras).toEqual([{ key: 'background', kind: 'choice', values: ['opaque', 'transparent'] }]);
    const { t, calls } = recorder(() => ({ data: [{ b64_json: png }] }));
    await nanogptImageProvider.generate(params({ extra: { steps: 20, guidance: 6.5, quality: 'high', background: 'transparent', promptRewrite: false } }), nano.get('moss-image'), { config: cfg('https://nano/api/v1'), settings: {}, auth: undefined, transport: t });
    expect(calls[0]!.body).toMatchObject({ num_inference_steps: 20, guidance_scale: 6.5, quality: 'high', background: 'transparent', enable_prompt_expansion: false });
  });
  it('OpenRouter: quality and background levels (auto leaves them to the model), compression for JPEG and WebP', async () => {
    const m = byId(lists.openrouter.map((r) => mapOpenRouterImageModel(r)));
    expect(m.get('openai/gpt-image-2.5-flare')?.extras).toEqual([
      { key: 'quality', kind: 'choice', values: ['low', 'medium', 'high', 'xhigh', 'max'] },
      { key: 'background', kind: 'choice', values: ['transparent', 'opaque'] },
      { key: 'compression', kind: 'range', min: 0, max: 100, step: 5, default: 100, formats: ['jpeg', 'webp'] }
    ]);
    expect(m.get('krea/k3-edit')?.extras).toBeUndefined();
    const { t, calls } = recorder(() => ({ data: [{ b64_json: png }] }));
    await openrouterImageProvider.generate(params({ extra: { quality: 'xhigh', background: 'transparent', compression: 80 } }), undefined, { config: cfg('https://or/api/v1'), settings: {}, auth: undefined, transport: t });
    expect(calls[0]!.body).toMatchObject({ quality: 'xhigh', background: 'transparent', output_compression: 80 });
  });
  it('OpenAI: background (none on gpt-image-2), compression and moderation', async () => {
    expect(mapOpenAIImageModel({ id: 'gpt-image-2' })?.extras?.map((s) => s.key)).toEqual(['compression', 'moderation']);
    const later = mapOpenAIImageModel({ id: 'gpt-image-2.6-flare' })!;
    expect(later.extras?.map((s) => s.key)).toEqual(['background', 'compression', 'moderation']);
    const extra = { background: 'transparent', compression: 70, moderation: 'low' };
    expect(buildOpenAIImageBody(params({ model: 'gpt-image-2.6-flare', extra }), 1, later)).toMatchObject({ background: 'transparent', output_compression: 70, moderation: 'low' });
    const { t, calls } = recorder(() => ({ data: [{ b64_json: png }] }));
    await openaiImageProvider.generate(params({ model: 'gpt-image-2.6-flare', extra }), later, { config: cfg('https://oa/v1'), settings: {}, auth: { keyId: 'openai' }, transport: t }, [{ image: new Blob(['abc'], { type: 'image/png' }), role: 'content' }]);
    expect(calls[0]!.body).toMatchObject({ moderation: 'low' });
    expect(calls[0]!.body).not.toHaveProperty('input_fidelity');
  });
  it('a request keeps only what its model takes, what applies to it, and what differs from the default', () => {
    const m = mapOpenAIImageModel({ id: 'gpt-image-2.6-flare' })!;
    expect(extrasFor(m, { compression: 70, moderation: 'low', steps: 30 }, { format: 'webp' })).toEqual({ compression: 70, moderation: 'low' });
    // Compression is for JPEG and WebP; the default and values the model does not take are left out
    expect(extrasFor(m, { compression: 70, moderation: 'auto' }, { format: 'png' })).toBeUndefined();
    expect(extrasFor(m, { compression: 170, background: 'green' }, { format: 'webp' })).toBeUndefined();
    expect(extrasFor(undefined, { compression: 70 }, { format: 'webp' })).toBeUndefined();
  });
});

describe('fitting a reference image to a provider', () => {
  it('keeps its shape within the pixels, never under the minimum, and smaller when shrunk', () => {
    expect(fitSize(4000, 3000, { pixels: 3_000_000 })).toEqual({ width: 2000, height: 1500 });
    expect(fitSize(800, 600, { pixels: 3_000_000 })).toEqual({ width: 800, height: 600 });
    expect(fitSize(100, 100, { pixels: 1e6, minPixels: 65_536 })).toEqual({ width: 256, height: 256 });
    expect(fitSize(800, 600, { pixels: 3_000_000 }, 0.25)).toEqual({ width: 400, height: 300 });
  });
});

describe("what a provider's list says of a model", () => {
  it('is kept as its marks and its date: Venice by traits and its recommended set, NanoGPT by its featured rows', () => {
    const venice = (spec: object, created?: number) => mapImageModel({ id: 'x', created, model_spec: { constraints: {}, ...spec } });
    expect(venice({ traits: ['highest_quality', 'default'], model_sets: ['venice_recommendations'] })?.marks).toEqual(['highest quality', 'recommended']);
    expect(venice({ traits: ['default'] })?.marks).toBeUndefined();
    expect(venice({}, 1_776_729_600)?.releasedAt).toBe(1_776_729_600_000);
    const featured = lists.nanogpt.find((m) => m.category === 'Featured');
    expect(mapNanoImageModel(featured)?.marks).toEqual(['featured']);
    expect(mapNanoImageModel(lists.nanogpt.find((m) => m.category !== 'Featured'))?.marks).toBeUndefined();
  });
});
