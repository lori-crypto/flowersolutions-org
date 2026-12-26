// Browser side of the invoice proposals (56928d9c): every read and write goes with the signed-in person's own rights.
import { supabase, withAuthRetry } from "./supabaseClient";
import type { Company, Place, Reason, Similar } from "./invoiceEngine";
import type { Booked } from "./invoiceTrial";
import { correctEach, decideEach, type Saved } from "./invoiceDecide";
import type { Mark } from "./invoiceWrong";

export type Decision = { id: number; line_id: string; product_id: string; product_name: string | null; account: string };
export type ProposalRow = {
  id: number; line_id: string; green: boolean; source: "rule" | "history" | "tip" | null; rule_id: string | null;
  product_id: string | null; product_name: string | null; account: string | null; reasons: Reason[];
  // booked: the trial only, missing on rows stored before 2026-12-25. Rows stored before 2026-12-26 have textTargets
  // (the same wording only, no dates) instead of places.
  similar_to: Partial<Similar> & { booked?: Booked; textTargets?: Omit<Place, "last">[] };
};
export type LineRow = {
  id: string; line_no: number; text: string; text_norm: string; net: number; vat_rate: number; vat_treatment: "normal" | "reverse";
};
export type InvoiceRow = {
  id: string; status: string; series: string; number: string; doc_date: string; currency: string;
  net: number; vat: number; gross: number; reasons: Reason[];
  inv_suppliers: { id: string; name: string; tax_id_shown: string }; inv_lines: LineRow[];
};
export type RuleRow = {
  id: string; kind: "text" | "supplier" | "webshop_goods"; text_norm: string | null; product_id: string | null; product_name: string | null;
  account: string | null; trial: boolean; active: boolean; created_at: string; source_line_id: string | null;
  inv_suppliers: { id: string; name: string; company: Company };
};
export type ProductRow = { product_id: string; name: string; account: string; used: number };
export type TrialData = {
  invoices: InvoiceRow[]; proposals: Map<string, ProposalRow>; decisions: Map<string, Decision>; rules: RuleRow[];
  marks: Map<string, Mark> | null; // the latest per line; null: sql/58 has not been run yet, so there is nothing to mark with
  usual: Map<string, string>;      // product -> the account it was booked to most often
};

type Page = PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>;
async function all<T>(page: (from: number, to: number) => Page): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) throw new Error(error.message, { cause: error.code });
    out.push(...(data as T[]));
    if ((data as T[]).length < 1000) return out;
  }
}
/** The newest row per line. */
async function perLine<T extends { line_id: string }>(ids: string[], q: (part: string[], from: number, to: number) => Page): Promise<Map<string, T>> {
  const parts: string[][] = [];
  for (let i = 0; i < ids.length; i += 100) parts.push(ids.slice(i, i + 100));
  const rows = await Promise.all(parts.map(p => all<T>((a, b) => q(p, a, b))));
  return new Map(rows.flat().map(r => [r.line_id, r]));
}

export async function loadTrial(company: Company): Promise<TrialData> {
  const [invoices, rules, marks, products] = await Promise.all([
    all<InvoiceRow>((a, b) => supabase.from("inv_invoices")
      .select("id, status, series, number, doc_date, currency, net, vat, gross, reasons, inv_suppliers(id, name, tax_id_shown), inv_lines(id, line_no, text, text_norm, net, vat_rate, vat_treatment)")
      .eq("company", company).eq("source", "trial").order("doc_date", { ascending: false }).order("id").range(a, b)),
    all<RuleRow>((a, b) => supabase.from("inv_rules")
      .select("id, kind, text_norm, product_id, product_name, account, trial, active, created_at, source_line_id, inv_suppliers!inner(id, name, company)")
      .eq("inv_suppliers.company", company).eq("active", true).order("created_at", { ascending: false }).order("id").range(a, b)),
    all<Mark>((a, b) => supabase.from("inv_account_marks")
      .select("id, line_id, verdict, correct_account, product_id, product_name, booked_account").order("id").range(a, b))
      .catch(e => { if (["PGRST205", "42P01"].includes(e.cause)) return null; throw e; }), // no such table yet
    all<{ product_id: string; account: string }>((a, b) => supabase.from("inv_products")
      .select("product_id, account").eq("company", company).order("product_id").range(a, b)),
  ]);
  for (const i of invoices) i.inv_lines.sort((a, b) => a.line_no - b.line_no);
  const ids = invoices.flatMap(i => i.inv_lines.map(l => l.id));
  const [proposals, decisions] = await Promise.all([
    perLine<ProposalRow>(ids, (p, a, b) => supabase.from("inv_proposals")
      .select("id, line_id, green, source, rule_id, product_id, product_name, account, reasons, similar_to").in("line_id", p).order("id").range(a, b)),
    perLine<Decision>(ids, (p, a, b) => supabase.from("inv_decisions")
      .select("id, line_id, product_id, product_name, account").in("line_id", p).order("id").range(a, b)),
  ]);
  return {
    invoices, rules, proposals, decisions,
    marks: marks && new Map(marks.map(m => [m.line_id, m])), usual: new Map(products.map(p => [p.product_id, p.account])),
  };
}

export async function findProducts(company: Company, text: string): Promise<ProductRow[]> {
  // the filter is a small language of its own: only letters, digits and a few harmless signs may get into it
  const words = text.replace(/[^\p{L}\p{N} .-]/gu, " ").trim().split(/\s+/).filter(Boolean).slice(0, 5);
  if (!words.length) return [];
  let q = supabase.from("inv_products").select("product_id, name, account, used").eq("company", company);
  for (const w of words) q = q.or(`name.ilike."%${w}%",product_id.ilike."%${w}%"`);
  const { data, error } = await q.order("used", { ascending: false }).limit(20);
  if (error) throw new Error(error.message);
  return data as ProductRow[];
}

export type Pick = { product_id: string; name: string | null; account: string };
async function decide(line: LineRow, proposalId: number | null, p: Pick, rule: "text" | "supplier" | null) {
  const { error } = await supabase.rpc("inv_decide", {
    p_line: line.id, p_proposal: proposalId, p_product_id: p.product_id, p_product_name: p.name, p_account: p.account,
    p_vat_treatment: line.vat_treatment, p_rule: rule,
  });
  if (error) throw new Error(error.message);
}
// One decision on every given line, the pressed one last (lib/invoiceDecide.ts); the rule is made once.
export function decideLines(lines: LineRow[], data: TrialData, pick: (l: LineRow) => Pick, rule: "text" | "supplier" | null, again?: string): Promise<Saved> {
  return decideEach(lines,
    ids => withAuthRetry(async () => {
      const { data: rows, error } = await supabase.from("inv_decisions").select("line_id").in("line_id", ids);
      if (error) throw new Error(error.message);
      return rows.map(r => r.line_id as string);
    }),
    (l, last) => withAuthRetry(() => decide(l, data.proposals.get(l.id)?.id ?? null, pick(l), last ? rule : null)), again);
}
/** All of them or none. What it was booked to is filled in by the database. */
export async function markLines(marks: { line_id: string; verdict: Mark["verdict"]; correct_account: string | null }[]) {
  const { error } = await supabase.from("inv_account_marks").insert(marks);
  if (error) throw new Error(error.message);
}
/** The right product and account of lines marked as booked to a wrong account (lib/invoiceDecide.ts), the pressed one last.
 *  Where the account turns out to be the booked one, only the product was wrong, and the mark is taken back. */
export function correctLines(lines: LineRow[], data: TrialData, pick: Pick, rule: "text" | "supplier" | null) {
  const mark = (l: LineRow) => data.proposals.get(l.id)?.similar_to.booked?.account === pick.account
    ? { line_id: l.id, verdict: "undone" as const, correct_account: null } : { line_id: l.id, verdict: "wrong" as const, correct_account: pick.account };
  return correctEach(lines, pick, !!rule, data.decisions,
    ids => withAuthRetry(async () => {
      const { data: rows, error } = await supabase.from("inv_decisions").select("id, line_id, product_id, account").in("line_id", ids).order("id");
      if (error) throw new Error(error.message);
      return new Map((rows as Decision[]).map(r => [r.line_id, r]));
    }),
    (l, last) => withAuthRetry(() => decide(l, data.proposals.get(l.id)?.id ?? null, pick, last ? rule : null)),
    some => withAuthRetry(() => markLines(some.map(mark))));
}
/** "This is goods": from now on what this supplier sends is goods, except a wording that was booked elsewhere. */
export async function markGoods(inv: InvoiceRow) {
  const { error } = await supabase.from("inv_rules").insert({ supplier_id: inv.inv_suppliers.id, kind: "webshop_goods", source_invoice_id: inv.id });
  if (error) throw new Error(error.message);
}
/** The rule goes and the one it replaced comes back. */
export async function undoRule(id: string) {
  const { error } = await supabase.rpc("inv_undo_rule", { p_rule: id });
  if (error) throw new Error(error.message);
}
/** The rule goes, nothing takes its place. */
export async function switchOff(id: string) {
  const { data, error } = await supabase.from("inv_rules").update({ active: false }).eq("id", id).eq("active", true).select("id");
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error("0");
}
/** One by one, so a rule that meets a live one does not hold back the others. Returns the ids that did not go. */
export async function makeLive(ids: string[]): Promise<string[]> {
  const failed: string[] = [];
  for (const id of ids) {
    const { data, error } = await supabase.from("inv_rules").update({ trial: false }).eq("id", id).select("id");
    if (error && error.code !== "23505") throw new Error(error.message);
    if (error || !data?.length) failed.push(id);
  }
  return failed;
}
export async function loadMonth(company: Company, month: string): Promise<{ invoices: number; added: number; proposals: number }> {
  const { data: { session } } = await supabase.auth.getSession();
  const r = await fetch("/api/szamla-proba", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session?.access_token ?? ""}` },
    body: JSON.stringify({ company, month }),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j?.ok) throw new Error(j?.error === "no_key" ? "no_key" : "failed");
  return j;
}
