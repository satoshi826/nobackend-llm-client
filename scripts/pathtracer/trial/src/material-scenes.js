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

export const MATERIAL_SCENES = { shiny_balls: shinyBalls };
