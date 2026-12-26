// Lines booked to a wrong account (card c43144de): what the person marked or decided, and what is worth a look.
// Pure code. The marks are in inv_account_marks (sql/58); everything else is computed from the loaded invoices.
import { isGoods, isImportRounding } from "./invoiceEngine.ts";
import type { Booked } from "./invoiceTrial.ts";
import type { Decision, InvoiceRow, LineRow, TrialData } from "./invoices.ts";

export type Mark = {
  id: number; line_id: string; verdict: "wrong" | "fine" | "undone"; correct_account: string | null;
  product_id: string; product_name: string | null; booked_account: string; // as it was booked when it was marked
};
/** marked: the person's mark; decided: an ordinary decision on another account; check: only the machine's suspicion. */
export type Wrong = {
  state: "marked" | "decided" | "check"; booked: Booked; correct: string | null;
  product?: { id: string; name: string | null }; // the right one, where the product was wrong too
  basis?: { n: number; all: number }; // of a suspicion: on n of the product's other `all` invoices it went to `correct`
};
type Data = Pick<TrialData, "invoices" | "proposals" | "decisions" | "marks">;

const USUAL_INVOICES = 5, USUAL_SHARE = 0.8; // measured on 2026: 25 lines of the year at one company, 1 at the other
const pair = (product: string, account: string) => product + "|" + account;
export const isAccount = (s: string) => /^[0-9.]{3,17}$/.test(s);

const otherProduct = (d: Decision | undefined, booked: string) => (d && d.product_id !== booked ? { product: { id: d.product_id, name: d.product_name } } : {});

/** What the person said about a line, when it was booked wrong. */
function said(line: string, data: Data, booked: Booked): Wrong | null {
  const mark = data.marks?.get(line), decision = data.decisions.get(line);
  if (mark?.verdict === "wrong") {
    if (mark.correct_account === booked.account) return null; // corrected in NEXUS since then
    const correct = mark.correct_account ?? (decision && decision.account !== mark.booked_account ? decision.account : null);
    return { state: "marked", correct, ...otherProduct(decision, mark.product_id), booked: { product_id: mark.product_id, product_name: mark.product_name ?? "", account: mark.booked_account } };
  }
  return decision && decision.account !== booked.account ? { state: "decided", correct: decision.account, booked, ...otherProduct(decision, booked.product_id) } : null;
}

/** Every line of the loaded invoices that was, or may have been, booked to a wrong account. */
export function wrongLines(data: Data): Map<string, Wrong> {
  const out = new Map<string, Wrong>(), use = new Map<string, Map<string, Set<string>>>();
  const known = new Map<string, string | null>(); // product + wrong account -> the right one, where the product was right
  const rest: { inv: string; line: LineRow; booked: Booked }[] = [];
  for (const inv of data.invoices) for (const line of inv.inv_lines) {
    const booked = data.proposals.get(line.id)?.similar_to.booked;
    if (!booked?.account) continue;
    const w = said(line.id, data, booked);
    if (w) {
      out.set(line.id, w);
      const k = pair(w.booked.product_id, w.booked.account);
      if (!w.product) known.set(k, w.correct ?? known.get(k) ?? null);
      continue;
    }
    if (!booked.product_id || isGoods(booked.account) || isImportRounding(line.text)) continue;
    const at = use.get(booked.product_id) ?? new Map<string, Set<string>>();
    use.set(booked.product_id, at.set(booked.account, (at.get(booked.account) ?? new Set()).add(inv.id)));
    if (!data.decisions.has(line.id) && data.marks?.get(line.id)?.verdict !== "fine") rest.push({ inv: inv.id, line, booked });
  }
  for (const { inv, line, booked } of rest) {
    const same = pair(booked.product_id, booked.account);
    const seen = [...use.get(booked.product_id)!].map(([account, invs]) => ({ account, n: invs.size - (invs.has(inv) ? 1 : 0) }));
    const top = seen.reduce((a, b) => (b.n > a.n ? b : a)), others = new Set([...use.get(booked.product_id)!.values()].flatMap(s => [...s]));
    others.delete(inv);
    const all = others.size;
    const usual = top.n >= USUAL_INVOICES && top.n / all >= USUAL_SHARE && top.account !== booked.account
      && !known.has(pair(booked.product_id, top.account)); // the habit itself may be what is wrong
    if (known.has(same)) out.set(line.id, { state: "check", booked, correct: known.get(same)! });
    else if (usual) out.set(line.id, { state: "check", booked, correct: top.account, basis: { n: top.n, all } });
  }
  return out;
}

/** The account to offer for a wrong line: the product's usual one, else the machine's; empty when neither says anything else. */
export function offerAccount(line: string, data: Data & Pick<TrialData, "usual">, w: Pick<Wrong, "booked" | "correct" | "product">): string {
  return [w.correct, data.usual.get(w.product?.id ?? w.booked.product_id), data.proposals.get(line)?.account].find(a => a && a !== w.booked.account) ?? "";
}

/** The other lines of the invoice with the same wording and the same real booking, where the same mark and right product stand (or none).
 *  A line without a text stands alone, and so does one already decided to another account. */
export function sameMarked(l: LineRow, lines: LineRow[], data: Data): LineRow[] {
  const key = (x: LineRow) => {
    const b = data.proposals.get(x.id)?.similar_to.booked, m = data.marks?.get(x.id), d = data.decisions.get(x.id), wrong = m?.verdict === "wrong";
    return b?.account && (wrong || !d || d.account === b.account) ? [x.text_norm, x.vat_treatment, b.product_id, b.account, wrong, wrong && m.correct_account, wrong && otherProduct(d, m.product_id).product?.id].join("|") : null;
  };
  const k = key(l);
  return l.text_norm.trim() && k ? lines.filter(x => x.id !== l.id && key(x) === k) : [];
}

export type WrongRow = { inv: InvoiceRow; line: LineRow; wrong: Wrong };
// sure: lines the person said; invoices (their ids) and net belong to these only
export type WrongMonth = { month: string; rows: WrongRow[]; invoices: Set<string>; sure: number; check: number; net: number };
/** By the month of the invoice's own date, which is its month in the books too. The newest first. */
export function wrongMonths(invoices: InvoiceRow[], wrong: Map<string, Wrong>): WrongMonth[] {
  const by = new Map<string, WrongMonth>();
  for (const inv of invoices) for (const line of inv.inv_lines) {
    const w = wrong.get(line.id), month = inv.doc_date.slice(0, 7);
    if (!w) continue;
    const m = by.get(month) ?? { month, rows: [], invoices: new Set(), sure: 0, check: 0, net: 0 };
    m.rows.push({ inv, line, wrong: w });
    if (w.state === "check") m.check++; else { m.sure++; m.net += line.net; m.invoices.add(inv.id); }
    by.set(month, m);
  }
  return [...by.values()].sort((a, b) => (a.month < b.month ? 1 : -1));
}

/** The months of a year up to now, by the date of the loaded invoices. A month without any was never looked at. */
export function loadedMonths(invoices: Pick<InvoiceRow, "doc_date">[], year: string, now = new Date()) {
  const n = new Map<string, number>(), last = now.toISOString().slice(0, 7);
  for (const i of invoices) n.set(i.doc_date.slice(0, 7), (n.get(i.doc_date.slice(0, 7)) ?? 0) + 1);
  const all = Array.from({ length: 12 }, (_, k) => `${year}-${String(k + 1).padStart(2, "0")}`).filter(m => m <= last);
  return { loaded: all.filter(m => n.has(m)).map(m => ({ month: m, n: n.get(m)! })), none: all.filter(m => !n.has(m)) };
}
