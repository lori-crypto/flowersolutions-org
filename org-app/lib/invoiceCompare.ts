// e-Factura against NEXUS (card a9dc716e, plan points 3 and 5): is the invoice in, may it be in, or is it missing; and
// how its lines relate to the booked ones. Pure code, it only reads what it is given.
import { digits, isImportRounding, normNumber, normTaxId, normText, type Invoice, type InvoiceLine } from "./invoiceEngine.ts";
import type { NexusInvoice } from "./invoiceNexus.ts";

const TOLERANCE = 0.05; // NEXUS keeps rounded unit prices, so its totals may be off by this much
const near = (a: number, b: number, t = TOLERANCE) => Math.abs(a - b) <= t + 1e-6;

/** Booked invoices by supplier, to be asked once per e-Factura. */
export class BookedIndex {
  private of = new Map<string, NexusInvoice[]>();
  constructor(booked: NexusInvoice[]) {
    for (const b of booked) {
      const own = this.of.get(b.inv.supplierTaxId);
      if (own) own.push(b); else this.of.set(b.inv.supplierTaxId, [b]);
    }
  }
  /** Same supplier, date, value and number, the series and the leading zeros aside. Two of them: the first entered. */
  find(inv: Invoice): NexusInvoice | null {
    const full = normNumber(inv), num = digits(inv.number);
    const hits = (this.of.get(normTaxId(inv.supplierTaxId)) ?? []).filter(b =>
      b.inv.date === inv.date && (near(b.total, inv.gross) || near(b.inv.gross, inv.gross))
      && ((full !== "" && normNumber(b.inv) === full) || (num !== "" && digits(b.inv.number) === num)));
    return hits.find(b => normNumber(b.inv) === full) ?? hits[0] ?? null;
  }
}

/** The same invoice sent to ANAF twice: the message ids of the later ones. */
export function sentTwice(list: { messageId: string; inv: Invoice }[]): Set<string> {
  const first = new Set<string>(), later = new Set<string>();
  for (const { messageId, inv } of [...list].sort((a, b) => a.messageId.length - b.messageId.length || (a.messageId < b.messageId ? -1 : 1))) {
    const key = [normTaxId(inv.supplierTaxId), normNumber(inv), inv.date, inv.gross.toFixed(2)].join("|");
    if (first.has(key)) later.add(messageId); else first.add(key);
  }
  return later;
}

export type LineFit =
  | "same"        // line by line the same amounts
  | "per_rate"    // fewer booked lines, the amounts agree per VAT rate
  | "regrouped"   // only the total agrees
  | "different";
export function lineFit(xml: InvoiceLine[], booked: InvoiceLine[]): LineFit {
  const real = booked.filter(l => !isImportRounding(l.text));
  const sorted = (ls: InvoiceLine[]) => ls.map(l => l.net).sort((a, b) => a - b), a = sorted(xml), b = sorted(real);
  if (a.length === b.length && a.every((v, i) => near(v, b[i]))) return "same";
  const sums = (ls: InvoiceLine[]) => { const m = new Map<number, number>(); for (const l of ls) m.set(l.vatRate, (m.get(l.vatRate) ?? 0) + l.net); return m; };
  const x = sums(xml), y = sums(real), rates = new Set([...x.keys(), ...y.keys()]);
  const total = (ls: InvoiceLine[]) => ls.reduce((s, l) => s + l.net, 0);
  if ([...rates].every(r => near(x.get(r) ?? 0, y.get(r) ?? 0))) return "per_rate";
  return near(total(xml), total(real)) ? "regrouped" : "different";
}

/** On how many lines the wording is the one that was booked with the same amount. */
export function sameWording(xml: InvoiceLine[], booked: InvoiceLine[]): number {
  const left = [...booked];
  return xml.filter(l => { const at = left.findIndex(b => near(b.net, l.net) && normText(b.text) === normText(l.text)); if (at < 0) return false; left.splice(at, 1); return true; }).length;
}
