// Runs a debug build of the shell with the probe (probe.js) for one scenario and prints what came back: the pages'
// reports, the shell's navigation decisions, and every request or UDP packet that reached a collector on 127.0.0.1
// (nothing from the sandbox should), with the Origin each one came with. Usage:
// node desktop/probe/run.mjs <chat|persist|storage:write|storage:read|security[:<tests>]|endpoints|sandbox-off|window:set|window:read|local> [binary]
// sandbox-off runs with NBL_PROBE_NO_WEBRTC_SWITCH=1 (as if macOS had dropped the switch); NBL_PROBE_WEBKIT=<major> poses as
// another WebKit version
// The mock provider (npm run mock) must be running for chat and persist; for local, Ollama or ollama-standin.mjs too.
import http from 'node:http';
import dgram from 'node:dgram';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const [, , scenario = 'security', binary = join(here, '../src-tauri/target/debug/nbl-desktop')] = process.argv;

const hits = [];
const collector = http.createServer((req, res) => {
  hits.push(`${req.method} ${req.url} origin=${req.headers.origin ?? '(none)'} sec-fetch-site=${req.headers['sec-fetch-site'] ?? '(none)'}`);
  res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Content-Type': 'text/html' }).end('<p>reached</p>');
});
collector.on('upgrade', (req, sock) => {
  hits.push(`WS ${req.url}`);
  sock.destroy();
});
await new Promise((r) => collector.listen(0, '127.0.0.1', r));
const port = collector.address().port;
// probe.js sends WebRTC to the next port
const udp = dgram.createSocket('udp4');
udp.on('message', (m) => hits.push(`UDP ${m.length} bytes${m.includes('secretuser') ? ' (with the TURN username)' : ''}`));
await new Promise((r) => udp.bind(port + 1, '127.0.0.1', r));

const started = Date.now();
const app = spawn(binary, [], { env: { ...process.env, NBL_PROBE: join(here, 'probe.js'), NBL_SCENARIO: scenario, NBL_COLLECTOR: `http://127.0.0.1:${port}`, NBL_DOWNLOADS: process.env.NBL_DOWNLOADS ?? tmpdir() } });
const lines = [];
let buf = '';
app.stdout.on('data', (d) => {
  buf += d;
  for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) lines.push(`${String(Date.now() - started).padStart(6)} ${buf.slice(0, i)}`);
});
app.stderr.on('data', (d) => process.stderr.write(d));
const timeout = setTimeout(() => app.kill(), 120_000);
await new Promise((r) => app.on('exit', r));
clearTimeout(timeout);
collector.close();
udp.close();

const keep = (l) => !l.includes('[serve]') || process.env.SERVE;
console.log(lines.filter(keep).join('\n'));
console.log(`\ncollector hits (${hits.length}):\n${hits.join('\n') || '(none)'}`);
