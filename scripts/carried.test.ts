import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import weightsLicense from '../sandbox/denoiser/LICENSE.txt?raw';
import bpyNotice from '../src/lib/bpy/NOTICE.txt?raw';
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
    // (Cycles' kernel, read before the thin wall and the sun's disc were written, and the Sobol sequence's parameters)
    expect(notice).toContain('Copyright 2009-2010 Sony Pictures Imageworks Inc., et al. All Rights Reserved.');
    expect(notice).toContain('Copyright 2011-2022 Blender Foundation');
    expect(notice).toContain('Copyright (c) 2008, Frances Y. Kuo and Stephen Joe');
  });

  it('say how bpy was made and name the glTF add-on its glTF writer was written after', () => {
    expect(bpyNotice).toContain('Copyright 2018-2026 The glTF-Blender-IO authors');
    expect(bpyNotice).toContain('io_scene_gltf2');
    // (the Apache-2.0 text both notices point to is the one the list carries)
    expect(weightsLicense).toContain('Apache License');
  });
});
