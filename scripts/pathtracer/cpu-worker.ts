// One thread of the CPU reference: renders the pixels it is given and posts them back (cpu.ts)
import { parentPort, workerData } from 'node:worker_threads';
import { renderCpu } from '../../src/lib/pathtracer/cpu/render.ts';
import { prepareScene } from '../../src/lib/pathtracer/prepare.ts';
import type { RenderOptions } from '../../src/lib/pathtracer/scene.ts';
import { testScene } from './common.ts';

interface Job {
  name: string;
  options: RenderOptions;
  first: number;
  end: number;
}

const isJob = (value: unknown): value is Job => typeof value === 'object' && value !== null && 'name' in value && 'options' in value && 'first' in value && 'end' in value;
const job: unknown = workerData;
if (!isJob(job)) throw new Error('cpu-worker.ts is started by cpu.ts');
const { scene, camera } = testScene(job.name);
const result = renderCpu(prepareScene(scene), camera, job.options, 'mis', job.first, job.end);
parentPort?.postMessage(result);
