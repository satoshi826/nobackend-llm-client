// Runs a debug build of the shell with the probe (probe.js) for one scenario and prints what came back: the pages'
// reports, the shell's navigation decisions, and every request or UDP packet that reached a collector on 127.0.0.1
// (nothing from the sandbox should), with the Origin each one came with. Usage:
// node desktop/probe/run.mjs <chat|persist|storage:write|storage:read|security[:<tests>]|endpoints|sandbox-off|window:set|window:read|local|fetch|fetch-guards|files|files:case> [binary]
// sandbox-off runs with NBL_PROBE_NO_WEBRTC_SWITCH=1 (as if macOS had dropped the switch); NBL_PROBE_WEBKIT=<major> poses as
// another WebKit version
// The mock provider (npm run mock) must be running for chat, persist and files; for local, Ollama or ollama-standin.mjs too.
// fetch and fetch-guards serve a site over https on 127.0.0.1 (site()), which the debug shell's relay reaches as
// site.probe and other.probe (NBL_PROBE_RELAY, relay.rs); openssl makes its certificates.
// The Files folder is a temporary one (NBL_FILES), never ~/Documents; files:case wants it on a case-sensitive disk.
// What the files scenario moved to the Trash is taken out of it again after the run.
import http from 'node:http';
import https from 'node:https';
import dgram from 'node:dgram';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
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

/**
 * A site for the fetch scenarios, on https with a certificate of a CA made here (trusted by the debug shell's relay only,
 * NBL_PROBE_RELAY): a text file, a page, and redirects on the same site, to another site and to plain http
 */
async function site() {
  const dir = mkdtempSync(join(tmpdir(), 'nbl-probe-site-'));
  const at = (name) => join(dir, name);
  const openssl = (...args) => {
    const r = spawnSync('openssl', args, { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });
    if (r.status) throw new Error(`openssl ${args[0]}: ${r.stderr}`);
  };
  openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '2', '-subj', '/CN=nbl probe CA', '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign');
  openssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'site.key', '-out', 'site.csr', '-subj', '/CN=site.probe');
  writeFileSync(at('site.ext'), 'subjectAltName=DNS:site.probe,DNS:other.probe,DNS:rebind.probe,DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n');
  openssl('x509', '-req', '-in', 'site.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-set_serial', '1', '-days', '2', '-out', 'site.pem', '-extfile', 'site.ext');
  const page = `<!doctype html><title>Probe page</title><p>${'This page came through the shell relay. '.repeat(20)}</p>`;
  const server = https.createServer({ key: readFileSync(at('site.key')), cert: readFileSync(at('site.pem')) }, (req, res) => {
    const host = req.headers.host;
    hits.push(`SITE ${req.method} ${host}${req.url} user-agent=${req.headers['user-agent']} origin=${req.headers.origin ?? '(none)'} cookie=${req.headers.cookie ?? '(none)'} referer=${req.headers.referer ?? '(none)'} x-nbl-native=${req.headers['x-nbl-native'] ?? '(none)'}`);
    const to = { '/hop': '/hello.txt', '/away': `https://other.probe:${port}/hello.txt`, '/insecure': `http://${host}/hello.txt` }[req.url];
    if (to) return res.writeHead(302, { Location: to }).end();
    if (req.url === '/hello.txt') return res.writeHead(200, { 'Content-Type': 'text/plain' }).end(`hello from ${host}`);
    if (req.url === '/page.html') return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page);
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  return { server, port, ca: at('ca.pem') };
}
const fetchSite = scenario.startsWith('fetch') ? await site() : null;

const files = process.env.NBL_FILES ?? join(tmpdir(), 'nbl-probe-files');
mkdirSync(files, { recursive: true });
const started = Date.now();
const app = spawn(binary, [], {
  env: {
    ...process.env,
    NBL_PROBE: join(here, 'probe.js'),
    NBL_SCENARIO: fetchSite ? `${scenario}:${fetchSite.port}` : scenario,
    NBL_COLLECTOR: `http://127.0.0.1:${port}`,
    NBL_DOWNLOADS: process.env.NBL_DOWNLOADS ?? tmpdir(),
    NBL_FILES: files,
    ...(fetchSite ? { NBL_PROBE_RELAY: fetchSite.ca } : {})
  }
});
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
fetchSite?.server.close();

for (const l of lines) {
  const went = / \[files\] trashed .* -> (.+)$/.exec(l)?.[1];
  if (went?.startsWith(join(homedir(), '.Trash') + '/')) rmSync(went, { force: true });
}

const keep = (l) => !l.includes('[serve]') || process.env.SERVE;
console.log(lines.filter(keep).join('\n'));
console.log(`\ncollector hits (${hits.length}):\n${hits.join('\n') || '(none)'}`);
