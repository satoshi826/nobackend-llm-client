// A mock of every provider the app talks to, for development and testing (never calls a real API), on one port: Venice
// at /api/v1, Anthropic, Gemini, OpenRouter, OpenAI and Together under their names, servers on the user's machine at
// /ollama/v1, /lmstudio/v1 and /local/v1 (local.mjs), Tavily, Jina Reader, the fetch page's relay and models.dev.
// Its keys and keywords: README "Try it without real APIs".
// Usage: npm run mock  → VITE_VENICE_BASE_URL=http://localhost:8787/api/v1 npm run dev
import http from 'node:http';
import { anthropic } from './anthropic.mjs';
import { gemini } from './gemini.mjs';
import { port } from './http.mjs';
import { local } from './local.mjs';
import { openai } from './openai.mjs';
import { openrouter } from './openrouter.mjs';
import { together } from './together.mjs';
import { chatEnds, veniceChat } from './venice-chat.mjs';
import { venice } from './venice.mjs';
import { web } from './web.mjs';

function cors(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  // '*' does not cover Authorization: echo what the browser asks for, as real services do
  res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Expose-Headers', '*');
}

/** The mock that answers a request: by the start of its path, else Venice's (path: without /api/v1) */
function route(url, path) {
  if (url.pathname.startsWith('/anthropic/v1/')) return anthropic;
  if (url.pathname.startsWith('/gemini/v1beta/')) return gemini;
  if (url.pathname.startsWith('/openrouter/api/v1/')) return openrouter;
  if (url.pathname.startsWith('/openai/v1/')) return openai;
  if (url.pathname.startsWith('/together/v1/')) return together;
  if (/^\/(ollama|lmstudio|local|local-nocors)\//.test(url.pathname)) return local;
  if (url.pathname === '/tavily/search' || url.pathname === '/relay' || url.pathname.startsWith('/jina/') || url.pathname.startsWith('/models-dev/')) return web;
  if (path === '/chat/completions') return veniceChat;
  if (path === '/chat/ends') return chatEnds;
  return venice;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  // The local server not allowing this site answers as it would, without the headers that let the browser read it
  if (!url.pathname.startsWith('/local-nocors/')) cors(req, res);
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  const path = url.pathname.replace(/^\/api\/v1/, '');
  try {
    await route(url, path)(req, res, url, path);
  } catch (e) {
    // The page went while its request was still being sent: no one waits for the answer
    if (e?.code !== 'ECONNRESET') throw e;
  }
});

server.listen(port, () => console.log(`mock providers listening on http://localhost:${port} (Venice: /api/v1)`));
