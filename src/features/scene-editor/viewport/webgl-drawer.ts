// The preview drawn by three.js's WebGLRenderer: image-based light from the environment, the sun as a directional
// light with a shadow, tone mapping and exposure as the final picture has them. Light enough for a software GPU.
import { ACESFilmicToneMapping, AgXToneMapping, Box3, Color, DirectionalLight, InstancedMesh, Mesh, NeutralToneMapping, PCFShadowMap, Scene, Vector3, type WebGLRenderer } from 'three';
import { JOINED } from '../../../../sandbox/joined.js';
import type { ToneMapping } from '../../../lib/scene/model';
import { previewLook, type PreviewLook } from '../../../lib/scene/preview-look';
import type { PreviewDrawer, PreviewFrame } from './drawer';
import { leaveRenderer, takeRenderer } from './renderers';

const TONE = { neutral: NeutralToneMapping, agx: AgXToneMapping, aces: ACESFilmicToneMapping } satisfies Record<ToneMapping, number>;

export class WebglDrawer implements PreviewDrawer {
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly sun = new DirectionalLight();
  private readonly shadowBox = new Box3();
  /** The version of the objects the shadow's box is of */
  private fitted = -1;

  constructor() {
    this.renderer = takeRenderer('picture');
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.canvas = this.renderer.domElement;
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.02;
    this.scene.add(this.sun, this.sun.target);
  }

  setSize(width: number, height: number, pixelRatio: number): void {
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height, false);
  }

  draw({ models, version, state, look, camera }: PreviewFrame): void {
    if (models.parent !== this.scene) this.scene.add(models);
    const { renderer, scene, sun } = this;
    const p = previewLook(state);
    renderer.toneMapping = TONE[p.toneMapping];
    renderer.toneMappingExposure = p.exposure;
    scene.environment = look?.texture ?? null;
    scene.environmentIntensity = look ? p.environmentIntensity : 0;
    scene.environmentRotation.set(0, p.environmentRotation, 0);
    if ('color' in p.background) scene.background = new Color().setRGB(...p.background.color);
    else {
      scene.background = look?.texture ?? new Color(0);
      scene.backgroundIntensity = look ? p.environmentIntensity : 1;
      scene.backgroundRotation.set(0, p.environmentRotation, 0);
    }
    sun.visible = p.sun !== null;
    if (p.sun) {
      if (version !== this.fitted) this.fitShadow(models);
      this.fitted = version;
      this.placeSun(p.sun);
    }
    renderer.render(scene, camera);
  }

  /** The shadow's box fitted to the objects: once for each version of them, as measuring thousands takes long */
  private fitShadow(models: PreviewFrame['models']): void {
    this.shadowBox.makeEmpty();
    models.traverseVisible((o) => {
      if (!(o instanceof Mesh)) return;
      o.castShadow = o.receiveShadow = true;
      // What draws many at once is looser about them than they are themselves
      if (!(o instanceof InstancedMesh && o.layers.isEnabled(JOINED))) this.shadowBox.expandByObject(o);
    });
  }

  /** The sun's light, its shadow over the objects */
  private placeSun(light: NonNullable<PreviewLook['sun']>): void {
    const { sun } = this;
    sun.color.setRGB(...light.color);
    sun.intensity = light.intensity;
    const centre = this.shadowBox.isEmpty() ? new Vector3() : this.shadowBox.getCenter(new Vector3());
    const radius = this.shadowBox.isEmpty() ? 1 : Math.max(this.shadowBox.getSize(new Vector3()).length() / 2, 0.01);
    const d = light.direction;
    sun.target.position.copy(centre);
    sun.position.set(centre.x + d[0] * radius * 2, centre.y + d[1] * radius * 2, centre.z + d[2] * radius * 2);
    const cam = sun.shadow.camera;
    cam.left = cam.bottom = -radius;
    cam.right = cam.top = radius;
    cam.near = radius * 0.01;
    cam.far = radius * 4;
    cam.updateProjectionMatrix();
    sun.target.updateMatrixWorld();
  }

  dispose(): void {
    // With its shadow's picture
    this.sun.dispose();
    leaveRenderer('picture', this.renderer);
  }
}
