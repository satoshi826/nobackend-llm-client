// A .blend file turned into the glTF model that shows it, in the sandbox (src/lib/sandbox/blend-view.on-use.ts): the page
// starts a worker of this same file, which runs the app's reader (bpy.ts showBlend), so that a file that takes long, or
// all the memory, takes it from the worker. With was.glb and now.glb it is the file with what was changed in that model
// (editBlend), and what is told is what it did not take; with 'plain' it is the model as a .glb for another program
// (exportBlend), of which nothing is told. window.blendShown resolves to the model as a Blob, once what it is without
// was told by nbl.files.write('lost.json', [{ kind, name }]), or to JSON: why the file cannot be shown ({ why, … }) or
// { error }. A model whose materials take pictures to draw is told before they are, by nbl.files.write('first.glb', its
// bytes as base64), if it is no larger than FIRST_BYTES. The pictures and fonts beside the file come by
// nbl.files.read(name): base64, or null where there is none
const FIRST_BYTES = 32 * 1024 * 1024;
const PARTS = ['bpy/bpy.js', 'bpy/blend.js', 'bpy/manifold.js', 'bpy/manifold.wasm', 'bpy/letters.json'];

/** The page's side: the worker is given the files as they are, and asks for the pictures the file names */
export function start(changes = [], plain = false) {
  window.blendShown = (async () => {
    const blobs = Object.fromEntries(await Promise.all(['file.blend', ...changes, ...PARTS].map(async (name) => [name, await (await fetch(name)).blob()])));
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
          if (!data.made) return resolve(JSON.stringify(data));
          await nbl.files.write('lost.json', JSON.stringify(data.lost));
          resolve(data.made);
        };
        worker.postMessage({ blobs, plain });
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
      const { showBlend, editBlend, exportBlend } = await import(url);
      URL.revokeObjectURL(url);
      const beside = (names) => {
        postMessage({ beside: names });
        return new Promise((resolve) => (given = resolve));
      };
      const { 'file.blend': file, 'was.glb': was, 'now.glb': now } = data.blobs;
      const shipped = async (name) => data.blobs[name];
      if (now) {
        const { file: made, untaken } = await editBlend(file, shipped, beside, was, now);
        return postMessage({ made: new Blob([made]), lost: untaken });
      }
      if (data.plain) {
        const r = await exportBlend(file, shipped, beside);
        return postMessage('why' in r ? r : { made: model(r), lost: [] });
      }
      const r = await showBlend(file, shipped, beside, (glb) => glb.length <= FIRST_BYTES && postMessage({ first: model(glb) }));
      postMessage('glb' in r ? { made: model(r.glb), lost: r.lost } : r);
    } catch (e) {
      postMessage({ error: String(e?.message ?? e) });
    }
  };
}
