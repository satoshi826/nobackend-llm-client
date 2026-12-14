// usage: node driver.mjs <chromium|webkit> <plan.json | inline-json> [outPrefix]
// Each plan entry: { id, cfg }. Writes out/<browser>/<id>.f32 and appends to out/<browser>/results.jsonl
import { chromium, webkit } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const [ , , browserName, planArg ] = process.argv;
const plan = JSON.parse( fs.existsSync( planArg ) ? fs.readFileSync( planArg, 'utf8' ) : planArg );
const outDir = process.env.PT_OUT || path.join( import.meta.dirname, 'out', browserName );
fs.mkdirSync( outDir, { recursive: true } );

const launch = browserName === 'webkit'
	? () => webkit.launch()
	: () => chromium.launch( { channel: 'chromium', headless: true, args: [ '--enable-gpu', '--use-angle=metal' ] } );

const browser = await launch();
let adapterLogged = false;
for ( const { id, cfg } of plan ) {

	const context = await browser.newContext();
	const page = await context.newPage();
	const logs = [];
	page.on( 'console', m => { if ( [ 'error', 'warning' ].includes( m.type() ) ) logs.push( m.type() + ': ' + m.text().slice( 0, 400 ) ); } );
	page.on( 'pageerror', e => logs.push( 'pageerror: ' + String( e ).slice( 0, 400 ) ) );
	let rec = { id, browser: browserName };
	try {

		await page.goto( 'http://127.0.0.1:5199/', { waitUntil: 'load' } );
		await page.waitForFunction( 'window.ready === true', null, { timeout: 60000 } );
		if ( ! adapterLogged ) {

			const a = await page.evaluate( () => window.adapterReport() );
			fs.writeFileSync( path.join( outDir, 'adapter.json' ), JSON.stringify( a, null, 1 ) );
			console.log( 'adapter', a.vendor, a.architecture, a.description, 'fallback=' + a.isFallbackAdapter );
			adapterLogged = true;

		}

		const t = Date.now();
		const res = await Promise.race( [
			page.evaluate( c => window.runTrial( c ), cfg ),
			new Promise( ( _, rej ) => setTimeout( () => rej( new Error( 'driver timeout' ) ), ( cfg.timeoutMs || 240000 ) + 60000 ) ),
		] );
		if ( res.pixelsB64 ) {

			fs.writeFileSync( path.join( outDir, id + '.f32' ), Buffer.from( res.pixelsB64, 'base64' ) );
			delete res.pixelsB64;

		}

		for ( const [ name, b64 ] of Object.entries( res.arraysB64 ?? {} ) ) fs.writeFileSync( path.join( outDir, id + '.' + name + '.f32' ), Buffer.from( b64, 'base64' ) );
		delete res.arraysB64;
		rec = { ...rec, ok: true, wallMs: Date.now() - t, ...res };

	} catch ( e ) {

		rec = { ...rec, ok: false, cfg, error: String( e ).slice( 0, 1500 ) };

	}

	rec.logs = logs.slice( 0, 12 );
	fs.appendFileSync( path.join( outDir, 'results.jsonl' ), JSON.stringify( rec ) + '\n' );
	const r = rec.run || {};
	if ( rec.probe ) console.log( id, JSON.stringify( rec.probe ) );
	console.log( id, rec.ok ? 'ok' : 'FAIL ' + rec.error, 'scene', Math.round( rec.sceneMs || 0 ), 'warm', Math.round( rec.warmMs || 0 ), 'run', Math.round( r.ms || 0 ), JSON.stringify( r.counts || r.samples || '' ), 'memPeakMB', rec.mem ? Math.round( rec.mem.peak / 1048576 ) : '', rec.logs.length ? '\n   ' + rec.logs.slice( 0, 4 ).join( '\n   ' ) : '' );
	await context.close();

}

await browser.close();
