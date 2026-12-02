import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SkillFile } from '../../lib/skills/files';
import { makeSkillTool } from './tools';
import { setFileToolsVariant as useFileTools } from '../files';

// These are the classic file tools' (list_files, search_files, move_file, delete_file), and what their results say
beforeAll(() => useFileTools('classic'));
afterAll(() => useFileTools('bash'));

const ctx = { signal: new AbortController().signal, toolCallId: 'call-1' } as any;
const file = (path: string, mime = 'text/markdown', bytes = 3): SkillFile => ({ path, mime, bytes });

describe('load_skill', () => {
  it('lists the files of the skill after its body, capped, and nothing for a skill without files', async () => {
    const files: Record<string, SkillFile[]> = {
      s1: [file('assets/x.png', 'image/png', 9), file('reference/a.md'), file('scripts/b.js', 'text/javascript', 12)],
      s2: Array.from({ length: 53 }, (_, i) => file(`r/${String(i).padStart(2, '0')}.md`))
    };
    const tool = makeSkillTool(
      [
        { id: 's1', name: 'forms', body: 'Run scripts/b.js.' },
        { id: 's2', name: 'many', body: 'Many.' },
        { id: 's3', name: 'plain', body: 'Plain.' }
      ],
      async (id) => files[id] ?? []
    );
    expect((await tool.execute({ name: 'forms' }, ctx)).content).toBe(
      '<skill name="forms">\nRun scripts/b.js.\n</skill>\n\nFiles in /skills/forms/ (3; read with read_file, change with edit_file, run a .js with run_javascript):\n- /skills/forms/assets/x.png (binary: image/png, 9 bytes)\n- /skills/forms/reference/a.md (3 bytes)\n- /skills/forms/scripts/b.js (12 bytes)'
    );
    const many = (await tool.execute({ name: 'many' }, ctx)).content;
    expect(many).toContain('Files in /skills/many/ (53; ');
    expect(many).toContain('- /skills/many/r/49.md (3 bytes)\n[3 more; list_files with the pattern "/skills/many/**" lists them all]');
    expect(many).not.toContain('r/50.md');
    expect((await tool.execute({ name: 'plain' }, ctx)).content).toBe('<skill name="plain">\nPlain.\n</skill>');
  });
});
