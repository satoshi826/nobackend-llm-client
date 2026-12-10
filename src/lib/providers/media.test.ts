// Files shown to a model as themselves (MediaPart): how each adapter sends them, in a user message and in a tool's result
import { describe, expect, it } from 'vitest';
import type { ChatMessage, MediaPart, Part } from './types';
import { toOpenAIMessages } from './openai-compatible';
import { toAnthropic } from './anthropic';
import { toGemini } from './gemini';
import { registerMediaResolver, resolveMedia } from '../chat/request';

const png: MediaPart = { type: 'media', fileId: 'i1', name: 'cat.png', mimeType: 'image/png', data: 'UE5H' };
const pdf: MediaPart = { type: 'media', fileId: 'p1', name: 'guide.pdf', mimeType: 'application/pdf', data: 'JVBERg==' };
const user = (...parts: Part[]): ChatMessage => ({ id: 'u', role: 'user', parts });
const call = (media: MediaPart[]): ChatMessage => ({
  id: 'a',
  role: 'assistant',
  parts: [{ type: 'tool', toolCallId: 'c1', name: 'read_file', argsText: '{"file_id":"cat.png"}', input: { file_id: 'cat.png' }, state: 'output-available', modelOutput: '"cat.png" (id: i1, image/png, 3 bytes):', modelMedia: media }]
});

describe('media in requests', () => {
  it('OpenAI-compatible: images and PDFs as content parts; a tool result\'s in a user message after the tool messages', () => {
    expect(toOpenAIMessages([user(png, pdf, { type: 'text', text: 'what is this?' })])).toEqual([
      {
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: 'data:image/png;base64,UE5H' } },
          { type: 'file', file: { filename: 'guide.pdf', file_data: 'data:application/pdf;base64,JVBERg==' } },
          { type: 'text', text: 'what is this?' }
        ]
      }
    ]);
    const out = toOpenAIMessages([call([png])]);
    expect(out[1]).toEqual({ role: 'tool', tool_call_id: 'c1', content: '"cat.png" (id: i1, image/png, 3 bytes):' });
    expect(out[2]).toEqual({ role: 'user', content: [{ type: 'text', text: '[cat.png, given by the read_file call c1:]' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,UE5H' } }] });
    // A media part not filled goes as its text, and a message without media stays plain text
    expect(toOpenAIMessages([user({ ...png, data: undefined, text: '[no image]' }, { type: 'text', text: ' hi' })])).toEqual([{ role: 'user', content: '[no image] hi' }]);
  });

  it('Anthropic: image and document blocks, in the user message and inside the tool result', () => {
    const { messages } = toAnthropic([user(png, pdf, { type: 'text', text: 'what is this?' }), call([pdf])]);
    expect(messages[0]!.content).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'UE5H' } },
      { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERg==' } },
      { type: 'text', text: 'what is this?' }
    ]);
    expect(messages[2]!.content[0]).toMatchObject({
      type: 'tool_result',
      tool_use_id: 'c1',
      content: [{ type: 'text', text: '"cat.png" (id: i1, image/png, 3 bytes):' }, { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERg==' } }]
    });
  });

  it('Gemini: inline data, in the user message and after the function response', () => {
    const { contents } = toGemini([user(png, { type: 'text', text: 'what is this?' }), call([png])]);
    expect(contents[0]!.parts).toEqual([{ inlineData: { mimeType: 'image/png', data: 'UE5H' } }, { text: 'what is this?' }]);
    expect(contents[2]!.parts[0]).toMatchObject({ functionResponse: { name: 'read_file' } });
    expect(contents[2]!.parts[1]).toEqual({ inlineData: { mimeType: 'image/png', data: 'UE5H' } });
  });

  it('fills media for the model, or sends what goes in its place, without changing what is stored', async () => {
    registerMediaResolver(async (m, caps) => (caps.vision ? { media: [{ ...m, data: 'X' }] } : { media: [], text: m.text ?? `[${m.name}: not seen]` }));
    const stored = [user({ type: 'media', fileId: 'i1', name: 'cat.png', mimeType: 'image/png' }, { type: 'text', text: 'hi' }), call([{ type: 'media', fileId: 'i1', name: 'cat.png', mimeType: 'image/png' }])];
    const seen = await resolveMedia(stored, { vision: true, pdf: false });
    expect(seen[0]!.parts[0]).toMatchObject({ type: 'media', data: 'X' });
    const tool = seen[1]!.parts[0];
    if (tool?.type !== 'tool') throw new Error('Not a tool part');
    expect(tool.modelMedia![0]!.data).toBe('X');
    const blind = await resolveMedia(stored, { vision: false, pdf: false });
    // What goes in a file's place, or with it, stands apart from the message's text in every adapter
    expect(blind[0]!.parts).toEqual([{ type: 'text', text: '[cat.png: not seen]' }, { type: 'text', text: '\n\nhi' }]);
    expect(toOpenAIMessages(blind.slice(0, 1))[0]!.content).toBe('[cat.png: not seen]\n\nhi');
    expect(JSON.stringify(toAnthropic(blind.slice(0, 1)))).toContain('[cat.png: not seen]\\n\\nhi');
    expect(JSON.stringify(toGemini(blind.slice(0, 1)))).toContain('[cat.png: not seen]\\n\\nhi');
    expect(blind[1]!.parts[0]).toMatchObject({ modelOutput: '"cat.png" (id: i1, image/png, 3 bytes):\n\n[cat.png: not seen]', modelMedia: [] });
    const kept = stored[0]!.parts[0];
    if (kept?.type !== 'media') throw new Error('Not a media part');
    expect(kept.data).toBeUndefined();
  });

  it('sends a picture with no file (a page\'s screenshot) as it is to a model that sees, else its text', async () => {
    registerMediaResolver(async () => {
      throw new Error('a picture with no file is not looked up');
    });
    const shot: MediaPart = { type: 'media', name: 'index.html (screenshot)', mimeType: 'image/webp', data: 'UklG', text: '[not shown]' };
    const stored = [call([shot])];
    expect((await resolveMedia(stored, { vision: true, pdf: false }))[0]!.parts[0]).toMatchObject({ modelMedia: [shot] });
    expect((await resolveMedia(stored, { vision: false, pdf: true }))[0]!.parts[0]).toMatchObject({ modelOutput: '"cat.png" (id: i1, image/png, 3 bytes):\n\n[not shown]', modelMedia: [] });
  });
});
