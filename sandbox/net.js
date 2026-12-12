// Why a request from the sandbox failed, said in the error the code gets: the browser rejects every failed request with
// the same words ("Failed to fetch"), whether the sandbox's CSP refused it, the site refused to let a page with no
// origin read its answer (CORS), or nothing answered. The build puts this file into the sandbox page's script
// (vite.config.ts); the page applies it to its own fetch and gives its source to the workers it starts (node's, the
// Python worker), so it must keep to plain functions that use only what a worker has. It must not contain a closing
// script tag.
//   sandboxRefuses(href, network): why the sandbox's CSP keeps it from an address, or '' when it lets it through;
//   network is { network: 'web' | 'allowlist' | 'none', hosts, webOff } (hosts: the allowed sites; webOff: none because
//   the user turned off models' use of the web, for a model's run or tried page).
//   explainFetch(plain, network, lead, again, blocked, elsewhere): plain, but a request that fails as the network fails
//   rejects with an error that says why, after lead and the address ('Failed to fetch https://…: …'). again(url), when
//   given, is asked to fetch a GET again that the site refused (CORS): it resolves to { url, mime, data }, which becomes
//   the answer, to null when it is not fetched again, or rejects with why it failed.
//   explainXhr(XHR, network, blocked, elsewhere): XMLHttpRequest whose synchronous send, failing as the network fails,
//   throws an error named NetworkError that says why (what Python's requests, urllib and open_url use in a worker).
//   elsewhere, when given, follows the reason a GET a site may have refused (CORS) failed, where nothing fetches it
//   again: what else here can.
//   blocked(url), when given, is told of an address the sandbox refused before the code gets the error: the CSP's own
//   report of it comes as an event, which a worker may not get to before its run ends.

/** Why the sandbox does not reach an address, or '' when it does (an https address it may reach) */
function sandboxRefuses(href, network) {
  if (network.network === 'none') return network.webOff ? "the user turned off models' use of the web (Settings → Web)" : "the sandbox's network is off in Settings → Running code";
  let u;
  try {
    u = new URL(href);
  } catch {
    return '';
  }
  if (u.protocol !== 'https:') return 'the sandbox reaches only https addresses';
  return network.network === 'allowlist' && !network.hosts.includes(u.host)
    ? `${u.host} is not among the sites the sandbox may reach (Settings → Running code): the user is asked whether to allow it, and a site allowed is reached when this runs again`
    : '';
}

function explainFetch(plain, network, lead, again, blocked, elsewhere) {
  // How long the check of whether the site answers at all may take
  const PROBE_MS = 5000;
  const hostOf = (url) => {
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  };
  // The words browsers reject a failed request with (Chromium, WebKit, Firefox); a TypeError with other words is the
  // code's own mistake (a body on a GET, an address that does not parse), left as it is
  const failed = (err) => err instanceof TypeError && /^(Failed to fetch|Load failed|NetworkError when attempting to fetch resource)/.test(err.message);
  const cors = (url) => `${hostOf(url)} answered, but does not let pages and code with no origin read its answer (CORS)`;
  const unreachable = (url) => `${hostOf(url)} could not be reached (no answer: the site may be down, its name may not resolve, or the device may be offline)`;
  // A HEAD that needs no permission to be sent (its answer cannot be read): it settles when the site answers at all
  const answers = (url) =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), PROBE_MS);
      plain(url, { method: 'HEAD', mode: 'no-cors', credentials: 'omit', cache: 'no-store' }).then(
        () => (clearTimeout(timer), resolve(true)),
        () => (clearTimeout(timer), resolve(false))
      );
    });
  return (input, init) =>
    plain(input, init).catch(async (err) => {
      const req = typeof Request === 'function' && input instanceof Request ? input : null;
      const url = String(req ? req.url : input instanceof URL ? input.href : input);
      const say = (why) => new TypeError(lead + url + ': ' + why, { cause: err });
      if (err && err.name === 'TimeoutError') throw new DOMException(lead + url + ': it timed out (the signal the code gave it ended the wait)', 'TimeoutError');
      if (!failed(err)) throw err;
      const refused = sandboxRefuses(url, network);
      if (refused) {
        if (blocked) blocked(url);
        throw say(refused);
      }
      if (!(await answers(url))) throw say(unreachable(url));
      const method = String((init && init.method) || (req && req.method) || 'GET').toUpperCase();
      if (!again || method !== 'GET') throw say(cors(url) + (method === 'GET' && elsewhere ? elsewhere : ''));
      let r;
      try {
        r = await again(url);
      } catch (e) {
        throw say(cors(url) + ', and fetching it again through the app failed: ' + String((e && e.message) || e));
      }
      if (!r) throw say(cors(url));
      const res = new Response(r.data, { status: 200, headers: { 'content-type': r.mime } });
      Object.defineProperty(res, 'url', { value: r.url });
      return res;
    });
}

function explainXhr(XHR, network, blocked, elsewhere) {
  return class extends XHR {
    open(method, url, ...rest) {
      this.nblGet = String(method).toUpperCase() === 'GET';
      this.nblUrl = String(url);
      this.nblSync = rest.length > 0 && rest[0] === false;
      return super.open(method, url, ...rest);
    }
    send(body) {
      try {
        return super.send(body);
      } catch (err) {
        if (!this.nblSync || !err || err.name !== 'NetworkError') throw err;
        let u = null;
        try {
          u = new URL(this.nblUrl, location.href);
        } catch {}
        if (!u) throw err;
        const refused = sandboxRefuses(u.href, network);
        if (refused && blocked) blocked(u.href);
        const why = refused || `${u.host} refused it (CORS: it does not let pages and code with no origin read its answer) or could not be reached; a synchronous request cannot tell which${this.nblGet && elsewhere ? elsewhere : ''}`;
        // An Error named as the browser's (Pyodide gives a DOMException's words only inside its own complaint)
        throw Object.assign(new Error(`Failed to load ${this.nblUrl}: ${why}`, { cause: err }), { name: 'NetworkError' });
      }
    }
  };
}
