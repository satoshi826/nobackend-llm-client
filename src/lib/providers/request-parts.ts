// What a provider request body holds, read back for the developer view: each provider puts the system prompt and
// the tools in its own place (OpenAI-style messages / tools, OpenAI Responses instructions / tools, Anthropic system /
// tools, Gemini systemInstruction / functionDeclarations)
import { fieldsOf, listOf, stringOf } from '../parse';

/** A system prompt's text: a string, or its parts' texts */
const textOf = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? listOf(c).map((p) => stringOf(fieldsOf(p).text) ?? '').join('\n') : '');

/** The system prompt of an OpenAI-style, OpenAI Responses, Anthropic or Gemini body (as sent) */
export function systemOf(raw: unknown): string | undefined {
  const body = fieldsOf(raw);
  if (body.system !== undefined) return textOf(body.system);
  if (body.instructions !== undefined) return textOf(body.instructions);
  const m = listOf(body.messages)
    .map(fieldsOf)
    .find((x) => x.role === 'system' || x.role === 'developer');
  if (m) return textOf(m.content);
  if (body.systemInstruction) return textOf(fieldsOf(body.systemInstruction).parts);
  return undefined;
}

/** The tools of an OpenAI-style, Anthropic or Gemini body, as sent (provider tools such as web search by their type) */
export function toolsOf(raw: unknown): { name: string; description: string }[] {
  const tool = (t: Record<string, unknown>) => ({ name: stringOf(t.name) ?? '', description: stringOf(t.description) ?? '' });
  return listOf(fieldsOf(raw).tools).flatMap((t) => {
    const x = fieldsOf(t);
    const f = fieldsOf(x.function);
    if (f.name) return [tool(f)];
    if (Array.isArray(x.functionDeclarations)) return listOf(x.functionDeclarations).map(fieldsOf).map(tool);
    if (x.name) return [tool(x)];
    const kind = stringOf(x.type) ?? Object.keys(x)[0];
    return kind ? [{ name: kind, description: '' }] : [];
  });
}
