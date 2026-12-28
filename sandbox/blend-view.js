// A .blend file turned into the glTF model that shows it, in the sandbox (src/lib/sandbox/blend-view.on-use.ts): the page
// starts a worker of this same file, which runs the app's reader (bpy.ts showBlend), so that a file that takes long, or
// all the memory, takes it from the worker. window.blendShown resolves to the model as a Blob, once what it is without
// was told by nbl.files.write('lost.json', [{ kind, name }]), or to JSON: why the file cannot be shown ({ why, … }) or
// { error }. A model whose materials take pictures to draw is told before they are, by nbl.files.write('first.glb', its
// bytes as base64), if it is no larger than FIRST_BYTES. The pictures and fonts beside the file come by
// nbl.files.read(name): base64, or null where there is none
const FIRST_BYTES = 32 * 1024 * 1024;
const PARTS = ['bpy/bpy.js', 'bpy/blend.js', 'bpy/manifold.js', 'bpy/manifold.wasm', 'bpy/letters.json'];

/** The page's side: the worker is given the files as they are, and asks for the pictures the file names */
export function start() {
  window.blendShown = (async () => {
    const blobs = Object.fromEntries(await Promise.all(['file.blend', ...PARTS].map(async (name) => [name, await (await fetch(name)).blob()])));
    const worker = new Worker('./blend-view.js', { type: 'module' });
    try {
      return await new Promise((resolve, reject) => {
        worker.onerror = (e) => reject(new Error(e.message || 'the worker stopped'));
        worker.onmessage = async ({ data }) => {
          if (data.beside) {
            worker.postMessage({ beside: await Promise.all(data.beside.map(async (name) => [name, await nbl.files.read(name)])) });
            return;
          }
          if (data.first) {
            const reader = new FileReader();
            reader.onload = () => void nbl.files.write('first.glb', reader.result.slice(reader.result.indexOf(',') + 1));
            reader.readAsDataURL(data.first);
            return;
          }
          if (!data.glb) return resolve(JSON.stringify(data));
          await nbl.files.write('lost.json', JSON.stringify(data.lost));
          resolve(data.glb);
        };
        worker.postMessage({ blobs });
      });
    } catch (e) {
      return JSON.stringify({ error: String(e.message ?? e) });
    } finally {
      worker.terminate();
    }
  })();
}

if (typeof window === 'undefined') {
  let given;
  const model = (glb) => new Blob([glb], { type: 'model/gltf-binary' });
  onmessage = async ({ data }) => {
    if (data.beside) return given(new Map(data.beside.flatMap(([name, text]) => (text === null ? [] : [[name, Uint8Array.from(atob(text), (c) => c.charCodeAt(0))]]))));
    try {
      const url = URL.createObjectURL(data.blobs['bpy/bpy.js']);
      const { showBlend } = await import(url);
      URL.revokeObjectURL(url);
      const beside = (names) => {
        postMessage({ beside: names });
        return new Promise((resolve) => (given = resolve));
      };
      const r = await showBlend(data.blobs['file.blend'], async (name) => data.blobs[name], beside, (glb) => glb.length <= FIRST_BYTES && postMessage({ first: model(glb) }));
      postMessage('glb' in r ? { ...r, glb: model(r.glb) } : r);
    } catch (e) {
      postMessage({ error: String(e?.message ?? e) });
    }
  };
}
