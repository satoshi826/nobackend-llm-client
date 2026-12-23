// Reads the prices of the providers whose model lists have none (prices.ts) from models.dev, a public list of models
// and their prices (MIT-licensed data). Loaded when the user asks for the model lists again
import { fieldsOf, recordOf } from '../parse';
import { plainTransport } from './transport';

/** The providers under their names there; the models have the ids of the providers' own APIs */
const NAMES = { anthropic: 'anthropic', openai: 'openai', gemini: 'google', deepseek: 'deepseek', groq: 'groq' };

/** The list is about 0.8 MB on the way */
const WAIT_MS = 30_000;

/** What the list says models cost, by provider and model, in the shape readPricesOf (prices.ts) checks. Throws when it cannot be read */
export async function fetchPrices(): Promise<Record<string, Record<string, unknown>>> {
  const base: unknown = import.meta.env.VITE_MODELS_DEV_BASE_URL;
  const res = await plainTransport.fetch(`${typeof base === 'string' && base ? base : 'https://models.dev'}/api.json`, { signal: AbortSignal.timeout(WAIT_MS) });
  if (!res.ok) throw new Error(`models.dev: HTTP ${res.status}`);
  const list = fieldsOf(await res.json());
  return Object.fromEntries(
    Object.entries(NAMES).map(([id, name]) => [
      id,
      recordOf(fieldsOf(list[name]).models, (m) => {
        const cost = fieldsOf(fieldsOf(m).cost);
        return { input: cost.input, output: cost.output, cached: cost.cache_read, write: cost.cache_write };
      })
    ])
  );
}
