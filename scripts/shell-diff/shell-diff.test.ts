// The shell against real bash and GNU coreutils: the same line on the same files must print the
// same, end with the same status and leave the same files. Runs where bash ≥ 4 and GNU tools are (Linux, CI); skipped
// elsewhere (macOS has bash 3.2 and BSD tools).
import { describe, expect, it } from 'vitest';
import { CASES } from './cases';
import { referenceThere, runReference, runShell, type Outcome } from './run';

describe.skipIf(!referenceThere())('the shell, against bash', () => {
  for (const c of CASES)
    it(c.line, async () => {
      const files = c.files ?? {};
      const want = runReference(c.line, files);
      const got = await runShell(c.line, files);
      const loose = (o: Outcome) => ({ ...o, stderr: c.loose?.includes('stderr') ? !!o.stderr : o.stderr, files: c.loose?.includes('files') ? {} : o.files });
      expect(loose(got)).toEqual(loose(want));
    });
});
