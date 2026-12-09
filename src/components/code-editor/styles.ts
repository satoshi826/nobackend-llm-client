// CodeMirror's styles (style-mod) in a stylesheet made by script and adopted by the document, in place of the <style>
// element style-mod adds to a document: the app's CSP (style-src 'self', no 'unsafe-inline') refuses that element, and a
// nonce cannot be given with a CSP that is the same for every load. A stylesheet made by script is not subject to the CSP
import { StyleModule } from 'style-mod';

const sheet = new CSSStyleSheet();
/** The modules in the sheet, in order: a later one's rules win over an earlier one's */
const mounted: StyleModule[] = [];
const mountInElement = StyleModule.mount;

StyleModule.mount = (root, modules, options) => {
  if (root !== document) return mountInElement(root, modules, options);
  // As style-mod orders them: each module after the one given before it, one already there moved only when the order
  // given asks for it
  let changed = false;
  let at = 0;
  for (const m of ([] as StyleModule[]).concat(modules)) {
    let i = mounted.indexOf(m);
    if (i >= 0 && i < at) {
      mounted.splice(i, 1);
      at--;
      i = -1;
    }
    if (i < 0) {
      mounted.splice(at++, 0, m);
      changed = true;
    } else at = i + 1;
  }
  if (changed) sheet.replaceSync(mounted.map((m) => m.getRules()).join('\n'));
  if (!document.adoptedStyleSheets.includes(sheet)) document.adoptedStyleSheets = [sheet, ...document.adoptedStyleSheets];
};
