// NEXUS supplier invoices (read API v3: facturi_furnizori + facturi_furnizori_linii) as the engine's booked invoices
// (card 56928d9c). Pure code, shared by the trial screen's server route and scripts/invoice_backtest.mjs.
import { normTaxId, type BookedInvoice, type Company } from "./invoiceEngine.ts";

export type NexusRow = Record<string, unknown>;
export type NexusInvoice = {
  inv: BookedInvoice;
  entered: string;            // day it was entered in NEXUS
  type: string;               // tip_document, "Factura" for a normal invoice
  supplierName: string;
  currency: string;
  total: number;              // to pay, with the bookkeeper's VAT correction: what the supplier's own total says
};
export type Product = { product_id: string; name: string; account: string; used: number; last_used: string };

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
const num = (v: unknown) => Number(v ?? 0);

/** Lei invoices that were not cancelled, in the order they were entered. */
export function bookedInvoices(company: Company, heads: NexusRow[], lines: NexusRow[]): NexusInvoice[] {
  const byInvoice = new Map<string, NexusRow[]>();
  for (const l of lines) {
    const id = str(l.id_document), own = byInvoice.get(id);
    if (own) own.push(l); else byInvoice.set(id, [l]);
  }
  return heads
    .filter(h => !h.anulare && str(h.moneda) === "RON" && byInvoice.has(str(h.id_document)))
    .sort((a, b) => (str(a.data_cr) < str(b.data_cr) ? -1 : str(a.data_cr) > str(b.data_cr) ? 1 : 0))
    .map(h => {
      const own = byInvoice.get(str(h.id_document))!, net = num(h.valoare);
      // corectie_tva: the bookkeeper's correction to the supplier's own VAT rounding, not part of the recomputed VAT
      const vat = num(h.valoare_cu_tva) - net - own.reduce((s, l) => s + num(l.corectie_tva), 0);
      return {
        entered: str(h.data_cr).slice(0, 10), type: str(h.tip_document), supplierName: str(h.den_furnizor), currency: "RON",
        total: num(h.valoare_cu_tva),
        inv: {
          id: str(h.id_document), viaWebshop: /^(SIV|BLF)/.test(str(h.id_extern)), company,
          supplierTaxId: normTaxId(str(h.cif_furnizor)) || normTaxId(`id${str(h.id_furnizor)}`),
          series: str(h.serie_document), number: str(h.numar_document), date: str(h.data_document).slice(0, 10),
          storno: net < 0, net, vat, gross: net + vat,
          lines: own.map(l => ({
            text: str(l.denumire_sup), net: num(l.cantitate) * num(l.pret_achizitie), vatRate: num(l.cota_tva_int),
            vatTreatment: h.taxare_inversa ? "reverse" as const : "normal" as const,
            productId: str(l.id_produs), productName: str(l.den_produs), account: str(l.cont_produs).replace(/\s/g, ""),
          })),
        },
      };
    });
}

/** Products that were ever booked, for the product finder; the account is the one used most often. */
export function productList(booked: NexusInvoice[]): Product[] {
  const seen = new Map<string, { name: string; last: string; invoices: Set<string>; accounts: Map<string, number> }>();
  for (const { inv } of booked) for (const l of inv.lines) {
    if (!l.productId || !l.account) continue;
    const p = seen.get(l.productId) ?? { name: "", last: "", invoices: new Set<string>(), accounts: new Map<string, number>() };
    if (inv.date >= p.last) { p.last = inv.date; p.name = l.productName || p.name; }
    p.invoices.add(inv.id);
    p.accounts.set(l.account, (p.accounts.get(l.account) ?? 0) + 1);
    seen.set(l.productId, p);
  }
  return [...seen].map(([product_id, p]) => ({
    product_id, name: p.name, used: p.invoices.size, last_used: p.last,
    account: [...p.accounts].sort((a, b) => b[1] - a[1])[0][0],
  }));
}
