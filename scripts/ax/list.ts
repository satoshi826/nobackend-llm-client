// Lists the AX scenarios to run for a change (scripts/ax/README.md): those that use any of the tools named.
//
//   npm run ax:list                                every scenario
//   npm run ax:list -- --tools edit_file,move_file  those that use any of these tools
//   npm run ax:list -- --changed [<base>]          those that use a tool whose definition in scripts/ax/view/ differs
//                                                  from <base>'s (default HEAD: the uncommitted change)
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './call/app.ts';
import { SCENARIOS } from './scenarios.ts';

const VIEW = 'scripts/ax/view';

/** A view file's tool sections (sent and deferred), by tool, without their token counts */
function toolSections(md: string): Map<string, string> {
  const out = new Map<string, string>();
  const body = md.split(/^## (?:Tools sent|Deferred tools)\b.*$/m).slice(1).join('\n');
  for (const part of body.split(/^(?=### )/m).filter((p) => p.startsWith('### '))) {
    const [, name] = /^### (\S+)/.exec(part)!;
    out.set(name, part.replace(/^### .*$/m, ''));
  }
  return out;
}
const systemPrompt = (md: string) => /^## System prompt$([^]*?)^## Messages$/m.exec(md)?.[1] ?? '';

/** The tools whose definitions differ between base and the working tree, in any scene; and the scenes whose system prompt does */
function changedSince(base: string): { tools: Set<string>; prompts: string[] } {
  const tools = new Set<string>();
  const prompts: string[] = [];
  for (const f of readdirSync(join(ROOT, VIEW)).filter((f) => f.endsWith('.md') && f !== 'index.md')) {
    const now = readFileSync(join(ROOT, VIEW, f), 'utf8');
    let then = '';
    try {
      then = execFileSync('git', ['show', `${base}:${VIEW}/${f}`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      // a new scene
    }
    const [a, b] = [toolSections(then), toolSections(now)];
    for (const name of new Set([...a.keys(), ...b.keys()])) if (a.get(name) !== b.get(name)) tools.add(name);
    if (systemPrompt(then) !== systemPrompt(now)) prompts.push(f.slice(0, -3));
  }
  return { tools, prompts };
}

const a = process.argv.slice(2);
const at = (flag: string) => a.indexOf(flag);
let tools: Set<string> | undefined;
if (at('--tools') >= 0) tools = new Set((a[at('--tools') + 1] ?? '').split(',').filter(Boolean));
else if (at('--changed') >= 0) {
  const base = a[at('--changed') + 1] ?? 'HEAD';
  const changed = changedSince(base);
  tools = changed.tools;
  console.log(`Tools whose definitions differ from ${base}: ${[...tools].join(', ') || 'none'}.`);
  if (changed.prompts.length) console.log(`The system prompt differs in: ${changed.prompts.join(', ')} (pick scenarios of those scenes by hand if the change bears on them).`);
}
const picked = SCENARIOS.filter((s) => !tools || [...s.tools, ...(s.shell?.tools ?? [])].some((t) => tools.has(t)));
for (const s of picked)
  console.log(
    `${s.id.padEnd(4)} ${s.scene.padEnd(15)} ${String(s.shortest).padStart(2)} calls  ${s.tools.join(', ')}${s.shell ? `; with bash ${s.shell.shortest}: ${s.shell.tools.join(', ')}` : ''}  ${s.title}${s.heldOut ? ` (held out from ${s.heldOut})` : ''}`
  );
if (tools) console.log(`ids: ${picked.map((s) => s.id).join(',') || 'none'}`);
