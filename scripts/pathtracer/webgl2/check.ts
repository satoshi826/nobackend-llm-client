// The WebGL2 path tracer in a real browser on this machine's GPU, section by section:
//
//   node --no-warnings=ExperimentalWarning scripts/pathtracer/webgl2/check.ts [against] [speed] [settle] [lose] [--scene=cornell] [--size=640x360] [--bounces=12] [--showcase=folder]
//
//   against  its picture against the CPU reference's, with the same random numbers (small pictures of each scene)
//   beside   its picture beside the WebGPU renderer's without what this one leaves out, with the same random numbers
//            (only when named: the scenes with glass, a sky, lamps, fog, which the CPU reference does not draw)
//   speed    the time a sample takes beside the WebGPU renderer's, at the same size
//   settle   a live picture while the camera turns and then stands, beside the WebGPU renderer's with its denoiser:
//            the time a frame takes, and how far the picture shown is from the samples' mean after so many seconds
//   lose     the context lost and given back in the middle of a picture
//   shots    pictures to look at (--out=folder): a frame that moves, and the picture after 1, 8 and 64 frames that stand
// The times count only when the machine is otherwise idle.
import { chromium } from 'playwright';
import { serve } from './serve.ts';

const args = process.argv.slice(2);
const option = (name: string, otherwise: string): string => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? otherwise;
const sections = args.filter((a) => !a.startsWith('--'));
const wanted = (section: string): boolean => (sections.length === 0 && section !== 'shots') || sections.includes(section);
const scenes = option('scene', 'cornell,textured,materials,conductor_lit').split(',');
const [width = 640, height = 360] = option('size', '640x360').split('x').map(Number);
const port = Number(option('port', '5232'));

const server = await serve(port, args.find((a) => a.startsWith('--showcase='))?.slice(11));
// (the GPU the browser shows pages with, not a software one; WebGPU for the renderer beside)
const browser = await chromium.launch({ channel: 'chromium', headless: true, args: ['--enable-unsafe-webgpu', '--enable-gpu', '--use-angle=metal', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
page.on('console', (message) => {
  if (message.type() === 'error' || message.type() === 'warning') console.log(`[page ${message.type()}] ${message.text().slice(0, 600)}`);
});
page.on('pageerror', (error) => console.log(`[page] ${error.message}`));
await page.goto(`http://127.0.0.1:${port}/?check&bounces=${option('bounces', '12')}`);
await page.waitForFunction(() => 'webgl2' in window);
console.log(await page.evaluate(() => {
  const gl = document.createElement('canvas').getContext('webgl2');
  const info = gl?.getExtension('WEBGL_debug_renderer_info');
  return `${String(gl && info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'no WebGL2')}; WebGPU ${'gpu' in navigator ? 'yes' : 'no'}`;
}));

try {
  // (a showcase scene is built by its file first: --showcase=folder)
  for (const scene of scenes) await page.evaluate(async ([name]) => {
    await window.webgl2.load(name ?? '');
  }, [scene]);
  if (wanted('against')) {
    for (const scene of scenes) console.log('against', scene, JSON.stringify(await page.evaluate(([name]) => window.webgl2.against(name ?? '', 48, 64), [scene])));
  }
  if (sections.includes('beside')) {
    for (const scene of scenes) console.log('beside', scene, JSON.stringify(await page.evaluate(([name]) => window.webgl2.beside(name ?? '', 48, 64), [scene])));
  }
  if (wanted('speed')) {
    for (const scene of scenes) {
      for (const by of ['gl', 'gl-sobol', 'gpu', 'gpu-plain'] as const) {
        console.log('speed', scene, `${width}x${height}`, by, JSON.stringify(await page.evaluate(([name, w, h, how]) => window.webgl2.speed(name, w, h, 16, how), [scene, width, height, by] as const)));
      }
    }
  }
  if (wanted('shots')) {
    for (const scene of scenes) {
      for (const standing of [0, 1, 8, 64]) {
        await page.evaluate(([name, w, h, frames]) => window.webgl2.picture(name, w, h, frames), [scene, width, height, standing] as const);
        await page.locator('#picture').screenshot({ path: `${option('out', '.')}/${scene}-${standing === 0 ? 'moving' : `standing-${standing}`}.png` });
      }
    }
  }
  if (wanted('settle') || wanted('lose')) {
    for (const scene of scenes) {
      await page.evaluate(([name, w, h]) => window.webgl2.reference(name, w, h, 4096), [scene, width, height] as const);
      if (wanted('settle')) {
        for (const by of ['gl', 'gpu'] as const) {
          console.log('settle', scene, `${width}x${height}`, JSON.stringify(await page.evaluate(([name, w, h, how]) => window.webgl2.settle(name, w, h, how, [0.25, 0.5, 1, 2, 4, 8]), [scene, width, height, by] as const)));
        }
      }
      if (wanted('lose')) console.log('lose', scene, JSON.stringify(await page.evaluate(([name, w, h]) => window.webgl2.lose(name, w, h), [scene, width, height] as const)));
    }
  }
} finally {
  await browser.close();
  await server.close();
}
