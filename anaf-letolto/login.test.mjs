// The login without ANAF and without touching Tailscale's settings: a made-up "tailscale" command plays the door.
// Run: node --test anaf-letolto/login.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "anaf-login-")), SERVE = join(dir, "serve.json"), LOG = join(dir, "log");
process.env.ANAF_TAILSCALE = join(dir, "tailscale");
const PUBLIC443 = { TCP: { 443: { HTTPS: true } }, Web: { "mac.example.ts.net:443": {} }, AllowFunnel: { "mac.example.ts.net:443": true } };
function tailscale({ funnel = false, quits = false, stays = false } = {}) {
  writeFileSync(SERVE, JSON.stringify(PUBLIC443)); writeFileSync(LOG, "");
  writeFileSync(process.env.ANAF_TAILSCALE, `#!${process.execPath}
const fs = require("node:fs"), a = process.argv.slice(2), S = ${JSON.stringify(SERVE)}, base = ${JSON.stringify(PUBLIC443)};
fs.appendFileSync(${JSON.stringify(LOG)}, a.join(" ") + "\\n");
if (a[0] === "status") console.log(JSON.stringify({ Self: { DNSName: "mac.example.ts.net." } }));
else if (a[0] === "serve" && a[1] === "status") console.log(fs.readFileSync(S, "utf8"));
else if (a[0] === "serve" && !${quits}) {
  fs.writeFileSync(S, JSON.stringify({ ...base, Foreground: { s1: { TCP: { 8444: { HTTPS: true } }, Web: { "mac.example.ts.net:8444": { Handlers: { "/": { Proxy: a[2] } } } }${funnel ? ', AllowFunnel: { "mac.example.ts.net:8444": true }' : ""} } } }));
  process.on("SIGINT", () => { if (!${stays}) fs.writeFileSync(S, JSON.stringify(base)); process.exit(0); });
  setInterval(() => {}, 1000);
}
`);
  chmodSync(process.env.ANAF_TAILSCALE, 0o755);
}
tailscale();
const { BY_HAND, callbacks, codeFrom, login, loginPages, PORT, portState } = await import("./login.mjs");

const calls = [];
globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init }); return new Response(JSON.stringify({ access_token: "ACCESS", refresh_token: "REFRESH", expires_in: 100 })); };
const APP = { clientId: "client-id-0000001", clientSecret: "client-secret-SECRET" }, CODE = "abcDEF123456-CODE";

function ask(port, path, { method = "GET", cookie, body, headers = {} } = {}) {
  return new Promise((ok, no) => {
    const r = http.request({ host: "127.0.0.1", port, path, method, headers: { ...(cookie && { cookie }), ...headers } }, async res => {
      let text = ""; for await (const c of res) text += c;
      ok({ status: res.statusCode, text, headers: res.headers });
    });
    r.on("error", no); r.end(body);
  });
}
async function open({ byHand = false, exchange = async code => ({ got: code }) } = {}) {
  const saved = [], pages = loginPages({ app: { ...APP, redirectUri: byHand ? BY_HAND : "https://mac.example.ts.net:8444/anaf/vissza" }, byHand, exchange, save: t => { saved.push(t); } });
  await new Promise(r => pages.server.listen(0, "127.0.0.1", r));
  const port = pages.server.address().port, first = await ask(port, pages.path), cookie = first.headers["set-cookie"]?.[0].split(";")[0];
  return { pages, port, first, cookie, saved, close: () => pages.server.close() };
}

test("the normal way: the link, ANAF, and the code comes back by itself", async () => {
  const s = await open();
  assert.equal(s.first.status, 200);
  assert.match(s.first.headers["set-cookie"][0], /^__Host-anaf=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=1200$/);
  assert.equal(s.first.headers["cache-control"], "no-store");
  assert.equal(s.first.headers["referrer-policy"], "no-referrer");
  const href = new URL(/href="([^"]+)"/.exec(s.first.text)[1].replaceAll("&amp;", "&"));
  assert.equal(href.origin + href.pathname, "https://logincert.anaf.ro/anaf-oauth2/v1/authorize");
  assert.equal(href.searchParams.get("redirect_uri"), "https://mac.example.ts.net:8444/anaf/vissza");
  assert.equal(href.searchParams.has("state"), false); // the official guide: left empty
  assert.ok(!s.first.text.includes(APP.clientSecret));
  const back = await ask(s.port, `/anaf/vissza?code=${CODE}`, { cookie: "x=1; " + s.cookie });
  assert.equal(back.status, 200);
  assert.ok(!back.text.includes(CODE));
  assert.deepEqual(s.saved, [{ got: CODE }]);
  await s.pages.done; s.close();
});

test("a code from any other browser is refused, and so is every other address", async () => {
  const s = await open(), other = await open();
  for (const cookie of [undefined, "__Host-anaf=", "__Host-anaf=x", other.cookie]) assert.equal((await ask(s.port, `/anaf/vissza?code=${CODE}`, { cookie })).status, 403);
  for (const [path, o] of [["/"], ["/anaf"], ["/anaf?k="], ["/anaf?k=x"], [other.pages.path], ["/anaf/"], ["/anaf/cim"], ["/anaf/cim", { method: "POST", body: "cim=https://localhost/?code=" + CODE }], ["/anaf/vissza?code=" + CODE, { method: "POST" }],
    ["/../main.mjs"], ["/token.json"], [s.pages.path, { headers: { "tailscale-funnel-request": "?1" } }], ["/anaf/vissza?code=" + CODE, { headers: { "tailscale-funnel-request": "?1" } }]]) {
    const r = await ask(s.port, path, { cookie: s.cookie, ...o });
    assert.equal(r.status, 404, path); assert.equal(r.headers["set-cookie"], undefined);
  }
  assert.deepEqual(s.saved, []);
  s.close(); other.close();
});

test("ANAF says no, or the code is refused: nothing is saved, and it can be tried again", async () => {
  let ok = false;
  const s = await open({ exchange: async code => { if (!ok) throw new Error("secret detail"); return { got: code }; } });
  const back = path => ask(s.port, path, { cookie: s.cookie });
  assert.equal((await back("/anaf/vissza?error=access_denied&error_description=<b>x</b>")).status, 400);
  const bad = await back(`/anaf/vissza?code=${CODE}`);
  assert.equal(bad.status, 502); assert.ok(!bad.text.includes("secret detail"));
  assert.deepEqual(s.saved, []);
  ok = true;
  assert.equal((await back(`/anaf/vissza?code=${CODE}`)).status, 200);
  assert.equal(s.saved.length, 1); s.close();
});

test("a browser that asks twice uses the code once", async () => {
  let n = 0, go; const wait = new Promise(r => { go = r; });
  const s = await open({ exchange: async () => { n++; await wait; return {}; } });
  const one = ask(s.port, `/anaf/vissza?code=${CODE}`, { cookie: s.cookie });
  while (!n) await new Promise(r => setTimeout(r, 5));
  assert.equal((await ask(s.port, `/anaf/vissza?code=${CODE}`, { cookie: s.cookie })).status, 409);
  go(); assert.equal((await one).status, 200); assert.equal(n, 1); s.close();
});

test("by hand: the address bar is copied into the page", async () => {
  const s = await open({ byHand: true }), form = v => ({ method: "POST", cookie: s.cookie, body: new URLSearchParams({ cim: v }).toString() });
  assert.match(s.first.text, /<form method="post" action="\/anaf\/cim">/);
  assert.equal((await ask(s.port, `/anaf/vissza?code=${CODE}`, { cookie: s.cookie })).status, 404);
  assert.equal((await ask(s.port, "/anaf/cim", { ...form(BY_HAND + "?code=" + CODE), cookie: undefined })).status, 403);
  assert.equal((await ask(s.port, "/anaf/cim", form("not an address"))).status, 400);
  assert.equal((await ask(s.port, "/anaf/cim", form("x".repeat(20_000)))).status, 413);
  assert.equal((await ask(s.port, "/anaf/cim", form(`  ${BY_HAND}?code=${CODE}\n`))).status, 200);
  assert.deepEqual(s.saved, [{ got: CODE }]); s.close();
});

test("the code in an address", () => {
  for (const t of [`https://localhost:8444/anaf/vissza?code=${CODE}`, `localhost:8444/anaf/vissza?x=1&code=${CODE}`, `/anaf/vissza?code=${CODE}`]) assert.equal(codeFrom(t), CODE);
  for (const t of ["", null, "https://localhost/?code=", "https://localhost/?code=short", "https://localhost/?code=with%20space%20in%20it", "https://localhost/?error=x"]) assert.equal(codeFrom(t), null);
});

test("Tailscale's settings: whose port it is, and whether it is public", () => {
  assert.deepEqual(portState(PUBLIC443), { served: false, open: false });
  assert.deepEqual(portState(PUBLIC443, 443), { served: true, open: true });
  assert.deepEqual(portState({}), { served: false, open: false });
  assert.deepEqual(portState({ Foreground: { a: { Web: { "m:8444": {} } } } }), { served: true, open: false });
  assert.deepEqual(portState({ Web: { "m:8444": {} }, AllowFunnel: { "m:8444": true } }), { served: true, open: true });
  assert.ok(![443, 8443, 10000].includes(PORT));
});

const doorPort = () => { const c = JSON.parse(readFileSync(SERVE, "utf8")); return Number(new URL(c.Foreground.s1.Web["mac.example.ts.net:8444"].Handlers["/"].Proxy).port); };
test("the whole login: the door opens, the token is saved, the door closes", async () => {
  tailscale(); calls.length = 0;
  assert.deepEqual(callbacks(), ["https://mac.example.ts.net:8444/anaf/vissza", "https://localhost:8444/anaf/vissza"]);
  const said = [], saved = []; let link; const shown = new Promise(r => { link = r; });
  const run = login(APP, t => { saved.push(t); }, { say: t => { said.push(t); link(/https:\S+$/.exec(t)[0]); } });
  const u = new URL(await shown), port = doorPort();
  assert.equal(u.origin, "https://mac.example.ts.net:8444");
  const first = await ask(port, u.pathname + u.search), cookie = first.headers["set-cookie"][0].split(";")[0];
  assert.equal((await ask(port, `/anaf/vissza?code=${CODE}`, { cookie })).status, 200);
  await run;
  assert.deepEqual([saved[0].access, saved[0].refresh], ["ACCESS", "REFRESH"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://logincert.anaf.ro/anaf-oauth2/v1/token");
  const form = new URLSearchParams(calls[0].init.body);
  assert.deepEqual([form.get("code"), form.get("redirect_uri")], [CODE, "https://mac.example.ts.net:8444/anaf/vissza"]); // the same address as at the start
  assert.deepEqual(JSON.parse(readFileSync(SERVE, "utf8")), PUBLIC443); // the public page on 443 was not touched
  assert.ok(readFileSync(LOG, "utf8").split("\n").filter(Boolean).every(l => ["status --json", "serve status --json"].includes(l) || /^serve --https=8444 http:\/\/127\.0\.0\.1:\d+$/.test(l)));
  await assert.rejects(ask(port, "/anaf"));
  assert.ok(!said.join().includes(CODE) && !said.join().includes("ACCESS") && said.length === 1);
});

test("the login stops by itself, and never works through a public or a taken port", async () => {
  const no = (o, opt = {}) => { tailscale(o); return login(APP, () => assert.fail("saved"), { say() {}, ...opt }); };
  await assert.rejects(no({}, { minutes: 0.02 }), { code: "login_timeout" });
  await assert.rejects(no({ funnel: true }), { code: "port_is_public" });
  await assert.rejects(no({ quits: true }), { code: "tailscale_stopped" });
  tailscale(); writeFileSync(SERVE, JSON.stringify({ Web: { "mac.example.ts.net:8444": {} } }));
  await assert.rejects(login(APP, () => {}, { say() {} }), { code: "port_in_use" });
  assert.ok(!/--https/.test(readFileSync(LOG, "utf8")));
  const said = [];
  tailscale({ stays: true });
  await assert.rejects(login(APP, () => {}, { say: t => said.push(t), minutes: 0.02 }), { code: "login_timeout" });
  assert.match(said.at(-1), /nem záródott be/);
  assert.ok(existsSync(SERVE));
});
