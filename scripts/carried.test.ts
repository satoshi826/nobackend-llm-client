import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import weightsLicense from '../sandbox/denoiser/LICENSE.txt?raw';
import notice from '../src/lib/pathtracer/NOTICE.txt?raw';
import { INTEL_PARTS } from './carried';

describe('the licenses of what the app carries', () => {
  it('name whose the denoiser\'s weights and their reader are, above the text they are under', () => {
    expect(INTEL_PARTS).toContain('lib/tza.js, Copyright 2018 Intel Corporation, Apache-2.0');
    expect(INTEL_PARTS).toContain('RenderKit/oidn-weights 28883d17, Copyright Intel Corporation, Apache-2.0');
    expect(weightsLicense).toContain('Apache License\n                           Version 2.0, January 2004');
    // (the reader is Intel's in the package installed: its own header says so)
    expect(readFileSync(resolve(import.meta.dirname, '../node_modules/oidn-webgpu/lib/tza.js'), 'utf8')).toMatch(/^\/\/ Copyright 2018 Intel Corporation\n\/\/ SPDX-License-Identifier: Apache-2.0/);
  });

  it('give the notices of what the path tracer is written after', () => {
    expect(notice).toContain('three.js authors');
    expect(notice).toContain('Copyright (c) 2021 Garrett Johnson');
    expect(notice).toContain('iridescence_fragment.glsl.js');
  });
});
