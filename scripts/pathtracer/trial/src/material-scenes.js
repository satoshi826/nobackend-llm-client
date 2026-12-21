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
 * Balls whose shiny layer has an index of refraction or a colour of its own, on the shiny balls' floor under their
 * lamp. Front row: grey, the index from 1.2 to 2.4. Back row: the layer tinted (orange on grey, blue on black,
 * green at half strength on red, orange on a rough white, and a tint of 0, which leaves the edge's shine only).
 */
function layerBalls( add ) {

	const ball = new THREE.SphereGeometry( 0.4, 48, 24 );
	add( quad( [ - 6, 0, 6 ], [ 6, 0, 6 ], [ 6, 0, - 6 ], [ - 6, 0, - 6 ] ), { type: 'dielectric', color: [ 0.5, 0.5, 0.5 ], roughness: 0.2 } );
	add( quad( [ - 1, 4, - 1 ], [ 1, 4, - 1 ], [ 1, 4, 1 ], [ - 1, 4, 1 ] ), { type: 'emitter', radiance: [ 12, 12, 12 ] } );
	const grey = { type: 'dielectric', color: [ 0.4, 0.4, 0.4 ], roughness: 0.25 };
	const back = [
		{ ...grey, specularColor: [ 1, 0.5, 0.1 ] },
		{ ...grey, color: [ 0.02, 0.02, 0.02 ], specularColor: [ 0.2, 0.4, 1 ], ior: 2 },
		{ ...grey, color: [ 0.8, 0.15, 0.1 ], specularColor: [ 0.3, 1, 0.3 ], specular: 0.5 },
		{ ...grey, color: [ 0.9, 0.9, 0.9 ], roughness: 0.6, specularColor: [ 1, 0.5, 0.1 ], ior: 2.4 },
		{ ...grey, specularColor: [ 0, 0, 0 ] },
	];
	[ 1.2, 1.35, 1.5, 1.9, 2.4 ].forEach( ( ior, column ) => add( ball, { ...grey, ior } ).position.set( column - 2, 0.4, 0.6 ) );
	back.forEach( ( material, column ) => add( ball, material ).position.set( column - 2, 0.4, - 0.6 ) );
	return { env: [ 0.3, 0.35, 0.4 ], camera: { fov: 40, pos: [ 0, 2.6, 4.8 ], target: [ 0, 0.3, 0 ] } };

}

/**
 * Balls under a clear coat, on the shiny balls' floor under their lamp. Front row: a smooth coat over black, over
 * red, over rough gold, over a rougher blue at half strength, over rough glass. Back row: the coat from smooth to
 * rough over a dark grey.
 */
function coatBalls( add ) {

	const ball = new THREE.SphereGeometry( 0.4, 48, 24 );
	add( quad( [ - 6, 0, 6 ], [ 6, 0, 6 ], [ 6, 0, - 6 ], [ - 6, 0, - 6 ] ), { type: 'dielectric', color: [ 0.5, 0.5, 0.5 ], roughness: 0.2 } );
	add( quad( [ - 1, 4, - 1 ], [ 1, 4, - 1 ], [ 1, 4, 1 ], [ - 1, 4, 1 ] ), { type: 'emitter', radiance: [ 12, 12, 12 ] } );
	const front = [
		{ type: 'dielectric', color: [ 0.02, 0.02, 0.02 ], roughness: 0.6, clearcoat: 1, clearcoatRoughness: 0.05 },
		{ type: 'dielectric', color: [ 0.8, 0.15, 0.1 ], roughness: 0.5, clearcoat: 1, clearcoatRoughness: 0.1 },
		{ type: 'metal', color: [ 0.9, 0.7, 0.3 ], roughness: 0.5, clearcoat: 1, clearcoatRoughness: 0.05 },
		{ type: 'dielectric', color: [ 0.1, 0.35, 0.8 ], roughness: 0.7, clearcoat: 0.5, clearcoatRoughness: 0.3 },
		{ type: 'glass', color: [ 1, 1, 1 ], roughness: 0.4, ior: 1.5, transmission: 1, clearcoat: 1, clearcoatRoughness: 0.1 },
	];
	front.forEach( ( material, column ) => add( ball, material ).position.set( column - 2, 0.4, 0.6 ) );
	[ 0.05, 0.2, 0.4, 0.7, 1 ].forEach( ( clearcoatRoughness, column ) => add( ball, { type: 'dielectric', color: [ 0.15, 0.15, 0.15 ], roughness: 0.8, clearcoat: 1, clearcoatRoughness } ).position.set( column - 2, 0.4, - 0.6 ) );
	return { env: [ 0.3, 0.35, 0.4 ], camera: { fov: 40, pos: [ 0, 2.6, 4.8 ], target: [ 0, 0.3, 0 ] } };

}

/**
 * Balls with sheen on a grey floor under a lamp and a dim sky. Front row: white sheen from smooth to rough over a
 * dark cloth. Back row: a tinted sheen over a red cloth, at half strength over blue, over rough gold, under a
 * clear coat, over rough glass.
 */
function sheenBalls( add ) {

	const ball = new THREE.SphereGeometry( 0.4, 48, 24 );
	const cloth = { type: 'dielectric', roughness: 1, specular: 0 };
	add( quad( [ - 6, 0, 6 ], [ 6, 0, 6 ], [ 6, 0, - 6 ], [ - 6, 0, - 6 ] ), { type: 'diffuse', color: [ 0.5, 0.5, 0.5 ] } );
	add( quad( [ - 1, 4, - 1 ], [ 1, 4, - 1 ], [ 1, 4, 1 ], [ - 1, 4, 1 ] ), { type: 'emitter', radiance: [ 12, 12, 12 ] } );
	[ 0.1, 0.3, 0.5, 0.75, 1 ].forEach( ( sheenRoughness, column ) => add( ball, { ...cloth, color: [ 0.03, 0.03, 0.05 ], sheenColor: [ 1, 1, 1 ], sheenRoughness } ).position.set( column - 2, 0.4, 0.6 ) );
	const back = [
		{ ...cloth, color: [ 0.6, 0.1, 0.1 ], sheenColor: [ 1, 0.6, 0.3 ], sheenRoughness: 0.5 },
		{ ...cloth, color: [ 0.1, 0.2, 0.7 ], sheenColor: [ 0.5, 0.5, 0.5 ], sheenRoughness: 0.8 },
		{ type: 'metal', color: [ 0.9, 0.7, 0.3 ], roughness: 0.5, sheenColor: [ 1, 1, 1 ], sheenRoughness: 0.5 },
		{ type: 'dielectric', color: [ 0.05, 0.3, 0.1 ], roughness: 0.6, sheenColor: [ 1, 1, 1 ], sheenRoughness: 0.4, clearcoat: 1, clearcoatRoughness: 0.1 },
		{ type: 'glass', color: [ 1, 1, 1 ], roughness: 0.4, ior: 1.5, transmission: 1, sheenColor: [ 1, 1, 1 ], sheenRoughness: 0.5 },
	];
	back.forEach( ( material, column ) => add( ball, material ).position.set( column - 2, 0.4, - 0.6 ) );
	return { env: [ 0.3, 0.35, 0.4 ], camera: { fov: 40, pos: [ 0, 2.6, 4.8 ], target: [ 0, 0.3, 0 ] } };

}

/**
 * Surfaces that are partly there (glTF's BLEND) on a grey floor under a lamp and a dim sky: three upright panes,
 * red, green and blue, a quarter, a half and three quarters there, one behind the other and each further right, with
 * a white ball and a gold one behind them; in front a ball of blue that is half there and a white one a third there. (Every one of them has both sides: a
 * shadow ray of three-gpu-pathtracer's stops at a missing side, ours does not.)
 */
function blendPanes( add ) {

	const ball = new THREE.SphereGeometry( 0.4, 48, 24 );
	add( quad( [ - 6, 0, 6 ], [ 6, 0, 6 ], [ 6, 0, - 6 ], [ - 6, 0, - 6 ] ), { type: 'dielectric', color: [ 0.5, 0.5, 0.5 ], roughness: 0.6 } );
	add( quad( [ - 1, 4, - 1 ], [ 1, 4, - 1 ], [ 1, 4, 1 ], [ - 1, 4, 1 ] ), { type: 'emitter', radiance: [ 12, 12, 12 ] } );
	const pane = ( x, z, color, opacity ) => add( quad( [ x - 0.8, 0, z ], [ x + 0.8, 0, z ], [ x + 0.8, 1.2, z ], [ x - 0.8, 1.2, z ] ), { type: 'dielectric', color, roughness: 0.5, opacity } );
	pane( - 0.7, 0.3, [ 0.8, 0.1, 0.1 ], 0.25 );
	pane( 0, 0, [ 0.1, 0.7, 0.1 ], 0.5 );
	pane( 0.7, - 0.3, [ 0.1, 0.2, 0.8 ], 0.75 );
	add( ball, { type: 'diffuse', color: [ 0.8, 0.8, 0.8 ] } ).position.set( - 0.6, 0.4, - 1 );
	add( ball, { type: 'metal', color: [ 0.9, 0.7, 0.3 ], roughness: 0.3 } ).position.set( 0.6, 0.4, - 1 );
	add( ball, { type: 'dielectric', color: [ 0.1, 0.3, 0.8 ], roughness: 0.3, opacity: 0.5 } ).position.set( - 1.6, 0.4, 1 );
	add( ball, { type: 'dielectric', color: [ 0.9, 0.9, 0.9 ], roughness: 0.2, opacity: 0.33 } ).position.set( 1.6, 0.4, 1 );
	return { env: [ 0.3, 0.35, 0.4 ], camera: { fov: 40, pos: [ 0, 2.2, 4.8 ], target: [ 0, 0.5, 0 ] } };

}

/**
 * Balls under a thin film (iridescence) on a grey floor under a lamp and a dim sky. Front row: a film from 150 to
 * 750 nm over smooth black. Back row: a 400 nm film over smooth silver, over rough gold, at half strength over red,
 * with an index of 1.8 over black, and over rough grey.
 */
function filmBalls( add ) {

	const ball = new THREE.SphereGeometry( 0.4, 64, 32 );
	add( quad( [ - 6, 0, 6 ], [ 6, 0, 6 ], [ 6, 0, - 6 ], [ - 6, 0, - 6 ] ), { type: 'diffuse', color: [ 0.5, 0.5, 0.5 ] } );
	add( quad( [ - 1.5, 4, - 1.5 ], [ 1.5, 4, - 1.5 ], [ 1.5, 4, 1.5 ], [ - 1.5, 4, 1.5 ] ), { type: 'emitter', radiance: [ 8, 8, 8 ] } );
	[ 150, 300, 450, 600, 750 ].forEach( ( iridescenceThickness, column ) => add( ball, { type: 'dielectric', color: [ 0.02, 0.02, 0.02 ], roughness: 0.1, iridescence: 1, iridescenceThickness } ).position.set( column - 2, 0.4, 0.6 ) );
	const back = [
		{ type: 'metal', color: [ 0.95, 0.95, 0.95 ], roughness: 0.1, iridescence: 1 },
		{ type: 'metal', color: [ 0.9, 0.7, 0.3 ], roughness: 0.5, iridescence: 1 },
		{ type: 'dielectric', color: [ 0.7, 0.1, 0.1 ], roughness: 0.3, iridescence: 0.5 },
		{ type: 'dielectric', color: [ 0.02, 0.02, 0.02 ], roughness: 0.2, iridescence: 1, iridescenceIor: 1.8 },
		{ type: 'dielectric', color: [ 0.3, 0.3, 0.3 ], roughness: 0.6, iridescence: 1 },
	];
	back.forEach( ( material, column ) => add( ball, material ).position.set( column - 2, 0.4, - 0.6 ) );
	return { env: [ 0.6, 0.7, 0.8 ], camera: { fov: 40, pos: [ 0, 2.6, 4.8 ], target: [ 0, 0.3, 0 ] } };

}

/**
 * A board of squares as a texture, placed four ways (glTF's texture transform): on the floor repeated 6 by 6 and
 * turned by 0.3; on three upright panels as it is, repeated 2 by 3 with an offset, and turned by 0.8 about its middle.
 */
function boardPanels( add ) {

	const floor = add( quad( [ - 6, 0, 6 ], [ 6, 0, 6 ], [ 6, 0, - 6 ], [ - 6, 0, - 6 ] ), { type: 'dielectric', color: [ 1, 1, 1 ], roughness: 0.5, board: { repeat: [ 6, 6 ], rotation: 0.3 } } );
	uvs( floor.geometry, [ 0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1 ] );
	add( quad( [ - 1.5, 4, - 1.5 ], [ 1.5, 4, - 1.5 ], [ 1.5, 4, 1.5 ], [ - 1.5, 4, 1.5 ] ), { type: 'emitter', radiance: [ 8, 8, 8 ] } );
	const panel = ( x, board ) => {

		const mesh = add( quad( [ x - 0.6, 0.1, 0 ], [ x + 0.6, 0.1, 0 ], [ x + 0.6, 1.3, 0 ], [ x - 0.6, 1.3, 0 ] ), { type: 'dielectric', color: [ 1, 1, 1 ], roughness: 0.6, board } );
		uvs( mesh.geometry, [ 0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1 ] );

	};

	panel( - 1.4, {} );
	panel( 0, { repeat: [ 2, 3 ], offset: [ 0.25, 0.1 ] } );
	panel( 1.4, { rotation: 0.8, center: [ 0.5, 0.5 ] } );
	return { env: [ 0.3, 0.35, 0.4 ], camera: { fov: 40, pos: [ 0, 2.2, 4.8 ], target: [ 0, 0.5, 0 ] } };

}

/** Gives a geometry of separate triangles its uvs, two numbers for each corner */
function uvs( geometry, values ) {

	geometry.setAttribute( 'uv', new THREE.BufferAttribute( new Float32Array( values ), 2 ) );

}

/**
 * Balls whose facets are rougher one way (anisotropy) on a grey floor under a small lamp and a dim sky. Front row:
 * steel with an anisotropy from 0.2 to 1. Back row: the direction turned by 0.8 and by a quarter turn, on gold, on
 * a red dielectric, and on solid glass.
 */
function brushedBalls( add ) {

	const ball = new THREE.SphereGeometry( 0.4, 64, 32 );
	add( quad( [ - 6, 0, 6 ], [ 6, 0, 6 ], [ 6, 0, - 6 ], [ - 6, 0, - 6 ] ), { type: 'diffuse', color: [ 0.5, 0.5, 0.5 ] } );
	add( quad( [ - 0.5, 4, - 0.5 ], [ 0.5, 4, - 0.5 ], [ 0.5, 4, 0.5 ], [ - 0.5, 4, 0.5 ] ), { type: 'emitter', radiance: [ 60, 60, 60 ] } );
	[ 0.2, 0.4, 0.6, 0.8, 1 ].forEach( ( anisotropy, column ) => add( ball, { type: 'metal', color: [ 0.8, 0.8, 0.85 ], roughness: 0.3, anisotropy } ).position.set( column - 2, 0.4, 0.6 ) );
	const back = [
		{ type: 'metal', color: [ 0.8, 0.8, 0.85 ], roughness: 0.3, anisotropy: 0.8, anisotropyRotation: 0.8 },
		{ type: 'metal', color: [ 0.8, 0.8, 0.85 ], roughness: 0.3, anisotropy: 0.8, anisotropyRotation: Math.PI / 2 },
		{ type: 'metal', color: [ 0.9, 0.7, 0.3 ], roughness: 0.5, anisotropy: 0.7 },
		{ type: 'dielectric', color: [ 0.7, 0.1, 0.1 ], roughness: 0.3, anisotropy: 0.8 },
		{ type: 'glass', color: [ 1, 1, 1 ], roughness: 0.3, ior: 1.5, transmission: 1, anisotropy: 0.7 },
	];
	back.forEach( ( material, column ) => add( ball, material ).position.set( column - 2, 0.4, - 0.6 ) );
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

	everyKind( add, 0.05 );
	return { sky: true, camera: { fov: 40, pos: [ 0, 2.6, 4.8 ], target: [ 0, 0.3, 0 ] } };

}

/**
 * The same balls under a dim sky and three lights without a size: a warm point light, a spot light whose edge
 * fades, and a directional light. The glass is rougher: through nearly smooth glass a light without a size is found
 * by a few samples in thousands, which leaves an image of fireflies in any renderer that looks for it this way.
 */
function lampBalls( add ) {

	everyKind( add, 0.3 );
	const point = new THREE.PointLight( new THREE.Color( 1, 0.8, 0.6 ), 40 );
	point.position.set( - 2.5, 2.5, 1.5 );
	const spot = new THREE.SpotLight( 0xffffff, 150, 0, 0.35, 0.5 );
	spot.position.set( 2.5, 4, 2 ); spot.target.position.set( 0.5, 0, 0 );
	const sun = new THREE.DirectionalLight( new THREE.Color( 0.8, 0.9, 1 ), 1.5 );
	sun.position.set( - 2, 5, - 3 ); sun.target.position.set( 0, 0, 0 );
	return { env: [ 0.05, 0.06, 0.08 ], lights: [ point, spot, sun ], camera: { fov: 40, pos: [ 0, 2.6, 4.8 ], target: [ 0, 0.3, 0 ] } };

}

/**
 * A room seen from outside through its near wall: the walls have their inner side only, and so has a blue screen on
 * the near wall, which the camera sees only in the metal ball. Inside, a rectangular light under the ceiling (light
 * only: the camera does not see it), a small panel that emits both ways, and two balls. No shadow ray crosses a surface from the side it does not have: there
 * three-gpu-pathtracer stops the shadow ray and lets the path's ray through, and ours lets both through.
 */
function openRoom( add ) {

	add( new THREE.BoxGeometry( 4, 3, 4 ), { type: 'diffuse', color: [ 0.75, 0.75, 0.7 ], side: 'back' } ).position.set( 0, 1.5, 0 );
	add( quad( [ 1.5, 0.2, 1.995 ], [ 0.1, 0.2, 1.995 ], [ 0.1, 1.6, 1.995 ], [ 1.5, 1.6, 1.995 ] ), { type: 'diffuse', color: [ 0.1, 0.3, 0.8 ], side: 'front' } );
	add( quad( [ - 1.4, 0.9, 0.6 ], [ - 1.4, 0.9, - 0.2 ], [ - 1.4, 1.7, - 0.2 ], [ - 1.4, 1.7, 0.6 ] ), { type: 'emitter', radiance: [ 6, 2.4, 1.2 ] } );
	const ball = new THREE.SphereGeometry( 0.4, 48, 24 );
	add( ball, { type: 'diffuse', color: [ 0.8, 0.8, 0.8 ] } ).position.set( - 0.5, 0.4, - 0.8 );
	add( ball, { type: 'metal', roughness: 0.1 } ).position.set( 0.9, 0.4, - 0.5 );
	const lamp = new THREE.RectAreaLight( new THREE.Color( 1, 0.95, 0.85 ), 12, 1.6, 1.2 );
	lamp.position.set( 0, 2.6, 0 ); lamp.lookAt( 0, 0, 0 );
	return { env: [ 0.3, 0.35, 0.4 ], lights: [ lamp ], camera: { fov: 40, pos: [ 0, 2.4, 8 ], target: [ 0, 1.3, 0 ] } };

}

function everyKind( add, glassRoughness ) {

	const ball = new THREE.SphereGeometry( 0.4, 64, 32 );
	add( quad( [ - 6, 0, 6 ], [ 6, 0, 6 ], [ 6, 0, - 6 ], [ - 6, 0, - 6 ] ), { type: 'dielectric', color: [ 0.5, 0.5, 0.5 ], roughness: 0.6 } );
	const front = [
		{ type: 'diffuse', color: [ 0.8, 0.8, 0.8 ] },
		{ type: 'metal', roughness: 0.5 },
		{ type: 'metal', roughness: 0.15, color: [ 0.9, 0.7, 0.3 ] },
		{ type: 'dielectric', color: [ 0.8, 0.15, 0.1 ], roughness: 0.2 },
		{ type: 'glass', color: [ 1, 1, 1 ], roughness: glassRoughness, ior: 1.5, transmission: 1 },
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

}

/**
 * The floors of caustics: grey, and polished ones that gather the caustics with a highlight but are not smooth enough
 * to be followed from the lamp's side ('glossy', 'gloss', 'coat' a clear coat over a rough grey, 'metal' a rough one)
 */
const CAUSTIC_FLOORS = {
	diffuse: { type: 'diffuse', color: [ 0.7, 0.7, 0.7 ] },
	glossy: { type: 'dielectric', color: [ 0.7, 0.7, 0.7 ], roughness: 0.2 },
	gloss: { type: 'dielectric', color: [ 0.7, 0.7, 0.7 ], roughness: 0.3 },
	coat: { type: 'dielectric', color: [ 0.7, 0.7, 0.7 ], roughness: 0.8, clearcoat: 1, clearcoatRoughness: 0.05 },
	metal: { type: 'metal', color: [ 0.8, 0.8, 0.8 ], roughness: 0.35 }
};

/**
 * Caustics: a clear glass ball and a polished metal ring on a grey floor before a grey wall, in a dark room. What the
 * ball gathers on the floor and what the ring's inside throws there (a heart-shaped curve) reach the camera only as
 * light → smooth surface → floor → eye. `light`: 'small' (a 10 cm square lamp), 'medium' (a 40 cm one of the same
 * power), 'large' (a 1.5 m one of the same power, where every renderer finds the patches), 'huge' (a 6 m one of the
 * same power, about 2 sr from the links), 'point' (a light without a size: no path from the eye finds its caustics at
 * all), 'tiny' (a 2 cm ball that sends what the point does, to check the point against), 'sun' (a directional light
 * from the lamp's side), 'sky' (no lamp: the sky's picture of test-scenes.ts, with its sun). `extra`: 'mirror' (a
 * mirror on the wall, in which the floor shows), 'water' (the ball and ring gone; a rippled water surface over the
 * floor, which is seen only through it), 'glossy' (the floor a shiny dielectric of roughness 0.2, on which the
 * caustics have a highlight) or 'prism' (the ball and ring gone; a three-sided prism and a cut ball of glass that
 * bends colours apart, index 1.62 and KHR dispersion 2). `floor`: what the floor is where not 'glossy'
 * (CAUSTIC_FLOORS).
 */
function caustics( light, extra, floor = extra === 'glossy' ? 'glossy' : 'diffuse' ) {

	return add => {

		add( quad( [ - 4, 0, 4 ], [ 4, 0, 4 ], [ 4, 0, - 4 ], [ - 4, 0, - 4 ] ), CAUSTIC_FLOORS[ floor ] );
		add( quad( [ - 4, 0, - 2 ], [ 4, 0, - 2 ], [ 4, 4, - 2 ], [ - 4, 4, - 2 ] ), { type: 'diffuse', color: [ 0.6, 0.6, 0.65 ] } );
		if ( extra === 'water' ) {

			// Ripples: two crossing waves, 6 cm high, on a 3 m square 40 cm over the floor
			const water = new THREE.PlaneGeometry( 3, 3, 96, 96 );
			water.rotateX( - Math.PI / 2 );
			const at = water.attributes.position;
			for ( let i = 0; i < at.count; i ++ ) at.setY( i, 0.4 + 0.03 * ( Math.sin( at.getX( i ) * 7 ) + Math.sin( at.getZ( i ) * 9 + at.getX( i ) * 3 ) ) );
			water.computeVertexNormals();
			add( water, { type: 'glass', color: [ 1, 1, 1 ], roughness: 0, ior: 1.33, transmission: 1 } );

		} else if ( extra === 'prism' ) {

			const dispersive = { type: 'glass', color: [ 1, 1, 1 ], roughness: 0, ior: 1.62, transmission: 1, dispersion: 2 };
			const flat = geometry => { const g = geometry.toNonIndexed(); g.computeVertexNormals(); return g; };
			const prism = add( flat( new THREE.CylinderGeometry( 0.25, 0.25, 1.2, 3 ) ), dispersive );
			prism.position.set( - 0.7, 0.22, 0.3 );
			prism.rotation.set( Math.PI / 2, 0, 0.5 );
			add( flat( new THREE.IcosahedronGeometry( 0.42, 0 ) ), dispersive ).position.set( 0.8, 0.42, 0.1 );

		} else {

			add( new THREE.SphereGeometry( 0.5, 96, 48 ), { type: 'glass', color: [ 1, 1, 1 ], roughness: 0, ior: 1.5, transmission: 1 } ).position.set( - 0.9, 0.5, 0.2 );
			add( new THREE.CylinderGeometry( 0.55, 0.55, 0.3, 128, 1, true ), { type: 'metal', roughness: 0.03, color: [ 0.95, 0.75, 0.4 ] } ).position.set( 0.9, 0.15, 0.3 );

		}

		if ( extra === 'mirror' ) add( quad( [ - 1.8, 0.05, - 1.99 ], [ 1.8, 0.05, - 1.99 ], [ 1.8, 2.2, - 1.99 ], [ - 1.8, 2.2, - 1.99 ] ), { type: 'metal', roughness: 0, color: [ 0.95, 0.95, 0.95 ] } );
		// The lamp: over the right, towards the camera, shining down. 18 W a colour channel either way.
		const [ x, y, z ] = [ 1.6, 3, 1.4 ];
		const lights = [];
		if ( light === 'point' ) {

			const lamp = new THREE.PointLight( 0xffffff, 18 / Math.PI );
			lamp.position.set( x, y, z );
			lights.push( lamp );

		} else if ( light === 'sun' ) {

			// About what the point light gives the middle of the floor
			const sun = new THREE.DirectionalLight( 0xffffff, 0.5 );
			sun.position.set( x, y, z );
			sun.target.position.set( 0, 0, 0 );
			lights.push( sun );

		} else if ( light === 'sky' ) {

			// The sky's picture (test-scenes.ts skyMap) with its sun, and no lamp

		} else if ( light === 'tiny' ) {

			const radiance = 18 / Math.PI / ( Math.PI * 0.02 * 0.02 );
			add( new THREE.SphereGeometry( 0.02, 32, 16 ), { type: 'emitter', radiance: [ radiance, radiance, radiance ] } ).position.set( x, y, z );

		} else {

			const h = light === 'small' ? 0.05 : light === 'medium' ? 0.2 : light === 'huge' ? 3 : 0.75;
			const radiance = 18 / ( Math.PI * 4 * h * h );
			add( quad( [ x - h, y, z - h ], [ x + h, y, z - h ], [ x + h, y, z + h ], [ x - h, y, z + h ] ), { type: 'emitter', radiance: [ radiance, radiance, radiance ] } );

		}

		return { ...( light === 'sky' ? { sky: true } : { env: [ 0.02, 0.02, 0.025 ] } ), lights, camera: extra === 'water' ? { fov: 40, pos: [ 0, 3.2, 3.6 ], target: [ 0, 0.2, 0 ] } : { fov: 40, pos: [ 0, 2.4, 4.6 ], target: [ 0, 0.5, 0 ] } };

	};

}

/**
 * A scene seen close: the same, from another camera. Most of what the links throw then falls outside the picture, so
 * most of the light's kernel's paths aimed evenly at the links are of no use to it.
 */
const seenClose = ( scene, camera ) => add => ( { ...scene( add ), camera } );

/** A scene in fog (a tenth of the light meets it over each metre): what the links throw shows as shafts in the air */
const inFog = scene => add => ( { ...scene( add ), fog: { density: 0.1, color: [ 1, 1, 1 ] } } );

/**
 * Cut glass in sunlight: a faceted glass ball (flat faces, a little green) and a low twelve-sided glass on a wooden
 * table, the sun from the upper left behind, a dim sky. The eye's paths seldom find the sun's small disc through the
 * glass: the light's kernel finds what the facets throw on the table.
 */
function causticSun( add ) {

	add( quad( [ - 4, 0, 4 ], [ 4, 0, 4 ], [ 4, 0, - 4 ], [ - 4, 0, - 4 ] ), { type: 'diffuse', color: [ 0.55, 0.4, 0.27 ] } );
	const glass = { type: 'glass', color: [ 1, 1, 1 ], roughness: 0, ior: 1.5, transmission: 1 };
	// Flat faces: each triangle with corners and normals of its own
	const faceted = geometry => { const flat = geometry.toNonIndexed(); flat.computeVertexNormals(); return flat; };
	add( faceted( new THREE.IcosahedronGeometry( 0.5, 1 ) ), { ...glass, color: [ 0.85, 1, 0.9 ] } ).position.set( - 0.7, 0.5, 0 );
	add( faceted( new THREE.CylinderGeometry( 0.42, 0.3, 0.6, 12, 1, false ) ), glass ).position.set( 0.8, 0.3, 0.3 );
	const sun = new THREE.DirectionalLight( 0xfff1dd, 4 );
	sun.position.set( - 2, 4, - 2.5 );
	sun.target.position.set( 0, 0, 0 );
	return { env: [ 0.12, 0.15, 0.2 ], lights: [ sun ], camera: { fov: 40, pos: [ 0, 2.6, 4.4 ], target: [ 0, 0.3, 0 ] } };

}

/**
 * A check of the sun in the light's kernel: a dark floor, an upright mirror (its front to the sun, at 45°), no sky.
 * The patch the mirror throws on the floor is lit as the floor around it is, once more.
 */
function causticSunMirror( add ) {

	add( quad( [ - 6, 0, 6 ], [ 6, 0, 6 ], [ 6, 0, - 6 ], [ - 6, 0, - 6 ] ), { type: 'diffuse', color: [ 0.2, 0.2, 0.2 ] } );
	add( quad( [ 2, 0.5, - 1 ], [ 2, 0.5, 1 ], [ 2, 2.5, 1 ], [ 2, 2.5, - 1 ] ), { type: 'metal', roughness: 0, color: [ 1, 1, 1 ] } );
	const sun = new THREE.DirectionalLight( 0xffffff, 3 );
	sun.position.set( - 3, 3, 0 );
	sun.target.position.set( 0, 0, 0 );
	return { env: [ 0, 0, 0 ], lights: [ sun ], camera: { fov: 50, pos: [ - 1, 7, 5 ], target: [ 0, 0, 0 ] } };

}

/**
 * A room lit by the sun through a window of thin glass (glTF's glass without a volume). `inside`: false, the camera
 * stands outside and sees the room through the pane, so the patch of sun on the floor reaches it only by way of the
 * glass twice; true, it stands inside and sees the patch directly.
 */
function causticWindow( inside ) {

	return add => {

		const wall = { type: 'diffuse', color: [ 0.7, 0.68, 0.62 ] };
		// The room: x from -2 to 2, y from 0 to 2.5, z from -4 to 0; the front wall (z = 0) has a window 2.4 m wide
		add( quad( [ - 2, 0, 0 ], [ 2, 0, 0 ], [ 2, 0, - 4 ], [ - 2, 0, - 4 ] ), { type: 'diffuse', color: [ 0.6, 0.5, 0.4 ] } );
		add( quad( [ - 2, 2.5, - 4 ], [ 2, 2.5, - 4 ], [ 2, 2.5, 0 ], [ - 2, 2.5, 0 ] ), wall );
		add( quad( [ - 2, 0, - 4 ], [ 2, 0, - 4 ], [ 2, 2.5, - 4 ], [ - 2, 2.5, - 4 ] ), wall );
		add( quad( [ - 2, 0, 0 ], [ - 2, 0, - 4 ], [ - 2, 2.5, - 4 ], [ - 2, 2.5, 0 ] ), wall );
		add( quad( [ 2, 0, - 4 ], [ 2, 0, 0 ], [ 2, 2.5, 0 ], [ 2, 2.5, - 4 ] ), wall );
		add( quad( [ - 2, 0, 0 ], [ 2, 0, 0 ], [ 2, 0.6, 0 ], [ - 2, 0.6, 0 ] ), wall );
		add( quad( [ - 2, 2, 0 ], [ 2, 2, 0 ], [ 2, 2.5, 0 ], [ - 2, 2.5, 0 ] ), wall );
		add( quad( [ - 2, 0.6, 0 ], [ - 1.2, 0.6, 0 ], [ - 1.2, 2, 0 ], [ - 2, 2, 0 ] ), wall );
		add( quad( [ 1.2, 0.6, 0 ], [ 2, 0.6, 0 ], [ 2, 2, 0 ], [ 1.2, 2, 0 ] ), wall );
		add( quad( [ - 1.2, 0.6, 0 ], [ 1.2, 0.6, 0 ], [ 1.2, 2, 0 ], [ - 1.2, 2, 0 ] ), { type: 'glass', color: [ 1, 1, 1 ], roughness: 0, ior: 1.5, transmission: 1, thin: true, side: 'both' } );
		// A metal ball inside, a mirror besides the pane
		add( new THREE.SphereGeometry( 0.3, 48, 24 ), { type: 'metal', roughness: 0.05, color: [ 0.9, 0.9, 0.9 ] } ).position.set( 1.1, 0.3, - 3 );
		const sun = new THREE.DirectionalLight( 0xfff4e0, 3 );
		sun.position.set( 0.5, 3, 4 );
		sun.target.position.set( 0, 0, - 2 );
		return { env: [ 0.1, 0.12, 0.16 ], lights: [ sun ], camera: inside ? { fov: 50, pos: [ 1.6, 1.7, - 3.7 ], target: [ - 0.2, 0.2, - 1.6 ] } : { fov: 40, pos: [ 0.3, 1.4, 3.5 ], target: [ 0, 0.4, - 2.5 ] } };

	};

}

/**
 * Cut glass that bends colours apart (index 1.62, KHR dispersion 2) on a black shiny floor, before a dark wall with
 * three thin bright strips, which the glass shows as fringes; soft lights above and in front. Like the demo's still
 * of cut glass.
 */
function dispersionGlass( add ) {

	const flat = geometry => {

		const g = geometry.toNonIndexed();
		g.computeVertexNormals();
		return g;

	};
	const place = ( mesh, pos, rot ) => {

		mesh.position.set( ...pos );
		mesh.rotation.set( ...rot );

	};
	add( quad( [ - 30, 0, 30 ], [ 30, 0, 30 ], [ 30, 0, - 30 ], [ - 30, 0, - 30 ] ), { type: 'dielectric', color: [ 0.0012, 0.0012, 0.0012 ], roughness: 0.04 } );
	const prism = ( color = [ 1, 1, 1 ] ) => ( { type: 'glass', color, roughness: 0, ior: 1.62, transmission: 1, dispersion: 2 } );
	place( add( flat( new THREE.IcosahedronGeometry( 0.62, 0 ) ), prism() ), [ - 0.15, 0.55, 0.2 ], [ 0.3, 0.5, 0.1 ] );
	place( add( flat( new THREE.CylinderGeometry( 0.32, 0.32, 1.6, 3 ) ), prism() ), [ 1.35, 0.27, - 0.35 ], [ Math.PI / 2, 0, 0.9 ] );
	place( add( flat( new THREE.DodecahedronGeometry( 0.38, 0 ) ), prism( [ 1, 0.93, 0.85 ] ) ), [ - 1.35, 0.33, - 0.2 ], [ 0.2, 0.7, 0 ] );
	place( add( flat( new THREE.OctahedronGeometry( 0.28, 0 ) ), prism( [ 0.88, 0.95, 1 ] ) ), [ 0.75, 0.28, 0.95 ], [ 0, 0.4, 0 ] );
	add( quad( [ - 7, 0, - 4 ], [ 7, 0, - 4 ], [ 7, 8, - 4 ], [ - 7, 8, - 4 ] ), { type: 'dielectric', color: [ 0.042, 0.045, 0.058 ], roughness: 0.9 } );
	for ( const [ x, w ] of [ [ - 1.7, 0.035 ], [ 0.35, 0.05 ], [ 2.3, 0.035 ] ] ) add( quad( [ x - w, 0, - 3 ], [ x + w, 0, - 3 ], [ x + w, 4, - 3 ], [ x - w, 4, - 3 ] ), { type: 'emitter', radiance: [ 30, 30, 30 ] } );
	const rect = ( color, intensity, w, h, pos, at ) => {

		const light = new THREE.RectAreaLight( new THREE.Color( color ), intensity, w, h );
		light.position.set( ...pos );
		light.lookAt( ...at );
		return light;

	};
	const lights = [ rect( 0xcfdcff, 30, 6, 0.6, [ 0, 5.2, - 2.6 ], [ 0, 1.2, - 4 ] ), rect( 0xffffff, 6, 3, 1.5, [ 0, 4, 1.5 ], [ 0, 0, 0 ] ), rect( 0xfff0dd, 25, 0.6, 0.6, [ - 2.5, 2.5, 2.5 ], [ 0, 0.4, 0 ] ) ];
	const e = 12 * Math.PI / 180;
	return { lights, camera: { fov: 32, pos: [ 0, 0.4 + 6.8 * Math.sin( e ), 6.8 * Math.cos( e ) ], target: [ 0, 0.4, 0 ] } };

}

/**
 * The editor's presets (src/lib/scene/presets.ts) with their values: frosted glass, and jade (glass that scatters
 * inside)
 */
const PRESETS = {
	frosted: { type: 'glass', color: [ 1, 1, 1 ], roughness: 0.3, ior: 1.5, transmission: 1 },
	jade: { type: 'glass', color: [ 1, 1, 1 ], roughness: 0.2, ior: 1.5, transmission: 1, attenuationColor: [ 0.2, 0.2, 0.2 ], attenuationDistance: 0.3, scatterColor: [ 0.2, 0.65, 0.32 ], scatter: 1 },
};

/**
 * A ball, a knot and an upright slab of one of the editor's presets on a grey floor before a striped wall. `light`:
 * 'sky' (an even sky and nothing else), 'small' (a 10 cm lamp where the caustic scenes have theirs, and a dim sky),
 * 'sun' (a sun from there that lights the floor as much, and the dim sky).
 */
function preset( name, light ) {

	return add => {

		add( quad( [ - 4, 0, 4 ], [ 4, 0, 4 ], [ 4, 0, - 4 ], [ - 4, 0, - 4 ] ), { type: 'diffuse', color: [ 0.5, 0.5, 0.5 ] } );
		for ( let i = 0; i < 16; i ++ ) add( quad( [ - 4 + i / 2, 0, - 2 ], [ - 3.5 + i / 2, 0, - 2 ], [ - 3.5 + i / 2, 4, - 2 ], [ - 4 + i / 2, 4, - 2 ] ), { type: 'diffuse', color: i % 2 ? [ 0.7, 0.25, 0.15 ] : [ 0.75, 0.75, 0.8 ] } );
		add( new THREE.SphereGeometry( 0.5, 96, 48 ), PRESETS[ name ] ).position.set( - 1.1, 0.5, 0.2 );
		add( new THREE.TorusKnotGeometry( 0.32, 0.12, 192, 32 ), PRESETS[ name ] ).position.set( 0.1, 0.62, 0.5 );
		add( new THREE.BoxGeometry( 0.9, 1.1, 0.08 ), PRESETS[ name ] ).position.set( 1.25, 0.55, - 0.2 );
		const lights = [];
		if ( light === 'small' ) {

			const h = 0.05, radiance = 108 / ( Math.PI * 4 * h * h );
			add( quad( [ 1.6 - h, 3, 1.4 - h ], [ 1.6 + h, 3, 1.4 - h ], [ 1.6 + h, 3, 1.4 + h ], [ 1.6 - h, 3, 1.4 + h ] ), { type: 'emitter', radiance: [ radiance, radiance, radiance ] } );

		} else if ( light === 'sun' ) {

			const sun = new THREE.DirectionalLight( 0xffffff, 3 );
			sun.position.set( 1.6, 3, 1.4 );
			sun.target.position.set( 0, 0, 0 );
			lights.push( sun );

		}

		return { env: light === 'sky' ? [ 0.8, 0.8, 0.8 ] : [ 0.1, 0.1, 0.12 ], lights, camera: { fov: 40, pos: [ 0, 2.4, 4.6 ], target: [ 0, 0.5, 0 ] } };

	};

}

export const MATERIAL_SCENES = { preset_frosted_sky: preset( 'frosted', 'sky' ), preset_frosted_small: preset( 'frosted', 'small' ), preset_frosted_sun: preset( 'frosted', 'sun' ), preset_jade_sky: preset( 'jade', 'sky' ), preset_jade_small: preset( 'jade', 'small' ), preset_jade_sun: preset( 'jade', 'sun' ), caustic_fog_large: inFog( caustics( 'large' ) ), caustic_fog_medium: inFog( caustics( 'medium' ) ), caustic_fog_small: inFog( caustics( 'small' ) ), caustic_fog_point: inFog( caustics( 'point' ) ), caustic_fog_sun: inFog( caustics( 'sun' ) ), dispersion_glass: dispersionGlass, caustic_prism_point: caustics( 'point', 'prism' ), caustic_prism_sun: caustics( 'sun', 'prism' ), caustic_prism_small: caustics( 'small', 'prism' ), caustic_prism_tiny: caustics( 'tiny', 'prism' ), caustic_sky: caustics( 'sky' ), caustic_prism_sky: caustics( 'sky', 'prism' ), caustic_water_point: caustics( 'point', 'water' ), caustic_water_tiny: caustics( 'tiny', 'water' ), caustic_water_sun: caustics( 'sun', 'water' ), caustic_glossy_point: caustics( 'point', 'glossy' ), caustic_glossy_tiny: caustics( 'tiny', 'glossy' ), caustic_glossy_small: caustics( 'small', 'glossy' ), caustic_window: causticWindow( false ), caustic_window_inside: causticWindow( true ), caustic_sun: causticSun, caustic_sun_mirror: causticSunMirror, caustic_small: caustics( 'small' ), caustic_close: seenClose( caustics( 'small' ), { fov: 8, pos: [ - 1.4, 1.8, 2.6 ], target: [ - 1.35, 0, 0 ] } ), caustic_water_close: seenClose( caustics( 'small', 'water' ), { fov: 9, pos: [ 0, 3.2, 3.6 ], target: [ 0.3, 0.2, 0.2 ] } ), caustic_large: caustics( 'large' ), caustic_medium: caustics( 'medium' ), caustic_water_medium: caustics( 'medium', 'water' ), caustic_water_large: caustics( 'large', 'water' ), caustic_mirror_large: caustics( 'large', 'mirror' ), caustic_prism_large: caustics( 'large', 'prism' ), caustic_glossy_large: caustics( 'large', 'glossy' ), caustic_huge: caustics( 'huge' ), caustic_point: caustics( 'point' ), caustic_tiny: caustics( 'tiny' ), caustic_mirror: caustics( 'small', 'mirror' ), caustic_water: caustics( 'small', 'water' ), caustic_water_gloss: caustics( 'small', 'water', 'gloss' ), caustic_water_coat: caustics( 'small', 'water', 'coat' ), caustic_water_metal: caustics( 'small', 'water', 'metal' ), shiny_balls: shinyBalls, glass_balls: glassBalls, sky_balls: skyBalls, lamp_balls: lampBalls, open_room: openRoom, layer_balls: layerBalls, coat_balls: coatBalls, sheen_balls: sheenBalls, blend_panes: blendPanes, film_balls: filmBalls, board_panels: boardPanels, brushed_balls: brushedBalls };
