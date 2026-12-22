// The views' WebGL renderers, kept from one view to the next. A browser allows a page only so many WebGL contexts
// (WebKit 16) and then takes the oldest away, which may be one in use; in WebKit a context counts until its memory is
// collected, given up or not. So a view that closes leaves its renderer to the next one instead of making it anew.
import { WebGLRenderer } from 'three';

/** Whose it is: the picture's, or the overlay's, which lets the picture through */
type Use = 'picture' | 'overlay';
const resting: Record<Use, WebGLRenderer[]> = { picture: [], overlay: [] };

export function takeRenderer(use: Use): WebGLRenderer {
  for (let r = resting[use].pop(); r; r = resting[use].pop()) if (!r.getContext().isContextLost()) return r;
  return new WebGLRenderer({ antialias: true, alpha: use === 'overlay' });
}

/** Gives a renderer back, once what it drew is disposed of; its canvas is out of the page and nothing listens to it */
export function leaveRenderer(use: Use, renderer: WebGLRenderer): void {
  // Its picture is the memory it holds of its own
  renderer.setPixelRatio(1);
  renderer.setSize(1, 1, false);
  renderer.renderLists.dispose();
  resting[use].push(renderer);
}
