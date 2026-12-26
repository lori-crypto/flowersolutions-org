// Invented data. Run: node --test lib/invoiceReport.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { wrongReport } from "./invoiceReport.ts";
import { loadedMonths } from "./invoiceWrong.ts";
import { xlsx } from "./xlsx.ts";

const inv = (id, doc_date, name = "FURNIZOR SRL") => ({ id, doc_date, series: "A", number: id, inv_suppliers: { name } });
const row = (i, net, state, booked, correct, more = {}) => ({ inv: i, line: { text: "Servicii", net, vat_rate: 21, vat_treatment: "normal", ...more }, wrong: { state, correct, booked: { product_id: "P1", product_name: "TRANSPORT", account: booked } } });
const a = inv("1", "2026-11-05"), b = inv("2", "2026-10-31", "=HYPERLINK(1)");
const MONTHS = [
  { month: "2026-11", rows: [row(a, 100.1, "marked", "627", "624"), row(a, 0.2, "decided", "627", "624"), row(a, 5, "check", "628", "624")], invoices: new Set(["1"]), sure: 2, check: 1, net: 100.3 },
  { month: "2026-10", rows: [row(b, -50, "marked", "627", null, { text: "+1", vat_treatment: "reverse" })], invoices: new Set(["2"]), sure: 1, check: 0, net: -50 },
];
const seen = loadedMonths([a, b, b], "2026", new Date("2026-12-26T10:00:00Z"));

test("the months that were loaded, and those that were not", () => {
  assert.deepEqual(seen.loaded, [{ month: "2026-10", n: 2 }, { month: "2026-11", n: 1 }]);
  assert.deepEqual(seen.none.join(), "2026-01,2026-02,2026-03,2026-04,2026-05,2026-06,2026-07,2026-08,2026-09,2026-12");
  assert.equal(loadedMonths([], "2025", new Date("2026-02-01")).none.length, 12);
});
test("a sheet per month, the oldest first; what is only suspected or has no right account yet stands out", () => {
  const [sum, oct, nov] = wrongReport(MONTHS, "Flower Solutions", "2026", seen);
  assert.deepEqual([sum.name, oct.name, nov.name], ["Sumar", "2026-10", "2026-11"]);
  assert.deepEqual(oct.rows[1], { look: "mark", cells: ["=HYPERLINK(1)", "A 2", { date: "2026-10-31" }, "+1", "TRANSPORT", "", -50, 0, "627", "", "cont greșit, cont corect lipsă"] });
  assert.deepEqual(nov.rows.slice(1).map(r => [r.look, r.cells[6], r.cells[7], r.cells[10]]), [[undefined, 100.1, 21.02, "cont greșit"], [undefined, 0.2, 0.04, "cont greșit"], ["mark", 5, 1.05, "de verificat"]]);
  const text = sum.rows.map(r => r.cells.map(c => (c?.count !== undefined ? "#" + c.count : c)).join("|"));
  assert.ok(text.includes("627|624|#2|100.3") && text.includes("627|lipsește|#1|-50") && text.includes("Total||#3|50.3"), text.join("\n"));
  assert.ok(text.includes("2026-10|#1|#1|-50|#0") && text.includes("2026-11|#1|#2|100.3|#1"), text.join("\n"));
  assert.equal(text.at(-1), "628|624|#1|5", "the suspicion has its own table");
  assert.ok(text.some(x => x.startsWith("Neîncărcate, deci neverificate: 2026-01")));
});
test("the product was wrong too: the right one beside it, and the note says so", () => {
  const both = (name, correct, state = "marked") => { const r = row(a, 1, state, "627", correct); r.wrong.product = { id: "P2", name }; return r; };
  const month = { ...MONTHS[0], rows: [both("CURIER", "624", "decided"), both(null, null), row(a, 1, "marked", "627", "624")] };
  const [, nov] = wrongReport([month], "Flower Solutions", "2026-11", seen);
  assert.deepEqual(nov.rows[0].cells.slice(4, 6), ["Produs înregistrat", "Produs corect"]);
  assert.deepEqual(nov.rows.slice(1).map(r => [r.look, r.cells[4], r.cells[5], r.cells[10]]), [
    [undefined, "TRANSPORT", "CURIER", "produs și cont greșit"], ["mark", "TRANSPORT", "P2", "produs și cont greșit, cont corect lipsă"], [undefined, "TRANSPORT", "", "cont greșit"]]);
  for (const r of nov.rows) assert.equal(r.cells.length, nov.widths.length);
});
test("the file: text is text even when it looks like a formula, amounts and dates are numbers", () => {
  const file = Buffer.from(xlsx([{ name: "A & B", widths: [10], freeze: true, rows: [{ look: "head", cells: ["=1+1", "@x", "-2", "+3"] }, { cells: ["a<b>\u0001\"", 1234.5, { date: "2026-11-05" }, { count: 3 }, null, "ă"] }] }]));
  const s = file.toString("utf8");
  assert.equal(file.readUInt32LE(0), 0x04034b50); assert.ok(!s.includes("<f>") && !s.includes("<f "));
  for (const x of ["=1+1", "@x", "-2", "+3", "ă"]) assert.ok(s.includes(`t="inlineStr"><is><t xml:space="preserve">${x}</t>`), x);
  assert.ok(s.includes('a&lt;b&gt;&quot;</t>') && s.includes('name="A &amp; B"') && s.includes("<v>1234.5</v>") && s.includes("<v>46331</v>") && s.includes('<c r="D2" s="3"><v>3</v>'));
});
