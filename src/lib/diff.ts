// Line-based diff (for reviewing a change to a text). A naive LCS that is good enough even for long bodies.
export interface DiffLine {
  type: 'same' | 'add' | 'del';
  text: string;
}

export function lineDiff(before: string, after: string): DiffLine[] {
  // An empty text has no lines: a new one is all added
  const a = before ? before.split('\n') : [];
  const b = after ? after.split('\n') : [];
  // When too large, treat it as replacing the whole thing
  if (a.length * b.length > 4_000_000) return [...a.map((text) => ({ type: 'del' as const, text })), ...b.map((text) => ({ type: 'add' as const, text }))];
  const n = a.length;
  const m = b.length;
  // dp[i * w + j]: the length of the longest common subsequence of a[i..] and b[j..]; the last row and column stay 0
  const w = m + 1;
  const dp = new Uint32Array((n + 1) * w);
  const lcs = (i: number, j: number) => dp[i * w + j] ?? 0;
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i * w + j] = a[i] === b[j] ? lcs(i + 1, j + 1) + 1 : Math.max(lcs(i + 1, j), lcs(i, j + 1));
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  for (;;) {
    const x = a[i];
    const y = b[j];
    if (x !== undefined && x === y) {
      out.push({ type: 'same', text: x });
      i++;
      j++;
    } else if (x !== undefined && (y === undefined || lcs(i + 1, j) >= lcs(i, j + 1))) {
      out.push({ type: 'del', text: x });
      i++;
    } else if (y !== undefined) {
      out.push({ type: 'add', text: y });
      j++;
    } else break;
  }
  return out;
}
