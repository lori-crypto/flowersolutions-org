// The receiving end of the e-Factura downloader (card a9dc716e): takes the messages the Mac mini found at ANAF, reads
// the stored ZIPs, and compares what is in them with NEXUS. NEXUS is only read. Everything goes to our own inv_ tables.
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { History, normTaxId, normText, propose, type Company, type Rule, type Similar } from "./invoiceEngine.ts";
import { bookedInvoices, productList, type NexusRow } from "./invoiceNexus.ts";
import { BookedIndex, lineFit, sameWording, sentTwice, type LineFit } from "./invoiceCompare.ts";
import { samePlaces, sameProposal, storedLine, type StoredProposal } from "./invoiceTrial.ts";
import { readInvoice, type XmlInvoice } from "./invoiceXml.ts";
import { BadZip, unzip } from "./zip.ts";

export const BUCKET = "szamla-xml";
// Tax ids are public. Sources: the webshop's own documents (FS); NEXUS supplier list of FS (Magnolia).
export const OWN_TAX_ID: Record<Company, string> = { fs: "35975113", mag: "41571241" };
const DAY = 86_400_000;
const MARGIN = 3 * DAY, LIST_DAYS = 60, HISTORY_MONTHS = 24;

/** `code` is all that leaves the server; the message may name a table or a value and goes to the server's log only. */
export class InboxFail extends Error {
  code: string; status: number;
  constructor(code: string, message = code, status = 500) { super(message); this.code = code; this.status = status; }
}
type Db = SupabaseClient;
type Answer = PromiseLike<{ data: unknown; error: { message: string } | null }>;
export type ReadNexus = (view: string, body: Record<string, unknown>) => Promise<NexusRow[]>;

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
async function ask<T>(what: string, q: Answer): Promise<T> {
  const { data, error } = await q;
  if (error) throw new InboxFail("database", `${what}: ${error.message}`);
  return data as T;
}
async function all<T>(what: string, page: (from: number, to: number) => Answer): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const rows = await ask<T[]>(what, page(from, from + 999));
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}
async function byIds<T>(what: string, ids: string[], q: (part: string[], from: number, to: number) => Answer): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 100) out.push(...await all<T>(what, (from, to) => q(ids.slice(i, i + 100), from, to)));
  return out;
}

// ── The download ─────────────────────────────────────────────

/** From the end of the last good run less three days; the first time as far back as ANAF goes. */
export async function startRun(db: Db, company: Company, now = Date.now()) {
  const last = await ask<{ window_to: string }[]>("runs", db.from("inv_anaf_runs").select("window_to").eq("company", company).eq("ok", true).order("window_to", { ascending: false }).limit(1));
  const to = now - 60_000, oldest = now - LIST_DAYS * DAY + 3_600_000; // ANAF refuses a window past its limits
  const from = Math.max(oldest, last.length ? Date.parse(last[0].window_to) - MARGIN : 0);
  const [run] = await ask<{ id: number }[]>("runs", db.from("inv_anaf_runs").insert({ company, window_from: new Date(from).toISOString(), window_to: new Date(to).toISOString() }).select("id"));
  return { run: run.id, from, to };
}
export async function finishRun(db: Db, run: number, ok: boolean, r: { listed?: number; added?: number; error?: string }, now = Date.now()) {
  await ask("runs", db.from("inv_anaf_runs").update({ finished_at: new Date(now).toISOString(), ok, listed: r.listed ?? null, added: r.added ?? null, error: ok ? null : r.error ?? "unexpected" }).eq("id", run));
}

export type Message = { id: string; requestId: string; at: string; kind: string };
export async function listMessages(db: Db, company: Company, messages: Message[]): Promise<{ added: number }> {
  if (!messages.length) return { added: 0 };
  const added = await ask<unknown[]>("messages", db.from("inv_anaf_messages").upsert(
    messages.map(m => ({ company, message_id: m.id, request_id: m.requestId || null, anaf_at: m.at, kind: m.kind })),
    { onConflict: "company,message_id", ignoreDuplicates: true }).select("message_id"));
  return { added: added.length };
}

export async function whatIsMissing(db: Db, company: Company) {
  const rows = await all<{ message_id: string; status: string }>("messages", (a, b) => db.from("inv_anaf_messages").select("message_id, status")
    .eq("company", company).in("status", ["listed", "stored"]).order("message_id").range(a, b));
  const of = (s: string) => rows.filter(r => r.status === s).map(r => r.message_id);
  return { download: of("listed"), read: of("stored") };
}

const pathOf = (company: Company, id: string) => `${company}/${id}.zip`;
async function message(db: Db, company: Company, id: string) {
  const [m] = await ask<{ status: string; request_id: number | string | null; anaf_at: string; attempts: number }[]>("messages",
    db.from("inv_anaf_messages").select("status, request_id, anaf_at, attempts").eq("company", company).eq("message_id", id));
  if (!m) throw new InboxFail("unknown_message", "unknown message", 404);
  return m;
}

/** A one-time address for one ZIP. A file that was read already cannot be replaced. */
export async function uploadSlot(db: Db, company: Company, id: string): Promise<{ url: string }> {
  if ((await message(db, company, id)).status !== "listed") throw new InboxFail("already_stored", "already stored", 409);
  const { data, error } = await db.storage.from(BUCKET).createSignedUploadUrl(pathOf(company, id), { upsert: true });
  if (error) throw new InboxFail("storage", "slot: " + error.message);
  return { url: data.signedUrl };
}

/** ANAF did not give it. After 60 days it never will. */
export async function missed(db: Db, company: Company, id: string, error: string, now = Date.now()) {
  const m = await message(db, company, id);
  if (m.status !== "listed") return;
  await ask("messages", db.from("inv_anaf_messages").update({ attempts: m.attempts + 1, last_error: error, ...(now - Date.parse(m.anaf_at) > LIST_DAYS * DAY && { status: "lost" }) })
    .eq("company", company).eq("message_id", id).eq("status", "listed"));
}

// ── Reading ──────────────────────────────────────────────────

type Opened = { sha256: string | null } & ({ invoice: XmlInvoice } | { code: string });
/** The one invoice of a ZIP; the ministry's signature beside it is no invoice. */
export function openZip(zip: Uint8Array, company: Company): Opened {
  let files;
  try { files = unzip(zip); } catch (e) { if (e instanceof BadZip) return { sha256: null, code: "bad_zip" }; throw e; }
  const read = files.filter(f => /\.xml$/i.test(f.name)).map(f => ({ sha256: createHash("sha256").update(f.data).digest("hex"), got: readInvoice(f.data, company) }));
  const good = read.flatMap(r => (r.got.ok ? [{ sha256: r.sha256, invoice: r.got.invoice }] : []));
  if (good.length === 1) return good[0];
  if (good.length) return { sha256: null, code: "two_invoices" };
  const bad = read.flatMap(r => (!r.got.ok && r.got.code !== "not_invoice" ? [{ sha256: r.sha256, code: r.got.code }] : []));
  return bad[0] ?? { sha256: null, code: "not_invoice" };
}

type StoredInvoice = { id: string; status: string };
async function keepInvoice(db: Db, company: Company, id: string, m: { request_id: number | string | null; anaf_at: string }, o: Opened): Promise<StoredInvoice> {
  const mine = () => ask<StoredInvoice[]>("invoices", db.from("inv_invoices").select("id, status").eq("company", company).eq("source", "anaf").eq("source_ref", id));
  const [old] = await mine(); // a run that broke off here
  if (old) return old;
  const base = {
    company, source: "anaf", source_ref: id, anaf_request_id: m.request_id, xml_path: pathOf(company, id), xml_sha256: o.sha256,
    anaf_date: new Date(m.anaf_at).toLocaleDateString("sv-SE", { timeZone: "Europe/Bucharest" }),
  };
  let row: object = { ...base, status: "unreadable", reasons: ["code" in o ? o.code : ""] };
  if ("invoice" in o) {
    const v = o.invoice, tax_id = normTaxId(v.supplierTaxId);
    await ask("suppliers", db.from("inv_suppliers").upsert([{ company, tax_id, name: v.supplierName }], { onConflict: "company,tax_id", ignoreDuplicates: true }));
    const [supplier] = await ask<{ id: string }[]>("suppliers", db.from("inv_suppliers").select("id").eq("company", company).eq("tax_id", tax_id));
    row = {
      ...base, supplier_id: supplier.id, series: v.series, number: v.number, doc_date: v.date, due_date: v.dueDate, currency: v.currency, storno: v.storno,
      net: r2(v.net), vat: r2(v.vat), gross: r2(v.gross),
      status: normTaxId(v.buyerTaxId) === OWN_TAX_ID[company] ? "new" : "wrong_company",
    };
  }
  const { data, error } = await db.from("inv_invoices").insert(row).select("id, status");
  if (error?.code === "23505") return (await mine())[0]; // two runs at once: the other was faster
  if (error) throw new InboxFail("database", "invoices: " + error.message);
  return (data as StoredInvoice[])[0];
}

export async function readStored(db: Db, company: Company, ids: string[], now = Date.now()): Promise<{ read: number; unreadable: number }> {
  let read = 0, unreadable = 0;
  for (const id of ids) {
    const m = await message(db, company, id);
    if (m.status === "read") continue;
    const { data: file, error } = await db.storage.from(BUCKET).download(pathOf(company, id));
    if (error || !file) throw new InboxFail("storage", "download: " + (error?.message ?? "empty"));
    const here = () => db.from("inv_anaf_messages");
    if (m.status === "listed") await ask("messages", here().update({ status: "stored", zip_path: pathOf(company, id), stored_at: new Date(now).toISOString(), last_error: null }).eq("company", company).eq("message_id", id));
    const o = openZip(new Uint8Array(await file.arrayBuffer()), company);
    const inv = await keepInvoice(db, company, id, m, o);
    if ("invoice" in o) {
      const have = await ask<unknown[]>("lines", db.from("inv_lines").select("id").eq("invoice_id", inv.id).limit(1));
      if (!have.length) await ask("lines", db.from("inv_lines").insert(o.invoice.lines.map((l, k) => ({
        invoice_id: inv.id, line_no: k + 1, text: l.text, text_norm: normText(l.text), quantity: l.quantity ?? null, unit: l.unit ?? null, unit_price: l.unitPrice ?? null,
        net: r2(l.net), vat_rate: l.vatRate, vat_treatment: l.vatTreatment,
      })))); // one statement: all the lines or none
    }
    await ask("messages", here().update({ status: "read", invoice_id: inv.id }).eq("company", company).eq("message_id", id));
    read++;
    if (inv.status === "unreadable") unreadable++;
  }
  return { read, unreadable };
}

// ── Comparing with NEXUS ─────────────────────────────────────

export type Counts = {
  invoices: number;           // read from ANAF, for this company, readable
  inNexus: number; viaWebshop: number;
  missing: { green: number; yellow: number; goods: number };
  maybeIn: number;            // of the yellow ones: something similar is in NEXUS
  otherCurrency: number;      // of the missing ones: not in lei
  wrongCompany: number; unreadable: number;
  lines: Record<LineFit, number>; // of the invoices in NEXUS, how their lines were booked
  linesSame: number; linesSameWording: number; // of the line by line ones
};
type LineRow = { id: string; line_no: number; text: string; net: number; vat_rate: number; vat_treatment: "normal" | "reverse" };
type InvRow = {
  id: string; source_ref: string; status: string; reasons: string[]; nexus_id: string | null; series: string; number: string; doc_date: string; currency: string;
  storno: boolean; net: number; vat: number; gross: number; inv_suppliers: { tax_id: string }; inv_lines: LineRow[];
};

/** Nothing is stored unless NEXUS answered in full: without it "missing" would be a guess. */
export async function compareWithNexus(db: Db, company: Company, nexus: ReadNexus, now = Date.now()): Promise<Counts> {
  const heads: NexusRow[] = [], lines: NexusRow[] = [], today = new Date(now), months: string[] = [];
  for (let k = HISTORY_MONTHS; k >= 0; k--) months.push(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - k, 1)).toISOString().slice(0, 7).replace("-", ""));
  try {
    for (let i = 0; i < months.length; i += 4) {
      const got = await Promise.all(months.slice(i, i + 4).flatMap(anluna => [nexus("facturi_furnizori", { anluna }), nexus("facturi_furnizori_linii", { anluna })]));
      got.forEach((rows, k) => { for (const r of rows) (k % 2 ? lines : heads).push(r); });
    }
  } catch (e) { throw new InboxFail("nexus", (e as Error).message, 502); }
  const booked = bookedInvoices(company, heads, lines);
  if (!booked.length) throw new InboxFail("nexus", "NEXUS gave no invoices", 502); // two empty years are no answer

  const [every, others, ruleRows, closed, told] = await Promise.all([
    all<InvRow>("invoices", (a, b) => db.from("inv_invoices")
      .select("id, source_ref, status, reasons, nexus_id, series, number, doc_date, currency, storno, net, vat, gross, inv_suppliers(tax_id), inv_lines(id, line_no, text, net, vat_rate, vat_treatment)")
      .eq("company", company).eq("source", "anaf").in("status", ["new", "green", "yellow", "already_in", "webshop_goods", "decided", "rejected"])
      .gte("doc_date", `${months[0].slice(0, 4)}-${months[0].slice(4)}-01`).order("id").range(a, b)), // an older one is past what was read from NEXUS
    all<{ status: string }>("invoices", (a, b) => db.from("inv_invoices").select("id, status").eq("company", company).eq("source", "anaf").in("status", ["wrong_company", "unreadable"]).order("id").range(a, b)),
    all<{ id: string; kind: Rule["kind"]; text_norm: string | null; product_id: string | null; account: string | null; vat_treatment: Rule["vatTreatment"] | null; inv_suppliers: { tax_id: string } }>("rules", (a, b) => db.from("inv_rules")
      .select("id, kind, text_norm, product_id, account, vat_treatment, inv_suppliers!inner(tax_id, company)")
      .eq("active", true).eq("trial", false).eq("inv_suppliers.company", company).order("id").range(a, b)),
    all<{ month: string }>("months", (a, b) => db.from("inv_closed_months").select("id, month").eq("company", company).is("reopened_at", null).order("id").range(a, b)),
    all<{ message_id: string; nexus_candidates: string[] }>("messages", (a, b) => db.from("inv_anaf_messages").select("message_id, nexus_candidates").eq("company", company).eq("status", "read").order("message_id").range(a, b)),
  ]);
  const rows = every.filter(r => r.inv_lines.length); // the reading broke off before the lines: it goes on with the next run
  const candidates = new Map(told.map(m => [m.message_id, m.nexus_candidates.join()]));
  const rules = ruleRows.map((r): Rule => ({
    id: r.id, company, supplierTaxId: r.inv_suppliers.tax_id, active: true, kind: r.kind, text: r.text_norm ?? undefined,
    target: r.product_id && r.account ? { productId: r.product_id, account: r.account } : undefined, vatTreatment: r.vat_treatment ?? undefined,
  }));
  await ask("products", db.from("inv_products").upsert(productList(booked).map(p => ({ ...p, company, updated_at: today.toISOString() })), { onConflict: "company,product_id" }));
  const names = new Map(booked.flatMap(b => b.inv.lines).map(l => [l.productId, l.productName ?? ""]));

  const index = new BookedIndex(booked), history = new History();
  for (const b of booked) history.add(b.inv);
  const list = rows.map(row => {
    row.inv_lines.sort((a, b) => a.line_no - b.line_no);
    return { row, inv: {
      company, supplierTaxId: row.inv_suppliers.tax_id, series: row.series, number: row.number, date: row.doc_date.slice(0, 10), storno: row.storno,
      net: Number(row.net), vat: Number(row.vat), gross: Number(row.gross),
      lines: row.inv_lines.map(l => ({ text: l.text, net: Number(l.net), vatRate: Number(l.vat_rate), vatTreatment: l.vat_treatment })),
    } };
  });
  const twice = sentTwice(list.map(x => ({ messageId: x.row.source_ref, inv: x.inv })));

  type Stored = StoredProposal & { id: number; line_id: string; similar_to: Partial<Similar> };
  const lineIds = rows.flatMap(r => r.inv_lines.map(l => l.id)), latest = new Map<string, Stored>();
  for (const p of await byIds<Stored>("proposals", lineIds, (part, a, b) => db.from("inv_proposals")
    .select("id, line_id, green, source, rule_id, product_id, account, reasons, similar_to").in("line_id", part).order("id").range(a, b))) latest.set(p.line_id, p);
  const decided = new Set((await byIds<{ line_id: string }>("decisions", lineIds, (part, a, b) => db.from("inv_decisions").select("id, line_id").in("line_id", part).order("id").range(a, b))).map(d => d.line_id));

  const n: Counts = {
    invoices: rows.length, inNexus: 0, viaWebshop: 0, missing: { green: 0, yellow: 0, goods: 0 }, maybeIn: 0, otherCurrency: 0,
    wrongCompany: others.filter(o => o.status === "wrong_company").length, unreadable: others.filter(o => o.status === "unreadable").length,
    lines: { same: 0, per_rate: 0, regrouped: 0, different: 0 }, linesSame: 0, linesSameWording: 0,
  };
  const hits = new Map(list.flatMap(({ row, inv }) => { const hit = row.currency === "RON" ? index.find(inv) : null; return hit ? [[row.id, hit] as const] : []; }));
  const taken = new Set([...hits.values()].map(h => h.inv.id)); // the booked pair of one e-Factura is not the duplicate of another

  const proposals: object[] = [], changes: { row: InvRow; status: string; reasons: string[]; nexus_id: string | null; candidates: string[] }[] = [];
  for (const { row, inv } of list) {
    const person = row.status === "decided" || row.status === "rejected"; // a person closed it: only the NEXUS id may still come
    const lei = row.currency === "RON", hit = hits.get(row.id);
    if (hit) {
      n.inNexus++;
      if (hit.inv.viaWebshop) n.viaWebshop++;
      const fit = lineFit(inv.lines, hit.inv.lines);
      n.lines[fit]++;
      if (fit === "same") { n.linesSame += inv.lines.length; n.linesSameWording += sameWording(inv.lines, hit.inv.lines); }
      changes.push({ row, status: person ? row.status : "already_in", reasons: person ? row.reasons : [], nexus_id: hit.inv.id, candidates: [] });
      continue;
    }
    const p = propose(inv, { history, rules, taken, closedMonths: closed.map(c => c.month.slice(0, 7)) });
    // domestic invoices stand in NEXUS in lei, so the value of another currency cannot be looked for: it may be in
    if ((twice.has(row.source_ref) || !lei) && !p.reasons.includes("possible_duplicate")) p.reasons.push("possible_duplicate");
    if (p.status === "already_in" || (p.reasons.length && p.status === "green")) p.status = "yellow";
    if (!lei) n.otherCurrency++;
    if (p.reasons.includes("possible_duplicate")) n.maybeIn++;
    n.missing[p.status === "webshop_goods" ? "goods" : p.status === "green" ? "green" : "yellow"]++;
    if (person) { if (row.nexus_id) changes.push({ row, status: row.status, reasons: row.reasons, nexus_id: null, candidates: p.matches }); continue; }
    changes.push({ row, status: p.status, reasons: p.reasons, nexus_id: null, candidates: p.matches });
    p.lines.forEach((l, k) => {
      const line_id = row.inv_lines[k].id, old = latest.get(line_id), next = storedLine(p, l), similar = history.similar(inv, inv.lines[k]);
      if (decided.has(line_id) || (old && sameProposal(old, next) && samePlaces(old.similar_to, similar))) return;
      proposals.push({ line_id, ...next, product_name: next.product_id ? names.get(next.product_id) ?? null : null, similar_to: similar });
    });
  }

  // the proposals first: an invoice may not look finished while its lines have none
  for (let i = 0; i < proposals.length; i += 500) await ask("proposals", db.from("inv_proposals").insert(proposals.slice(i, i + 500)));
  for (const c of changes) {
    if (c.status !== c.row.status || c.nexus_id !== c.row.nexus_id || c.reasons.join() !== c.row.reasons.join()) {
      // a decision made since the reading stays
      await ask("invoices", db.from("inv_invoices").update({ status: c.status, reasons: c.reasons, nexus_id: c.nexus_id }).eq("id", c.row.id).eq("status", c.row.status));
    }
    if (candidates.get(c.row.source_ref) !== c.candidates.join()) await ask("messages", db.from("inv_anaf_messages").update({ nexus_candidates: c.candidates }).eq("company", company).eq("message_id", c.row.source_ref));
  }
  return n;
}

/** The weekly check of the plan, done every day: on ANAF's list for two days and still without a fate. */
export async function orphans(db: Db, now = Date.now()): Promise<{ count: number }> {
  const before = new Date(now - 2 * DAY).toISOString();
  const [open, fresh] = await Promise.all([
    all<unknown>("messages", (a, b) => db.from("inv_anaf_messages").select("message_id").in("status", ["listed", "stored", "lost"]).lt("first_seen", before).order("message_id").range(a, b)),
    all<unknown>("invoices", (a, b) => db.from("inv_invoices").select("id").eq("source", "anaf").eq("status", "new").lt("received_at", before).order("id").range(a, b)),
  ]);
  return { count: open.length + fresh.length };
}
