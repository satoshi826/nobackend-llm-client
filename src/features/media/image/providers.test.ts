// Image providers other than Venice: model mapping, request bodies, costs
import { describe, expect, it } from 'vitest';
import { buildOpenRouterEditBody, mapOpenRouterImageModel, openrouterImageProvider, pricingFromEndpoints } from './providers/openrouter';
import { mapImageModel } from './providers/venice';
import { mapNanoImageModel } from './providers/hosts';
import lists from './fixtures/model-lists.json';
import { buildGeminiEditBody, buildGeminiImageBody, geminiImageProvider, mapGeminiImageModel } from './providers/gemini';
import { buildOpenAIEditBody, buildOpenAIImageBody, mapOpenAIImageModel, openAISize, openaiImageProvider } from './providers/openai';
import { generationCost, hasOption, referencesUnpriced as unpriced, referenceTrouble, sizeOf } from './providers/common';
import { fitSize } from './fit';
import type { ImageParams } from '../../../lib/db/schema';
import type { Transport } from '../../../lib/providers/types';
import type { Connection } from '../connection';

const params = (extra: Partial<ImageParams> = {}): ImageParams => ({ op: 'generate', providerId: 'x', model: 'm', prompt: '猫', variants: 1, safeMode: false, format: 'png', ...extra });
const png = 'iVBORw0KGgo=';
const cfg = (baseUrl: string): Connection => ({ id: 'p', baseUrl });
function recorder(reply: (url: string, body: any) => unknown) {
  const calls: { url: string; body: any; auth: unknown }[] = [];
  const t: Transport = {
    async fetch(url, init, auth) {
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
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
    const r = await openrouterImageProvider.generate(params({ providerId: 'openrouter', model: 'a/b', variants: 2, aspectRatio: '16:9', seed: 7 }), undefined, { config: cfg('https://or/api/v1'), auth: { keyId: 'openrouter' }, transport: t });
    expect(calls.map((c) => c.url)).toEqual(['https://or/api/v1/images', 'https://or/api/v1/images']);
    expect(calls[0].body).toMatchObject({ model: 'a/b', prompt: '猫', response_format: 'b64_json', aspect_ratio: '16:9', seed: 7 });
    expect(calls[1].body.seed).toBe(8);
    expect(r.images).toHaveLength(2);
    expect(r.costUsd).toBeCloseTo(0.08);
  });
});

describe('Gemini image provider', () => {
  it('lists only image models, with sizes on Gemini 3', () => {
    expect(mapGeminiImageModel({ name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] })).toBeNull();
    const flash = mapGeminiImageModel({ name: 'models/gemini-2.5-flash-image', displayName: 'Flash Image', supportedGenerationMethods: ['generateContent'] })!;
    expect(flash.constraints.sizes.every((s) => !s.tier)).toBe(true);
    expect(flash.pricing.generation).toBe(0.039);
    const pro = mapGeminiImageModel({ name: 'models/gemini-3-pro-image-preview', supportedGenerationMethods: ['generateContent'] })!;
    expect(pro.constraints.sizes.filter((s) => s.aspect === '1:1').map((s) => s.tier)).toEqual(['1K', '2K', '4K']);
    expect(generationCost(params({ model: pro.id, size: '16:9 4K', variants: 2 }), pro)).toBeCloseTo(0.48);
  });
  it('asks for images only, with aspect ratio, size and seed', () => {
    expect(buildGeminiImageBody(params({ model: 'gemini-3-pro-image', aspectRatio: '16:9', resolution: '2K' }), 5)).toEqual({
      contents: [{ role: 'user', parts: [{ text: '猫' }] }],
      generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '16:9', imageSize: '2K' }, seed: 5 }
    });
    expect((buildGeminiImageBody(params({ model: 'gemini-2.5-flash-image', resolution: '2K' })) as any).generationConfig.imageConfig).toBeUndefined();
  });
  it('skips thought images', async () => {
    const { t } = recorder(() => ({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: png }, thought: true }, { inlineData: { mimeType: 'image/png', data: png } }] } }] }));
    const r = await geminiImageProvider.generate(params({ model: 'gemini-2.5-flash-image' }), undefined, { config: cfg('https://g/v1beta'), auth: { keyId: 'gemini' }, transport: t });
    expect(r.images).toHaveLength(1);
  });
});

describe('OpenAI image provider', () => {
  it('maps GPT Image and DALL·E 3 and ignores other models', () => {
    expect(mapOpenAIImageModel({ id: 'gpt-4o' })).toBeNull();
    const gpt = mapOpenAIImageModel({ id: 'gpt-image-1' })!;
    expect([...new Set(gpt.constraints.sizes.map((s) => s.aspect))]).toEqual(['1:1', '3:2', '2:3']);
    expect(gpt.constraints).toMatchObject({ defaultSize: '1:1 medium', tierLabel: 'quality' });
    expect(
      mapOpenAIImageModel({ id: 'dall-e-3' })
        ?.constraints.sizes.filter((s) => s.aspect === '1:1')
        .map((s) => s.tier)
    ).toEqual(['standard', 'hd']);
  });
  it('maps aspect ratios to sizes', () => {
    const gpt = mapOpenAIImageModel({ id: 'gpt-image-1' })!;
    expect(openAISize(params({ model: 'gpt-image-1', size: '3:2 high' }), gpt)).toEqual({ size: '1536x1024', quality: 'high' });
    expect(openAISize(params({ model: 'dall-e-3', aspectRatio: '9:16' })).size).toBe('1024x1792');
  });
  it('prices the current GPT Image models from the table, and leaves the others unknown', () => {
    const cost = (model: string, size: string) => generationCost(params({ model, size }), mapOpenAIImageModel({ id: model })!);
    expect(generationCost(params({ model: 'gpt-image-2', size: '1:1 high', variants: 2 }), mapOpenAIImageModel({ id: 'gpt-image-2' })!)).toBeCloseTo(0.422);
    expect(cost('gpt-image-2', '3:2 low')).toBeCloseTo(0.005);
    expect(cost('gpt-image-2-2026-04-21', '2:3 medium')).toBeCloseTo(0.041);
    expect(cost('gpt-image-1.5', '1:1 medium')).toBeCloseTo(0.034);
    expect(cost('gpt-image-1-mini', '3:2 high')).toBeCloseTo(0.052);
    // Priced only per token, or shut down: no price rather than another model's
    for (const model of ['gpt-image-2.6-sunburst', 'gpt-image-2.5-flare', 'gpt-image-1', 'gpt-image-9']) expect(cost(model, '1:1 medium')).toBeUndefined();
  });
  it('builds the body (n for GPT Image, b64_json for DALL·E 3)', async () => {
    expect(buildOpenAIImageBody(params({ model: 'gpt-image-1', resolution: 'low', format: 'webp' }), 2)).toEqual({ model: 'gpt-image-1', prompt: '猫', n: 2, size: '1024x1024', quality: 'low', output_format: 'webp' });
    expect(buildOpenAIImageBody(params({ model: 'dall-e-3' }), 1)).toMatchObject({ response_format: 'b64_json', n: 1 });
    const { t, calls } = recorder(() => ({ data: [{ b64_json: png }, { b64_json: png }] }));
    const r = await openaiImageProvider.generate(params({ model: 'gpt-image-1', variants: 2 }), undefined, { config: cfg('https://oa/v1'), auth: { keyId: 'openai' }, transport: t });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://oa/v1/images/generations');
    expect(r.images).toHaveLength(2);
  });
});

describe('image sizes', () => {
  const m = mapOpenAIImageModel({ id: 'gpt-image-1' })!;
  it('finds a size by id, by aspect ratio and tier, by aspect in the default tier, else the default', () => {
    expect(sizeOf(m, { size: '3:2 low' })?.id).toBe('3:2 low');
    expect(sizeOf(m, { aspectRatio: '2:3', resolution: 'high' })?.id).toBe('2:3 high');
    // A tier of another model (Venice's "2K") falls back to this model's default tier
    expect(sizeOf(m, { size: '2:3 2K', aspectRatio: '2:3', resolution: '2K' })?.id).toBe('2:3 medium');
    expect(sizeOf(m, { aspectRatio: '16:9' })?.id).toBe('1:1 medium');
  });
});

describe('image editing', () => {
  const png = 'data:image/png;base64,AAAA';
  it('sends the image inside JSON (the key vault sends text bodies only)', () => {
    expect(buildOpenAIEditBody(params({ model: 'gpt-image-1', prompt: '帽子を足す' }), png)).toEqual({ model: 'gpt-image-1', prompt: '帽子を足す', images: [{ image_url: png }], n: 1, output_format: 'png' });
    expect(buildOpenRouterEditBody(params({ model: 'krea/k3-edit' }), png)).toMatchObject({ model: 'krea/k3-edit', input_references: [{ type: 'image_url', image_url: { url: png } }], response_format: 'b64_json' });
    expect(buildGeminiEditBody('明るく', 'image/webp', 'AAAA')).toEqual({ contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/webp', data: 'AAAA' } }, { text: '明るく' }] }], generationConfig: { responseModalities: ['IMAGE'] } });
  });
});

describe('reference images a model takes in, read from its list', () => {
  const byId = <T extends { id: string }>(list: (T | null)[]) => new Map(list.filter((m): m is T => !!m).map((m) => [m.id, m]));
  it('Venice: edit models need content references (their own count, else 3, 1 when they cannot combine); some image models take style references', () => {
    const edit = byId(lists.veniceInpaint.map((r) => mapImageModel(r)));
    expect(edit.get('gpt-image-2-edit')).toMatchObject({ references: { content: { max: 16, required: true } }, pricing: { generation: 0.34, perReference: { usd: expect.closeTo(0.0092), included: 1 } } });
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
    expect(m.get('flux-2-flex')?.references).toBeUndefined();
    expect(m.get('recraft-ai/recraft-v4-style/text-to-image')?.references).toEqual({ style: { max: 10 } });
    expect(m.get('flux-2-flex-image-to-image')).toMatchObject({ references: { content: { max: 1, required: true } }, pricing: { withReferences: 0.12 } });
    expect(m.get('qwen-image-2.1/edit')?.references).toEqual({ content: { max: 10, required: true } });
  });
  it('OpenAI and Gemini: by id, with what references cost unknown (billed by tokens)', () => {
    expect(mapOpenAIImageModel({ id: 'gpt-image-2' })).toMatchObject({ references: { content: { max: 16 } }, pricing: { referencesUnpriced: true } });
    expect(mapOpenAIImageModel({ id: 'dall-e-3' })?.references).toBeUndefined();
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
    await openaiImageProvider.generate(params({ model: 'gpt-image-2', variants: 2, size: '3:2 high' }), m, { config: cfg('https://oa/v1'), auth: { keyId: 'openai' }, transport: t }, [ref(), ref('image/webp')]);
    expect(calls[0].url).toBe('https://oa/v1/images/edits');
    expect(calls[0].body).toMatchObject({ model: 'gpt-image-2', n: 2, size: '1536x1024', quality: 'high', images: [{ image_url: data }, { image_url: 'data:image/webp;base64,YWJj' }] });
  });
  it('Gemini: inline before the prompt, in order', () => {
    const body = buildGeminiImageBody(params({ model: 'gemini-3-pro-image' }), undefined, undefined, [{ mimeType: 'image/png', data: 'AA' }, { mimeType: 'image/jpeg', data: 'BB' }]) as any;
    expect(body.contents[0].parts).toEqual([{ inlineData: { mimeType: 'image/png', data: 'AA' } }, { inlineData: { mimeType: 'image/jpeg', data: 'BB' } }, { text: '猫' }]);
  });
  it('OpenRouter: as input_references in every request', async () => {
    const { t, calls } = recorder(() => ({ data: [{ b64_json: png }] }));
    await openrouterImageProvider.generate(params({ model: 'a/b', variants: 2 }), undefined, { config: cfg('https://or/api/v1'), auth: undefined, transport: t }, [ref(), ref()]);
    expect(calls).toHaveLength(2);
    for (const c of calls) expect(c.body.input_references).toEqual([{ type: 'image_url', image_url: { url: data } }, { type: 'image_url', image_url: { url: data } }]);
  });
  it('NanoGPT: one as imageDataUrl, several as imageDataUrls, strength only for a model that takes it', async () => {
    const nano = (sp: Record<string, unknown> = {}) => mapNanoImageModel({ id: 'm', architecture: { input_modalities: ['text', 'image'] }, capabilities: { image_to_image: true }, supported_parameters: { max_input_images: 4, ...sp } })!;
    const { t, calls } = recorder(() => ({ data: [{ b64_json: png }] }));
    const ctx = { config: cfg('https://nano/api/v1'), auth: undefined, transport: t };
    const { nanogptImageProvider } = await import('./providers/hosts');
    await nanogptImageProvider.generate(params({ strength: 0.3 }), nano(), ctx, [ref()]);
    await nanogptImageProvider.generate(params({ strength: 0.3 }), nano({ strength: { type: 'number' } }), ctx, [ref(), ref()]);
    expect(calls[0].body).toMatchObject({ imageDataUrl: data });
    expect(calls[0].body).not.toHaveProperty('strength');
    expect(calls[1].body).toMatchObject({ imageDataUrls: [data, data], strength: 0.3 });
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
    expect(referenceTrouble(mapOpenAIImageModel({ id: 'dall-e-3' })!, 1)?.message).toBe('このモデルは参照画像を使えません。');
    expect(referenceTrouble(mapOpenAIImageModel({ id: 'dall-e-3' })!, 0)).toBeUndefined();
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
