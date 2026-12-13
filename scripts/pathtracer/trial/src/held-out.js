// Scenes that are measured and never used to choose a change. The Cornell box and Sponza are what the renderer is
// tuned on; these say whether a change kept for those two helps elsewhere, and each stresses something the two do
// not. No change is made, kept or dropped because of a number here: the scoreboard only reports them.
// Built as three.js scenes, so all three renderers are handed the same thing.
import * as THREE from 'three/webgpu';

export function quad( a, b, c, d ) {

	const g = new THREE.BufferGeometry();
	g.setAttribute( 'position', new THREE.BufferAttribute( new Float32Array( [ ...a, ...b, ...c, ...a, ...c, ...d ] ), 3 ) );
	g.setAttribute( 'uv', new THREE.BufferAttribute( new Float32Array( 12 ), 2 ) );
	g.computeVertexNormals();
	return g;

}

/** Random numbers that are the same on every run */
function numbers( seed ) {

	let state = seed;
	return () => {

		state = ( Math.imul( state, 1664525 ) + 1013904223 ) >>> 0;
		return state / 0x100000000;

	};

}

/**
 * Two closed rooms with a doorway between them. The only light is a small one on the far room's ceiling and the
 * camera stands in the near room: all it sees is lit by light that has bounced several times (long paths, where
 * the roulette decides most).
 */
function darkRooms( add ) {

	const wall = { type: 'diffuse', color: [ 0.7, 0.68, 0.62 ] };
	const [ x, y, near, far, mid ] = [ 2, 2.5, 3, - 4, - 1 ];
	add( quad( [ - x, 0, near ], [ x, 0, near ], [ x, 0, far ], [ - x, 0, far ] ), { type: 'diffuse', color: [ 0.5, 0.45, 0.4 ] } );
	add( quad( [ - x, y, far ], [ x, y, far ], [ x, y, near ], [ - x, y, near ] ), wall );
	add( quad( [ - x, 0, far ], [ x, 0, far ], [ x, y, far ], [ - x, y, far ] ), { type: 'diffuse', color: [ 0.3, 0.4, 0.7 ] } );
	add( quad( [ x, 0, near ], [ - x, 0, near ], [ - x, y, near ], [ x, y, near ] ), wall );
	add( quad( [ - x, 0, near ], [ - x, 0, far ], [ - x, y, far ], [ - x, y, near ] ), { type: 'diffuse', color: [ 0.7, 0.3, 0.25 ] } );
	add( quad( [ x, 0, far ], [ x, 0, near ], [ x, y, near ], [ x, y, far ] ), { type: 'diffuse', color: [ 0.3, 0.6, 0.3 ] } );
	// The wall between the rooms, with a doorway 0.8 wide and 1.8 high near its right end
	add( quad( [ - x, 0, mid ], [ 0.6, 0, mid ], [ 0.6, y, mid ], [ - x, y, mid ] ), wall );
	add( quad( [ 1.4, 0, mid ], [ x, 0, mid ], [ x, y, mid ], [ 1.4, y, mid ] ), wall );
	add( quad( [ 0.6, 1.8, mid ], [ 1.4, 1.8, mid ], [ 1.4, y, mid ], [ 0.6, y, mid ] ), wall );
	add( new THREE.BoxGeometry( 0.9, 0.9, 0.9 ), wall ).position.set( - 0.8, 0.45, 1 );
	const tall = add( new THREE.BoxGeometry( 0.5, 1.5, 0.5 ), { type: 'diffuse', color: [ 0.6, 0.55, 0.3 ] } );
	tall.position.set( 0.9, 0.75, 1.6 ); tall.rotation.y = 0.3;
	add( quad( [ - 1.2, y - 0.001, - 2.7 ], [ - 0.9, y - 0.001, - 2.7 ], [ - 0.9, y - 0.001, - 2.4 ], [ - 1.2, y - 0.001, - 2.4 ] ), { type: 'emitter', radiance: [ 400, 380, 330 ] } );
	return { camera: { fov: 55, pos: [ - 0.3, 1.3, 2.8 ], target: [ 0.4, 1, - 1 ] } };

}

/** Metal balls from nearly smooth to rough on a metal floor, under a lamp and a dim sky: mostly glossy paths */
function metalBalls( add ) {

	const colors = [ [ 1, 0.77, 0.34 ], [ 0.95, 0.64, 0.54 ], [ 0.95, 0.93, 0.88 ] ];
	const ball = new THREE.SphereGeometry( 0.4, 48, 24 );
	add( quad( [ - 6, 0, 6 ], [ 6, 0, 6 ], [ 6, 0, - 6 ], [ - 6, 0, - 6 ] ), { type: 'metal', color: [ 0.9, 0.9, 0.9 ], roughness: 0.3 } );
	add( quad( [ - 1, 4, - 1 ], [ 1, 4, - 1 ], [ 1, 4, 1 ], [ - 1, 4, 1 ] ), { type: 'emitter', radiance: [ 12, 12, 12 ] } );
	for ( let row = 0; row < 3; row ++ ) {

		for ( let column = 0; column < 5; column ++ ) add( ball, { type: 'metal', color: colors[ row ], roughness: 0.05 + column * 0.14 } ).position.set( column - 2, 0.4, row - 1 );

	}

	return { env: [ 0.3, 0.35, 0.4 ], camera: { fov: 40, pos: [ 0, 2.6, 4.8 ], target: [ 0, 0.3, 0 ] } };

}

/**
 * An open field under a white sky with 1,000 balls of one mesh, each placed and sized by its own matrix (352,000
 * triangles in all), some of them metal: a large scene of many objects, most rays leaving after a bounce or two
 */
function field( add ) {

	const random = numbers( 7 );
	const ball = new THREE.SphereGeometry( 1, 16, 12 );
	const materials = [ [ 0.8, 0.3, 0.25 ], [ 0.25, 0.4, 0.8 ], [ 0.85, 0.75, 0.3 ], [ 0.8, 0.8, 0.8 ], [ 0.3, 0.65, 0.4 ] ].map( color => ( { type: 'diffuse', color } ) );
	materials.push( { type: 'metal', color: [ 0.95, 0.93, 0.88 ], roughness: 0.2 }, { type: 'metal', color: [ 1, 0.77, 0.34 ], roughness: 0.4 } );
	add( quad( [ - 40, 0, 40 ], [ 40, 0, 40 ], [ 40, 0, - 40 ], [ - 40, 0, - 40 ] ), { type: 'diffuse', color: [ 0.45, 0.5, 0.35 ] } );
	for ( let i = 0; i < 1000; i ++ ) {

		const size = 0.2 + 0.6 * random();
		const mesh = add( ball, materials[ Math.floor( random() * materials.length ) ] );
		mesh.position.set( ( random() - 0.5 ) * 60, size, ( random() - 0.5 ) * 60 );
		mesh.scale.setScalar( size );

	}

	return { env: [ 1, 1, 1 ], camera: { fov: 40, pos: [ 0, 7, 34 ], target: [ 0, 1, 0 ] } };

}

export const HELD_OUT = { held_dark: darkRooms, held_metal: metalBalls, held_field: field };

/**
 * Fills the three.js scene with what `build` adds and returns its `{ env, camera }`, as the JSON scenes have them.
 * `material(description)` gives the three.js material; one description object gives one material.
 */
export function fill( build, scene, material ) {

	const made = new Map();
	return build( ( geometry, description ) => {

		if ( ! made.has( description ) ) made.set( description, material( description ) );
		const mesh = new THREE.Mesh( geometry, made.get( description ) );
		scene.add( mesh );
		return mesh;

	} );

}
