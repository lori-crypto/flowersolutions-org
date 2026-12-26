// The Excel report of the lines booked to a wrong account (card c43144de), in Romanian, for the bookkeeper: a summary and
// a sheet per month. A line the machine only suspects is on yellow, says "de verificat", and is not in the totals.
import type { loadedMonths, WrongMonth, WrongRow } from "./invoiceWrong.ts";
import type { Row, Sheet } from "./xlsx.ts";

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const HEAD = ["Furnizor", "Serie/număr", "Dată", "Text", "Produs înregistrat", "Produs corect", "Net", "TVA", "Cont înregistrat", "Cont corect", "Observații"];
const WIDTHS = [32, 18, 12, 44, 34, 34, 12, 12, 16, 16, 42];
const MISSING = "lipsește", CHECK = "de verificat";

function lineRow({ inv, line, wrong: w }: WrongRow): Row {
  const vat = line.vat_treatment === "reverse" ? 0 : r2(line.net * line.vat_rate / 100); // reverse charge: none on the invoice
  const note = w.state === "check" ? CHECK : (w.product ? "produs și cont greșit" : "cont greșit") + (w.correct ? "" : ", cont corect lipsă");
  return {
    look: w.state === "check" || !w.correct ? "mark" : undefined, // something is still open on it
    cells: [inv.inv_suppliers.name, `${inv.series} ${inv.number}`.trim(), { date: inv.doc_date }, line.text, w.booked.product_name || w.booked.product_id,
      w.product ? w.product.name || w.product.id : "", line.net, vat, w.booked.account, w.correct ?? "", note],
  };
}

/** `months` as wrongMonths() gives them, the newest first; in the file the oldest is the first. `span`: a year or a month. */
export function wrongReport(months: WrongMonth[], company: string, span: string, { loaded, none }: ReturnType<typeof loadedMonths>): Sheet[] {
  const list = [...months].reverse(), rows = list.flatMap(m => m.rows);
  const pairs = (some: WrongRow[], look?: "mark"): Row[] => {
    const by = new Map<string, { booked: string; correct: string; n: number; net: number }>();
    for (const { line, wrong: w } of some) {
      const correct = w.correct ?? MISSING, k = w.booked.account + "|" + correct, p = by.get(k) ?? { booked: w.booked.account, correct, n: 0, net: 0 };
      p.n++; p.net += line.net;
      by.set(k, p);
    }
    return [...by.values()].sort((a, b) => b.n - a.n || (a.booked + a.correct < b.booked + b.correct ? -1 : 1))
      .map(p => ({ look, cells: [p.booked, p.correct, { count: p.n }, r2(p.net)] }));
  };
  const sure = rows.filter(r => r.wrong.state !== "check"), check = rows.filter(r => r.wrong.state === "check"), gap: Row = { cells: [] };
  const summary: Row[] = [
    { cells: [`Linii înregistrate pe cont greșit, ${company}, ${span}`] },
    { cells: [`Facturi încărcate, după dată: ${loaded.map(m => `${m.month} (${m.n})`).join(", ") || "-"}`] },
    ...(none.length ? [{ look: "mark", cells: [`Neîncărcate, deci neverificate: ${none.join(", ")}`] } as Row] : []),
    { cells: ["O parte din facturile unei luni se introduc în luna următoare și apar doar după încărcarea acelei luni."] }, gap,
    { look: "head", cells: ["Cont înregistrat", "Cont corect", "Linii", "Net"] }, ...pairs(sure),
    { look: "head", cells: ["Total", "", { count: sure.length }, r2(sure.reduce((s, r) => s + r.line.net, 0))] }, gap,
    { look: "head", cells: ["Luna", "Facturi", "Linii", "Net", "De verificat (linii)"] },
    ...list.map((m): Row => ({ cells: [m.month, { count: m.invoices.size }, { count: m.sure }, r2(m.net), { count: m.check }] })),
    ...(check.length ? [gap, { look: "head", cells: ["De verificat: cont înregistrat", "Cont obișnuit", "Linii", "Net"] } as Row, ...pairs(check, "mark")] : []),
  ];
  return [
    { name: "Sumar", widths: [30, 18, 10, 14, 20], rows: summary },
    ...list.map((m): Sheet => ({ name: m.month, widths: WIDTHS, freeze: true, rows: [{ look: "head", cells: HEAD }, ...m.rows.map(lineRow)] })),
  ];
}
