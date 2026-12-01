// A stand-in for Ollama on its default port, for the probe's local scenario: Ollama's CORS rule as it ships (the
// default origins of envconfig.AllowedOrigins() matched as gin-contrib/cors does, with OLLAMA_ORIGINS added), in
// front of the mock provider's OpenAI-compatible API (with the mock's key: Ollama takes none).
// Usage: node desktop/probe/ollama-standin.mjs [mock address]
import http from 'node:http';

const MOCK = process.argv[2] ?? 'http://localhost:8787';
const ALLOWED = [
  ...(process.env.OLLAMA_ORIGINS ? process.env.OLLAMA_ORIGINS.split(',') : []),
  ...['localhost', '127.0.0.1', '0.0.0.0'].flatMap((h) => [`http://${h}`, `https://${h}`, `http://${h}:*`, `https://${h}:*`]),
  'app://*',
  'file://*',
  'tauri://*',
  'vscode-webview://*',
  'vscode-file://*'
];
// One '*' per rule: the part before it is a prefix, the part after it a suffix
const allowed = (origin) =>
  ALLOWED.some((rule) => {
    const [head, tail] = rule.split('*');
    return tail === undefined ? rule === origin : origin.startsWith(head) && origin.endsWith(tail);
  });

http
  .createServer(async (req, res) => {
    const origin = req.headers.origin;
    console.log(`${req.method} ${req.url} origin=${origin ?? '(none)'}`);
    if (origin && origin !== `http://${req.headers.host}` && !allowed(origin)) return res.writeHead(403).end();
    const cors = origin ? { 'Access-Control-Allow-Origin': origin } : {};
    if (req.method === 'OPTIONS') return res.writeHead(204, { ...cors, 'Access-Control-Allow-Headers': 'Authorization,Content-Type,Accept', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' }).end();
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const upstream = await fetch(MOCK + req.url.replace(/^\/v1\//, '/api/v1/'), { method: req.method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer mock-key' }, body: req.method === 'POST' ? Buffer.concat(chunks) : undefined });
    res.writeHead(upstream.status, { ...cors, 'Content-Type': upstream.headers.get('content-type') ?? 'application/json' });
    for await (const c of upstream.body) res.write(c);
    res.end();
  })
  .listen(11434, '127.0.0.1');
