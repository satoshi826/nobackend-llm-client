// List prices for providers whose model list has none (Anthropic, Gemini, OpenAI, DeepSeek, Groq).
// Two lists have them: the table here, copied by hand from the providers' official pricing pages (sources below), and
// what the app read from models.dev when the user asked for the lists again (read-prices.on-use.ts). Of a model in both,
// the newer list's price is taken. Prices change: update the table and PRICE_LIST_DATE together. Models in neither stay
// without a price ("unknown"), never a guess.
//
// Simplifications (the estimate is a guide, not a bill):
// - Only the base tier: prompts above 200k / 272k tokens (Gemini Pro, OpenAI) and Claude Haiku 5.5 above 100k
//   cost more than shown.
// - DeepSeek: the peak price (off-peak is half), so the estimate errs high. Groq: cached input is half the
//   input's price on gpt-oss (its prompt-caching page), and counted in full on models with no cache.
// - Cache writes: Anthropic's 5-minute writes and OpenAI's 30-minute writes (GPT-5.6 and later), 1.25x the input
//   (writeFactor), and Anthropic's writes for an hour, 2x; the other providers here, and OpenAI's earlier models, charge
//   none. OpenAI's cached input on GPT-6.1 and later (0.05x) is in the table as listed.
// - Gemini 4 charges cache writes 1.25x the input from 2027-01-12, but its answers do not say how many tokens were
//   written: the estimate counts them as input.
// - A price that starts on a date (`other`, with `from`) switches on its date.
//
// Sources, fetched 2026-12-23 (OpenAI's prompt-caching guide 2026-12-09):
//   https://platform.claude.com/docs/en/about-claude/pricing
//   https://aistudio.google.com/docs/pricing
//   https://developers.openai.com/api/docs/pricing
//   https://developers.openai.com/api/docs/guides/prompt-caching
//   https://api-docs.deepseek.com/quick_start/pricing
//   https://console.groq.com/docs/models
import type { ModelInfo } from './types';
import { fieldsOf, finiteOf, recordOf, stringOf } from '../parse';

export const PRICE_LIST_DATE = '2026-12-23';

/**
 * [model id, input, cached input (or null), output] in USD per 1M tokens; other: the provider's other price for the
 * model, which starts on a date (from) or holds at some hours only (without). models.dev lists a provider's regular
 * price, so it may give that one while this one is what is charged
 */
type Row = [id: string, input: number, cached: number | null, output: number, other?: { from?: string; input: number; cached: number | null; output: number }];

const TABLE: Record<string, Row[]> = {
  anthropic: [
    ['claude-fable-5-2', 8, 0.2, 40],
    ['claude-mythos-5-2', 8, 0.2, 40],
    ['claude-fable-5-1', 10, 0.25, 50],
    ['claude-mythos-5-1', 10, 0.25, 50],
    ['claude-fable-5', 10, 1, 50],
    ['claude-mythos-5', 10, 1, 50],
    ['claude-opus-5-6', 4, 0.2, 20],
    ['claude-opus-5-5', 4, 0.2, 20],
    ['claude-opus-5', 5, 0.5, 25],
    ['claude-opus-4-8', 5, 0.5, 25],
    ['claude-opus-4-7', 5, 0.5, 25],
    ['claude-opus-4-6', 5, 0.5, 25],
    ['claude-opus-4-5', 5, 0.5, 25],
    ['claude-opus-4-1', 15, 1.5, 75],
    ['claude-opus-4', 15, 1.5, 75],
    ['claude-sonnet-5-6', 2, 0.1, 10],
    ['claude-sonnet-5-5', 2, 0.1, 10],
    ['claude-sonnet-5', 2, 0.2, 10],
    ['claude-sonnet-4-6', 3, 0.3, 15],
    ['claude-sonnet-4-5', 3, 0.3, 15],
    ['claude-sonnet-4', 3, 0.3, 15],
    ['claude-haiku-5-5', 0.1, 0.01, 0.5],
    ['claude-haiku-4-5', 1, 0.1, 5]
  ],
  gemini: [
    ['gemini-4-carbon', 4, 0.2, 20],
    ['gemini-4-argon', 4, 0.2, 20],
    ['gemini-4-neon', 3, 0.15, 15],
    ['gemini-helium', 1.5, 0.075, 7.5],
    ['gemini-4-hydrogen', 1.5, 0.075, 7.5],
    ['gemini-3.8-flash', 0.75, 0.075, 3.75, { from: '2027-01-01', input: 1.5, cached: 0.15, output: 7.5 }],
    ['gemini-3.6-flash', 0.75, 0.075, 3.75, { from: '2027-01-01', input: 1.5, cached: 0.15, output: 7.5 }],
    ['gemini-3.5-flash-lite', 0.3, 0.03, 2.5],
    ['gemini-3.1-flash-lite', 0.25, 0.025, 1.5],
    ['gemini-3.1-pro-preview', 2, 0.2, 12],
    ['gemini-3-flash-preview', 0.5, 0.05, 3],
    ['gemini-2.5-pro', 1.25, 0.125, 10],
    ['gemini-2.5-flash', 0.3, 0.03, 2.5],
    ['gemini-2.5-flash-lite', 0.1, 0.01, 0.4],
    // Gemma: free tier only
    ['gemma-4-31b-it', 0, null, 0],
    ['gemma-4-26b-a4b-it', 0, null, 0]
  ],
  openai: [
    ['gpt-6.3-astra', 8, 0.4, 40],
    ['gpt-6.2-astra', 8, 0.4, 40],
    ['gpt-6.2-sol', 2, 0.1, 10],
    ['gpt-6.1-sol', 2, 0.1, 10],
    ['gpt-6.1-terra', 1, 0.05, 5],
    ['gpt-6-astra', 10, 1, 50],
    ['gpt-6-sol', 2, 0.2, 10],
    ['gpt-6-luna', 0.1, 0.01, 0.5],
    ['gpt-5.6-sol', 5, 0.5, 30],
    ['gpt-5.6-terra', 2, 0.2, 12],
    ['gpt-5.6-luna', 0.2, 0.02, 1.2],
    ['gpt-5.5-pro', 30, null, 180],
    ['gpt-5.5', 5, 0.5, 30],
    ['gpt-5.4-pro', 30, null, 180],
    ['gpt-5.4-mini', 0.75, 0.075, 4.5],
    ['gpt-5.4-nano', 0.2, 0.02, 1.25],
    ['gpt-5.4', 2.5, 0.25, 15],
    ['gpt-5.3-codex', 1.75, 0.175, 14],
    ['gpt-5.2-pro', 21, null, 168],
    ['gpt-5.2', 1.75, 0.175, 14],
    ['gpt-5.1', 1.25, 0.125, 10],
    ['gpt-5-pro', 15, null, 120],
    ['gpt-5-mini', 0.25, 0.025, 2],
    ['gpt-5-nano', 0.05, 0.005, 0.4],
    ['gpt-5', 1.25, 0.125, 10],
    ['gpt-4.1-mini', 0.4, 0.1, 1.6],
    ['gpt-4.1', 2, 0.5, 8],
    ['gpt-4o-mini', 0.15, 0.075, 0.6],
    ['gpt-4o', 2.5, 1.25, 10],
    ['o3-pro', 20, null, 80],
    ['o3', 2, 0.5, 8],
    ['chat-latest', 5, 0.5, 30]
  ],
  deepseek: [
    // other: off-peak
    ['deepseek-flash', 0.3, 0.006, 1.2, { input: 0.15, cached: 0.003, output: 0.6 }],
    ['deepseek-v4-flash', 0.3, 0.006, 1.2, { input: 0.15, cached: 0.003, output: 0.6 }],
    ['deepseek-v4-pro', 1.32, 0.044, 3.96, { input: 0.66, cached: 0.022, output: 1.98 }]
  ],
  groq: [
    ['openai/gpt-oss-120b', 0.33, 0.165, 0.71],
    ['openai/gpt-oss-20b', 0.17, 0.085, 0.36],
    ['openai/gpt-oss-safeguard-20b', 0.17, 0.085, 0.36],
    ['qwen/qwen3.8-27b', 0.8, null, 4]
  ]
};

/** What writing to the prompt cache costs, as a multiple of the input price, where it costs more than input */
const writeFactor = (presetId: string, modelId: string): number | undefined =>
  presetId === 'anthropic' || (presetId === 'openai' && /^gpt-(5\.([6-9]|\d{2})|([6-9]|\d{2})(\.\d+)?)-/.test(modelId)) ? 1.25 : undefined;

/** What a write kept for an hour costs, as a multiple of the input price (models.dev lists the 5-minute write only) */
const HOUR_WRITE_FACTOR = 2;
const hourWrite = (presetId: string, input: number) => (presetId === 'anthropic' ? { cacheWriteHourPerMTok: input * HOUR_WRITE_FACTOR } : {});

/** A price read from models.dev, in USD per 1M tokens; cached, write: input read from and written to the prompt cache, where priced apart */
export interface ReadPrice {
  input: number;
  output: number;
  cached?: number;
  write?: number;
}

/** What was read from models.dev: the day (YYYY-MM-DD), and the prices by provider and model */
export interface ReadPrices {
  date: string;
  prices: Record<string, Record<string, ReadPrice>>;
}

/** Dearer than any model by far: a price above it is a mistake in the list */
const MOST_USD_PER_MTOK = 1000;
const usdOf = (v: unknown): number | undefined => {
  const n = finiteOf(v);
  return n !== undefined && n >= 0 && n <= MOST_USD_PER_MTOK ? n : undefined;
};

/** A price from outside: none without a sound input and output price; a cache price that is not sound is left out */
function readPriceOf(v: unknown): ReadPrice | undefined {
  const f = fieldsOf(v);
  const [input, output, cached, write] = [f.input, f.output, f.cached, f.write].map(usdOf);
  if (input === undefined || output === undefined) return undefined;
  return { input, output, ...(cached !== undefined ? { cached } : {}), ...(write !== undefined ? { write } : {}) };
}

/** The prices, as just read (read-prices.on-use.ts) or as kept; undefined when there is none */
export function readPricesOf(v: unknown): ReadPrices | undefined {
  const f = fieldsOf(v);
  const date = stringOf(f.date);
  const prices = recordOf(f.prices, (models) => recordOf(models, readPriceOf));
  const some = Object.values(prices).some((models) => Object.keys(models).length);
  return some && date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? { date, prices } : undefined;
}

/** Whether a provider's model list has no prices, so that they come from the lists here */
export const needsListPrices = (presetId: string) => Object.hasOwn(TABLE, presetId);

/** Today as the lists are dated (YYYY-MM-DD) */
export const priceDay = () => new Date().toISOString().slice(0, 10);

/** A dated snapshot of a model: claude-haiku-4-5-20251001, gpt-4o-2024-08-06 */
const SNAPSHOT = /-(\d{8}|\d{4}-\d{2}-\d{2})$/;

/** The list price of a model on a day, or undefined when neither list has it */
export function listPrice(presetId: string, modelId: string, read?: ReadPrices, today = priceDay()): ModelInfo['pricing'] | undefined {
  const undated = modelId.replace(SNAPSHOT, '');
  const row = TABLE[presetId]?.find(([id]) => id === modelId || id === undated);
  const models = read?.prices[presetId];
  const theirs = models?.[modelId] ?? models?.[undated];
  const theirPrice: ModelInfo['pricing'] =
    read && theirs
      ? {
          inputPerMTok: theirs.input,
          outputPerMTok: theirs.output,
          ...(theirs.cached !== undefined ? { cachedInputPerMTok: theirs.cached } : {}),
          ...(theirs.write !== undefined ? { cacheWritePerMTok: theirs.write } : {}),
          ...hourWrite(presetId, theirs.input),
          currency: 'USD',
          listedAt: read.date,
          listedBy: 'models.dev'
        }
      : undefined;
  if (!row) return theirPrice;
  const [, input, cached, output, other] = row;
  const started = !!other?.from && today >= other.from;
  // The row's other price, while it is not the one charged, says nothing new
  const known = !started && theirs?.input === other?.input && theirs?.output === other?.output;
  if (read && read.date > PRICE_LIST_DATE && theirPrice && !known) return theirPrice;
  const p = started ? other : { input, cached, output };
  const write = writeFactor(presetId, modelId);
  return {
    inputPerMTok: p.input,
    outputPerMTok: p.output,
    ...(p.cached != null ? { cachedInputPerMTok: p.cached } : {}),
    ...(write ? { cacheWritePerMTok: p.input * write } : {}),
    ...hourWrite(presetId, p.input),
    currency: 'USD',
    listedAt: PRICE_LIST_DATE
  };
}

/** Fill in list prices for models whose list entry has none */
export function withListPrices(list: ModelInfo[], read?: ReadPrices, today?: string): ModelInfo[] {
  return list.map((m) => {
    if (m.pricing && (m.pricing.inputPerMTok != null || m.pricing.outputPerMTok != null) && !m.pricing.listedAt) return m;
    const p = listPrice(m.providerId, m.id, read, today);
    return p ? { ...m, pricing: p } : m;
  });
}
