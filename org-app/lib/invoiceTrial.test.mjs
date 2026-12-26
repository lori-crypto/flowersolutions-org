// Invented data. Run: node --test lib/invoiceTrial.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { bookedInvoices, productList } from "./invoiceNexus.ts";
import { planTrial, storedLine, sameProposal, bookedAs, sameBooked, samePlaces } from "./invoiceTrial.ts";

let n = 0;
const head = (day, o = {}) => ({ id_document: `D${++n}`, id_extern: "", cif_furnizor: "RO 111", id_furnizor: 7, den_furnizor: " Furnizor SRL ", serie_document: "A", numar_document: String(n),
  data_document: day + "T00:00:00", data_cr: day + "T10:00:00", tip_document: "Factura", moneda: "RON", valoare: 100, valoare_cu_tva: 121, taxare_inversa: false, anulare: false, ...o });
const row = (h, o = {}) => ({ id_document: h.id_document, denumire_sup: "Chirie luna " + n, cantitate: 1, pret_achizitie: 100, cota_tva_int: 21, corectie_tva: 0, id_produs: "P1", den_produs: "CHIRIE ", cont_produs: "628 .01", ...o });
const book = (...days) => { const heads = days.map(d => (Array.isArray(d) ? head(...d) : head(d))); return [heads, heads.map(h => row(h))]; };

test("NEXUS rows become booked invoices in the order of entry", () => {
  const [heads, lines] = book("2026-03-02", "2026-02-01", ["2026-02-03", { anulare: true }], ["2026-02-04", { moneda: "EUR" }], ["2026-02-05", { cif_furnizor: null, id_extern: "SIV1" }]);
  const b = bookedInvoices("fs", heads, lines);
  assert.deepEqual(b.map(x => x.entered), ["2026-02-01", "2026-02-05", "2026-03-02"]);
  assert.deepEqual([b[0].inv.supplierTaxId, b[1].inv.supplierTaxId, b[1].inv.viaWebshop, b[0].supplierName], ["111", "ID7", true, "Furnizor SRL"]);
  assert.deepEqual([b[0].inv.net, b[0].inv.vat, b[0].inv.gross, b[0].inv.lines[0].account, b[0].inv.lines[0].productName], [100, 21, 121, "628.01", "CHIRIE"]);
  // the correction of the VAT rounding does not count into the VAT, an invoice without lines is left out
  const h = head("2026-01-01", { valoare_cu_tva: 121.02 });
  assert.equal(bookedInvoices("fs", [h, head("2026-01-01")], [row(h, { corectie_tva: 0.02 })])[0].inv.vat.toFixed(2), "21.00");
});

test("the product list: latest name, most frequent account, number of invoices", () => {
  const [heads, lines] = book("2026-01-01", "2026-01-02", "2026-01-03");
  lines[1].cont_produs = "611.02"; lines[2].den_produs = "CHIRIE NOUA"; lines.push({ ...lines[2] });
  assert.deepEqual(productList(bookedInvoices("fs", heads, lines)), [{ product_id: "P1", name: "CHIRIE NOUA", used: 3, last_used: "2026-01-03", account: "628.01" }]);
});

test("each trial invoice sees only what was entered before it", () => {
  const b = bookedInvoices("fs", ...book("2026-01-05", "2026-02-05", "2026-03-05", "2026-04-05", "2026-04-20", "2026-05-05"));
  const t = planTrial(b, "2026-04", []);
  assert.deepEqual(t.map(x => x.booked.entered), ["2026-04-05", "2026-04-20"]);
  assert.deepEqual(t.map(x => x.proposal.status), ["green", "green"]);
  assert.deepEqual(t[0].similar[0].latest.map(s => s.date), ["2026-03-05", "2026-02-05", "2026-01-05"]);
  assert.deepEqual(planTrial(b, "2026-03", [])[0].proposal.status, "yellow");
  const credit = bookedInvoices("fs", ...book(["2026-04-06", { tip_document: "Factura storno" }]));
  assert.equal(planTrial(credit, "2026-04", []).length, 0);
});

test("the invoice at hand is not in its own list of earlier places", () => {
  const [heads, lines] = book("2026-01-05", "2026-02-05", "2026-04-05", "2026-04-20");
  lines[2].id_produs = "OWN"; lines[2].cont_produs = "611.02";
  const t = planTrial(bookedInvoices("fs", heads, lines), "2026-04", []);
  assert.deepEqual(t[0].similar[0].places.map(p => [p.productId, p.invoices, p.last]), [["P1", 2, "2026-02-05"]]);
  assert.deepEqual(t[1].similar[0].places.map(p => p.productId), ["P1", "OWN"]); // the next one may know it
});

test("a stored list of places is renewed only when it differs, and when there is none yet", () => {
  const now = planTrial(bookedInvoices("fs", ...book("2026-01-05", "2026-04-05")), "2026-04", [])[0].similar[0], copy = JSON.parse(JSON.stringify(now));
  assert.ok(samePlaces(copy, now));
  assert.ok(!samePlaces(undefined, now));
  assert.ok(!samePlaces({ latest: now.latest, textTargets: [] }, now)); // stored by the version before
  assert.ok(!samePlaces({ ...copy, basis: "vat" }, now) && !samePlaces({ ...copy, placeCount: 2 }, now) && !samePlaces({ ...copy, places: [] }, now));
  for (const o of [{ productId: "x" }, { productName: "x" }, { account: "x" }, { invoices: 9 }, { last: "x" }]) assert.ok(!samePlaces({ ...copy, places: [{ ...copy.places[0], ...o }] }, now));
});

test("a rule made in the trial counts, and what is stored of a line follows the invoice too", () => {
  const b = bookedInvoices("fs", ...book("2026-01-05", "2026-02-05", "2026-03-05", ["2026-04-05", { valoare_cu_tva: 130 }]));
  const rule = { id: "R1", company: "fs", supplierTaxId: "111", active: true, trial: true, kind: "text", text: "CHIRIE LUNA", target: { productId: "P9", account: "611.02" }, vatTreatment: "normal" };
  const { proposal } = planTrial(b, "2026-04", [rule])[0], s = storedLine(proposal, proposal.lines[0]);
  assert.deepEqual(s, { green: false, source: "rule", rule_id: "R1", product_id: "P9", account: "611.02", reasons: ["total_mismatch"] });
  const fine = { ...proposal, status: "green", reasons: [] };
  assert.equal(storedLine(fine, fine.lines[0]).green, true);
  assert.equal(storedLine({ ...fine, status: "webshop_goods" }, fine.lines[0]).green, false);
  assert.equal(storedLine(fine, { ...fine.lines[0], source: "tip" }).green, false);
  assert.ok(sameProposal(s, { ...s, reasons: ["total_mismatch"] }));
  for (const other of [{ green: true }, { source: "tip" }, { rule_id: null }, { product_id: "x" }, { account: "x" }, { reasons: [] }]) assert.ok(!sameProposal(s, { ...s, ...other }));
});

test("a goods line is stored with that one reason, never green", () => {
  const line = { target: { productId: "P1", account: "371.01" }, source: "history", ruleId: null, reasons: ["new_supplier"], goods: true };
  const s = storedLine({ status: "yellow", reasons: ["storno"], lines: [line], matches: [] }, line);
  assert.deepEqual([s.green, s.reasons], [false, ["goods"]]);
});

test("the real booking is for the screen only: it does not change what the engine says", () => {
  const [heads, lines] = book("2026-01-05", "2026-02-05", "2026-03-05", "2026-04-05");
  const as = o => planTrial(bookedInvoices("fs", heads, lines.map((l, k) => (k === 3 ? { ...l, ...o } : l))), "2026-04", [])[0];
  const rent = as({}), goods = as({ id_produs: "P7", den_produs: "MARFA", cont_produs: "371 .01" });
  assert.deepEqual([goods.proposal, goods.similar], [rent.proposal, rent.similar]);
  assert.deepEqual(bookedAs(goods.booked.inv.lines[0], "2026-04-05"), { product_id: "P7", product_name: "MARFA", account: "371.01", entered: "2026-04-05" });
  const b = bookedAs(rent.booked.inv.lines[0], "2026-04-05");
  assert.ok(sameBooked({ ...b }, b));
  for (const other of [undefined, null, { ...b, account: "x" }, { ...b, product_id: "x" }, { ...b, product_name: "x" }, { ...b, entered: undefined }]) assert.ok(!sameBooked(other, b));
});
