// The only file that talks to ANAF (card a9dc716e). Reading only: two GET calls on the API, and the token endpoint.
// There is no upload, no message sending and no general "call this address" here; readonly.test.mjs keeps it that way.
// The shape of ANAF's answers lives in readList() and readZip(), nowhere else. Sources: the OAuth guide (official, read);
// the e-Factura description could not be opened from this machine, so what is marked TO CONFIRM comes from second hand.

const API = "https://api.anaf.ro/prod/FCTEL/rest/";
const AUTHORIZE = "https://logincert.anaf.ro/anaf-oauth2/v1/authorize";
const TOKEN = "https://logincert.anaf.ro/anaf-oauth2/v1/token";
const DAY = 86_400_000;
export const REFRESH_DAYS = 365;       // official: 525600 minutes
export const ACCESS_DAYS = 90;         // official: 129600 minutes
export const LIST_DAYS = 60;           // how far back the list goes
const RENEW_BEFORE = 10 * DAY;
const TIMEOUT = 60_000;
const MAX_ZIP = 30 * 1024 * 1024;
const MAX_PAGES = 200;

/** `code` is all that may be logged or stored: ANAF's own text can hold tax ids. `final`: trying again is no use.
 *  `hint`: how an answer looked that was not understood, without its values; only the probe shows it. */
export class AnafError extends Error {
  constructor(code, { final = false, hint = null } = {}) { super(code); this.name = "AnafError"; this.code = code; this.final = final; this.hint = hint; }
}

async function send(fetcher, url, init) {
  try { return await fetcher(url, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT) }); }
  catch { throw new AnafError("unreachable"); } // the cause may repeat the address, so it is not passed on
}

// ── Token ────────────────────────────────────────────────────

/** Where the browser goes for the login with the digital signature. `state` stays out: the official guide says so. */
export function authorizeUrl(app) {
  return `${AUTHORIZE}?${new URLSearchParams({ response_type: "code", client_id: app.clientId, redirect_uri: app.redirectUri, token_content_type: "jwt" })}`;
}

/** The end of a JWT's life in ms, or null. Only its date is read. */
function expiry(jwt) {
  try {
    const { exp } = JSON.parse(Buffer.from(String(jwt).split(".")[1], "base64url").toString("utf8"));
    return Number.isFinite(exp) ? exp * 1000 : null;
  } catch { return null; }
}

async function askToken(fetcher, app, form) {
  const res = await send(fetcher, TOKEN, {
    method: "POST",
    headers: {
      Authorization: "Basic " + Buffer.from(`${app.clientId}:${app.clientSecret}`).toString("base64"),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ ...form, token_content_type: "jwt" }).toString(),
  });
  const got = await res.json().catch(() => null);
  if (!res.ok || !got?.access_token) throw new AnafError(res.status >= 500 || res.status === 429 ? "token_unavailable" : "token_refused", { final: res.status >= 400 && res.status < 500 && res.status !== 429 });
  return got;
}

/** The one-time code of the login for the first pair of tokens. ANAF lets it live for 60 seconds. */
export async function exchangeCode(app, code, { fetcher = fetch, now = Date.now() } = {}) {
  const got = await askToken(fetcher, app, { grant_type: "authorization_code", code, redirect_uri: app.redirectUri });
  if (!got.refresh_token) throw new AnafError("no_refresh_token", { final: true });
  return {
    access: got.access_token, refresh: got.refresh_token,
    accessUntil: expiry(got.access_token) ?? now + (Number(got.expires_in) * 1000 || ACCESS_DAYS * DAY),
    refreshUntil: expiry(got.refresh_token) ?? now + REFRESH_DAYS * DAY,
  };
}

/** A usable access token. A renewed pair is saved before anything uses it: the old refresh token may be dead by then. */
export async function freshToken(app, token, save, { fetcher = fetch, now = Date.now() } = {}) {
  if (!app) throw new AnafError("no_app", { final: true });
  if (!token?.refresh) throw new AnafError("no_login", { final: true });
  if (token.accessUntil - now > RENEW_BEFORE) return token;
  if (token.refreshUntil <= now) throw new AnafError("login_expired", { final: true });
  let got;
  try { got = await askToken(fetcher, app, { grant_type: "refresh_token", refresh_token: token.refresh }); }
  catch (e) { if (token.accessUntil > now + DAY) return token; throw e; }
  const next = {
    access: got.access_token, refresh: got.refresh_token || token.refresh,
    accessUntil: expiry(got.access_token) ?? now + (Number(got.expires_in) * 1000 || ACCESS_DAYS * DAY),
    // whether a renewal starts a new year is not written anywhere: without a date in the token the old end stays
    refreshUntil: (got.refresh_token && expiry(got.refresh_token)) || token.refreshUntil,
  };
  await save(next);
  return next;
}

// ── The two calls ────────────────────────────────────────────

async function get(fetcher, token, call, params) {
  if (call !== "listaMesajePaginatieFactura" && call !== "descarcare") throw new AnafError("not_allowed", { final: true });
  const res = await send(fetcher, `${API}${call}?${new URLSearchParams(params)}`, { method: "GET", headers: { Authorization: `Bearer ${token.access}` } });
  if (res.status === 401 || res.status === 403) throw new AnafError("refused", { final: true });
  if (res.status === 429) throw new AnafError("too_many_calls");
  if (!res.ok) throw new AnafError(`http_${res.status}`);
  return res;
}

/** ANAF answers 200 with an "eroare" text for everything: no messages, no right, bad parameters. TO CONFIRM: the wordings. */
function errorOf(text) {
  const t = String(text).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (/nu exista mesaje/.test(t)) return null;
  if (/drept/.test(t)) return new AnafError("no_right", { final: true });
  if (/(limita|maxim|deja).*(descarcari|apeluri|interogari)|(descarcari|apeluri|interogari).*(limita|maxim|depasi)/.test(t)) return new AnafError("daily_limit", { final: true });
  // its own words, to learn them from the first real answer; a number may be a tax id, and a name stands in capitals
  return new AnafError("anaf_error", { hint: t.length > 300 ? "hosszú szöveg" : String(text).replace(/\d/g, "9").replace(/\b\p{Lu}[\p{Lu}.&-]+\b/gu, "X") });
}

/** "202612010830" in Romanian local time -> ISO in UTC. TO CONFIRM: the format and the zone. */
export function anafTime(v) {
  const m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)$/.exec(String(v ?? ""));
  if (!m) return null;
  const wall = Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5]);
  if (new Date(wall).toISOString().slice(0, 16).replace(/\D/g, "") !== m[0]) return null;
  const local = ms => Date.parse(new Date(ms).toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).replace(" ", "T") + "Z");
  const guess = wall - (local(wall) - wall);
  return new Date(wall - (local(guess) - guess)).toISOString();
}

/** The field names and the shape of the values: enough to correct this file, and no data in it. */
function shape(v, deep = 0) {
  if (v === null || typeof v !== "object") return typeof v === "string" ? `"${v.slice(0, 20).replace(/\d/g, "9").replace(/\p{L}/gu, "a")}"` : typeof v;
  if (deep > 2) return "...";
  if (Array.isArray(v)) return v.length ? `[${v.length} x ${shape(v[0], deep + 1)}]` : "[]";
  return `{${Object.entries(v).slice(0, 20).map(([k, x]) => `${/^[A-Za-z_]{1,40}$/.test(k) ? k : "?"}: ${shape(x, deep + 1)}`).join(", ")}}`;
}

function readList(got) {
  const odd = part => new AnafError("bad_answer", { hint: shape(part) });
  if (got && typeof got === "object" && got.eroare !== undefined) {
    const e = errorOf(got.eroare);
    if (e) throw e;
    return { messages: [], pages: 0 };
  }
  // an answer that is not understood is an error, never an empty day
  if (!Array.isArray(got?.mesaje)) throw odd(got);
  const pages = Number(got.numar_total_pagini);
  if (!Number.isInteger(pages) || pages < 0 || pages > MAX_PAGES) throw odd(got);
  return {
    pages,
    messages: got.mesaje.map(m => {
      const out = { id: String(m?.id ?? ""), requestId: String(m?.id_solicitare ?? ""), at: anafTime(m?.data_creare), kind: String(m?.tip ?? "").trim().slice(0, 60) };
      if (!/^\d{1,20}$/.test(out.id) || !/^\d{0,18}$/.test(out.requestId) || !out.at || !out.kind) throw odd(m);
      return out; // "detalii" holds tax ids, so it stays here
    }),
  };
}

/** The invoices one company received between two moments (ms). */
export async function listReceived(token, cif, from, to, { fetcher = fetch } = {}) {
  const seen = new Map();
  for (let page = 1, pages = 1; page <= pages; page++) {
    const res = await get(fetcher, token, "listaMesajePaginatieFactura", { startTime: String(from), endTime: String(to), cif, pagina: String(page), filtru: "P" });
    const got = readList(await res.json().catch(() => null));
    pages = got.pages;
    for (const m of got.messages) seen.set(m.id, m);
  }
  return [...seen.values()];
}

/** The ZIP of one message: the invoice and the ministry's signature. */
export async function download(token, id, { fetcher = fetch } = {}) {
  if (!/^\d{1,20}$/.test(id)) throw new AnafError("bad_id", { final: true });
  return readZip(await get(fetcher, token, "descarcare", { id }));
}
async function readZip(res) {
  const bytes = Buffer.from(await res.arrayBuffer().catch(() => { throw new AnafError("unreachable"); }));
  if (bytes.length > MAX_ZIP) throw new AnafError("too_big", { final: true });
  if (bytes.length > 22 && bytes.readUInt32LE(0) === 0x04034b50) return bytes;
  let said = null;
  try { said = JSON.parse(bytes.toString("utf8")); } catch { /* not JSON either */ }
  throw (said?.eroare !== undefined && errorOf(said.eroare)) || new AnafError("not_a_zip");
}
