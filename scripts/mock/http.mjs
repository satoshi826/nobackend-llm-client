// What every mock answers with: JSON, server-sent events, and its waits
/** The port the mock listens on (npm run mock: 8787) */
export const port = Number(process.argv[2] ?? 8787);

export function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

export async function readBody(req) {
  let s = '';
  for await (const c of req) s += c;
  return s ? JSON.parse(s) : {};
}

/** One server-sent event of an OpenAI-style stream */
export function chunk(res, obj) {
  res.write(`data: ${JSON.stringify(obj)}\n\n`);
}

export function chunked(text, size = 6) {
  const out = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** MOCK_MAX_WAIT_MS (set by npm run e2e) caps every wait but a "#slow" chat answer's */
const MAX_WAIT = Number(process.env.MOCK_MAX_WAIT_MS ?? Infinity);
export const sleep = (ms) => wait(Math.min(ms, MAX_WAIT));
