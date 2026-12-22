// Parts: a model made apart from the scene (parts/<name>.glb, from the script beside it) and placed in it under a node
// of its own whose extras name it (`source`, its path from the scene's folder). Built again, it takes the place of
// what it was under each such node: the node keeps where it stands and what it is called, and the scene keeps its
// materials of the same names, so what the scene's author and the user set there stays. On glTF-Transform's core
// alone: a node script in the shell runs it too (sandbox/gltf-app.ts).
import { Buffer, Document, Extension, ExtensionProperty, Mesh, Node, Property, Root, TextureInfo } from '@gltf-transform/core';

/**
 * Copies every property of `source` into `target` and tells which target property stands for which source one.
 * Ported from glTF-Transform's mergeDocuments (@gltf-transform/functions, Don McCurdy, MIT): the core has no merge.
 */
export function copyInto(target: Document, source: Document): Map<Property, Property> {
  for (const used of source.getRoot().listExtensionsUsed()) {
    if (!isExtensionClass(used.constructor)) continue;
    const made = target.createExtension(used.constructor);
    if (used.isRequired()) made.setRequired(true);
  }
  const counterpart = new Map<Property, Property>([[source.getRoot(), target.getRoot()]]);
  const resolve = (p: Property): Property => {
    // A texture's transform and coordinates are copied with the property that holds them
    const found = p instanceof TextureInfo ? p : counterpart.get(p);
    if (!found) throw new Error('A property of the model has no counterpart');
    return found;
  };
  // An extension's own first: in their order, and those that hang on nothing too (a light no node has)
  const sources = new Set<Property>(source.getRoot().listExtensionsUsed().flatMap((e) => e.listProperties()));
  for (const edge of source.getGraph().listEdges()) {
    sources.add(edge.getParent());
    sources.add(edge.getChild());
  }
  for (const property of sources) {
    if (property instanceof Root || property instanceof TextureInfo || counterpart.has(property)) continue;
    const made: unknown = Reflect.construct(property.constructor, [target.getGraph()]);
    if (!isProperty(made)) throw new Error('A property of the model could not be copied');
    counterpart.set(property, made);
  }
  for (const [from, to] of counterpart) {
    if (!(from instanceof Root)) to.copy(from, resolve);
  }
  return counterpart;
}

const isProperty = (v: unknown): v is Property => v instanceof Property;
const isExtensionClass = (c: unknown): c is new (doc: Document) => Extension => typeof c === 'function';

/**
 * Disposes what nothing but the file's root holds, again until nothing is left to drop (a mesh frees its materials),
 * and an animation's channels whose node is gone, with the samplers and animations left with none; not what is in
 * `spare`, which a file may hold unused, nor a channel an extension points elsewhere
 */
export function dropUnused(doc: Document, spare: ReadonlySet<Property> = new Set()): void {
  const root = doc.getRoot();
  for (const animation of root.listAnimations()) {
    for (const channel of animation.listChannels()) if (!channel.getTargetNode() && channel.listExtensions().length === 0) channel.dispose();
    const used = new Set(animation.listChannels().map((c) => c.getSampler()));
    for (const sampler of animation.listSamplers()) if (!used.has(sampler)) sampler.dispose();
    if (animation.listChannels().length === 0) animation.dispose();
  }
  // The root truly holds an extension's part (its own metadata), and only lists the others
  const unused = (p: Property) => !spare.has(p) && (p instanceof ExtensionProperty ? p.listParents().length === 0 : p.listParents().every((q) => q instanceof Root));
  for (let changed = true; changed; ) {
    changed = false;
    const candidates: Property[] = [
      ...root.listMeshes(),
      ...root.listMaterials(),
      ...root.listTextures(),
      ...root.listAccessors(),
      ...root.listSkins(),
      ...root.listCameras(),
      // Lights, and material parts whose material is gone, hang on nothing but their extension
      ...root.listExtensionsUsed().flatMap((e) => e.listProperties())
    ];
    for (const p of candidates) {
      // A mesh's primitives would go on holding its material and accessors
      if (p instanceof Mesh && unused(p)) p.listPrimitives().forEach((q) => q.dispose());
      if (!p.isDisposed() && unused(p)) {
        p.dispose();
        changed = true;
      }
    }
  }
}

/** The scene's nodes holding the part at `source`; made at the top of the scene, called `name`, where there is none */
function holdersOf(scene: Document, source: string, name: string): Node[] {
  const root = scene.getRoot();
  const held = root.listNodes().filter((n) => n.getExtras().source === source);
  if (held.length) return held;
  const top = root.getDefaultScene() ?? root.listScenes()[0] ?? scene.createScene('Scene');
  if (!root.getDefaultScene()) root.setDefaultScene(top);
  const holder = scene.createNode(name).setExtras({ source });
  top.addChild(holder);
  return [holder];
}

/**
 * The part (`part`, read from `source`) placed in the scene: under each node whose extras' `source` is that path, its
 * objects take the place of those there before, the node keeping its place, name and extras; where none is, a node
 * called `name` (the file's name without its extension) at the scene's origin holds it. A material of the part's that
 * the scene has by name is the scene's, and the holders share each mesh. Gives the nodes that hold it
 */
export function placePart(scene: Document, part: Document, source: string, name = source.replace(/^.*\//, '').replace(/\.[^.]*$/, '')): Node[] {
  const holders = holdersOf(scene, source, name);
  const root = scene.getRoot();
  const kept = new Map(root.listMaterials().map((m) => [m.getName(), m]));
  // The scene keeps its data in one buffer (one .bin beside a .gltf), however often a part is built again
  const buffer = root.listBuffers()[0] ?? scene.createBuffer();
  const shared = new Map<Mesh, Mesh>();
  for (const holder of holders) {
    // Gathered first: a disposed node lets go of its children, which would then be left out
    const gone: Node[] = [];
    for (const child of holder.listChildren()) child.traverse((n) => gone.push(n));
    gone.forEach((n) => n.dispose());
    holder.setMesh(null);
    const counterpart = copyInto(scene, part);
    const top = part.getRoot().getDefaultScene() ?? part.getRoot().listScenes()[0];
    for (const n of top?.listChildren() ?? []) {
      const copy = counterpart.get(n);
      if (copy instanceof Node) holder.addChild(copy);
    }
    for (const [from, to] of counterpart) {
      // Every holder shows the one copy of each mesh: the part's geometry is in the file once, however often it stands
      const first = from instanceof Mesh ? shared.get(from) : undefined;
      if (first) {
        for (const n of to.listParents()) if (n instanceof Node) n.setMesh(first);
        continue;
      }
      if (from instanceof Mesh && to instanceof Mesh) shared.set(from, to);
      if (to instanceof Mesh)
        for (const p of to.listPrimitives()) {
          const own = kept.get(p.getMaterial()?.getName() ?? '');
          if (own) p.setMaterial(own);
        }
      // The part's own scenes give way to the scene's
      if (from.propertyType === 'Scene') to.dispose();
    }
    for (const to of counterpart.values()) {
      if (!(to instanceof Buffer) || to === buffer) continue;
      for (const a of root.listAccessors()) if (a.getBuffer() === to) a.setBuffer(buffer);
      to.dispose();
    }
  }
  dropUnused(scene);
  return holders;
}
