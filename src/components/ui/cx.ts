/** Class names joined, the falsy ones left out */
export function cx(...xs: (string | false | null | undefined)[]): string {
  return xs.filter(Boolean).join(' ');
}
