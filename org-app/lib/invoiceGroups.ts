// Which list an invoice of the trial screen belongs to (card 56928d9c). Worked out from the stored proposals and
// decisions, so it needs neither a migration nor a recalculation. Pure code.
import { isGoods, isImportRounding } from "./invoiceEngine.ts";
import type { InvoiceRow, LineRow, TrialData } from "./invoices.ts";

/** probable: nobody has to look, but the machine is not sure either. Kept apart so that an exception can be found. */
export type Group = "open" | "probable" | "green" | "done" | "other";
/** goods and rounding ask nothing; tip371 would be booked as goods, green or not; the rest is a real question or green. */
export type LineKind = "decided" | "goods" | "rounding" | "tip371" | "green" | "question";

type Stored = Pick<TrialData, "proposals" | "decisions">;

export function lineKind(l: Pick<LineRow, "id" | "text">, data: Stored): LineKind {
  if (data.decisions.has(l.id)) return "decided";
  const p = data.proposals.get(l.id);
  if (p?.reasons.includes("goods")) return "goods";
  if (isImportRounding(l.text)) return "rounding";
  if (p?.account && isGoods(p.account)) return "tip371";
  return p?.green ? "green" : "question";
}

export function groupOf(inv: Pick<InvoiceRow, "status"> & { inv_lines: Pick<LineRow, "id" | "text">[] }, data: Stored): Group {
  if (inv.status === "decided") return "done";
  if (!["green", "yellow", "new"].includes(inv.status)) return "other";
  const kinds = new Set(inv.inv_lines.map(l => lineKind(l, data)));
  const unsure = inv.inv_lines.some(l => lineKind(l, data) === "tip371" && !data.proposals.get(l.id)?.green);
  if (!kinds.size || kinds.has("question")) return "open";
  // the table's own "decided" waits for every line, goods and rounding included
  if (kinds.has("decided") && !kinds.has("tip371") && !kinds.has("green")) return "done";
  if (kinds.has("green")) return unsure ? "open" : "green"; // not a goods invoice, so its goods tip is a question like any other
  return kinds.has("tip371") || kinds.has("goods") ? "probable" : "open";
}
