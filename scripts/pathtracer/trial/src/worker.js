import { run } from './runner.js';
self.onmessage = async e => {

	try {

		const res = await run( e.data.cfg, e.data.canvas );
		res.inWorker = typeof document === 'undefined';
		self.postMessage( res, res.pixels ? [ res.pixels.buffer ] : [] );

	} catch ( err ) {

		self.postMessage( { error: String( err && err.stack || err ) } );

	}

};
