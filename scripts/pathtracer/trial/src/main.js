import { run, adapterReport } from './runner.js';

function toB64( f32 ) {

	const u8 = new Uint8Array( f32.buffer, f32.byteOffset, f32.byteLength );
	let s = '';
	for ( let i = 0; i < u8.length; i += 0x8000 ) s += String.fromCharCode.apply( null, u8.subarray( i, i + 0x8000 ) );
	return btoa( s );

}

window.adapterReport = adapterReport;

// cfg.where: 'page' | 'worker'
window.runTrial = async cfg => {

	let res;
	if ( cfg.where === 'worker' ) {

		const worker = new Worker( new URL( './worker.js', import.meta.url ), { type: 'module' } );
		const canvas = document.createElement( 'canvas' );
		canvas.width = cfg.w; canvas.height = cfg.h;
		document.body.appendChild( canvas );
		const off = canvas.transferControlToOffscreen();
		res = await new Promise( ( resolve, reject ) => {

			worker.onmessage = e => resolve( e.data );
			worker.onerror = e => reject( new Error( 'worker error: ' + ( e.message || e ) ) );
			worker.postMessage( { cfg, canvas: off }, [ off ] );

		} );
		worker.terminate();
		if ( res.error ) throw new Error( res.error );

	} else {

		const canvas = document.createElement( 'canvas' );
		canvas.width = cfg.w; canvas.height = cfg.h;
		document.body.appendChild( canvas );
		res = await run( cfg, canvas );

	}

	if ( res.pixels ) { res.pixelsB64 = toB64( res.pixels ); delete res.pixels; }
	if ( res.arrays ) { res.arraysB64 = Object.fromEntries( Object.entries( res.arrays ).map( ( [ name, a ] ) => [ name, toB64( a ) ] ) ); delete res.arrays; }
	return res;

};

window.ready = true;
