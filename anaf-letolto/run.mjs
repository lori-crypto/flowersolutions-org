// The daily run and the probe (card a9dc716e, plan point 3). Pure flow: ANAF, the Management system, the clock and the
// waiting come from outside, so the tests can play a whole day without a network.
import * as anaf from "./anaf.mjs";

// Tax ids are public. Sources: the webshop's own documents (FS); NEXUS supplier list of FS (Magnolia).
export const COMPANIES = [
  { key: "fs", cif: "35975113", name: "Flower Solutions" },
  { key: "mag", cif: "41571241", name: "Magnolia" },
];
const DAY = 86_400_000;
const TRIES = 3, PAUSE = 60_000, CHUNK = 500, READ_BATCH = 10;
const codeOf = e => (typeof e?.code === "string" && /^[a-z][a-z0-9_]*$/.test(e.code) ? e.code : "unexpected");

/** Is the signature entitled to each company? One list call per company for the last day, nothing is downloaded or kept. */
export async function probe(token, { fetcher = fetch, now = Date.now() } = {}) {
  const out = [];
  for (const c of COMPANIES) {
    try { await anaf.listReceived(token, c.cif, now - DAY, now - 60_000, { fetcher }); out.push({ ...c, right: true }); }
    catch (e) { const code = codeOf(e); out.push({ ...c, right: code === "no_right" ? false : null, code, ...(e?.hint && { hint: e.hint }) }); }
  }
  return out;
}

async function tries(fn, wait) {
  for (let k = 1; ; k++) {
    try { return await fn(); }
    catch (e) { if (e?.final || k >= TRIES) throw e; await wait(PAUSE * k); }
  }
}

/** One company: list, register, download what is still missing, have it read, have it compared. */
async function runCompany(c, token, box, { fetcher, wait, say }) {
  const got = { key: c.key, name: c.name, ok: false, listed: 0, added: 0, stored: 0, failed: 0, unreadable: 0 };
  try {
    await tries(async () => {
      const { run, from, to } = await box.step("start", { company: c.key });
      try {
        const messages = await anaf.listReceived(token, c.cif, from, to, { fetcher });
        got.listed = messages.length; got.added = 0;
        for (let i = 0; i < messages.length; i += CHUNK) got.added += (await box.step("list", { company: c.key, messages: messages.slice(i, i + CHUNK) })).added;
        await box.step("finish", { run, ok: true, listed: got.listed, added: got.added });
      } catch (e) {
        await box.step("finish", { run, ok: false, error: codeOf(e) }).catch(() => {}); // the first error is the one to report
        throw e;
      }
    }, wait);

    // what an earlier day could not get is on this list too, so nothing depends on the window alone
    const need = await box.step("need", { company: c.key }), ready = need.read; // stored on an earlier day, but the reading broke off
    let open = need.download;
    for (let k = 1; open.length && k <= TRIES; k++) {
      if (k > 1) await wait(PAUSE * (k - 1));
      const again = [];
      for (const id of open) {
        try {
          const zip = await anaf.download(token, id, { fetcher });
          await box.put((await box.step("slot", { company: c.key, id })).url, zip);
          got.stored++;
          ready.push(id);
        } catch (e) {
          if (codeOf(e) === "refused") throw e; // the token itself, not this one message
          if (!e?.final && k < TRIES) { again.push(id); continue; }
          got.failed++;
          await box.step("missed", { company: c.key, id, error: codeOf(e) });
        }
      }
      open = again;
    }
    for (let i = 0; i < ready.length; i += READ_BATCH) got.unreadable += (await box.step("read", { company: c.key, ids: ready.slice(i, i + READ_BATCH) })).unreadable;
    got.ok = true;
  } catch (e) { got.error = codeOf(e); }
  say(`${c.key}: ${got.ok ? "ok" : "HIBA " + got.error}, listán ${got.listed}, új ${got.added}, letöltve ${got.stored}, nem jött le ${got.failed}, nem olvasható ${got.unreadable}`);

  // even without a new download: something may have been entered in NEXUS since yesterday
  try {
    got.compared = (await tries(() => box.step("compare", { company: c.key }), wait)).counts;
    say(`${c.key}: összevetés ${JSON.stringify(got.compared)}`);
  } catch (e) { got.compareError = codeOf(e); say(`${c.key}: az összevetés nem sikerült: ${got.compareError}`); }
  return got;
}

export async function daily({ app, token, saveToken, box, fetcher = fetch, now = Date.now(), wait = ms => new Promise(r => setTimeout(r, ms)), say = console.log }) {
  let fresh;
  try { fresh = await tries(() => anaf.freshToken(app, token, saveToken, { fetcher, now }), wait); }
  catch (e) {
    const error = codeOf(e);
    say(`belépés: HIBA ${error}`);
    return { refreshUntil: token?.refreshUntil ?? null, companies: COMPANIES.map(c => ({ key: c.key, name: c.name, ok: false, error })) };
  }
  const companies = [];
  for (const c of COMPANIES) companies.push(await runCompany(c, fresh, box, { fetcher, wait, say }));
  const orphans = await box.step("orphans").then(r => r.count, () => null);
  return { refreshUntil: fresh.refreshUntil, companies, orphans };
}

// ── What to tell, and when ───────────────────────────────────

const WHY = {
  no_app: "nincs beállítva az ANAF-nál bejelentett alkalmazás kulcsa",
  no_login: "még nem volt belépés az ANAF-nál", login_expired: "lejárt az ANAF-belépés, újra be kell lépni a digitális aláírással",
  token_refused: "az ANAF nem fogadta el a belépés megújítását, újra be kell lépni a digitális aláírással",
  refused: "az ANAF elutasította a belépést", no_right: "a digitális aláírásnak erre a cégre nincs joga az SPV-ben",
  unreachable: "az ANAF nem érhető el", token_unavailable: "az ANAF belépő oldala nem érhető el", management_unreachable: "a Management rendszer nem érhető el",
  management_key: "a Management rendszer nem fogadta el a letöltő kulcsát", nexus: "a NEXUS nem érhető el, ma nem volt összevetés",
};
const why = code => WHY[code] ?? `hibakód: ${code}`;
const day = ms => new Date(ms).toLocaleDateString("sv-SE", { timeZone: "Europe/Bucharest" });

/** One outage is told three times at most: at once, after 2 days and after 30. ANAF keeps an invoice for 60. */
export function alerts(state, result, now = Date.now()) {
  const next = { outage: { ...state?.outage }, login: state?.login ?? null, orphans: state?.orphans ?? 0 }, texts = [];
  const watch = (key, name, ok, code) => {
    const o = next.outage[key];
    if (ok) {
      if (o) { texts.push(`e-Factura, ${name}: újra rendben, a kimaradt napokat pótolta.`); delete next.outage[key]; }
      return;
    }
    const since = o?.since ?? now, days = Math.floor((now - since) / DAY), stage = days >= 30 ? 3 : days >= 2 ? 2 : 1;
    if (stage > (o?.stage ?? 0)) texts.push(`e-Factura, ${name}: ${stage === 1 ? "ma nem sikerült" : `${days} napja nem sikerül`}, ${why(code)}.${stage === 3 ? " Az ANAF 60 nap után már nem adja oda a számlákat." : ""}`);
    next.outage[key] = { since, stage: Math.max(stage, o?.stage ?? 0) };
  };
  for (const c of result.companies) {
    watch(c.key, `${c.name} letöltés`, c.ok, c.error);
    if (c.compared || c.compareError) watch(c.key + "_nexus", `${c.name} összevetés`, !c.compareError, c.compareError);
  }
  if (result.refreshUntil) {
    const left = Math.floor((result.refreshUntil - now) / DAY), stage = left <= 7 ? 2 : left <= 30 ? 1 : 0, key = day(result.refreshUntil);
    const told = next.login?.until === key ? next.login.stage : 0;
    if (stage > told && left >= 0) texts.push(`e-Factura: az ANAF-belépés ${key} napján lejár (${left} nap). Addig egyszer újra be kell lépni a digitális aláírással.`);
    next.login = { until: key, stage: Math.max(stage, told) };
  }
  // the weekly check of the plan: every message on ANAF's list has a fate
  if (typeof result.orphans === "number") {
    if (result.orphans > next.orphans) texts.push(`e-Factura: ${result.orphans} számla 2 napnál régebben áll az ANAF listáján, de nem került be a Management rendszerbe.`);
    next.orphans = result.orphans;
  }
  return { state: next, texts };
}
