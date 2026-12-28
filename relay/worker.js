// Optional relay for the fetch page (fetch/): fetches one https address for sites that do not allow fetching from
// a browser (no CORS). Deploy it on your own Cloudflare account and build the app with VITE_FETCH_RELAY_URL set to
// its address (with the fetch page on its own origin, its build:fetch too; docs/self-hosting.md). It keeps nothing, sends no
// cookies or headers of the caller, answers only to the fetch page's origin(s) in ALLOWED_ORIGINS, and limits
// requests per client IP (LIMITER in wrangler.jsonc). It follows no redirect: it answers with where one leads
// (X-Redirect-To), and the fetch page decides whether to go on, as it does for a direct fetch (fetch/redirect.ts).
// The desktop app's relay (desktop/src-tauri/src/relay.rs) keeps the same rules; both are tested on rules.test.json.
const MAX_BYTES = 20 * 1024 * 1024;

/** Hosts the relay never reaches: this machine, private networks, link-local and similar */
function isPrivateHost(host) {
  // A trailing dot names the same host ('localhost.' is localhost)
  const h = host.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.+$/, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  const v4 = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  // IPv6 as the URL writes it (lowercase, no leading zeros): ::/16 (unspecified, loopback, and an IPv4 address written
  // in one), unique local (fc00::/7), link-local and site-local (fe80::/9), multicast, NAT64 and 6to4
  return h.includes(':') && /^(:|0:|f[cd][0-9a-f]{2}:|fe[89a-f][0-9a-f]:|ff[0-9a-f]{2}:|64:ff9b:|2002:)/.test(h);
}

/** Only public https addresses, without credentials */
const allowedTarget = (u) => u.protocol === 'https:' && !u.username && !u.password && !isPrivateHost(u.hostname);

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') ?? '';
    const allowed = String(env.ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!allowed.includes(origin)) return new Response('Forbidden', { status: 403 });
    const cors = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Expose-Headers': 'Content-Disposition, X-Redirect-To', Vary: 'Origin' };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'GET', 'Access-Control-Max-Age': '86400' } });
    if (request.method !== 'GET') return new Response('Method not allowed', { status: 405, headers: cors });
    if (env.LIMITER) {
      const { success } = await env.LIMITER.limit({ key: request.headers.get('CF-Connecting-IP') ?? 'unknown' });
      if (!success) return new Response('Too many requests', { status: 429, headers: { ...cors, 'Retry-After': '60' } });
    }

    let target;
    try {
      target = new URL(new URL(request.url).searchParams.get('url') ?? '');
    } catch {
      return new Response('Bad address', { status: 400, headers: cors });
    }
    if (!allowedTarget(target)) return new Response('Address not allowed', { status: 400, headers: cors });

    // A plain request: none of the caller's headers or cookies go on
    const res = await fetch(target.href, { redirect: 'manual', headers: { Accept: '*/*', 'User-Agent': 'nobackend-llm-client-fetch-relay' } });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (location) {
      // Where it leads, for the fetch page to ask about (it comes back here to fetch it, checked like any address)
      let to;
      try {
        to = new URL(location, target);
      } catch {
        return new Response('Bad redirect', { status: 502, headers: cors });
      }
      return new Response(null, { status: 204, headers: { ...cors, 'X-Redirect-To': to.href, 'Cache-Control': 'no-store' } });
    }
    if (!res.ok || !res.body) return new Response(null, { status: !res.ok && res.status >= 300 && res.status <= 599 ? res.status : 502, headers: cors });
    if (Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) return new Response('Too large', { status: 413, headers: cors });
    let total = 0;
    const capped = res.body.pipeThrough(
      new TransformStream({
        transform(chunk, out) {
          total += chunk.byteLength;
          if (total > MAX_BYTES) out.error(new Error('Too large'));
          else out.enqueue(chunk);
        }
      })
    );
    const headers = { ...cors, 'Content-Type': res.headers.get('content-type') ?? 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    const disposition = res.headers.get('content-disposition');
    if (disposition) headers['Content-Disposition'] = disposition;
    return new Response(capped, { headers });
  }
};
