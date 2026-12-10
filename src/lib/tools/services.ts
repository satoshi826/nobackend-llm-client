// External services used by tools (other than LLMs). Their keys are kept in the key vault, like LLM providers' keys.
import { t } from './messages';

export interface ToolService {
  id: string;
  label: string;
  baseUrl: string;
  /** The API paths (relative to baseUrl) the app calls with the key: the vault attaches it to no other path */
  paths: string[];
  /** Usable without a key (with limits) */
  keyOptional: boolean;
  keyGuide: string;
}

/** A test build's own address of the service (e.g. the mock), else undefined */
const baseUrlOf = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

export const SERVICES = {
  // label and keyGuide are getters so they follow the current language
  tavily: {
    id: 'tavily',
    get label() {
      return t('tavily.label');
    },
    baseUrl: baseUrlOf(import.meta.env?.VITE_TAVILY_BASE_URL) ?? 'https://api.tavily.com',
    paths: ['search'],
    keyOptional: false,
    get keyGuide() {
      return t('tavily.keyGuide');
    }
  }
} satisfies Record<string, ToolService>;

/** The service of this id, if there is one */
export const serviceById = (id: string): ToolService | undefined => Object.values(SERVICES).find((s) => s.id === id);

export const SERVICE_ORDER = ['tavily'] as const;
