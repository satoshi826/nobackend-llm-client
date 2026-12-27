/** The module a script's text in a Blob is: what a worker loads by itself, handed to it by the app */
export async function importBlob(js: Blob): Promise<Record<string, unknown>> {
  const url = URL.createObjectURL(js);
  try {
    const m: unknown = await import(/* @vite-ignore */ url);
    return { ...(typeof m === 'object' ? m : undefined) };
  } finally {
    URL.revokeObjectURL(url);
  }
}
