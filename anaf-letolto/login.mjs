// The yearly login (card a9dc716e). The digital signature is a USB key in another computer, the token belongs on this Mac:
// the other computer's browser opens a page of this program over Tailscale, signs in at ANAF, and ANAF sends the browser
// back here with a code that lives for 60 seconds. Nothing of this runs outside the login.
//   normal   ANAF sends the browser to this Mac's own Tailscale address, the code arrives by itself
//   by hand  (--masolas) ANAF sends it to https://localhost, where nothing answers; the person copies the address bar into
//            this program's page. For the case that ANAF does not take the Tailscale address.
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { authorizeUrl, exchangeCode } from "./anaf.mjs";

// Not 443: that one is public here (Funnel). Funnel can only open 443, 8443 and 10000, so this port cannot become public.
export const PORT = 8444;
const BACK = "/anaf/vissza", START = "/anaf", PASTE = "/anaf/cim", COOKIE = "__Host-anaf";
const MINUTES = 20;
const TAILSCALE = process.env.ANAF_TAILSCALE || "/opt/homebrew/bin/tailscale";
export const BY_HAND = `https://localhost:${PORT}${BACK}`;
export class LoginError extends Error { constructor(code) { super(code); this.name = "LoginError"; this.code = code; } }

const same = (a, b) => timingSafeEqual(createHash("sha256").update(String(a)).digest(), createHash("sha256").update(String(b)).digest());
const html = (title, body) => `<!doctype html><html lang="hu"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title>
<style>body{font:18px/1.5 system-ui;max-width:36rem;margin:3rem auto;padding:0 1rem}a,button{font:inherit;display:inline-block;padding:.6rem 1rem;background:#1c5d3a;color:#fff;border:0;border-radius:6px;text-decoration:none}input{font:inherit;width:100%;box-sizing:border-box;padding:.5rem;margin:.5rem 0}</style>
<h1>${title}</h1>${body}</html>`;

/** The code in what the browser came back with, or what a person copied from its address bar. */
export function codeFrom(text) {
  try {
    const code = new URL(String(text).trim(), "https://localhost").searchParams.get("code");
    return code && /^[\x21-\x7e]{8,4096}$/.test(code) ? code : null;
  } catch { return null; }
}

/** Three addresses and nothing else. `exchange` gets the code, `save` the token pair; neither is ever shown or logged. */
export function loginPages({ app, byHand, exchange, save }) {
  const key = randomBytes(32).toString("base64url"), session = randomBytes(32).toString("base64url");
  let busy = false, finished;
  const done = new Promise(r => { finished = r; });

  // ANAF's guide wants "state" left empty, so the browser is recognised by a cookie of its own: only the one that opened
  // the link can bring a code back. Lax, because ANAF's redirect comes from another site; a foreign form cannot send it.
  const known = req => (req.headers.cookie ?? "").split(/;\s*/).some(c => c.startsWith(COOKIE + "=") && same(c.slice(COOKIE.length + 1), session));
  const answer = (res, status, title, body, headers = {}) => new Promise(r => {
    res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-frame-options": "DENY", "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'", connection: "close", ...headers });
    res.end(html(title, body), r);
    res.once("close", r);
  });
  const again = `<p>Nyissa meg újra a kapott linket ugyanebben a böngészőben, és kezdje elölről.</p>`;

  async function take(res, code) {
    if (!code) return answer(res, 400, "Nem jött belépési kód", again);
    if (busy) return answer(res, 409, "Már folyamatban van", "<p>Várjon néhány másodpercet.</p>");
    busy = true;
    try { await save(await exchange(code)); }
    catch { busy = false; return answer(res, 502, "Az ANAF nem fogadta el a kódot", `<p>A kód csak 60 másodpercig él.</p>${again}`); }
    await answer(res, 200, "Kész", "<p>A belépés sikerült, ez az ablak bezárható.</p>");
    finished();
  }

  const server = createServer(async (req, res) => {
    try {
      const u = new URL(req.url, "http://127.0.0.1"), at = `${req.method} ${u.pathname}`;
      if (req.headers["tailscale-funnel-request"]) return await answer(res, 404, "Nincs ilyen oldal", ""); // from the public internet: never
      if (at === `GET ${START}` && same(u.searchParams.get("k") ?? "", key)) {
        const go = `<p><a href="${authorizeUrl(app).replaceAll("&", "&amp;")}"${byHand ? ' target="_blank" rel="noreferrer"' : ""}>Belépés az ANAF-nál</a></p>`;
        return await answer(res, 200, "ANAF e-Factura belépés", byHand
          ? `<p>1. Dugja be a digitális aláírás kulcsát, és lépjen be. Új lap nyílik.</p>${go}<p>2. A végén a böngésző azt írja, hogy az oldal nem érhető el. Ez rendben van. Másolja ki a címsor teljes tartalmát, és <b>60 másodpercen belül</b> illessze be ide:</p>
<form method="post" action="${PASTE}"><input name="cim" autocomplete="off" required><button>Küldés</button></form>`
          : `<p>Dugja be a digitális aláírás kulcsát, és lépjen be. A többi magától megy.</p>${go}`,
        { "set-cookie": `${COOKIE}=${session}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${MINUTES * 60}` });
      }
      if (at === `GET ${BACK}` && !byHand) {
        if (!known(req)) return await answer(res, 403, "Ismeretlen böngésző", again);
        return await take(res, codeFrom(req.url));
      }
      if (at === `POST ${PASTE}` && byHand) {
        if (!known(req)) return await answer(res, 403, "Ismeretlen böngésző", again);
        let body = "";
        for await (const c of req) if ((body += c).length > 16_384) return await answer(res, 413, "Túl hosszú", again);
        return await take(res, codeFrom(new URLSearchParams(body).get("cim")));
      }
      await answer(res, 404, "Nincs ilyen oldal", "");
    } catch { res.destroy(); }
  });
  return { server, done, path: `${START}?k=${key}` };
}

// ── Tailscale ────────────────────────────────────────────────

const ask = (...args) => JSON.parse(execFileSync(TAILSCALE, args, { encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 16 * 1024 * 1024 }));

/** Is the port served, and is it public? The settings of a command in the foreground stand apart, under "Foreground". */
export function portState(config, port = PORT) {
  const all = [config, ...Object.values(config?.Foreground ?? {})], has = o => Object.keys(o ?? {}).some(k => k.endsWith(":" + port));
  return { served: all.some(c => has(c?.Web) || Object.hasOwn(c?.TCP ?? {}, String(port))), open: all.some(c => Object.entries(c?.AllowFunnel ?? {}).some(([k, v]) => v && k.endsWith(":" + port))) };
}

/** This Mac's address on the tailnet. Reads only. */
export function ownAddress() {
  let name;
  try { name = ask("status", "--json").Self.DNSName.replace(/\.$/, ""); } catch { throw new LoginError("no_tailscale"); }
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(name)) throw new LoginError("no_tailscale");
  return `https://${name}:${PORT}`;
}
export const callbacks = () => [ownAddress() + BACK, BY_HAND];

/** The whole login. The Tailscale door is open only while this runs, for the tailnet only, and only on its own port. */
export async function login(app, save, { byHand = false, say = console.log, minutes = MINUTES } = {}) {
  const own = ownAddress(), withBack = { ...app, redirectUri: byHand ? BY_HAND : own + BACK };
  if (portState(ask("serve", "status", "--json")).served) throw new LoginError("port_in_use"); // somebody else's, not ours to change
  const pages = loginPages({ app: withBack, byHand, exchange: code => exchangeCode(withBack, code), save });
  await new Promise((r, no) => { pages.server.once("error", no); pages.server.listen(0, "127.0.0.1", r); });
  const door = spawn(TAILSCALE, ["serve", `--https=${PORT}`, `http://127.0.0.1:${pages.server.address().port}`], { stdio: "ignore" });
  const closed = new Promise(r => { door.once("exit", r); door.once("error", r); });
  let timer;
  const stopped = new Promise((_, no) => {
    closed.then(() => no(new LoginError("tailscale_stopped")));
    timer = setTimeout(() => no(new LoginError("login_timeout")), minutes * 60_000);
    process.once("SIGINT", () => no(new LoginError("cancelled")));
    process.once("SIGTERM", () => no(new LoginError("cancelled")));
  });
  stopped.catch(() => {}); // it may come before anybody waits for it
  try {
    for (let k = 0; ; k++) {
      const now = portState(ask("serve", "status", "--json"));
      if (now.open) throw new LoginError("port_is_public");
      if (now.served) break;
      if (k >= 20) throw new LoginError("tailscale_not_ready");
      await Promise.race([new Promise(r => setTimeout(r, 500)), stopped]);
    }
    say(`Ezt a linket nyissa meg azon a gépen, amelyikben a digitális aláírás van (${minutes} percig él, csak a Tailscale-hálózaton belül):\n${own}${pages.path}`);
    await Promise.race([pages.done, stopped]);
  } finally {
    clearTimeout(timer);
    pages.server.close(); pages.server.closeAllConnections();
    door.kill("SIGINT");
    await Promise.race([closed, new Promise(r => setTimeout(r, 5000).unref())]);
    let left = true;
    try { left = portState(ask("serve", "status", "--json")).served; } catch { /* not known: say so */ }
    if (left) say(`Figyelem: a ${PORT}-es Tailscale-cím nem záródott be. Ellenőrzés: tailscale serve status`);
  }
}
