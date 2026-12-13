// A page to open on a phone (phone.html): our renderer drawing a scene sample after sample, with a report to copy
// back (the device, its limits, the time for a sample, what went wrong). README.md says how it is served.
import { extractCamera, extractScene, Renderer } from '../../../../src/lib/pathtracer/index.ts';
import { testScene } from '../../scenes.ts';
import { buildScene } from './runner.js';

const $ = id => document.getElementById( id );
const report = { userAgent: navigator.userAgent, webgpu: 'gpu' in navigator };
let running = false;

function show() {

	$( 'report' ).textContent = JSON.stringify( report, null, 1 );

}

async function start() {

	const [ w, h ] = $( 'size' ).value.split( 'x' ).map( Number );
	const name = $( 'scene' ).value;
	Object.assign( report, { scene: name, width: w, height: h, error: undefined, lost: undefined } );
	// A new canvas each time: one canvas gives its context to one device
	const canvas = document.createElement( 'canvas' );
	canvas.width = w; canvas.height = h;
	$( 'view' ).replaceChildren( canvas );
	let renderer, ended = false;
	try {

		let t = performance.now();
		renderer = await Renderer.create( canvas );
		report.shaderMs = Math.round( performance.now() - t );
		const limits = renderer.device.limits;
		report.limits = { maxStorageBufferBindingSize: limits.maxStorageBufferBindingSize, maxBufferSize: limits.maxBufferSize, maxStorageBuffersPerShaderStage: limits.maxStorageBuffersPerShaderStage, maxTextureDimension2D: limits.maxTextureDimension2D, maxTextureArrayLayers: limits.maxTextureArrayLayers };
		renderer.device.lost.then( info => { if ( ! ended ) { report.lost = info.message || String( info.reason ); show(); } } );

		t = performance.now();
		let scene, camera;
		if ( name.startsWith( 'sponza' ) ) {

			const three = await buildScene( { scene: name, w, h } );
			scene = extractScene( three.scene, [ 1, 1, 1 ] );
			camera = extractCamera( three.camera );

		} else ( { scene, camera } = testScene( name ) );
		report.sceneMs = Math.round( performance.now() - t );

		const options = { width: w, height: h, samples: 0, maxBounces: 8, rrStart: 2, seed: 1, frame: 0, masking: 'correlated' };
		const began = performance.now();
		while ( running && options.samples < 4096 && ! report.lost ) {

			options.samples += options.samples < 16 ? 1 : 4;
			const result = await renderer.render( scene, camera, options );
			renderer.present( w, h );
			Object.assign( report, { samples: options.samples, msPerSample: + ( ( performance.now() - began ) / options.samples ).toFixed( 1 ), dropped: result.dropped, cutoff: result.cutoff } );
			show();
			// Let the page draw and take a tap
			await new Promise( r => requestAnimationFrame( r ) );

		}

	} catch ( error ) {

		report.error = String( error && error.message || error );

	}

	ended = true;
	renderer?.destroy();
	running = false;
	$( 'start' ).disabled = false; $( 'stop' ).disabled = true;
	show();

}

$( 'start' ).onclick = () => { running = true; $( 'start' ).disabled = true; $( 'stop' ).disabled = false; start(); };
$( 'stop' ).onclick = () => { running = false; };
$( 'copy' ).onclick = () => navigator.clipboard.writeText( JSON.stringify( report, null, 1 ) ).then( () => { $( 'copy' ).textContent = 'Copied'; } );
show();
