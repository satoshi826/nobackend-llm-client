// The shell against real bash and GNU coreutils: the same line on the same files must print the same, end with the
// same status and leave the same files. Run by npm run shell-diff in the system the cases are written against.
import { describe, expect, it } from 'vitest';
import { CASES } from './cases';
import { notReference, runReference, runShell, type Outcome } from './run';

const differ = notReference();
if (differ.length) throw new Error(`Not the programs the cases are written against (run npm run shell-diff): ${differ.join('; ')}`);

describe('the shell, against bash', () => {
  for (const c of CASES)
    it(c.line, async () => {
      const files = c.files ?? {};
      const want = runReference(c.line, files);
      const got = await runShell(c.line, files);
      const loose = (o: Outcome) => ({ ...o, stderr: c.loose?.includes('stderr') ? !!o.stderr : o.stderr, files: c.loose?.includes('files') ? {} : o.files });
      expect(loose(got)).toEqual(loose(want));
    });
});
