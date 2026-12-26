// The trial (card 56928d9c, plan point 4): old, already booked invoices are proposed again as if they had just
// arrived. The engine sees only what was entered before each of them. Pure code, the server route stores the result.
import { History, propose, type BookedInvoice, type LineProposal, type Proposal, type Rule, type Similar } from "./invoiceEngine.ts";
import type { NexusInvoice } from "./invoiceNexus.ts";

export type TrialInvoice = {
  booked: NexusInvoice;
  proposal: Proposal;
  similar: Similar[];         // one per line
};
/** A stored proposal as the comparison needs it. */
export type StoredProposal = { green: boolean; source: string | null; rule_id: string | null; product_id: string | null; account: string | null; reasons: string[] };

/** How the line was really booked. Only the trial has it, and only for the screen: it is added after the engine is done. */
export type Booked = { product_id: string; product_name: string; account: string; entered?: string }; // entered: the day, missing on rows stored before 2026-12-27
export const bookedAs = (l: BookedInvoice["lines"][number], entered: string): Booked => ({ product_id: l.productId, product_name: l.productName ?? "", account: l.account, entered });
export const sameBooked = (a: Booked | null | undefined, b: Booked) =>
  !!a && a.product_id === b.product_id && a.product_name === b.product_name && a.account === b.account && a.entered === b.entered;

/** The stored list of earlier places is the one the history gives now. Rows stored before 2026-12-26 have none. */
export const samePlaces = (a: Partial<Similar> | undefined, b: Similar) =>
  !!a?.places && a.basis === b.basis && a.placeCount === b.placeCount && a.places.length === b.places.length
  && a.places.every((p, i) => {
    const q = b.places[i];
    return p.productId === q.productId && p.productName === q.productName && p.account === q.account && p.invoices === q.invoices && p.last === q.last;
  });

// NEXUS keeps rounded unit prices, so replayed totals may be off by up to 0.05
const TOLERANCE = 0.05;

/** The invoices entered in one month (YYYY-MM), walked in order. */
export function planTrial(booked: NexusInvoice[], month: string, rules: Rule[]): TrialInvoice[] {
  const history = new History(), out: TrialInvoice[] = [];
  for (const b of booked) {
    if (b.entered.slice(0, 7) > month) break;
    if (b.entered.slice(0, 7) === month && b.type === "Factura") out.push({
      booked: b,
      proposal: propose(b.inv, { history, rules, trial: true, tolerance: TOLERANCE }),
      similar: b.inv.lines.map(l => history.similar(b.inv, l)),
    });
    history.add(b.inv);
  }
  return out;
}

/** A line is green only when its invoice has no open question either. A goods line is no question: its one reason says so. */
export function storedLine(p: Proposal, l: LineProposal): StoredProposal {
  const reasons = l.goods ? ["goods"] : [...p.reasons, ...l.reasons];
  const open = p.status === "green" || p.status === "yellow"; // already in, webshop goods, other company: nothing to propose
  return {
    green: open && !reasons.length && !!l.target && (l.source === "rule" || l.source === "history"),
    source: l.source, rule_id: l.ruleId, product_id: l.target?.productId ?? null, account: l.target?.account ?? null, reasons,
  };
}

export const sameProposal = (a: StoredProposal, b: StoredProposal) =>
  a.green === b.green && a.source === b.source && a.rule_id === b.rule_id && a.product_id === b.product_id
  && a.account === b.account && a.reasons.join() === b.reasons.join();
