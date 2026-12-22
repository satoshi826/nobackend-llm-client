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

/**
 * A closed room under a panel on its ceiling: a glass vase and a polished metal bowl on a table, a mirror on the wall
 * behind. A lamp that the paths from the eye find often, with glass, metal and a mirror in its light: a scene where
 * a render chooses whether the light's kernel stays (measure.ts chosen). Held out until the rule of that choice was
 * changed on it
 */
function litRoom( add ) {

	const wall = { type: 'diffuse', color: [ 0.7, 0.68, 0.62 ] };
	const [ x, y, near, far ] = [ 2.5, 2.8, 2.5, - 2.5 ];
	add( quad( [ - x, 0, near ], [ x, 0, near ], [ x, 0, far ], [ - x, 0, far ] ), { type: 'diffuse', color: [ 0.45, 0.35, 0.25 ] } );
	add( quad( [ - x, y, far ], [ x, y, far ], [ x, y, near ], [ - x, y, near ] ), { type: 'diffuse', color: [ 0.8, 0.8, 0.8 ] } );
	add( quad( [ - x, 0, far ], [ x, 0, far ], [ x, y, far ], [ - x, y, far ] ), wall );
	add( quad( [ x, 0, near ], [ - x, 0, near ], [ - x, y, near ], [ x, y, near ] ), wall );
	add( quad( [ - x, 0, near ], [ - x, 0, far ], [ - x, y, far ], [ - x, y, near ] ), { type: 'diffuse', color: [ 0.65, 0.3, 0.25 ] } );
	add( quad( [ x, 0, far ], [ x, 0, near ], [ x, y, near ], [ x, y, far ] ), { type: 'diffuse', color: [ 0.3, 0.4, 0.65 ] } );
	// The table: its top 78 cm over the floor
	const wood = { type: 'diffuse', color: [ 0.5, 0.4, 0.3 ] };
	add( new THREE.BoxGeometry( 1.6, 0.06, 0.9 ), wood ).position.set( 0, 0.75, 0 );
	for ( const [ legX, legZ ] of [ [ - 0.74, - 0.39 ], [ 0.74, - 0.39 ], [ - 0.74, 0.39 ], [ 0.74, 0.39 ] ] ) add( new THREE.BoxGeometry( 0.06, 0.72, 0.06 ), wood ).position.set( legX, 0.36, legZ );
	// On it a vase of solid glass and a bowl, half a ball open above
	add( new THREE.CylinderGeometry( 0.12, 0.09, 0.4, 64 ), { type: 'glass', color: [ 1, 1, 1 ], roughness: 0, ior: 1.5, transmission: 1 } ).position.set( - 0.4, 0.98, 0.05 );
	add( new THREE.SphereGeometry( 0.22, 64, 32, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2 ), { type: 'metal', color: [ 0.95, 0.93, 0.88 ], roughness: 0.05 } ).position.set( 0.35, 1, 0 );
	add( quad( [ - 1, 1, far + 0.01 ], [ 1, 1, far + 0.01 ], [ 1, 2.2, far + 0.01 ], [ - 1, 2.2, far + 0.01 ] ), { type: 'metal', color: [ 0.95, 0.95, 0.95 ], roughness: 0 } );
	// The lamp: 70 cm square, shining down (about 0.06 sr from the middle of the glass, the bowl and the mirror)
	add( quad( [ - 0.05, y - 0.01, 0.25 ], [ 0.65, y - 0.01, 0.25 ], [ 0.65, y - 0.01, 0.95 ], [ - 0.05, y - 0.01, 0.95 ] ), { type: 'emitter', radiance: [ 30, 28, 25 ] } );
	return { camera: { fov: 45, pos: [ 1.6, 1.7, 2.2 ], target: [ 0, 0.9, - 0.3 ] } };

}

/**
 * A desk at night under the panel of its lamp: a ball and a block of glass, a steel rule and a mug on the wood, a wall
 * behind. One lamp close to glass and a mirror, in a place that is otherwise dark: a scene where a render chooses
 * whether the light's kernel stays (measure.ts chosen)
 */
function deskLamp( add ) {

	add( quad( [ - 1.5, 0, 1.5 ], [ 1.5, 0, 1.5 ], [ 1.5, 0, - 1.5 ], [ - 1.5, 0, - 1.5 ] ), { type: 'diffuse', color: [ 0.3, 0.3, 0.32 ] } );
	add( quad( [ - 1.2, 0, - 0.36 ], [ 1.2, 0, - 0.36 ], [ 1.2, 2, - 0.36 ], [ - 1.2, 2, - 0.36 ] ), { type: 'diffuse', color: [ 0.75, 0.74, 0.7 ] } );
	// The desk's top, 74 cm over the floor
	add( new THREE.BoxGeometry( 1.4, 0.04, 0.7 ), { type: 'diffuse', color: [ 0.42, 0.3, 0.2 ] } ).position.set( 0, 0.72, 0 );
	const glass = { type: 'glass', color: [ 1, 1, 1 ], roughness: 0, ior: 1.5, transmission: 1 };
	add( new THREE.SphereGeometry( 0.05, 64, 32 ), glass ).position.set( - 0.2, 0.79, 0.05 );
	const block = add( new THREE.BoxGeometry( 0.08, 0.12, 0.08 ), glass );
	block.position.set( 0.1, 0.8, - 0.08 );
	block.rotation.y = Math.PI / 6;
	const rule = add( new THREE.BoxGeometry( 0.3, 0.004, 0.06 ), { type: 'metal', color: [ 0.9, 0.9, 0.92 ], roughness: 0 } );
	rule.position.set( 0.25, 0.742, 0.15 );
	rule.rotation.y = - Math.PI / 9;
	add( new THREE.CylinderGeometry( 0.045, 0.045, 0.1, 48 ), { type: 'diffuse', color: [ 0.2, 0.35, 0.6 ] } ).position.set( - 0.45, 0.79, - 0.1 );
	// The lamp: 25 cm by 8 cm, shining down from 42 cm over the desk (about 0.09 sr from the middle of the glass and the rule)
	add( quad( [ - 0.275, 1.16, - 0.09 ], [ - 0.025, 1.16, - 0.09 ], [ - 0.025, 1.16, - 0.01 ], [ - 0.275, 1.16, - 0.01 ] ), { type: 'emitter', radiance: [ 40, 36, 30 ] } );
	return { camera: { fov: 40, pos: [ 0.55, 1.2, 0.95 ], target: [ - 0.05, 0.78, 0 ] } };

}

/**
 * A closed corridor under a panel on its ceiling: a picture behind a pane of glass on one wall, a glass ornament on a
 * stand. Little glass in much plain wall: a scene where a render chooses whether the light's kernel stays
 * (measure.ts chosen)
 */
function hall( add ) {

	const wall = { type: 'diffuse', color: [ 0.72, 0.7, 0.65 ] };
	const [ x, y, near, far ] = [ 1.2, 2.6, 2, - 6 ];
	add( quad( [ - x, 0, near ], [ x, 0, near ], [ x, 0, far ], [ - x, 0, far ] ), { type: 'diffuse', color: [ 0.4, 0.38, 0.35 ] } );
	add( quad( [ - x, y, far ], [ x, y, far ], [ x, y, near ], [ - x, y, near ] ), { type: 'diffuse', color: [ 0.8, 0.8, 0.8 ] } );
	add( quad( [ - x, 0, far ], [ x, 0, far ], [ x, y, far ], [ - x, y, far ] ), { type: 'diffuse', color: [ 0.5, 0.55, 0.6 ] } );
	add( quad( [ x, 0, near ], [ - x, 0, near ], [ - x, y, near ], [ x, y, near ] ), wall );
	add( quad( [ - x, 0, near ], [ - x, 0, far ], [ - x, y, far ], [ - x, y, near ] ), wall );
	add( quad( [ x, 0, far ], [ x, 0, near ], [ x, y, near ], [ x, y, far ] ), wall );
	const glass = { type: 'glass', color: [ 1, 1, 1 ], roughness: 0, ior: 1.5, transmission: 1 };
	// The picture on the left wall, and its pane 2 cm before it
	add( quad( [ - 1.19, 1, - 1 ], [ - 1.19, 1, - 2.2 ], [ - 1.19, 1.9, - 2.2 ], [ - 1.19, 1.9, - 1 ] ), { type: 'diffuse', color: [ 0.6, 0.45, 0.25 ] } );
	add( new THREE.BoxGeometry( 0.006, 0.9, 1.2 ), glass ).position.set( - 1.17, 1.45, - 1.6 );
	add( new THREE.BoxGeometry( 0.4, 0.9, 0.4 ), { type: 'diffuse', color: [ 0.3, 0.3, 0.32 ] } ).position.set( 0.6, 0.45, - 2 );
	add( new THREE.OctahedronGeometry( 0.12 ), glass ).position.set( 0.6, 1.02, - 2 );
	// The lamp: 50 cm square, shining down (about 0.17 sr from the middle of the glass)
	add( quad( [ - 0.25, y - 0.01, - 1.75 ], [ 0.25, y - 0.01, - 1.75 ], [ 0.25, y - 0.01, - 1.25 ], [ - 0.25, y - 0.01, - 1.25 ] ), { type: 'emitter', radiance: [ 25, 24, 22 ] } );
	return { camera: { fov: 50, pos: [ 0.2, 1.5, 1.6 ], target: [ - 0.2, 1.2, - 2.5 ] } };

}

/**
 * A closed room of tiles under a panel on its ceiling: a tub of rippled water with a metal tap. The tub's floor is
 * seen through the water: a scene where a render chooses whether the light's kernel stays (measure.ts chosen)
 */
function bath( add ) {

	const tile = { type: 'diffuse', color: [ 0.8, 0.82, 0.85 ] };
	const [ x, y ] = [ 1.2, 2.4 ];
	add( quad( [ - x, 0, x ], [ x, 0, x ], [ x, 0, - x ], [ - x, 0, - x ] ), { type: 'diffuse', color: [ 0.55, 0.6, 0.65 ] } );
	add( quad( [ - x, y, - x ], [ x, y, - x ], [ x, y, x ], [ - x, y, x ] ), tile );
	add( quad( [ - x, 0, - x ], [ x, 0, - x ], [ x, y, - x ], [ - x, y, - x ] ), tile );
	add( quad( [ x, 0, x ], [ - x, 0, x ], [ - x, y, x ], [ x, y, x ] ), tile );
	add( quad( [ - x, 0, x ], [ - x, 0, - x ], [ - x, y, - x ], [ - x, y, x ] ), tile );
	add( quad( [ x, 0, - x ], [ x, 0, x ], [ x, y, x ], [ x, y, - x ] ), tile );
	// The tub: its floor 5 cm up, four sides 50 cm high
	const tub = { type: 'diffuse', color: [ 0.85, 0.85, 0.82 ] };
	add( quad( [ - 0.7, 0.05, 0.1 ], [ 0.7, 0.05, 0.1 ], [ 0.7, 0.05, - 0.7 ], [ - 0.7, 0.05, - 0.7 ] ), tub );
	add( new THREE.BoxGeometry( 0.05, 0.5, 0.8 ), tub ).position.set( - 0.7, 0.25, - 0.3 );
	add( new THREE.BoxGeometry( 0.05, 0.5, 0.8 ), tub ).position.set( 0.7, 0.25, - 0.3 );
	add( new THREE.BoxGeometry( 1.45, 0.5, 0.05 ), tub ).position.set( 0, 0.25, - 0.7 );
	add( new THREE.BoxGeometry( 1.45, 0.5, 0.05 ), tub ).position.set( 0, 0.25, 0.1 );
	// The water, 40 cm up: two crossing waves 2 cm high
	const water = new THREE.PlaneGeometry( 1.3, 0.7, 64, 32 );
	water.rotateX( - Math.PI / 2 );
	water.translate( 0, 0, - 0.3 );
	const at = water.attributes.position;
	for ( let i = 0; i < at.count; i ++ ) at.setY( i, 0.4 + 0.01 * ( Math.sin( at.getX( i ) * 7 ) + Math.sin( at.getZ( i ) * 9 + at.getX( i ) * 3 ) ) );
	water.computeVertexNormals();
	add( water, { type: 'glass', color: [ 1, 1, 1 ], roughness: 0, ior: 1.33, transmission: 1 } );
	const steel = { type: 'metal', color: [ 0.9, 0.9, 0.92 ], roughness: 0 };
	add( new THREE.CylinderGeometry( 0.02, 0.02, 0.25, 32 ), steel ).position.set( 0.55, 0.625, - 0.3 );
	const spout = add( new THREE.CylinderGeometry( 0.015, 0.015, 0.2, 32 ), steel );
	spout.position.set( 0.45, 0.72, - 0.3 );
	spout.rotation.z = Math.PI / 2;
	// The lamp: 40 cm square, shining down (about 0.05 sr from the middle of the water and the tap)
	add( quad( [ - 0.2, y - 0.01, - 0.2 ], [ 0.2, y - 0.01, - 0.2 ], [ 0.2, y - 0.01, 0.2 ], [ - 0.2, y - 0.01, 0.2 ] ), { type: 'emitter', radiance: [ 30, 30, 30 ] } );
	return { camera: { fov: 45, pos: [ 0.9, 1.6, 1.1 ], target: [ 0, 0.35, - 0.3 ] } };

}

export const HELD_OUT = { held_dark: darkRooms, held_metal: metalBalls, held_field: field, held_room: litRoom, held_desk: deskLamp, held_hall: hall, held_bath: bath };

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
