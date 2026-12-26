// The downloader without a network: ANAF and the Management system are played, every value is invented (card a9dc716e).
// Run: node --test anaf-letolto/anaf-letolto.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { spawnSync } from "node:child_process";
import * as anaf from "./anaf.mjs";
import { inbox } from "./inbox.mjs";
import { alerts, daily, probe, COMPANIES } from "./run.mjs";
import { askHidden, lock, readSecret, writeSecret } from "./secrets.mjs";

globalThis.fetch = async u => { throw new Error("real network call: " + u); };

const NOW = Date.parse("2026-12-20T03:30:00Z"), DAY = 86_400_000;
const jwt = (until, tag = "") => ["h", Buffer.from(JSON.stringify({ exp: until / 1000, tag })).toString("base64url"), "s"].join(".");
const APP = { clientId: "client-id-0000001", clientSecret: "client-secret-SECRET", redirectUri: "https://localhost:8443/vissza" };
const TOKEN = { access: jwt(NOW + 80 * DAY, "ACCESS"), refresh: jwt(NOW + 300 * DAY, "REFRESH"), accessUntil: NOW + 80 * DAY, refreshUntil: NOW + 300 * DAY };
const KEY = "k".repeat(40), PERSON = "1990101123456"; // invented
const ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.alloc(40, 7)]);
const json = (o, status = 200) => new Response(JSON.stringify(o), { status });
const msg = (id, o = {}) => ({ id: String(id), id_solicitare: "9" + id, data_creare: "202612181015", tip: "FACTURA PRIMITA", detalii: "emisa de cif_emitent=" + PERSON, cif: "x", ...o });
const page = (messages, pages = 1) => json({ mesaje: messages, numar_total_pagini: pages });
const code = c => e => e.code === c;
const isList = c => c.path.endsWith("/listaMesajePaginatieFactura"), isDownload = c => c.path.endsWith("/descarcare");

// ANAF and the Management system together; `on` may override an answer. Records every call.
function world({ on, lists = { 35975113: [msg(1), msg(2)], 41571241: [msg(3)] } } = {}) {
  const calls = [], state = { stored: new Set(), read: new Set(), known: new Set(), missed: [], runs: [] };
  const fetcher = async (url, init) => {
    const u = new URL(url), call = { host: u.hostname, path: u.pathname, method: init.method ?? "GET", q: Object.fromEntries(u.searchParams), body: init.body, headers: init.headers };
    calls.push(call);
    const special = await on?.(call);
    if (special) return special;
    if (u.hostname === "logincert.anaf.ro") return json({ access_token: jwt(NOW + 90 * DAY, "NEW"), refresh_token: jwt(NOW + 365 * DAY, "NEWR") });
    if (u.hostname === "api.anaf.ro") return isDownload(call) ? new Response(ZIP) : page(lists[u.searchParams.get("cif")]);
    if (u.hostname === "storage.example") { state.stored.add(u.pathname.slice(1)); return new Response("{}"); }
    assert.equal(u.hostname, "management.example");
    const b = JSON.parse(init.body);
    const ids = f => [...state.known].filter(k => k.startsWith(b.company + "/") && f(k)).map(k => k.split("/")[1]);
    return json({ ok: true, ...{
      start: () => ({ run: 1, from: NOW - 3 * DAY, to: NOW - 60_000 }),
      list: () => { const before = state.known.size; for (const m of b.messages) state.known.add(`${b.company}/${m.id}`); return { added: state.known.size - before }; },
      finish: () => { state.runs.push(b); },
      need: () => ({ download: ids(k => !state.stored.has(k)), read: ids(k => state.stored.has(k) && !state.read.has(k)) }),
      slot: () => ({ url: `https://storage.example/${b.company}/${b.id}?token=t` }),
      read: () => { for (const id of b.ids) state.read.add(`${b.company}/${id}`); return { read: b.ids.length, unreadable: 0 }; },
      missed: () => { state.missed.push([b.id, b.error]); },
      compare: () => ({ counts: { invoices: 2 } }), orphans: () => ({ count: 0 }),
    }[b.step]() });
  };
  const said = [], waits = [];
  const run = (extra = {}) => daily({
    app: APP, token: TOKEN, saveToken: () => {}, box: inbox({ url: "https://management.example", key: KEY }, { fetcher }),
    fetcher, now: NOW, wait: async ms => { waits.push(ms); }, say: t => said.push(t), ...extra,
  });
  return { calls, state, fetcher, run, said, waits };
}

test("a whole day: both companies listed, downloaded, stored, read and compared", async () => {
  const w = world(), r = await w.run();
  assert.deepEqual(r.companies.map(c => [c.key, c.ok, c.listed, c.added, c.stored, c.failed]), [["fs", true, 2, 2, 2, 0], ["mag", true, 1, 1, 1, 0]]);
  assert.deepEqual([...w.state.read].sort(), ["fs/1", "fs/2", "mag/3"]);
  assert.deepEqual(w.state.runs.map(x => [x.ok, x.listed]), [[true, 2], [true, 1]]);
  assert.deepEqual(w.calls.filter(isList).map(c => c.q), COMPANIES.map(c => ({ startTime: String(NOW - 3 * DAY), endTime: String(NOW - 60_000), cif: c.cif, pagina: "1", filtru: "P" })));
  // the next day the same list comes again: nothing is downloaded twice
  const before = w.calls.length, again = await w.run();
  assert.deepEqual(again.companies.map(c => [c.added, c.stored]), [[0, 0], [0, 0]]);
  assert.equal(w.calls.slice(before).some(isDownload), false);
});

test("the only calls that leave for ANAF are the list, the download and the token", async () => {
  const w = world(), old = { ...TOKEN, accessUntil: NOW + DAY };
  await w.run({ token: old });
  await probe(TOKEN, { fetcher: w.fetcher, now: NOW });
  const out = new Set(w.calls.filter(c => /(^|\.)anaf\.ro$/.test(c.host)).map(c => `${c.method} ${c.host}${c.path}`));
  assert.deepEqual([...out].sort(), [
    "GET api.anaf.ro/prod/FCTEL/rest/descarcare", "GET api.anaf.ro/prod/FCTEL/rest/listaMesajePaginatieFactura",
    "POST logincert.anaf.ro/anaf-oauth2/v1/token"]);
  // every key goes to its own place only
  const basic = Buffer.from(`${APP.clientId}:${APP.clientSecret}`).toString("base64");
  for (const c of w.calls) {
    const all = JSON.stringify(c);
    if (c.host !== "api.anaf.ro") assert.ok(!/Bearer h\./.test(all), c.host);
    if (c.host !== "management.example") assert.ok(!all.includes(KEY), c.host);
    if (c.host !== "logincert.anaf.ro") assert.ok(!all.includes(TOKEN.refresh) && !all.includes(basic), c.host);
  }
});

test("no line of what the run says holds a token, a secret, a tax id or ANAF's own text", async () => {
  const w = world({ on: c => (isDownload(c) && c.q.id === "1" ? json({ eroare: `Eroare pentru ${PERSON} ${TOKEN.access}` }) : null) });
  const r = await w.run(), text = w.said.join("\n") + JSON.stringify(r) + alerts(null, r, NOW).texts.join("\n");
  assert.ok(text.length > 100);
  for (const x of [TOKEN.access, TOKEN.refresh, APP.clientSecret, APP.clientId, PERSON, KEY]) assert.ok(!text.includes(x));
  assert.ok(!w.calls.some(c => c.host === "management.example" && c.body.includes(PERSON))); // "detalii" is not sent on
});

test("one bad download is tried three times, reported, and does not stop the rest", async () => {
  const bad = answer => world({ on: c => (isDownload(c) && c.q.id === "1" ? answer() : null) }), times = w => w.calls.filter(c => isDownload(c) && c.q.id === "1").length;
  const w = bad(() => new Response("", { status: 500 })), r = await w.run();
  assert.deepEqual([r.companies[0].ok, r.companies[0].stored, r.companies[0].failed], [true, 1, 1]);
  assert.equal(times(w), 3);
  assert.deepEqual(w.state.missed, [["1", "http_500"]]);
  const limit = bad(() => json({ eroare: "S-au facut deja 10 descarcari de mesaj in cursul zilei" }));
  await limit.run();
  assert.deepEqual(limit.state.missed, [["1", "daily_limit"]]);
  assert.equal(times(limit), 1); // no use to insist
});

test("the list fails: three tries, the day is not closed as good, the other company still runs", async () => {
  const w = world({ on: c => (isList(c) && c.q.cif === "35975113" ? new Response("", { status: 503 }) : null) }), r = await w.run();
  assert.deepEqual(r.companies.map(c => [c.ok, c.error]), [[false, "http_503"], [true, undefined]]);
  assert.deepEqual(w.waits, [60_000, 120_000]);
  assert.deepEqual(w.state.runs.map(x => [x.ok, x.error]), [[false, "http_503"], [false, "http_503"], [false, "http_503"], [true, undefined]]);
  const refused = world({ on: c => (c.host === "api.anaf.ro" ? new Response("", { status: 403 }) : null) });
  assert.equal((await refused.run()).companies[0].error, "refused");
  assert.equal(refused.calls.filter(c => c.host === "api.anaf.ro").length, 2); // once per company, no insisting
});

test("NEXUS is down: the download stands, the comparison is an error of its own", async () => {
  const w = world({ on: c => (c.host === "management.example" && JSON.parse(c.body).step === "compare" ? json({ error: "nexus" }, 502) : null) });
  const r = await w.run();
  assert.deepEqual(r.companies.map(c => [c.ok, c.compareError]), [[true, "nexus"], [true, "nexus"]]);
  assert.match(alerts(null, r, NOW).texts[0], /összevetés: ma nem sikerült, a NEXUS nem érhető el/);
});

test("the list: pages, an empty window, no right, and answers that are not understood", async () => {
  const list = async (...answers) => {
    const q = [], r = await anaf.listReceived(TOKEN, "35975113", 1, 2, { fetcher: async u => { q.push(new URL(u).searchParams.get("pagina")); return answers[q.length - 1]; } });
    return { ids: r.map(m => m.id), q };
  };
  assert.deepEqual(await list(page([msg(1), msg(2)], 2), page([msg(2), msg(3)], 2)), { ids: ["1", "2", "3"], q: ["1", "2"] });
  assert.deepEqual((await list(json({ eroare: "Nu exista mesaje in intervalul selectat", titlu: "Lista Mesaje" }))).ids, []);
  await assert.rejects(list(json({ eroare: "Nu aveti drept in SPV pentru CIF=1", titlu: "Lista Mesaje" })), code("no_right"));
  await assert.rejects(list(json({ eroare: "altceva" })), code("anaf_error"));
  for (const odd of [json({}), json([]), json({ mesaje: [msg(1)] }), json({ mesaje: null, numar_total_pagini: 1 }), new Response("<html>"), page([msg("1/../upload")]),
    page([msg(1, { data_creare: "tegnap" })]), page([msg(1, { tip: "" })]), page([msg(1)], 5000)]) await assert.rejects(list(odd), code("bad_answer"));
  const broken = anaf.listReceived(TOKEN, "1", 1, 2, { fetcher: async () => { throw new Error(TOKEN.access); } });
  await assert.rejects(broken, e => e.code === "unreachable" && !String(e.stack).includes(TOKEN.access) && !e.cause);
});

test("ANAF's time is Romanian local time, summer and winter", () => {
  assert.equal(anaf.anafTime("202612181015"), "2026-12-18T08:15:00.000Z");
  assert.equal(anaf.anafTime("202607010030"), "2026-06-30T21:30:00.000Z");
  assert.equal(anaf.anafTime("202603290430"), "2026-03-29T01:30:00.000Z"); // half an hour after the change to summer time
  for (const v of ["202613010000", "202602300000", "20261218", "", null]) assert.equal(anaf.anafTime(v), null);
});

test("a download is a ZIP or an error, whatever the status says", async () => {
  const get = body => anaf.download(TOKEN, "5", { fetcher: async () => new Response(body) });
  assert.deepEqual(await get(ZIP), ZIP);
  await assert.rejects(get("<html>"), code("not_a_zip"));
  await assert.rejects(get(JSON.stringify({ eroare: "Nu aveti dreptul sa descarcati aceasta factura" })), code("no_right"));
  await assert.rejects(get(JSON.stringify({ eroare: "Nu exista mesaje" })), code("not_a_zip"));
  for (const id of ["", "5&x=1", "../upload", "5 "]) await assert.rejects(anaf.download(TOKEN, id, { fetcher: () => assert.fail("called") }), code("bad_id"));
});

test("the probe: yes, no, or not known", async () => {
  const w = world({ on: c => (c.q.cif === "41571241" ? json({ eroare: "Nu aveti drept in SPV pentru CIF=41571241" }) : null) });
  assert.deepEqual((await probe(TOKEN, { fetcher: w.fetcher, now: NOW })).map(c => c.right), [true, false]);
  assert.equal(w.calls.length, 2);
  assert.ok(w.calls.every(isList)); // nothing downloaded, nothing sent on
  assert.deepEqual((await probe(TOKEN, { fetcher: async () => new Response("", { status: 500 }), now: NOW })).map(c => [c.right, c.code]), [[null, "http_500"], [null, "http_500"]]);
});

test("the probe shows how an unknown answer looks, without its data", async () => {
  const seen = async body => (await probe(TOKEN, { now: NOW, fetcher: async () => json(body) }))[0];
  const odd = await seen({ mesaje: [msg(1, { data_creare: "2026-12-18 10:15" })], numar_total_pagini: 1 });
  assert.deepEqual([odd.right, odd.code], [null, "bad_answer"]);
  assert.match(odd.hint, /^\{id: "9", id_solicitare: "99", data_creare: "9999-99-99 99:99", tip: "aaaaaaa aaaaaaa", detalii: /);
  assert.equal((await seen({ lista: [{ cui: 5 }], [PERSON]: 1 })).hint, "{lista: [1 x {cui: number}], ?: number}");
  assert.equal((await seen([])).code, "bad_answer"); // never an empty day
  const said = await seen({ eroare: `Parametru gresit pentru ${PERSON}, POPESCU ION`, titlu: "x" });
  assert.deepEqual([said.code, said.hint], ["anaf_error", "Parametru gresit pentru 9999999999999, X X"]);
  assert.ok(![odd.hint, said.hint].join().match(/POPESCU|1990|2026/));
});

test("the token: renewed in time, saved before use, the old one kept while it is good", async () => {
  const renewed = { access_token: jwt(NOW + 90 * DAY, "NEW"), refresh_token: jwt(NOW + 365 * DAY, "NEWR"), expires_in: 7776000 };
  const never = async () => assert.fail("called");
  assert.equal(await anaf.freshToken(APP, TOKEN, never, { fetcher: never, now: NOW }), TOKEN);
  const old = { ...TOKEN, accessUntil: NOW + 5 * DAY }, saved = [], sent = [];
  const got = await anaf.freshToken(APP, old, async t => { saved.push(t); }, { now: NOW, fetcher: async (u, i) => { sent.push([u, i]); return json(renewed); } });
  assert.deepEqual(saved, [got]);
  assert.deepEqual([got.access, got.accessUntil, got.refreshUntil], [renewed.access_token, NOW + 90 * DAY, NOW + 365 * DAY]);
  assert.equal(sent[0][0], "https://logincert.anaf.ro/anaf-oauth2/v1/token");
  assert.deepEqual(Object.fromEntries(new URLSearchParams(sent[0][1].body)), { grant_type: "refresh_token", refresh_token: TOKEN.refresh, token_content_type: "jwt" });
  await assert.rejects(anaf.freshToken(APP, old, async () => { throw new Error("disk full"); }, { now: NOW, fetcher: async () => json(renewed) }), /disk full/);
  // ANAF's login page is down: five good days are left, half a day is not enough
  const down = { now: NOW, fetcher: async () => new Response("", { status: 503 }) };
  assert.equal(await anaf.freshToken(APP, old, never, down), old);
  await assert.rejects(anaf.freshToken(APP, { ...TOKEN, accessUntil: NOW + DAY / 2 }, never, down), code("token_unavailable"));
  await assert.rejects(anaf.freshToken(APP, { ...TOKEN, accessUntil: 0 }, never, { now: NOW, fetcher: async () => json({ error: "invalid_grant" }, 400) }), e => e.code === "token_refused" && e.final);
  await assert.rejects(anaf.freshToken(APP, { ...TOKEN, accessUntil: 0, refreshUntil: NOW - 1 }, never, { fetcher: never, now: NOW }), code("login_expired"));
  await assert.rejects(anaf.freshToken(APP, null, never, { fetcher: never }), code("no_login"));
  await assert.rejects(anaf.freshToken(null, TOKEN, never, { fetcher: never }), code("no_app"));
  // no date in the new refresh token: the end of the old one stays, so the warning cannot come late
  const opaque = await anaf.freshToken(APP, old, async () => {}, { now: NOW, fetcher: async () => json({ access_token: "a", refresh_token: "b", expires_in: 100 }) });
  assert.deepEqual([opaque.accessUntil, opaque.refreshUntil], [NOW + 100_000, TOKEN.refreshUntil]);
});

test("the login: the address as the official guide gives it, and the code for a token pair", async () => {
  const u = new URL(anaf.authorizeUrl(APP));
  assert.equal(u.origin + u.pathname, "https://logincert.anaf.ro/anaf-oauth2/v1/authorize");
  assert.deepEqual(Object.fromEntries(u.searchParams), { response_type: "code", client_id: APP.clientId, redirect_uri: APP.redirectUri, token_content_type: "jwt" });
  const got = await anaf.exchangeCode(APP, "one-time", { now: NOW, fetcher: async (_, i) => { assert.equal(new URLSearchParams(i.body).get("code"), "one-time"); return json({ access_token: "a", refresh_token: "r" }); } });
  assert.deepEqual([got.accessUntil, got.refreshUntil], [NOW + 90 * DAY, NOW + 365 * DAY]);
  await assert.rejects(anaf.exchangeCode(APP, "x", { fetcher: async () => json({ access_token: "a" }) }), code("no_refresh_token"));
});

const folder = () => realpathSync(mkdtempSync(join(tmpdir(), "anaf-")));
test("secrets: 600 in a 700 folder, whole files, refused when others could read them", () => {
  const dir = join(folder(), "s"), mode = f => statSync(f).mode & 0o777;
  assert.equal(readSecret("token.json", dir), null);
  writeSecret("token.json", TOKEN, dir);
  assert.deepEqual([mode(dir), mode(join(dir, "token.json"))], [0o700, 0o600]);
  assert.deepEqual(readSecret("token.json", dir), TOKEN);
  writeSecret("token.json", { a: 1 }, dir);
  assert.deepEqual([readSecret("token.json", dir), readdirSync(dir)], [{ a: 1 }, ["token.json"]]);
  chmodSync(join(dir, "token.json"), 0o640);
  assert.throws(() => readSecret("token.json", dir), code("file_open_to_others"));
  writeFileSync(join(dir, "app.json"), "{half", { mode: 0o600 });
  assert.throws(() => readSecret("app.json", dir), e => e.code === "damaged" && !String(e).includes("half"));
  symlinkSync(join(dir, "app.json"), join(dir, "inbox.json"));
  assert.throws(() => readSecret("inbox.json", dir), code("cannot_read"));
  chmodSync(dir, 0o755);
  assert.throws(() => readSecret("app.json", dir), code("folder_open_to_others"));
});

test("secrets never go into a git repository", () => {
  const repo = folder();
  mkdirSync(join(repo, ".git"));
  assert.throws(() => writeSecret("token.json", TOKEN, join(repo, "s")), code("inside_a_repo"));
  assert.equal(existsSync(join(repo, "s", "token.json")), false);
});

test("one run at a time; the lock of a dead run does not hold", () => {
  const dir = join(folder(), "s"), free = lock(dir);
  assert.throws(() => lock(dir), code("already_running"));
  free();
  lock(dir)();
  writeFileSync(join(dir, "lock"), String(spawnSync("true").pid), { mode: 0o600 });
  lock(dir)();
  assert.deepEqual(readdirSync(dir), []);
});

test("a typed key is never shown, and cannot be piped in", async () => {
  const input = Object.assign(new EventEmitter(), { isTTY: true, setRawMode() {}, resume() {}, pause() {} }), shown = [];
  const got = askHidden("Client Secret: ", { input, output: { write: t => shown.push(t) } });
  input.emit("data", Buffer.from("\x1b[200~abX")); input.emit("data", Buffer.from("\x7fc \x1b[201~\r"));
  assert.equal(await got, "abc");
  assert.deepEqual(shown, ["Client Secret: ", "\n"]);
  assert.throws(() => askHidden("x", { input: { isTTY: false } }), code("needs_a_terminal"));
});

test("alerts: an outage is told at once, after 2 and 30 days; the end of the login 30 and 7 days ahead", () => {
  const result = (ok, o = {}) => ({ companies: [{ key: "fs", name: "Flower Solutions", ok, error: ok ? undefined : "unreachable" }], orphans: 0, ...o });
  const told = [], login = [];
  let state = null;
  for (let d = 0; d <= 31; d++) { const a = alerts(state, result(false), NOW + d * DAY); state = JSON.parse(JSON.stringify(a.state)); for (const t of a.texts) told.push([d, t]); }
  assert.deepEqual(told.map(x => x[0]), [0, 2, 30]);
  assert.match(told[2][1], /60 nap/);
  const back = alerts(state, result(true), NOW + 32 * DAY);
  assert.match(back.texts[0], /újra rendben/);
  assert.deepEqual(alerts(back.state, result(true), NOW).texts, []);
  state = null;
  for (let left = 40; left >= 0; left--) { const a = alerts(state, result(true, { refreshUntil: NOW + 40 * DAY }), NOW + (40 - left) * DAY); state = a.state; if (a.texts.length) login.push(left); }
  assert.deepEqual(login, [30, 7]);
  const o = alerts(null, result(true, { orphans: 2 }), NOW);
  assert.match(o.texts[0], /2 számla/);
  assert.deepEqual(alerts(o.state, result(true, { orphans: 2 }), NOW).texts, []);
});

test("the Management link: https only, and only short codes come back out of an error", async () => {
  assert.throws(() => inbox({ url: "http://management.example", key: "k" }), code("not_https"));
  const box = answer => inbox({ url: "https://management.example", key: "k" }, { fetcher: async () => answer });
  await assert.rejects(box(json({ error: "unauthorized" }, 401)).step("need"), code("management_key"));
  await assert.rejects(box(json({ error: "relation x " + PERSON }, 500)).step("need"), code("management_500"));
  await assert.rejects(box(new Response("<html>", { status: 504 })).step("need"), code("management_504"));
});

test("the command line without keys says what is missing and writes nothing", () => {
  const dir = join(folder(), "s"), run = (...a) => spawnSync(process.execPath, [new URL("main.mjs", import.meta.url).pathname, ...a], { env: { ...process.env, ANAF_DIR: dir }, encoding: "utf8" });
  assert.match(run("allapot").stdout, /ANAF-alkalmazás: nincs[^]*Belépés: nincs/);
  const check = run("proba"), load = run("letolt"), login = run("belepes");
  assert.deepEqual([check.status, load.status, login.status, run("upload").status], [1, 1, 1, 1]);
  assert.match(check.stderr, /no_app/);
  assert.match(load.stderr, /kulcsok-management/);
  assert.deepEqual(readdirSync(dir), []);
});
