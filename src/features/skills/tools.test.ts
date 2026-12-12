import { describe, expect, it } from 'vitest';
import type { SkillFile } from '../../lib/skills/files';
import { makeSkillTool } from './tools';
import type { ToolContext } from '../../lib/tools/types';
import { fake } from '../../test-fakes';


const ctx = fake<ToolContext>({ signal: new AbortController().signal, toolCallId: 'call-1' });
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
      async (id) => files[id] ?? [],
      ['javascript', 'python']
    );
    expect((await tool.execute({ name: 'forms' }, ctx)).content).toBe(
      '<skill name="forms">\nRun scripts/b.js.\n</skill>\n\nFiles in /skills/forms/ (3; read with read_file, change with edit_file, run a script with bash: `node <path>`, `python3 <path>`):\n- /skills/forms/assets/x.png (binary: image/png, 9 bytes)\n- /skills/forms/reference/a.md (3 bytes)\n- /skills/forms/scripts/b.js (12 bytes)'
    );
    // A script runs by the commands of the languages turned on; with running code off, nothing says how to run one
    const python = makeSkillTool([{ id: 's1', name: 'forms', body: '' }], async (id) => files[id] ?? [], ['python']);
    expect((await python.execute({ name: 'forms' }, ctx)).content).toContain('(3; read with read_file, change with edit_file, run a script with bash: `python3 <path>`):');
    const none = makeSkillTool([{ id: 's1', name: 'forms', body: '' }], async (id) => files[id] ?? [], []);
    expect((await none.execute({ name: 'forms' }, ctx)).content).toContain('(3; read with read_file, change with edit_file):');
    const many = (await tool.execute({ name: 'many' }, ctx)).content;
    expect(many).toContain('Files in /skills/many/ (53; ');
    expect(many).toContain('- /skills/many/r/49.md (3 bytes)\n[3 more; `ls -R /skills/many` (bash) lists them all]');
    expect(many).not.toContain('r/50.md');
    expect((await tool.execute({ name: 'plain' }, ctx)).content).toBe('<skill name="plain">\nPlain.\n</skill>');
  });
});
