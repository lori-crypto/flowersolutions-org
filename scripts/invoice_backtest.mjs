// Walk-forward backtest of org-app/lib/invoiceEngine.ts (card 56928d9c, plan point 2).
// Replays the 2026 domestic invoices in the order they were entered; for each one the engine knows only
// what was booked before it. The right answer is what stands in NEXUS today.
// Reads local files only (<dir>/fs, <dir>/mag: heads_*.json, lines_*.json, never in git), prints counts only.
// Usage: node scripts/invoice_backtest.mjs <dir>      exit code 1 = the plan's numbers did not come out
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { History, propose } from "../org-app/lib/invoiceEngine.ts";

const dir = process.argv[2];
if (!dir) throw new Error("usage: node scripts/invoice_backtest.mjs <dir>");

// Measured by the plan's own script on the download of 2026-12-24.
const PLAN = { invoices: 1954, green: 380, wrongAccount: 3, wrongProduct: 6 };
// Guards of plan point 4 that the plan's measurement did not contain yet.
const LATER = new Set(["advance", "total_mismatch", "unknown_vat", "vat_treatment", "number_format", "possible_duplicate"]);

const str = v => (v === null || v === undefined ? "" : String(v).trim());
const num = v => Number(v ?? 0);
const read = (co, kind) => readdirSync(join(dir, co)).filter(f => f.startsWith(kind) && f.endsWith(".json")).sort()
  .flatMap(f => JSON.parse(readFileSync(join(dir, co, f), "utf8")));

function load(co) {
  const lines = Map.groupBy(read(co, "lines_"), l => str(l.id_document));
  return read(co, "heads_")
    .filter(h => !h.anulare && str(h.moneda) === "RON" && lines.has(str(h.id_document)))
    .sort((a, b) => (str(a.data_cr) < str(b.data_cr) ? -1 : str(a.data_cr) > str(b.data_cr) ? 1 : 0))
    .map(h => {
      const vatTreatment = h.taxare_inversa ? "reverse" : "normal";
      const own = lines.get(str(h.id_document));
      // corectie_tva: the bookkeeper's correction to the supplier's own VAT rounding, not part of the recomputed VAT
      const vat = num(h.valoare_cu_tva) - num(h.valoare) - own.reduce((s, l) => s + num(l.corectie_tva), 0);
      return {
        entered: str(h.data_cr).slice(0, 10), type: str(h.tip_document),
        inv: {
          id: str(h.id_document), viaWebshop: /^(SIV|BLF)/.test(str(h.id_extern)), company: co, supplierTaxId: str(h.cif_furnizor) || `id${str(h.id_furnizor)}`,
          series: str(h.serie_document), number: str(h.numar_document), date: str(h.data_document).slice(0, 10),
          storno: num(h.valoare) < 0, net: num(h.valoare),
          vat, gross: num(h.valoare) + vat,
          lines: own.map(l => ({
            text: str(l.denumire_sup), net: num(l.cantitate) * num(l.pret_achizitie), vatRate: num(l.cota_tva_int), vatTreatment,
            productId: str(l.id_produs), account: str(l.cont_produs),
          })),
        },
      };
    });
}

const counter = () => ({ invoices: 0, green: 0, wrongAccount: 0, wrongProduct: 0, lines: 0, greenLines: 0 });
const total = { plan: counter(), all: counter() };
const blocked = {}, why = {};

function count(c, green, inv, p) {
  c.invoices++;
  c.lines += inv.lines.length;
  c.greenLines += green.lines.filter(Boolean).length;
  if (!green.invoice) return;
  c.green++;
  const real = inv.lines.map(l => ({ productId: l.productId, account: l.account.replace(/\s/g, "") }));
  if (p.lines.some((l, i) => l.target.account !== real[i].account)) c.wrongAccount++;
  else if (p.lines.some((l, i) => l.target.productId !== real[i].productId)) c.wrongProduct++;
}

for (const co of ["fs", "mag"]) {
  for (const [from, to] of [["2026-01-01", "2026-10-01"], ["2026-10-01", "2027-01-01"]]) {
    const history = new History();
    const part = { plan: counter(), all: counter() };
    for (const { entered, type, inv } of load(co)) {
      if (entered >= from && entered < to && type === "Factura") {
        // NEXUS keeps rounded unit prices, so replayed totals may be off by up to 0.05
        const p = propose(inv, { history, tolerance: 0.05 });
        const inPlan = r => !LATER.has(r);
        const head = p.reasons.filter(inPlan).length === 0;
        const planLines = p.lines.map(l => head && l.reasons.filter(inPlan).length === 0);
        const planGreen = { invoice: planLines.every(Boolean), lines: planLines };
        const allGreen = {
          invoice: p.status === "green",
          lines: p.lines.map(l => p.status !== "already_in" && p.status !== "webshop_goods" && !p.reasons.length && !l.reasons.length),
        };
        for (const c of [part, total]) { count(c.plan, planGreen, inv, p); count(c.all, allGreen, inv, p); }
        const reasons = new Set([...p.reasons, ...p.lines.flatMap(l => l.reasons), ...(p.status === "already_in" ? ["already_in"] : []), ...(p.status === "webshop_goods" ? ["webshop_goods"] : [])]);
        for (const r of reasons) why[r] = (why[r] ?? 0) + 1;
        if (planGreen.invoice && !allGreen.invoice) for (const r of reasons) blocked[r] = (blocked[r] ?? 0) + 1;
      }
      history.add(inv);
    }
    print(`${co} ${from}..${to}`, part);
  }
}
print("2026 total", total);
console.log("invoices per reason:", why);
console.log("green by the plan's rule, stopped by a later guard:", blocked);

function print(label, { plan, all }) {
  const f = c => `green ${c.green} (${(100 * c.green / c.invoices).toFixed(0)}%), wrong account ${c.wrongAccount}, other product ${c.wrongProduct}, green lines ${c.greenLines}/${c.lines}`;
  console.log(`${label}: ${plan.invoices} invoices\n  plan's rule: ${f(plan)}\n  all guards:  ${f(all)}`);
}

const off = Object.entries(PLAN).filter(([k, v]) => total.plan[k] !== v);
console.log(off.length ? "DIFFERS from the plan: " + off.map(([k, v]) => `${k} ${total.plan[k]} instead of ${v}`).join(", ") : "The plan's numbers came out.");
process.exitCode = off.length ? 1 : 0;
