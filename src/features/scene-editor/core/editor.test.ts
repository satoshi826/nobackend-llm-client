import { describe, expect, it } from 'vitest';
import { layout } from '../extensions/layout';
import { EditorStore } from '../store';
import { Editor, type Tool } from './editor';

describe('Editor', () => {
  it('takes a tool from an extension of its own: a line in the strip, a key, and what it does in a view', () => {
    const tool: Tool = { id: 'probe', title: () => 'Probe', icon: 'plus', key: 'p', view: () => ({ dispose: () => undefined }), hints: () => [] };
    const editor = new Editor(new EditorStore(), [layout, { id: 'probe', tools: [tool] }], { onSave: () => undefined });
    expect(editor.tools.map((x) => x.id)).toContain('probe');
    const choose = editor.commandFor({ key: 'p', shiftKey: false, altKey: false, metaKey: false, ctrlKey: false });
    expect(choose?.id).toBe('tool.probe');
    if (choose) editor.run(choose);
    expect(editor.store.tool.value).toBe('probe');
    expect(editor.tool('probe')?.view).toBe(tool.view);
  });
});
