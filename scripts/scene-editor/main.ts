// The scene editor's dev page (npm run dev, then /scripts/scene-editor/): the editor with the path tracer as its
// final renderer. The app's build does not include it (vite.config.ts builds only the app's own pages).
import { h, render } from 'preact';
import '../../src/styles.css';
import { installTooltips } from '../../src/components/tooltip.ts';
import { SceneEditor } from '../../src/features/scene-editor/index.ts';
import { detectLang, setLang } from '../../src/lib/i18n/index.ts';
import { pathTracer } from './pathtracer.ts';

// ?lang=en or ?lang=zh to see the other languages; the browser's otherwise
const asked = new URLSearchParams(location.search).get('lang');
setLang(asked === 'en' || asked === 'zh' || asked === 'ja' ? asked : detectLang());
installTooltips();
const root = document.getElementById('app');
if (root) render(h(SceneEditor, { renderer: pathTracer }), root);
