// Which list an invoice of the trial screen belongs to (card 56928d9c). A trial invoice is already booked in NEXUS, so
// the screen may use the real booking to sort and to compare. The engine never sees it: it would flatter the trial.
import { isGoods, isImportRounding } from "./invoiceEngine.ts";
import type { InvoiceRow, LineRow, TrialData } from "./invoices.ts";
import type { Booked } from "./invoiceTrial.ts";

export type Group = "open" | "goods" | "green" | "done" | "other";
/** marked: said to be booked to a wrong account (lib/invoiceWrong.ts), nothing to decide on it any more.
 *  goods: the machine knew it; missed: really booked as goods, but the machine would have asked. Neither needs a decision, nor does rounding. */
export type LineKind = "decided" | "marked" | "goods" | "missed" | "rounding" | "green" | "question";

type Stored = Pick<TrialData, "proposals" | "decisions"> & Partial<Pick<TrialData, "marks">>;
type Line = Pick<LineRow, "id" | "text">;
type Inv = Pick<InvoiceRow, "status"> & { inv_lines: Line[] };

export function lineKind(l: Line, data: Stored): LineKind {
  if (data.decisions.has(l.id)) return "decided";
  if (data.marks?.get(l.id)?.verdict === "wrong") return "marked";
  const p = data.proposals.get(l.id), booked = p?.similar_to.booked, proposed = !!p?.account && isGoods(p.account);
  if (p?.reasons.includes("goods")) return "goods";
  if (booked && isGoods(booked.account)) return p!.green && proposed ? "goods" : "missed";
  if (isImportRounding(l.text)) return "rounding";
  if (p?.green) return proposed && !booked ? "goods" : "green"; // stored before the real booking was: one recalculation brings it
  return "question";
}

/** The month an invoice was entered in NEXUS, the one the screen's picker means; by its date until a recalculation has stored that. */
export const entryMonth = (inv: Pick<InvoiceRow, "doc_date"> & { inv_lines: Line[] }, data: Pick<Stored, "proposals">) =>
  (inv.inv_lines.map(l => data.proposals.get(l.id)?.similar_to.booked?.entered).find(Boolean) ?? inv.doc_date).slice(0, 7);

const waits = (l: Line, data: Stored) => ["question", "green"].includes(lineKind(l, data));
const asking = (inv: Inv) => ["green", "yellow", "new"].includes(inv.status);
/** How many lines still wait for a person: a green one too, until it is approved. */
export const waiting = (inv: Inv, data: Stored) =>
  asking(inv) ? inv.inv_lines.filter(l => waits(l, data)).length : 0;

export function groupOf(inv: Inv, data: Stored): Group {
  if (inv.status === "decided") return "done";
  if (inv.status === "webshop_goods") return "goods";
  if (!asking(inv)) return "other";
  const kinds = new Set(inv.inv_lines.map(l => lineKind(l, data)));
  if (kinds.has("question")) return "open";
  if (kinds.has("green")) return "green";
  if (kinds.has("decided")) return "done"; // the table's own "decided" waits for every line, goods and rounding included
  if (kinds.has("goods") || kinds.has("missed")) return "goods";
  return kinds.has("marked") ? "done" : "open"; // a marked line leaves the invoice where its other lines put it
}

/** In real life this goods invoice would have been a question. */
export const isMissed = (inv: Inv, data: Stored) => groupOf(inv, data) === "goods" && inv.inv_lines.some(l => lineKind(l, data) === "missed");

/** What the screen shows of a line (a decision, or else the proposal) against the real booking. Which goods product it was does not matter. */
export function differs(l: Line, data: Stored): boolean {
  const p = data.proposals.get(l.id), booked = p?.similar_to.booked, shown = data.decisions.get(l.id) ?? p, kind = lineKind(l, data);
  if (!booked || kind === "rounding" || kind === "marked") return false;
  if (kind === "goods") return !isGoods(booked.account);
  if (!shown?.account || !shown.product_id) return false;
  if (isGoods(shown.account) && isGoods(booked.account)) return false;
  return shown.account !== booked.account || shown.product_id !== booked.product_id;
}

// How a waiting line was really booked, when that can be said yes to. It is the person's choice; the engine still does not see it.
export function asBooked(l: Line, data: Stored): Booked | null {
  const booked = data.proposals.get(l.id)?.similar_to.booked;
  return booked?.product_id && booked.account && waits(l, data) ? booked : null;
}

// The other lines of the invoice that wait for the same answer as this one: the same wording and VAT treatment, and with
// "offer" the same proposal too, with "booked" the same real booking. A line without a text stands alone, and so does one
// that waits for nothing.
export function sameAs(l: LineRow, lines: LineRow[], data: Stored, by: "text" | "offer" | "booked"): LineRow[] {
  const target = (x: LineRow) => by === "booked" ? asBooked(x, data) : data.proposals.get(x.id), p = target(l);
  if (!l.text_norm.trim() || !waits(l, data)) return [];
  return lines.filter(x => {
    const q = target(x);
    return x.id !== l.id && x.text_norm === l.text_norm && x.vat_treatment === l.vat_treatment && waits(x, data)
      && (by === "text" || (!!p?.product_id && p.product_id === q?.product_id && p.account === q.account));
  });
}

// The waiting lines, when every one of them has a real booking to say yes to; otherwise none.
export function allBooked(inv: Pick<InvoiceRow, "status" | "inv_lines">, data: Stored): LineRow[] {
  const lines = asking(inv) ? inv.inv_lines.filter(l => waits(l, data)) : [];
  return lines.every(l => asBooked(l, data)) ? lines : [];
}

type Choice = { product_id: string; name: string | null; account: string };
/** A short name for each of two different choices, by what differs: the account, else the product's name, else its number. */
export function tellApart(a: Choice, b: Choice): [string, string] {
  if (a.account !== b.account) return [a.account, b.account];
  const short = (c: Choice) => { const n = (c.name ?? "").trim(); return n.length > 32 ? n.slice(0, 31).trimEnd() + "…" : n; };
  return short(a) && short(b) && short(a) !== short(b) ? [short(a), short(b)] : [a.product_id, b.product_id];
}
