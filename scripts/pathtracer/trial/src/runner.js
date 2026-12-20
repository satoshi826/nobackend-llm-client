// Runs one renderer on one scene. Used from the page and from a dedicated worker.
import * as THREE from 'three/webgpu';
import { fill, HELD_OUT } from './held-out.js';
import { MATERIAL_SCENES } from './material-scenes.js';

// Scenes built here as three.js scenes, by name
const BUILT = { ...HELD_OUT, ...MATERIAL_SCENES };

const now = () => performance.now();

// ---- GPU memory accounting: sum of live buffer and texture bytes created through WebGPU
const mem = { live: 0, peak: 0, buffers: 0, textures: 0 };
const BPP = { rgba8unorm: 4, 'rgba8unorm-srgb': 4, bgra8unorm: 4, rgba16float: 8, rgba32float: 16, r32float: 4, r32uint: 4, rg32float: 8, rg16float: 4, r16float: 2, r8unorm: 1, rg8unorm: 2, rgba32uint: 16, rg32uint: 8, depth24plus: 4, depth32float: 4, 'depth24plus-stencil8': 4, rgba16uint: 8, r16uint: 2, rg16uint: 4, rg11b10ufloat: 4, rgb9e5ufloat: 4, rgba8uint: 4 };
let patched = false;
function patchDevice() {

	if ( patched || typeof GPUDevice === 'undefined' ) return;
	patched = true;
	const add = n => { mem.live += n; mem.peak = Math.max( mem.peak, mem.live ); };
	const cb = GPUDevice.prototype.createBuffer;
	GPUDevice.prototype.createBuffer = function ( d ) {

		const b = cb.call( this, d );
		const n = d.size; add( n ); mem.buffers += n;
		const destroy = b.destroy.bind( b );
		let done = false;
		b.destroy = () => { if ( ! done ) { done = true; mem.live -= n; mem.buffers -= n; } destroy(); };
		return b;

	};

	const ct = GPUDevice.prototype.createTexture;
	GPUDevice.prototype.createTexture = function ( d ) {

		const t = ct.call( this, d );
		const size = Array.isArray( d.size ) ? d.size : [ d.size.width, d.size.height ?? 1, d.size.depthOrArrayLayers ?? 1 ];
		let n = ( size[ 0 ] || 1 ) * ( size[ 1 ] || 1 ) * ( size[ 2 ] || 1 ) * ( BPP[ d.format ] ?? 4 ) * ( d.sampleCount || 1 );
		if ( ( d.mipLevelCount || 1 ) > 1 ) n *= 4 / 3;
		add( n ); mem.textures += n;
		const destroy = t.destroy.bind( t );
		let done = false;
		t.destroy = () => { if ( ! done ) { done = true; mem.live -= n; mem.textures -= n; } destroy(); };
		return t;

	};

}

export async function adapterReport() {

	const adapter = await navigator.gpu?.requestAdapter();
	if ( ! adapter ) return { webgpu: false };
	const info = adapter.info || {};
	return {
		webgpu: true, vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description,
		isFallbackAdapter: adapter.isFallbackAdapter ?? info.isFallbackAdapter,
		features: [ ...adapter.features ].sort(),
		maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
		maxBufferSize: adapter.limits.maxBufferSize,
		maxStorageBuffersPerShaderStage: adapter.limits.maxStorageBuffersPerShaderStage,
		ua: navigator.userAgent,
	};

}

// ---- scene
/** A description's clear coat and sheen, for materials of every type */
const layersOf = mat => ( {
	clearcoat: mat.clearcoat ?? 0, clearcoatRoughness: mat.clearcoatRoughness ?? 0,
	sheen: mat.sheenColor ? 1 : 0, sheenColor: new THREE.Color().setRGB( ...( mat.sheenColor ?? [ 0, 0, 0 ] ) ), sheenRoughness: mat.sheenRoughness ?? 1,
	transparent: mat.opacity !== undefined, opacity: mat.opacity ?? 1,
	anisotropy: mat.anisotropy ?? 0, anisotropyRotation: mat.anisotropyRotation ?? 0,
	iridescence: mat.iridescence ?? 0, iridescenceIOR: mat.iridescenceIor ?? 1.3, iridescenceThicknessMaximum: mat.iridescenceThickness ?? 400,
} );

/** A description's side ('front', 'back'; without it both) as three.js names it */
const sideOf = mat => mat.side === 'front' ? THREE.FrontSide : mat.side === 'back' ? THREE.BackSide : THREE.DoubleSide;

/**
 * A picture for a material's colour, 64×64: an 8×8 board of dark and light squares with one red and one blue corner
 * square (so that a turn or a flip shows), placed by `repeat`, `rotation`, `offset` and `center` as three.js has them
 */
function boardTexture( { repeat = [ 1, 1 ], rotation = 0, offset = [ 0, 0 ], center = [ 0, 0 ] } ) {

	const data = new Uint8Array( 64 * 64 * 4 );
	for ( let y = 0; y < 64; y ++ ) for ( let x = 0; x < 64; x ++ ) {

		const [ bx, by ] = [ x >> 3, y >> 3 ];
		const color = bx === 0 && by === 0 ? [ 230, 40, 40 ] : bx === 7 && by === 0 ? [ 40, 60, 230 ] : ( bx + by ) % 2 ? [ 60, 60, 60 ] : [ 220, 220, 220 ];
		data.set( [ ...color, 255 ], ( y * 64 + x ) * 4 );

	}

	const tex = new THREE.DataTexture( data, 64, 64, THREE.RGBAFormat, THREE.UnsignedByteType );
	tex.colorSpace = THREE.SRGBColorSpace;
	tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
	tex.magFilter = tex.minFilter = THREE.LinearFilter;
	tex.repeat.set( ...repeat ); tex.rotation = rotation; tex.offset.set( ...offset ); tex.center.set( ...center );
	tex.needsUpdate = true;
	return tex;

}

function meshMaterial( mat ) {

	const material = plainMaterial( mat );
	if ( mat.board ) material.map = boardTexture( mat.board );
	return material;

}

function plainMaterial( mat ) {

	if ( mat.type === 'diffuse' ) return new THREE.MeshPhysicalMaterial( { color: new THREE.Color().setRGB( ...mat.color ), roughness: 1, metalness: 0, specularIntensity: 0, side: sideOf( mat ) } );
	if ( mat.type === 'metal' ) return new THREE.MeshPhysicalMaterial( { ...layersOf( mat ), color: new THREE.Color().setRGB( ...( mat.color ?? [ 1, 1, 1 ] ) ), roughness: mat.roughness, metalness: 1 } );
	if ( mat.type === 'dielectric' ) return new THREE.MeshPhysicalMaterial( { ...layersOf( mat ), color: new THREE.Color().setRGB( ...mat.color ), roughness: mat.roughness, metalness: 0, ior: mat.ior ?? 1.5, specularIntensity: mat.specular ?? 1, specularColor: new THREE.Color().setRGB( ...( mat.specularColor ?? [ 1, 1, 1 ] ) ), side: THREE.DoubleSide } );
	if ( mat.type === 'glass' ) return new THREE.MeshPhysicalMaterial( { ...layersOf( mat ), color: new THREE.Color().setRGB( ...mat.color ), roughness: mat.roughness, metalness: 0, transmission: mat.transmission, ior: mat.ior, thickness: mat.thin ? 0 : 1, attenuationColor: new THREE.Color().setRGB( ...( mat.attenuationColor ?? [ 1, 1, 1 ] ) ), attenuationDistance: mat.attenuationDistance ?? Infinity, ...( mat.side ? { side: sideOf( mat ) } : {} ), ...( mat.dispersion ? { dispersion: mat.dispersion } : {} ), ...( mat.scatterColor ? { userData: { scatterColor: mat.scatterColor, scatterStrength: mat.scatter ?? 1 } } : {} ) } );
	if ( mat.type === 'emitter' ) return new THREE.MeshPhysicalMaterial( { color: 0x000000, roughness: 1, metalness: 0, specularIntensity: 0, emissive: new THREE.Color().setRGB( ...mat.radiance.map( v => v / mat.radiance[ 0 ] ) ), emissiveIntensity: mat.radiance[ 0 ], side: sideOf( mat ) } );
	throw new Error( 'material ' + mat.type );

}

function constantEnv( rgb ) {

	const w = 16, h = 8, data = new Float32Array( w * h * 4 );
	for ( let i = 0; i < w * h; i ++ ) data.set( [ rgb[ 0 ], rgb[ 1 ], rgb[ 2 ], 1 ], i * 4 );
	const tex = new THREE.DataTexture( data, w, h, THREE.RGBAFormat, THREE.FloatType );
	tex.mapping = THREE.EquirectangularReflectionMapping;
	tex.minFilter = tex.magFilter = THREE.LinearFilter;
	tex.colorSpace = THREE.LinearSRGBColorSpace;
	tex.needsUpdate = true;
	return tex;

}

/** A picture of the sky (rows from the top) as three.js takes it: rows from the bottom, with alpha */
function mapEnv( { width, height, data } ) {

	const flipped = new Float32Array( width * height * 4 ).fill( 1 );
	for ( let y = 0; y < height; y ++ ) {

		for ( let x = 0; x < width; x ++ ) flipped.set( data.subarray( ( y * width + x ) * 3, ( y * width + x ) * 3 + 3 ), ( ( height - 1 - y ) * width + x ) * 4 );

	}

	const tex = new THREE.DataTexture( flipped, width, height, THREE.RGBAFormat, THREE.FloatType );
	tex.mapping = THREE.EquirectangularReflectionMapping;
	tex.minFilter = tex.magFilter = THREE.LinearFilter;
	tex.wrapS = THREE.RepeatWrapping;
	tex.colorSpace = THREE.LinearSRGBColorSpace;
	tex.needsUpdate = true;
	return tex;

}

export async function buildScene( cfg ) {

	const scene = new THREE.Scene();
	let camera, environment = [ 1, 1, 1 ], environmentMap;
	if ( cfg.scene.startsWith( 'sponza' ) ) {

		const { GLTFLoader } = await import( 'three/addons/loaders/GLTFLoader.js' );
		const gltf = await new GLTFLoader().loadAsync( '/public/sponza/Sponza.gltf' );
		scene.add( gltf.scene );
		const env = constantEnv( [ 1, 1, 1 ] );
		scene.environment = env; scene.background = env;
		if ( cfg.scene === 'sponza_base' ) {

			// What all three renderers draw alike: the white sky only, and of each material only its color, its color
			// texture and its alpha cutoff, on a diffuse surface with two sides
			const simple = new Map();
			gltf.scene.traverse( o => {

				if ( ! o.isMesh ) return;
				const m = o.material;
				if ( ! simple.has( m ) ) simple.set( m, new THREE.MeshPhysicalMaterial( { map: m.map, color: m.color, alphaTest: m.alphaTest, opacity: m.opacity, roughness: 1, metalness: 0, specularIntensity: 0, side: THREE.DoubleSide } ) );
				o.material = simple.get( m );

			} );

		} else if ( cfg.scene === 'sponza_smooth' || cfg.scene === 'sponza_dull' ) {

			// The file's materials without their normal textures, or without the shiny layer of what is not metal:
			// which of the two a difference from another renderer comes from
			gltf.scene.traverse( o => {

				if ( ! o.isMesh ) return;
				if ( cfg.scene === 'sponza_smooth' ) o.material.normalMap = null; else o.material.specularIntensity = 0;

			} );

		} else if ( cfg.scene === 'sponza' ) {

			// 'sponza_maps' is neither: the materials as the file has them (normal, roughness and metalness textures, the
			// shiny layer), under the white sky only
			const sun = new THREE.DirectionalLight( 0xffffff, 5 );
			sun.position.set( 2, 20, 3 ); sun.target.position.set( 0, 0, 0 );
			scene.add( sun, sun.target );

		}

		camera = new THREE.PerspectiveCamera( 60, cfg.w / cfg.h, 0.05, 200 );
		camera.position.set( - 8, 2, - 0.5 ); camera.lookAt( 4, 4, 0 );

	} else if ( cfg.scene.startsWith( 'khronos:' ) ) {

		// A model of Khronos' glTF-Sample-Assets (assets.ts fetches them; cfg.file: its path under public/khronos),
		// as it stands in the file, under the sky's picture (test-scenes.ts), seen from the front, a little from the right and from above;
		// with our plugins for the extensions three.js's loader leaves out (gltf-plugins.ts)
		const { GLTFLoader } = await import( 'three/addons/loaders/GLTFLoader.js' );
		const { nodeVisibility, specularGlossiness, diffuseTransmission, scatter } = await import( '../../../../src/lib/pathtracer/gltf-plugins.ts' );
		const loader = new GLTFLoader().register( nodeVisibility ).register( specularGlossiness ).register( diffuseTransmission ).register( scatter );
		const gltf = await loader.loadAsync( '/public/khronos/' + cfg.file.split( '/' ).map( encodeURIComponent ).join( '/' ) );
		scene.add( gltf.scene );
		scene.updateMatrixWorld( true );
		environmentMap = ( await import( '../../../../src/lib/pathtracer/test-scenes.ts' ) ).skyMap();
		const env = mapEnv( environmentMap ); scene.environment = env; scene.background = env;
		const box = new THREE.Box3().setFromObject( gltf.scene );
		const ball = box.getBoundingSphere( new THREE.Sphere() );
		const radius = ball.radius > 0 && Number.isFinite( ball.radius ) ? ball.radius : 1;
		const centre = Number.isFinite( ball.center.x ) ? ball.center : new THREE.Vector3();
		camera = new THREE.PerspectiveCamera( 40, cfg.w / cfg.h, radius / 100, radius * 100 );
		camera.position.copy( centre ).add( new THREE.Vector3( 0.45, 0.3, 1 ).normalize().multiplyScalar( radius / Math.sin( 20 * Math.PI / 180 ) * 1.05 ) );
		camera.lookAt( centre );

	} else {

		const build = BUILT[ cfg.scene ];
		const js = build ? fill( build, scene, meshMaterial ) : await ( await fetch( `/public/scenes/${ cfg.scene }.json` ) ).json();
		for ( const m of build ? [] : js.meshes ) {

			const g = new THREE.BufferGeometry();
			g.setAttribute( 'position', new THREE.BufferAttribute( new Float32Array( m.pos ), 3 ) );
			g.setAttribute( 'normal', new THREE.BufferAttribute( new Float32Array( m.nor ), 3 ) );
			g.setAttribute( 'uv', new THREE.BufferAttribute( new Float32Array( m.pos.length / 3 * 2 ), 2 ) );
			const mesh = new THREE.Mesh( g, meshMaterial( m.mat ) );
			mesh.name = m.name;
			scene.add( mesh );

		}

		for ( const light of js.lights ?? [] ) scene.add( light, ...( light.target ? [ light.target ] : [] ) );
		if ( js.fog ) scene.fog = new THREE.FogExp2( new THREE.Color( ...js.fog.color ), js.fog.density );
		if ( js.sky ) {

			environmentMap = ( await import( '../../../../src/lib/pathtracer/test-scenes.ts' ) ).skyMap();
			const env = mapEnv( environmentMap ); scene.environment = env; scene.background = env;

		} else if ( js.env ) { const env = constantEnv( js.env ); scene.environment = env; scene.background = env; } else scene.background = new THREE.Color( 0x000000 );
		environment = js.sky ? [ 1, 1, 1 ] : js.env ?? [ 0, 0, 0 ];
		camera = new THREE.PerspectiveCamera( js.camera.fov, cfg.w / cfg.h, 0.01, 100 );
		camera.position.set( ...js.camera.pos ); camera.lookAt( ...js.camera.target );

	}

	camera.updateMatrixWorld(); scene.updateMatrixWorld( true );
	let tris = 0;
	scene.traverse( o => { if ( o.isMesh ) tris += ( o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count ) / 3; } );
	return { scene, camera, tris, environment, environmentMap };

}

// ---- the scene as a glTF file, for a renderer outside the browser (Blender's Cycles: ../../cycles.ts)
// out.glbB64: the file (none for a scene that is a glTF file already: cfg.file === false, or a Khronos model);
// out.camera (with cfg.lens as `lens`); out.environment (the sky's colour) or out.arrays.sky with out.sky (its picture: r, g, b, rows from the
// top); out.areaLights (glTF has none: each one's matrix, size and radiance)
async function exportGltf( cfg, out ) {

	const { scene, camera, environment, environmentMap } = await buildScene( cfg );
	const forward = camera.getWorldDirection( new THREE.Vector3() );
	out.camera = { pos: camera.position.toArray(), target: camera.position.clone().add( forward ).toArray(), fov: camera.fov, near: camera.near, far: camera.far, ...( cfg.lens ? { lens: cfg.lens } : {} ) };
	if ( environmentMap ) { out.sky = { width: environmentMap.width, height: environmentMap.height }; out.arrays = { sky: environmentMap.data }; } else out.environment = environment;
	if ( cfg.file === false || cfg.scene.startsWith( 'khronos:' ) ) return;
	// glTF's lights shine along their own -z: turn each light to its target
	const aimed = [];
	out.areaLights = [];
	scene.traverse( o => {

		if ( o.isDirectionalLight || o.isSpotLight ) aimed.push( o );
		if ( o.isRectAreaLight ) out.areaLights.push( { matrix: o.matrixWorld.toArray(), width: o.width, height: o.height, radiance: o.color.toArray().map( v => v * o.intensity ) } );
		// glTF has no surface with its back side only: the triangles are turned over
		if ( o.isMesh && o.material.side === THREE.BackSide ) {

			const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
			for ( const name of Object.keys( g.attributes ) ) {

				const a = g.attributes[ name ], n = a.itemSize, d = a.array;
				for ( let t = 0; t < a.count; t += 3 ) for ( let k = 0; k < n; k ++ ) {

					const keep = d[ ( t + 1 ) * n + k ]; d[ ( t + 1 ) * n + k ] = d[ ( t + 2 ) * n + k ]; d[ ( t + 2 ) * n + k ] = keep;

				}

				if ( name === 'normal' ) for ( let i = 0; i < d.length; i ++ ) d[ i ] = - d[ i ];

			}

			o.geometry = g;
			o.material = o.material.clone(); o.material.side = THREE.FrontSide;

		}

	} );
	for ( const light of aimed ) {

		light.lookAt( light.target.getWorldPosition( new THREE.Vector3() ) );
		light.add( light.target );
		light.target.position.set( 0, 0, - 1 );

	}

	// The exporter leaves out the point a texture turns about: it goes into the offset. And each material gets a
	// name, for cycles.py to find it in the file
	const materials = new Set();
	scene.traverse( o => { if ( o.isMesh ) materials.add( o.material ); } );
	[ ...materials ].forEach( ( material, i ) => {

		material.name = 'm' + i;
		const map = material.map;
		if ( ! map ) return;
		map.updateMatrix();
		map.offset.set( map.matrix.elements[ 6 ], map.matrix.elements[ 7 ] ); map.center.set( 0, 0 );

	} );
	scene.environment = null; scene.background = null;
	const { GLTFExporter } = await import( 'three/addons/exporters/GLTFExporter.js' );
	const bytes = new Uint8Array( await new GLTFExporter().parseAsync( scene, { binary: true } ) );
	let text = '';
	for ( let i = 0; i < bytes.length; i += 0x8000 ) text += String.fromCharCode.apply( null, bytes.subarray( i, i + 0x8000 ) );
	out.glbB64 = btoa( text );

}

// ---- three-gpu-pathtracer
async function runTGP( cfg, canvas, out ) {

	const { WebGPUPathTracer, RANDOM_PCG, RANDOM_SOBOL } = await import( 'three-gpu-pathtracer/webgpu' );
	const renderer = new THREE.WebGPURenderer( { canvas, antialias: false, trackTimestamp: true } );
	await renderer.init();
	renderer.setPixelRatio( 1 );
	renderer.setSize( cfg.w, cfg.h, false );
	renderer.toneMapping = THREE.NoToneMapping;
	const device = renderer.backend.device;
	out.lost = null;
	device.lost.then( i => { out.lost = i.message || String( i.reason ); } );

	const { scene, camera, tris } = await buildScene( cfg );
	out.tris = tris;
	const pt = new WebGPUPathTracer( renderer );
	pt.maxBounces = cfg.bounces;
	pt.clampIndirect = 0; pt.clampDirect = 0; pt.filterGlossyFactor = 0;
	pt.renderDelay = 0; pt.fadeDuration = 0; pt.dynamicLowRes = false; pt.minSamples = 0;
	pt.renderToCanvas = cfg.toCanvas !== false;
	if ( cfg.frameBudget ) { pt.adaptiveFrameBudget = false; pt.frameBudget = cfg.frameBudget; }
	if ( cfg.megakernel ) pt.useMegakernel( true );
	if ( cfg.random === 'pcg' ) pt.setRandom( RANDOM_PCG );
	if ( cfg.random === 'sobol' ) pt.setRandom( RANDOM_SOBOL );
	if ( cfg.bvhWorker ) {

		const { GenerateMeshBVHWorker } = await import( 'three-mesh-bvh/worker' );
		pt.setBVHWorker( GenerateMeshBVHWorker );

	}

	let t = now();
	await pt.setScene( scene, camera );
	out.sceneMs = now() - t;

	const renderTo = async spp => {

		pt.maxSamples = spp;
		let calls = 0, counts = null;
		const t0 = now();
		for ( ;; ) {

			pt.renderSample();
			calls ++;
			await device.queue.onSubmittedWorkDone();
			if ( pt.compiling ) await new Promise( r => setTimeout( r, 5 ) );
			if ( calls % ( cfg.checkEvery || 2 ) === 0 ) {

				counts = await pt.getSampleCountsAsync();
				if ( counts.min >= spp ) break;

			}

			if ( now() - t0 > ( cfg.timeoutMs || 240000 ) ) throw new Error( 'timeout: counts=' + JSON.stringify( counts ) + ' compiling=' + pt.compiling + ' lost=' + out.lost );
			if ( out.lost ) throw new Error( 'device lost: ' + out.lost );

		}

		return { ms: now() - t0, calls, counts: { min: counts.min, max: counts.max, avg: counts.avg } };

	};

	// warm-up (compiles the kernels), then the timed run from a reset
	if ( cfg.seedHack !== undefined ) { pt.stableNoise = false; }
	t = now();
	out.warm = await renderTo( cfg.warmSpp || 2 );
	out.warmMs = now() - t;
	if ( cfg.seedHack !== undefined ) pt._pathTracer.globalSeed = cfg.seedHack - 1;
	pt.reset();
	out.run = await renderTo( cfg.spp );
	out.frameBudgetEnd = pt.frameBudget;
	out.globalSeed = pt._pathTracer?.globalSeed;

	if ( cfg.readback !== false ) {

		const rt = new THREE.RenderTarget( cfg.w, cfg.h, { type: THREE.FloatType, format: THREE.RGBAFormat, depthBuffer: false } );
		pt.renderTo( rt, { output: 'accumulated', resize: false } );
		const px = await renderer.readRenderTargetPixelsAsync( rt, 0, 0, cfg.w, cfg.h );
		out.pixels = new Float32Array( px.buffer.slice( px.byteOffset, px.byteOffset + cfg.w * cfg.h * 16 ) );
		out.pixelType = px.constructor.name; out.pixelLen = px.length;

	}

	out.mem = { ...mem };
	pt.dispose(); renderer.dispose();

}

// ---- MuTracer
async function runMU( cfg, canvas, out ) {

	const { Engine, Render } = await import( '@meimu/mutracer' );
	const { THREESync } = await import( '@meimu/mutracer/three' );
	const engine = new Engine( { canvas, backend: 'webgpu' } );
	const errors = [];
	engine.on( 'error', e => errors.push( String( e ) ) );
	engine.on( 'devicelost', e => { out.lost = JSON.stringify( e ); } );
	out.info = await engine.init();
	engine.display.setSize( cfg.w, cfg.h );
	if ( cfg.bvhBuilder ) engine.bvhBuilder = cfg.bvhBuilder;
	if ( cfg.bvhLayout ) engine.bvhLayout = cfg.bvhLayout;

	const { scene, camera, tris } = await buildScene( cfg );
	out.tris = tris;
	let t = now();
	const sync = new THREESync( engine, { scene, camera } );
	sync.update();
	out.syncMs = now() - t;
	t = now();
	if ( engine.scene ) await engine.prepare( engine.scene );
	engine.update();
	out.sceneMs = now() - t + out.syncMs;

	const opts = { width: cfg.w, height: cfg.h, bounces: cfg.bounces, bevel: false, maxSamples: Math.max( cfg.spp, 16 ) };
	if ( cfg.random === 'pcg' ) opts.samplingPattern = 'random';
	if ( cfg.random === 'sobol' ) opts.samplingPattern = 'sobol';
	if ( cfg.directLightCandidates ) opts.directLightCandidates = cfg.directLightCandidates;
	const render = new Render( engine, opts );

	const conv = { samples: 0, sampleSequenceOffset: cfg.seedOffset || 0, timeoutMs: cfg.timeoutMs || 240000 };
	if ( cfg.samplesPerBatch ) conv.samplesPerBatch = cfg.samplesPerBatch;
	t = now();
	out.warm = await render.converge( { ...conv, samples: cfg.warmSpp || 2 } );
	out.warmMs = now() - t;
	render.restart();
	t = now();
	if ( cfg.refineLoop ) {

		// progressive path: refine() until the sample count is reached
		let calls = 0;
		while ( render.samples < cfg.spp ) {

			const st = render.refine();
			calls ++;
			if ( st === 'error' ) throw new Error( 'refine error ' + errors.join( '|' ) );
			await engine.device.queue.onSubmittedWorkDone();
			if ( now() - t > conv.timeoutMs ) throw new Error( 'timeout samples=' + render.samples + ' status=' + render.status );

		}

		out.run = { ms: now() - t, calls, samples: render.samples };

	} else {

		const r = await render.converge( { ...conv, samples: cfg.spp } );
		await engine.device.queue.onSubmittedWorkDone();
		out.run = { ms: now() - t, samples: r.samples, avg: r.averageSamplesPerPixel };

	}

	if ( cfg.readback !== false ) {

		const px = await render.readPixels( 'hdr' );
		out.pixels = new Float32Array( px.data.buffer.slice( px.data.byteOffset, px.data.byteOffset + px.data.byteLength ) );
		out.pw = px.width; out.ph = px.height;

	}

	if ( cfg.present !== false ) engine.display.present( render );
	try {

		const d = engine.getDiagnostics();
		out.diag = JSON.parse( JSON.stringify( d, ( k, v ) => ( typeof v === 'bigint' ? Number( v ) : v ) ) );

	} catch ( e ) { out.diagError = String( e ); }

	out.errors = errors;
	out.mem = { ...mem };
	render.dispose(); engine.dispose();

}

// ---- our own path tracer (src/lib/pathtracer)
// cfg: scene, w, h, spp, bounces, rrStart, seed, surface, sampler, features, schedule (how the work is cut up), steps,
//   instances (a three.js scene as one instance for each object, not as one mesh), lens ({ radius, focus }: a thin
//   lens on the camera of a three.js scene, as Camera.lensRadius and focusDistance; three-gpu-pathtracer is not given it),
//   mode 'probe' (the shader's functions against TypeScript's), mode 'resume' (stop after cfg.stopAfter passes, read
//   everything back, go on in a new renderer), mode 'failed' (stop after cfg.stopAfter passes, ask for a render that
//   cannot begin, then for the first one again), where 'ours-worker' (through src/lib/pathtracer/gpu/worker.ts),
//   cache (RenderOptions.cache; without it false: what is measured is the exact renderer unless the cache is asked
//   for; 'unsaid': no cache option, the renderer's own default)
async function runOurs( cfg, canvas, out ) {

	const { Renderer } = await import( '../../../../src/lib/pathtracer/index.ts' );
	const { prepareScene } = await import( '../../../../src/lib/pathtracer/prepare.ts' );
	const { testScene } = await import( '../../scenes.ts' );
	const options = { width: cfg.w, height: cfg.h, samples: cfg.spp, maxBounces: cfg.bounces, rrStart: cfg.rrStart ?? 8, seed: cfg.seed ?? 1, frame: cfg.frame ?? 0, surface: cfg.surface, sampler: cfg.sampler, features: cfg.features, caustics: cfg.caustics, cache: cfg.cache === 'unsaid' ? undefined : ( cfg.cache ?? false ) };
	if ( cfg.mode === 'probe' ) {

		const { probe } = await import( '../../probe.ts' );
		out.probe = await probe( cfg.scene, options );
		return;

	}

	let scene, camera;
	if ( cfg.scene.startsWith( 'sponza' ) || cfg.scene.startsWith( 'khronos:' ) || BUILT[ cfg.scene ] ) {

		// Through three.js, as the two other renderers get it
		const { extractScene, extractCamera } = await import( '../../../../src/lib/pathtracer/extract.ts' );
		const three = await buildScene( cfg );
		const t0 = now();
		// The sky and the background come with the three.js scene
		// cfg.sunAngle: the angle a directional light's disc spans, in place of the sun's
		scene = extractScene( three.scene, three.environment, { instances: cfg.instances, ...( cfg.sunAngle === undefined ? {} : { sunAngle: cfg.sunAngle } ) } );
		// cfg.whiteMap: the sky as a white picture of that width, in place of one colour
		if ( cfg.whiteMap ) scene.environmentMap = { width: cfg.whiteMap, height: cfg.whiteMap / 2, data: new Float32Array( cfg.whiteMap * cfg.whiteMap / 2 * 3 ).fill( 1 ) };
		camera = extractCamera( three.camera );
		if ( cfg.lens ) camera = { ...camera, lensRadius: cfg.lens.radius, focusDistance: cfg.lens.focus };
		out.extractMs = now() - t0;
		out.textures = scene.textures.length;

	} else ( { scene, camera } = testScene( cfg.scene ) );
	if ( cfg.where === 'ours-worker' ) {

		const worker = new Worker( new URL( '../../../../src/lib/pathtracer/gpu/worker.ts', import.meta.url ), { type: 'module' } );
		const offscreen = canvas.transferControlToOffscreen();
		const t = now();
		const reply = await new Promise( ( resolve, reject ) => {

			worker.onmessage = e => resolve( e.data );
			worker.onerror = e => reject( new Error( 'worker error: ' + ( e.message || e ) ) );
			worker.postMessage( { scene, camera, options, schedule: cfg.schedule, canvas: offscreen }, [ offscreen ] );

		} );
		worker.terminate();
		if ( reply.error ) throw new Error( reply.error );
		out.run = { ms: now() - t, ...reply.result };
		out.pixels = reply.pixels;
		return;

	}

	let t = now();
	let renderer = await Renderer.create( canvas );
	out.compileMs = now() - t;
	out.limits = { maxStorageBufferBindingSize: renderer.device.limits.maxStorageBufferBindingSize, maxStorageBuffersPerShaderStage: renderer.device.limits.maxStorageBuffersPerShaderStage };
	renderer.device.lost.then( i => { out.lost = i.message || String( i.reason ); } );
	t = now();
	const prepared = prepareScene( scene );
	out.sceneMs = now() - t;
	out.tris = prepared.triangles.length / 12;

	if ( cfg.mode === 'resume' ) {

		const first = await renderer.render( scene, camera, options, { ...cfg.schedule, maxPasses: cfg.stopAfter } );
		const checkpoint = await renderer.checkpoint();
		renderer.destroy();
		renderer = await Renderer.create();
		out.run = { first, ...await renderer.render( scene, camera, options, cfg.schedule, checkpoint ) };

	} else if ( cfg.mode === 'failed' ) {

		// stopped part-way, then an image no buffer of the device holds, which is refused, then the first render again
		await renderer.render( scene, camera, options, { ...cfg.schedule, maxPasses: cfg.stopAfter } );
		out.refused = await renderer.render( scene, camera, { ...options, width: 65536, height: 65536 }, cfg.schedule ).then( () => 'not refused', e => e.message );
		out.run = await renderer.render( scene, camera, options, cfg.schedule );

	} else if ( cfg.mode === 'raise' ) {

		// stopped on the way to half the samples, then asked for all of them
		const first = await renderer.render( scene, camera, { ...options, samples: cfg.spp >> 1 }, { ...cfg.schedule, maxPasses: cfg.stopAfter } );
		out.run = { first, ...await renderer.render( scene, camera, options, cfg.schedule ) };

	} else {

		// warm-up, then the timed run from the start
		t = now();
		out.warm = await renderer.render( scene, camera, { ...options, samples: cfg.warmSpp || 2, seed: options.seed + 1000 }, cfg.schedule );
		out.warmMs = now() - t;
		t = now();
		// cfg.steps: the samples are reached a few at a time, as a page that shows the picture while it renders does
		for ( let n = cfg.steps; cfg.steps && n < cfg.spp; n += cfg.steps ) await renderer.render( scene, camera, { ...options, samples: n }, cfg.schedule );
		const result = await renderer.render( scene, camera, options, cfg.schedule );
		await renderer.device.queue.onSubmittedWorkDone();
		out.run = { ms: now() - t, ...result };
		if ( cfg.present !== false && canvas.getContext ) renderer.present( cfg.w, cfg.h );

	}

	if ( cfg.readback !== false ) out.pixels = await renderer.read();
	if ( cfg.denoise ) await denoiseOurs( cfg, renderer, scene, camera, options, out );
	out.mem = { ...mem };
	renderer.destroy();

}

// cfg.denoise: { guideSpp, weights ('rt_hdr_alb_nrm' | 'rt_hdr_alb_nrm_small'), times }. The guides (the first
// surface's colour and normal) from our renderer, then oidn-webgpu on the renderer's own device (default limits, no
// optional feature), with the weights MuTracer's package carries. out.arrays: denoised, albedo, normal.
async function denoiseOurs( cfg, renderer, scene, camera, options, out ) {

	const d = cfg.denoise;
	let t = now();
	const guides = await renderer.guides( scene, camera, options, d.guideSpp ?? 16 );
	out.guidesMs = now() - t;
	t = now();
	const again = await renderer.guides( scene, camera, options, d.guideSpp ?? 16 );
	out.guidesAgainMs = now() - t;
	out.guidesSame = same( guides.albedo, again.albedo ) && same( guides.normal, again.normal );
	const { loadDenoiser } = await import( 'oidn-webgpu' );
	t = now();
	const weights = await ( await fetch( '/node_modules/@meimu/mutracer/oidn/weights/' + ( d.weights ?? 'rt_hdr_alb_nrm' ) + '.tza' ) ).arrayBuffer();
	out.weightBytes = weights.byteLength;
	// d.ownDevice: the device oidn-webgpu asks for itself (every feature it can use, a larger workgroup storage)
	const denoiser = await loadDenoiser( weights, { ...( d.ownDevice ? {} : { device: renderer.device } ), hdr: true, ...d.options } );
	out.denoiserInfo = JSON.parse( JSON.stringify( denoiser.getRuntimeInfo() ) );
	out.denoiserLoadMs = now() - t;
	const image = data => ( { data, width: cfg.w, height: cfg.h } );
	const inputs = () => ( { color: image( out.pixels.slice() ), albedo: image( guides.albedo.slice() ), normal: image( guides.normal.slice() ) } );
	out.denoiseMs = [];
	let first;
	for ( let i = 0; i < ( d.times ?? 3 ); i ++ ) {

		t = now();
		const { output, stats } = await denoiser.denoise( inputs(), { priority: d.priority ?? 'throughput', ...d.run } );
		out.denoiseMs.push( now() - t );
		if ( ! first ) { first = output.data; out.denoiseStats = JSON.parse( JSON.stringify( stats ) ); }
		else out.denoiseSame = ( out.denoiseSame ?? true ) && same( first, output.data );

	}

	out.arrays = { ...out.arrays, denoised: first, albedo: guides.albedo, normal: guides.normal };

}

function same( a, b ) {

	if ( a.length !== b.length ) return false;
	const x = new Uint32Array( a.buffer, a.byteOffset, a.length ), y = new Uint32Array( b.buffer, b.byteOffset, b.length );
	for ( let i = 0; i < x.length; i ++ ) if ( x[ i ] !== y[ i ] ) return false;
	return true;

}

// Makes the adapter look like a device with only the spec-default limits and no optional features.
async function forceDefaultLimits( out, mode ) {

	// mode 'default': spec-default limits, no optional feature.
	// mode 'android': no optional feature; limits as requested but capped at 256 MiB buffers/bindings and 10 storage buffers per stage.
	const adapter = await navigator.gpu.requestAdapter();
	const realLimits = adapter.limits, realFeatures = adapter.features;
	let core = realFeatures.has( 'core-features-and-limits' ) ? [ 'core-features-and-limits' ] : [];
	// mode 'nofloatfilter': everything the adapter has except float32-filterable
	if ( mode === 'nofloatfilter' ) core = [ ...realFeatures ].filter( f => f !== 'float32-filterable' );
	const d0 = await adapter.requestDevice( { requiredFeatures: core } );
	const limits = {};
	for ( const k in d0.limits ) limits[ k ] = d0.limits[ k ];
	d0.destroy();
	if ( mode !== 'default' ) {

		for ( const k in realLimits ) limits[ k ] = realLimits[ k ];
		if ( mode !== 'android' ) { /* keep real limits */ } else {
		limits.maxStorageBufferBindingSize = limits.maxBufferSize = 268435456;
		limits.maxStorageBuffersPerShaderStage = 10;
		limits.maxStorageBuffersInFragmentStage = Math.min( limits.maxStorageBuffersInFragmentStage ?? 10, 10 );
		limits.maxStorageBuffersInVertexStage = Math.min( limits.maxStorageBuffersInVertexStage ?? 10, 10 );
		}

	}

	Object.defineProperty( GPUAdapter.prototype, 'features', { get() { return new Set( core ); } } );
	Object.defineProperty( GPUAdapter.prototype, 'limits', { get() { return limits; } } );
	const rd = GPUAdapter.prototype.requestDevice;
	out.requested = [];
	GPUAdapter.prototype.requestDevice = function ( desc = {} ) {

		out.requested.push( { features: [ ...( desc.requiredFeatures || [] ) ], limits: Object.keys( desc.requiredLimits || {} ).length } );
		const requiredLimits = {};
		if ( mode !== 'default' ) for ( const k in ( desc.requiredLimits || {} ) ) if ( k in limits ) requiredLimits[ k ] = Math.min( desc.requiredLimits[ k ], limits[ k ] );
		// alignment limits are "lower is better": keep the device default for those
		for ( const k of Object.keys( requiredLimits ) ) if ( k.startsWith( 'min' ) ) delete requiredLimits[ k ];
		return rd.call( this, { label: desc.label, requiredFeatures: core, requiredLimits } );

	};

	out.forcedLimits = { mode, maxStorageBufferBindingSize: limits.maxStorageBufferBindingSize, maxBufferSize: limits.maxBufferSize, maxStorageBuffersPerShaderStage: limits.maxStorageBuffersPerShaderStage, maxComputeInvocationsPerWorkgroup: limits.maxComputeInvocationsPerWorkgroup, maxTextureDimension2D: limits.maxTextureDimension2D, maxTextureArrayLayers: limits.maxTextureArrayLayers };

}

export async function run( cfg, canvas ) {

	patchDevice();
	mem.live = mem.peak = mem.buffers = mem.textures = 0;
	const out = { cfg, hasDocument: typeof document !== 'undefined', canvasType: canvas.constructor.name };
	if ( cfg.lowLimits ) await forceDefaultLimits( out, cfg.lowLimits );
	const t = now();
	if ( cfg.renderer === 'gltf' ) await exportGltf( cfg, out ); else if ( cfg.renderer === 'ours' ) await runOurs( cfg, canvas, out ); else if ( cfg.renderer === 'tgp' ) await runTGP( cfg, canvas, out ); else await runMU( cfg, canvas, out );
	out.totalMs = now() - t;
	return out;

}
