import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { nexusAccess, nexusRead } from "@/lib/nexusRead";
import { bookedInvoices, productList, type NexusRow } from "@/lib/invoiceNexus";
import { planTrial, storedLine, sameProposal, bookedAs, sameBooked, samePlaces, type Booked, type StoredProposal } from "@/lib/invoiceTrial";
import { normText, type Rule, type Similar } from "@/lib/invoiceEngine";

// Számla-javaslat PRÓBA (56928d9c): egy hónap régi, már könyvelt számláira újra javaslatot tesz.
// A NEXUS-ból csak olvas, oda semmit nem ír. A saját inv_ tábláinkba ír, source = 'trial'.
// Újrahívható: ami már bent van, azon csak a még el nem döntött sorok javaslatát frissíti.

export const maxDuration = 300;
export const dynamic = "force-dynamic";

const HISTORY_MONTHS = 24;
const clean = (v?: string) => (v ?? "").trim().replace(/^["']+|["']+$/g, "");
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
type Db = ReturnType<typeof supabaseAdmin>;

/** All rows of a query, in pages; `ids` cut into groups, because they travel in the address. */
async function all<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) throw new Error(error.message, { cause: error.code });
    out.push(...(data as T[]));
    if ((data as T[]).length < 1000) return out;
  }
}
async function byIds<T>(ids: string[], q: (part: string[], from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 100) out.push(...await all<T>((from, to) => q(ids.slice(i, i + 100), from, to)));
  return out;
}
async function insert<T>(db: Db, table: string, rows: object[], cols: string): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < rows.length; i += 500) {
    const { data, error } = await db.from(table).insert(rows.slice(i, i + 500)).select(cols);
    if (error) throw new Error(`${table}: ${error.message}`);
    out.push(...(data as T[]));
  }
  return out;
}

export async function POST(req: NextRequest) {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const sb = createClient(clean(process.env.NEXT_PUBLIC_SUPABASE_URL), clean(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY), {
    global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false },
  });
  const { data: may, error: capErr } = await sb.rpc("app_has_cap", { cap: "szamlabevitel" }); // the admin has every right
  if (capErr || may !== true) return NextResponse.json({ error: "nincs jogosultság" }, { status: 403 });

  const body = await req.json().catch(() => null) as { company?: string; month?: string } | null;
  const company = body?.company, month = body?.month ?? "";
  if (company !== "fs" && company !== "mag") return NextResponse.json({ error: "company" }, { status: 400 });
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) return NextResponse.json({ error: "month" }, { status: 400 });
  const access = nexusAccess(company);
  if (!access) return NextResponse.json({ error: "no_key" }, { status: 409 });

  try {
    // an invoice entered in the chosen month belongs to that NEXUS month or to an earlier one
    const heads: NexusRow[] = [], lines: NexusRow[] = [];
    const [y, m] = month.split("-").map(Number), months: string[] = [];
    for (let k = -HISTORY_MONTHS; k <= 0; k++) months.push(new Date(Date.UTC(y, m - 1 + k, 1)).toISOString().slice(0, 7).replace("-", ""));
    for (let i = 0; i < months.length; i += 4) {
      const got = await Promise.all(months.slice(i, i + 4).flatMap(anluna => [
        nexusRead(access, "facturi_furnizori", { anluna }), nexusRead(access, "facturi_furnizori_linii", { anluna })]));
      got.forEach((rows, k) => { for (const r of rows) (k % 2 ? lines : heads).push(r); });
    }
    const booked = bookedInvoices(company, heads, lines);

    const db = supabaseAdmin();
    type RuleRow = { id: string; kind: Rule["kind"]; text_norm: string | null; product_id: string | null; account: string | null; vat_treatment: Rule["vatTreatment"] | null; trial: boolean; inv_suppliers: { tax_id: string } };
    const rules = (await all<RuleRow>((a, b) => db.from("inv_rules")
      .select("id, kind, text_norm, product_id, account, vat_treatment, trial, inv_suppliers!inner(tax_id, company)")
      .eq("active", true).eq("inv_suppliers.company", company).order("id").range(a, b)))
      .map((r): Rule => ({
        id: r.id, company, supplierTaxId: r.inv_suppliers.tax_id, active: true, trial: r.trial, kind: r.kind, text: r.text_norm ?? undefined,
        target: r.product_id && r.account ? { productId: r.product_id, account: r.account } : undefined, vatTreatment: r.vat_treatment ?? undefined,
      }));
    const plan = planTrial(booked, month, rules).filter(t => t.booked.inv.number && t.booked.supplierName);

    const { error: pe } = await db.from("inv_products").upsert(productList(booked).map(p => ({ ...p, company, updated_at: new Date().toISOString() })), { onConflict: "company,product_id" });
    if (pe) throw new Error("inv_products: " + pe.message);
    const names = new Map(booked.flatMap(b => b.inv.lines).map(l => [l.productId, l.productName ?? ""]));

    const wanted = new Map(plan.map(t => [t.booked.inv.supplierTaxId, t.booked.supplierName]));
    const { error: se } = await db.from("inv_suppliers").upsert([...wanted].map(([tax_id, name]) => ({ company, tax_id, name })), { onConflict: "company,tax_id", ignoreDuplicates: true });
    if (se) throw new Error("inv_suppliers: " + se.message);
    const supplier = new Map((await byIds<{ id: string; tax_id: string }>([...wanted.keys()], (part, a, b) =>
      db.from("inv_suppliers").select("id, tax_id").eq("company", company).in("tax_id", part).order("id").range(a, b))).map(s => [s.tax_id, s.id]));

    type Inv = { id: string; source_ref: string; status: string };
    const refs = plan.map(t => t.booked.inv.id);
    const stored = new Map((await byIds<Inv>(refs, (part, a, b) => db.from("inv_invoices").select("id, source_ref, status")
      .eq("company", company).eq("source", "trial").in("source_ref", part).order("id").range(a, b))).map(i => [i.source_ref, i]));
    const fresh = await insert<Inv>(db, "inv_invoices", plan.filter(t => !stored.has(t.booked.inv.id)).map(({ booked: b, proposal: p }) => ({
      company, source: "trial", source_ref: b.inv.id, nexus_id: b.inv.id, status: p.status, reasons: p.reasons, supplier_id: supplier.get(b.inv.supplierTaxId),
      series: b.inv.series, number: b.inv.number, doc_date: b.inv.date, currency: b.currency, storno: b.inv.storno, net: r2(b.inv.net), vat: r2(b.inv.vat), gross: r2(b.inv.gross),
    })), "id, source_ref, status");
    for (const i of fresh) stored.set(i.source_ref, i);

    type Line = { id: string; invoice_id: string; line_no: number };
    const ids = [...stored.values()].map(i => i.id);
    const haveLines = await byIds<Line>(ids, (part, a, b) => db.from("inv_lines").select("id, invoice_id, line_no").in("invoice_id", part).order("id").range(a, b));
    const withLines = new Set(haveLines.map(l => l.invoice_id)); // a run that broke off may have left an invoice without lines
    haveLines.push(...await insert<Line>(db, "inv_lines", plan.flatMap(({ booked: b }) => {
      const invoice_id = stored.get(b.inv.id)!.id;
      return withLines.has(invoice_id) ? [] : b.inv.lines.map((l, k) => ({
        invoice_id, line_no: k + 1, text: l.text, text_norm: normText(l.text), net: r2(l.net), vat_rate: l.vatRate, vat_treatment: l.vatTreatment,
      }));
    }), "id, invoice_id, line_no"));
    const lineId = new Map(haveLines.map(l => [`${l.invoice_id}|${l.line_no}`, l.id]));

    const lineIds = haveLines.map(l => l.id);
    const invoiceOf = new Map(haveLines.map(l => [l.id, l.invoice_id]));
    const decided = new Set((await byIds<{ line_id: string }>(lineIds, (part, a, b) => db.from("inv_decisions").select("line_id, id").in("line_id", part).order("id").range(a, b))).map(d => d.line_id));
    // a line marked as booked to a wrong account keeps the proposal it was marked with, like a decided one (sql/58; no such table yet: no marks)
    const marks = await byIds<{ line_id: string; verdict: string }>(lineIds, (part, a, b) => db.from("inv_account_marks").select("line_id, verdict, id").in("line_id", part).order("id").range(a, b))
      .catch(e => { if (["PGRST205", "42P01"].includes(e.cause)) return []; throw e; });
    for (const [id, verdict] of new Map(marks.map(m => [m.line_id, m.verdict]))) if (verdict === "wrong") decided.add(id);
    const touched = new Set([...decided].map(id => invoiceOf.get(id))); // a person worked on it: it stays in sight
    type Stored = StoredProposal & { id: number; line_id: string; product_name: string | null; similar_to: Partial<Similar> & { booked?: Booked } };
    const latest = new Map<string, Stored>();
    for (const p of await byIds<Stored>(lineIds, (part, a, b) =>
      db.from("inv_proposals").select("line_id, id, green, source, rule_id, product_id, product_name, account, reasons, similar_to").in("line_id", part).order("id").range(a, b))) latest.set(p.line_id, p);

    const proposals: object[] = [];
    let updated = 0;
    for (const { booked: b, proposal: p, similar } of plan) {
      const inv = stored.get(b.inv.id)!;
      const closed = inv.status === "decided" || inv.status === "rejected";
      p.lines.forEach((l, k) => {
        const line_id = lineId.get(`${inv.id}|${k + 1}`), now = storedLine(p, l), old = line_id ? latest.get(line_id) : undefined;
        if (!line_id) return;
        const booked = bookedAs(b.inv.lines[k], b.entered), { basis, places, placeCount } = similar[k];
        const known = sameBooked(old?.similar_to.booked, booked) && samePlaces(old?.similar_to, similar[k]);
        if (closed || decided.has(line_id)) { // the proposal the person saw stays, only the real booking and the earlier places are added to it
          if (old && !known) proposals.push({
            line_id, green: old.green, source: old.source, rule_id: old.rule_id, product_id: old.product_id, account: old.account, reasons: old.reasons,
            product_name: old.product_name, similar_to: { ...old.similar_to, basis, places, placeCount, booked },
          });
          return;
        }
        if (old && known && sameProposal(old, now)) return;
        proposals.push({ line_id, ...now, product_name: now.product_id ? names.get(now.product_id) ?? null : null, similar_to: { ...similar[k], booked } });
      });
      if (closed) continue;
      if (inv.status !== p.status && !(p.reasons.includes("goods") && touched.has(inv.id))) {
        const { error } = await db.from("inv_invoices").update({ status: p.status, reasons: p.reasons }).eq("id", inv.id).neq("status", "decided");
        if (error) throw new Error("inv_invoices: " + error.message);
        updated++;
      }
    }
    await insert(db, "inv_proposals", proposals, "id");
    return NextResponse.json({ ok: true, invoices: plan.length, added: fresh.length, updated, proposals: proposals.length });
  } catch (e) {
    console.error("szamla-proba:", (e as Error).message);
    return NextResponse.json({ error: "failed", detail: (e as Error).message.slice(0, 200) }, { status: 500 });
  }
}
