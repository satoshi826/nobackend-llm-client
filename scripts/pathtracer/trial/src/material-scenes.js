// Scenes for the materials of stage 3b, built as three.js scenes so that three-gpu-pathtracer draws them too.
// Unlike the held-out scenes these may be used to choose a change.
import * as THREE from 'three/webgpu';
import { quad } from './held-out.js';

/**
 * Balls with the dielectric's shiny layer, from nearly smooth to rough, in three colours and one of them black, on
 * a shiny grey floor under a lamp and a dim sky
 */
function shinyBalls( add ) {

	const colors = [ [ 0.8, 0.15, 0.1 ], [ 0.1, 0.35, 0.8 ], [ 0.02, 0.02, 0.02 ] ];
	const ball = new THREE.SphereGeometry( 0.4, 48, 24 );
	add( quad( [ - 6, 0, 6 ], [ 6, 0, 6 ], [ 6, 0, - 6 ], [ - 6, 0, - 6 ] ), { type: 'dielectric', color: [ 0.5, 0.5, 0.5 ], roughness: 0.2 } );
	add( quad( [ - 1, 4, - 1 ], [ 1, 4, - 1 ], [ 1, 4, 1 ], [ - 1, 4, 1 ] ), { type: 'emitter', radiance: [ 12, 12, 12 ] } );
	for ( let row = 0; row < 3; row ++ ) {

		for ( let column = 0; column < 5; column ++ ) add( ball, { type: 'dielectric', color: colors[ row ], roughness: 0.05 + column * 0.2 } ).position.set( column - 2, 0.4, row - 1 );

	}

	return { env: [ 0.3, 0.35, 0.4 ], camera: { fov: 40, pos: [ 0, 2.6, 4.8 ], target: [ 0, 0.3, 0 ] } };

}

/**
 * Balls of glass on a white floor under a lamp and a dim sky. Front row: solid, clear, from smooth to rough. Back
 * row: solid and smooth with the index of water, solid that takes blue and green from the light on its way through,
 * rough with a tinted surface, a thin-walled bubble, and half glass over red.
 */
function glassBalls( add ) {

	const ball = new THREE.SphereGeometry( 0.4, 64, 32 );
	const glass = { type: 'glass', color: [ 1, 1, 1 ], roughness: 0, ior: 1.5, transmission: 1 };
	add( quad( [ - 6, 0, 6 ], [ 6, 0, 6 ], [ 6, 0, - 6 ], [ - 6, 0, - 6 ] ), { type: 'diffuse', color: [ 0.7, 0.7, 0.7 ] } );
	add( quad( [ - 1.5, 4, - 1.5 ], [ 1.5, 4, - 1.5 ], [ 1.5, 4, 1.5 ], [ - 1.5, 4, 1.5 ] ), { type: 'emitter', radiance: [ 8, 8, 8 ] } );
	const front = [ 0, 0.15, 0.3, 0.5, 0.8 ].map( roughness => ( { ...glass, roughness } ) );
	const back = [
		{ ...glass, ior: 1.33 },
		{ ...glass, attenuationColor: [ 0.9, 0.3, 0.15 ], attenuationDistance: 0.4 },
		{ ...glass, color: [ 0.2, 0.6, 0.9 ], roughness: 0.3 },
		{ ...glass, roughness: 0.1, thin: true },
		{ ...glass, color: [ 0.8, 0.15, 0.1 ], roughness: 0.2, transmission: 0.5 },
	];
	front.forEach( ( material, column ) => add( ball, material ).position.set( column - 2, 0.4, 0.6 ) );
	back.forEach( ( material, column ) => add( ball, material ).position.set( column - 2, 0.4, - 0.6 ) );
	return { env: [ 0.3, 0.35, 0.4 ], camera: { fov: 40, pos: [ 0, 2.6, 4.8 ], target: [ 0, 0.3, 0 ] } };

}

/**
 * Balls of every kind (diffuse, rough and smoother metal, shiny colours, glass) on a grey floor under the sky's
 * picture (skyMap in test-scenes.ts) and nothing else: the sun is a few texels of it
 */
function skyBalls( add ) {

	const ball = new THREE.SphereGeometry( 0.4, 64, 32 );
	add( quad( [ - 6, 0, 6 ], [ 6, 0, 6 ], [ 6, 0, - 6 ], [ - 6, 0, - 6 ] ), { type: 'dielectric', color: [ 0.5, 0.5, 0.5 ], roughness: 0.6 } );
	const front = [
		{ type: 'diffuse', color: [ 0.8, 0.8, 0.8 ] },
		{ type: 'metal', roughness: 0.5 },
		{ type: 'metal', roughness: 0.15, color: [ 0.9, 0.7, 0.3 ] },
		{ type: 'dielectric', color: [ 0.8, 0.15, 0.1 ], roughness: 0.2 },
		{ type: 'glass', color: [ 1, 1, 1 ], roughness: 0.05, ior: 1.5, transmission: 1 },
	];
	const back = [
		{ type: 'dielectric', color: [ 0.1, 0.35, 0.8 ], roughness: 0.5 },
		{ type: 'metal', roughness: 0.3 },
		{ type: 'diffuse', color: [ 0.2, 0.6, 0.25 ] },
		{ type: 'metal', roughness: 0.8, color: [ 0.8, 0.8, 0.85 ] },
		{ type: 'dielectric', color: [ 0.02, 0.02, 0.02 ], roughness: 0.1 },
	];
	front.forEach( ( material, column ) => add( ball, material ).position.set( column - 2, 0.4, 0.6 ) );
	back.forEach( ( material, column ) => add( ball, material ).position.set( column - 2, 0.4, - 0.6 ) );
	return { sky: true, camera: { fov: 40, pos: [ 0, 2.6, 4.8 ], target: [ 0, 0.3, 0 ] } };

}

export const MATERIAL_SCENES = { shiny_balls: shinyBalls, glass_balls: glassBalls, sky_balls: skyBalls };
