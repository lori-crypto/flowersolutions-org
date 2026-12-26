// Run: node --test lib/invoiceEngine.test.mjs   (Node 22.18+ strips the types). Every supplier and number is made up.
import test from "node:test";
import assert from "node:assert/strict";
import { History, propose, normText, normTaxId, vatRatesOn, WEBSHOP_RUN } from "./invoiceEngine.ts";

const RENT = { productId: "P-RENT", account: "628.01" };
const FUEL = { productId: "P-FUEL", account: "6022.01" };
const round = n => Math.round(n * 100) / 100;

let serial = 0;
/** An invoice with correct totals; lines: [text, net, target?, extra?] */
function invoice(lines, over = {}) {
  const ls = lines.map(([text, net, target, extra]) => ({ text, net, vatRate: 21, vatTreatment: "normal", ...target, ...extra }));
  const net = round(ls.reduce((s, l) => s + l.net, 0));
  const vat = round(ls.reduce((s, l) => s + (l.vatTreatment === "normal" ? l.net * l.vatRate / 100 : 0), 0));
  serial++;
  return {
    id: `N${serial}`, company: "fs", supplierTaxId: "RO111", series: "A", number: String(1000 + serial),
    date: "2026-03-10", storno: false, net, vat, gross: round(net + vat), lines: ls, ...over,
  };
}
/** Booked months before the tested invoice, with different values, so that nothing looks like a duplicate. */
function history(...invoices) {
  const h = new History();
  invoices.forEach((i, n) => h.add({ ...i, date: `2025-${String(10 + (n % 3)).padStart(2, "0")}-0${1 + (n % 9)}` }));
  return h;
}
const threeRents = () => history(
  invoice([["Chirie ianuarie 2026", 101, RENT]]), invoice([["Chirie februarie 2026", 102, RENT]]), invoice([["Chirie martie 2026", 100, RENT]]));
const rule = (over = {}) => ({
  id: "R1", company: "fs", supplierTaxId: "111", active: true, kind: "text", text: "Chirie", target: RENT, vatTreatment: "normal", ...over,
});
const allReasons = p => [...p.reasons, ...p.lines.flatMap(l => l.reasons)];

test("three earlier invoices booked the same way make it green", () => {
  const p = propose(invoice([["CHIRIE aprilie 2026", 100]]), { history: threeRents() });
  assert.equal(p.status, "green");
  assert.deepEqual(p.lines[0], { target: RENT, source: "history", ruleId: null, reasons: [], goods: false });
});

test("the wording ignores case, accents, punctuation, numbers and month names", () => {
  assert.equal(normText("Închiriere spațiu, luna MARTIE 2026 (nr. 12)"), "INCHIRIERE SPATIU LUNA NR");
  assert.equal(normText("12/2026"), "");
  assert.equal(normTaxId("RO 123 456"), "123456");
  assert.equal(normTaxId("NL123B01"), "NL123B01");
});

test("the same wording at another supplier or at the other company counts for nothing", () => {
  for (const over of [{ supplierTaxId: "222" }, { company: "mag" }]) {
    const p = propose(invoice([["Chirie", 100]], over), { history: threeRents() });
    assert.equal(p.status, "yellow");
    assert.equal(p.lines[0].target, null);
  }
});

test("guard: new supplier, fewer than 3 earlier invoices", () => {
  const h = history(invoice([["Chirie", 101, RENT]]), invoice([["Chirie", 102, RENT]]));
  const p = propose(invoice([["Chirie", 100]]), { history: h });
  assert.equal(p.status, "yellow");
  assert.deepEqual(p.lines[0], { target: RENT, source: "tip", ruleId: null, reasons: ["new_supplier"], goods: false });
});

test("three lines of one invoice are not three invoices", () => {
  const h = history(invoice([["Chirie", 50, RENT], ["Chirie", 51, RENT], ["Chirie", 52, RENT]]));
  assert.deepEqual(propose(invoice([["Chirie", 100]]), { history: h }).lines[0].reasons, ["new_supplier"]);
});

test("guard: more than one possible product or account", () => {
  for (const other of [FUEL, { ...RENT, productId: "P-OTHER" }, { ...RENT, account: "611.02" }]) {
    const h = history(...[101, 102, 103].map(n => invoice([["Servicii", n, RENT]])), invoice([["Servicii", 104, other]]));
    const p = propose(invoice([["Servicii", 100]]), { history: h });
    assert.equal(p.status, "yellow");
    assert.deepEqual(p.lines[0].reasons, ["ambiguous"]);
    assert.equal(p.lines[0].source, "tip");
  }
});

test("a known supplier whose bookings are too few for a decision stays yellow", () => {
  const h = history(...[101, 102, 103].map(n => ({ ...invoice([["x", n, RENT]]), lines: [] })), invoice([["Chirie", 104, RENT]]));
  assert.deepEqual(propose(invoice([["Chirie", 100]]), { history: h }).lines[0].reasons, ["no_basis"]);
});

test("one yellow line keeps the whole invoice yellow", () => {
  const h = history(...[101, 102, 103].map(n => invoice([["Chirie", n, RENT], ["Diverse", 5, n === 103 ? FUEL : RENT, { vatRate: 11 }]])));
  const p = propose(invoice([["Chirie", 90], ["Diverse", 5, {}, { vatRate: 11 }]]), { history: h });
  assert.deepEqual(p.lines.map(l => l.reasons), [[], ["ambiguous"]]);
  assert.equal(p.status, "yellow");
});

test("guard: storno, by its flag or by a negative total", () => {
  for (const inv of [invoice([["Chirie", 100]], { storno: true }), invoice([["Chirie", -100]])]) {
    const p = propose(inv, { history: threeRents() });
    assert.equal(p.status, "yellow");
    assert.deepEqual(allReasons(p), ["storno"]);
  }
});

test("guard: fixed assets and works in progress, with a space in the account too", () => {
  for (const account of ["2131", "208", "231 .01"]) {
    const asset = { productId: "P-ASSET", account };
    const h = history(...[101, 102, 103].map(n => invoice([["Utilaj", n, asset]])));
    const p = propose(invoice([["Utilaj", 100]]), { history: h });
    assert.equal(p.status, "yellow");
    assert.deepEqual(allReasons(p), ["fixed_asset"]);
  }
});

test("guard: advance payment (409x)", () => {
  const h = history(...[101, 102, 103].map(n => invoice([["Avans marfa", n, { productId: "P-ADV", account: "4091" }]])));
  assert.deepEqual(allReasons(propose(invoice([["Avans marfa", 100]]), { history: h })), ["advance"]);
});

test("guard: unusual value, above 1.5 times the largest one so far", () => {
  assert.equal(propose(invoice([["Chirie", 153]]), { history: threeRents() }).status, "green"); // largest: 102
  assert.deepEqual(allReasons(propose(invoice([["Chirie", 153.01]]), { history: threeRents() })), ["outlier"]);
});

test("guard: totals that do not add up", () => {
  const good = invoice([["Chirie", 100]]);
  for (const over of [{ net: 100.02, gross: 121.02 }, { vat: 21.02, gross: 121.02 }, { gross: 121.02 }]) {
    assert.deepEqual(allReasons(propose({ ...good, ...over }, { history: threeRents() })), ["total_mismatch"]);
  }
});

test("guard: unknown or expired VAT rate", () => {
  assert.deepEqual(vatRatesOn("2025-07-31"), [0, 5, 9, 19]);
  assert.deepEqual(vatRatesOn("2025-08-01"), [0, 11, 21]);
  for (const vatRate of [19, 20]) {
    const p = propose(invoice([["Chirie", 100, {}, { vatRate }]]), { history: threeRents() });
    assert.equal(p.status, "yellow");
    assert.deepEqual(allReasons(p), ["unknown_vat"]);
  }
});

test("guard: reverse charge where it was normal so far", () => {
  const p = propose(invoice([["Chirie", 100, {}, { vatTreatment: "reverse" }]]), { history: threeRents() });
  assert.deepEqual(allReasons(p), ["vat_treatment"]);
});

test("guard: closed month", () => {
  const ctx = { history: threeRents(), closedMonths: ["2026-02"] };
  assert.equal(propose(invoice([["Chirie", 100]]), ctx).status, "green");
  assert.deepEqual(allReasons(propose(invoice([["Chirie", 100]], { date: "2026-02-28" }), ctx)), ["closed_month"]);
});

test("guard: a similar invoice is already booked", () => {
  const booked = { ...invoice([["Chirie", 100, RENT]]), series: "FF", number: "0077", date: "2026-03-10" };
  const h = threeRents();
  h.add(booked);
  const next = over => propose(invoice([["Chirie", 100]], over), { history: h });
  // same value within a week; same number with another date; same number written with another series
  for (const p of [next({ date: "2026-03-17" }), next({ series: "FF", number: "0077", date: "2026-05-02" }),
    next({ series: "", number: "77", date: "2026-05-02" })]) {
    assert.equal(p.status, "yellow");
    assert.deepEqual(allReasons(p), ["possible_duplicate"]);
    assert.deepEqual(p.matches, [booked.id]);
  }
  assert.equal(next({ date: "2026-03-18" }).status, "green");
  assert.equal(next({ series: "", number: "77", date: "2027-05-02" }).status, "green"); // numbering restarts yearly
  // the booked one is known to be some other invoice (a9dc716e): no question then
  const paired = propose(invoice([["Chirie", 100]], { date: "2026-03-17" }), { history: h, taken: new Set([booked.id]) });
  assert.deepEqual([paired.status, paired.matches], ["green", []]);
});

test("the same number, date and value means it is already in", () => {
  const h = threeRents();
  h.add({ ...invoice([["Chirie", 100, RENT]]), series: "FF", number: "0077" });
  const p = propose(invoice([["Chirie", 100]], { series: "ff-", number: "0077" }), { history: h });
  assert.equal(p.status, "already_in");
  assert.equal(p.matches.length, 1);
});

test("an invoice made out to someone else is not ours", () => {
  const ctx = { history: threeRents(), ownTaxId: "RO999" };
  assert.equal(propose(invoice([["Chirie", 100]], { buyerTaxId: "999" }), ctx).status, "green");
  assert.equal(propose(invoice([["Chirie", 100]], { buyerTaxId: "888" }), ctx).status, "wrong_company");
  assert.equal(propose(invoice([["Chirie", 100]], { buyerTaxId: "" }), ctx).status, "wrong_company");
});

test("an invoice without lines is never green", () => {
  assert.equal(propose(invoice([]), { history: threeRents() }).status, "yellow");
});

test("a rule decides where the past cannot, already on the second invoice", () => {
  const h = history(invoice([["Chirie", 100, FUEL]]));
  const p = propose(invoice([["Chirie mai", 100]]), { history: h, rules: [rule()] });
  assert.equal(p.status, "green");
  assert.deepEqual(p.lines[0], { target: RENT, source: "rule", ruleId: "R1", reasons: [], goods: false });
});

test("a rule works only while active, at its own company and supplier", () => {
  const h = () => history(invoice([["Chirie", 100, FUEL]]));
  for (const over of [{ active: false }, { company: "mag" }, { supplierTaxId: "222" }]) {
    assert.equal(propose(invoice([["Chirie", 100]]), { history: h(), rules: [rule(over)] }).lines[0].source, "tip");
  }
});

test("the guards stop a rule too", () => {
  const h = () => history(invoice([["Chirie", 100, RENT]]));
  const run = (inv, r = rule(), ctx = {}) => allReasons(propose(inv, { history: h(), rules: [r], ...ctx }));
  assert.deepEqual(run(invoice([["Chirie", -100]])), ["storno"]);
  assert.deepEqual(run(invoice([["Chirie", 151]])), ["outlier"]);
  assert.deepEqual(run(invoice([["Chirie", 100]], { gross: 1 })), ["total_mismatch"]);
  assert.deepEqual(run(invoice([["Chirie", 100]]), rule({ target: { productId: "P", account: "2131" } })), ["fixed_asset"]);
  assert.deepEqual(run(invoice([["Chirie", 100]]), rule({ target: { productId: "P", account: "4091" } })), ["advance"]);
  assert.deepEqual(run(invoice([["Chirie", 100]]), rule({ vatTreatment: "reverse" })), ["vat_treatment"]);
  assert.deepEqual(run(invoice([["Chirie", 100]]), rule(), { closedMonths: ["2026-03"] }), ["closed_month"]);
});

test("a wording rule comes before the supplier-wide rule", () => {
  const rules = [rule({ id: "ALL", kind: "supplier", text: undefined, target: FUEL }), rule()];
  const p = propose(invoice([["Chirie", 50], ["Altceva", 40]]), { history: threeRents(), rules });
  assert.deepEqual(p.lines.map(l => l.ruleId), ["R1", "ALL"]);
  assert.equal(p.status, "green");
});

test("a supplier-wide rule against an always different habit is a question", () => {
  const p = propose(invoice([["Chirie", 100]]), { history: threeRents(), rules: [rule({ kind: "supplier", text: undefined, target: FUEL })] });
  assert.deepEqual(p.lines[0].reasons, ["rule_conflict"]);
  assert.equal(p.status, "yellow");
});

test("a line whose text has no letters never matches a wording rule", () => {
  const p = propose(invoice([["123", 100]]), { history: history(invoice([["Chirie", 100, FUEL]])), rules: [rule({ text: "456" })] });
  assert.equal(p.lines[0].source, "tip");
});

test("a tip takes the account its product usually goes to, and stays a question", () => {
  const SHIP = { productId: "P-SHIP", account: "624.01" }, slip = { productId: "P-SHIP", account: "627.01" };
  const others = n => Array.from({ length: n }, (_, k) => invoice([["Transport", 50 + k, SHIP]], { supplierTaxId: "RO222" }));
  const tip = (...booked) => propose(invoice([["Livrare", 100]]), { history: history(...booked, invoice([["Livrare", 70, slip]])) });
  const p = tip(...others(9));
  assert.deepEqual(p.lines[0], { target: SHIP, source: "tip", ruleId: null, reasons: ["new_supplier"], goods: false });
  assert.equal(p.status, "yellow");
  assert.deepEqual(tip(...others(8)).lines[0].target, slip, "8 of 9 is not a habit yet");
  assert.deepEqual(tip(...others(2)).lines[0].target, slip, "nor are two invoices");
});

test("the usual account never touches what was always booked the same way", () => {
  const slip = { productId: "P-SHIP", account: "627.01" }, h = history(
    ...Array.from({ length: 40 }, (_, k) => invoice([["Transport", 50 + k, { productId: "P-SHIP", account: "624.01" }]], { supplierTaxId: "RO222" })),
    ...[70, 71, 72].map(n => invoice([["Livrare", n, slip]])));
  const p = propose(invoice([["Livrare", 71]]), { history: h });
  assert.deepEqual([p.lines[0].target, p.lines[0].source], [slip, "history"]);
});

test("goods suppliers handled in the webshop are only recognised", () => {
  const goods = rule({ kind: "webshop_goods", text: undefined, target: undefined });
  assert.equal(propose(invoice([["Trandafiri", 100]]), { history: threeRents(), rules: [goods] }).status, "webshop_goods");
});

test("19% passes only on a wording that was always booked as energy (6051)", () => {
  const old = { vatRate: 19 };
  const booked = account => history(...[101, 102, 100].map(v => invoice([["Energie electrica", v, { productId: "P-EN", account }]])));
  assert.equal(propose(invoice([["Energie electrica", 100, {}, old]]), { history: booked("6051") }).status, "green");
  assert.deepEqual(allReasons(propose(invoice([["Energie electrica", 100, {}, old]]), { history: booked("628.01") })), ["unknown_vat"]);
  assert.deepEqual(allReasons(propose(invoice([["Energie electrica", 100, {}, { vatRate: 9 }]]), { history: booked("6051") })), ["unknown_vat"]);
  // another wording of the same supplier, and a wording that did not always go to 6051
  assert.ok(allReasons(propose(invoice([["Penalitati", 100, {}, old]]), { history: booked("6051") })).includes("unknown_vat"));
  const mixed = booked("6051");
  mixed.add(invoice([["Energie electrica", 90, RENT]], { date: "2026-01-05" }));
  assert.ok(allReasons(propose(invoice([["Energie electrica", 100, {}, old]]), { history: mixed })).includes("unknown_vat"));
});

test("a storno is stopped by its own guard only, an old rate on it is no separate objection", () => {
  const h = threeRents();
  assert.deepEqual(allReasons(propose(invoice([["Chirie", -100, {}, { vatRate: 19 }]]), { history: h })), ["storno"]);
  assert.deepEqual(allReasons(propose(invoice([["Chirie", -100, {}, { vatRate: 20 }]]), { history: h })), ["storno", "unknown_vat"]);
});

test("guard: a series or number that does not fit in NEXUS", () => {
  const go = over => allReasons(propose(invoice([["Chirie", 100]], over), { history: threeRents() }));
  assert.deepEqual(go({ series: "ABCDEFGHIJ", number: "JB8W12GG-00081234567" }), []);
  assert.deepEqual(go({ series: "ABCDEFGHIJK" }), ["number_format"]);
  assert.deepEqual(go({ number: "123456789012345678901" }), ["number_format"]);
});

test("goods go to the webshop once its import entered the last ten invoices, until one is entered by hand", () => {
  const at = (n, viaWebshop) => invoice([["Rosa", 50 + n, RENT]], { viaWebshop, date: `2025-1${n % 3}-0${1 + (n % 9)}` });
  const h = new History();
  h.add(at(0, false));
  for (let n = 1; n < WEBSHOP_RUN; n++) h.add(at(n, true));
  assert.notEqual(propose(invoice([["Rosa", 55.5]]), { history: h }).status, "webshop_goods");
  h.add(at(10, true));
  assert.equal(propose(invoice([["Rosa", 55.5]]), { history: h }).status, "webshop_goods");
  h.add(at(11, false));
  assert.notEqual(propose(invoice([["Rosa", 55.5]]), { history: h }).status, "webshop_goods");
});

test("a rule made in the trial counts only in a trial, and there before the live one", () => {
  const live = rule({ id: "LIVE", target: FUEL }), trial = rule({ id: "TRIAL", trial: true });
  const h = threeRents(), inv = invoice([["Chirie", 100]]);
  assert.equal(propose(inv, { history: h, rules: [trial] }).lines[0].source, "history");
  assert.equal(propose(inv, { history: h, rules: [live, trial] }).lines[0].ruleId, "LIVE");
  assert.equal(propose(inv, { history: h, rules: [live, trial], trial: true }).lines[0].ruleId, "TRIAL");
  assert.equal(propose(inv, { history: h, rules: [live], trial: true }).lines[0].ruleId, "LIVE");
});

test("similar bookings: the three latest invoices, and every place the wording ever went to", () => {
  const h = new History(), named = { ...RENT, productName: "RENT" };
  [["2025-10-01", named], ["2025-11-01", named], ["2025-12-01", FUEL], ["2026-01-01", named]].forEach(([date, target], n) =>
    h.add(invoice([[`Chirie luna ${n + 1}`, 100 + n, target], [`Chirie luna ${n + 1}`, 10, target]], { id: `B${n}`, date })));
  const s = h.similar({ company: "fs", supplierTaxId: "111" }, invoice([["CHIRIE LUNA 9", 100]]).lines[0]);
  assert.deepEqual(s.latest.map(b => [b.invoiceId, b.productId]), [["B3", "P-RENT"], ["B2", "P-FUEL"], ["B1", "P-RENT"]]);
  assert.deepEqual([s.basis, s.placeCount, s.places.map(x => [x.productName, x.account, x.invoices, x.last])],
    ["text", 2, [["RENT", "628.01", 3, "2026-01-01"], ["", "6022.01", 1, "2025-12-01"]]]);
  // no such wording, or none at all: the supplier's bookings at the same rate, and it says so
  const other = h.similar({ company: "fs", supplierTaxId: "111" }, invoice([["Altceva", 100]]).lines[0]);
  assert.deepEqual([other.latest.length, other.basis, other.places], [3, "vat", s.places]);
  assert.equal(h.similar({ company: "fs", supplierTaxId: "111" }, invoice([["", 100]]).lines[0]).basis, "vat");
  assert.equal(h.similar({ company: "fs", supplierTaxId: "111" }, { ...invoice([["", 100]]).lines[0], vatRate: 11 }).basis, "supplier");
  assert.deepEqual(h.similar({ company: "fs", supplierTaxId: "999" }, invoice([["Chirie", 100]]).lines[0]), { latest: [], basis: null, places: [], placeCount: 0 });
});

test("the places: ten at most, on equal counts the latest first, the last date is the invoice's and not the order of entry", () => {
  const h = new History();
  for (let n = 1; n <= 12; n++) h.add(invoice([["Diverse", 100 + n, { productId: `P${n}`, account: "3028" }]], { id: `B${n}`, date: `2026-01-${String(n).padStart(2, "0")}` }));
  h.add(invoice([["Diverse", 50, { productId: "P1", account: "3028" }]], { id: "LATE", date: "2025-12-15" })); // entered last, dated first
  const s = h.similar({ company: "fs", supplierTaxId: "111" }, invoice([["Diverse", 9]]).lines[0]);
  assert.deepEqual([s.placeCount, s.places.length], [12, 10]);
  assert.deepEqual(s.places.slice(0, 3).map(x => [x.productId, x.invoices, x.last]), [["P1", 2, "2026-01-01"], ["P12", 1, "2026-01-12"], ["P11", 1, "2026-01-11"]]);
});

// ── Goods (371): not a question ──────────────────────────────
const FLOWER = { productId: "P-ROSE", account: "371.01" }, VASE = { productId: "P-VASE", account: "371 .02" }, FREIGHT = { productId: "P-TR", account: "624" };
const goodsHistory = (...extra) => history(invoice([["", 101, FLOWER]]), invoice([["", 102, VASE], ["Trandafiri", 5, FLOWER]]), invoice([["", 103, FLOWER]]), ...extra);
const goodsOf = (lines, ctx, over) => { const p = propose(invoice(lines, over), ctx); return [p.status, p.lines.map(l => l.goods), p.reasons.includes("goods")]; };

test("a supplier always booked on 371, whatever the product: the whole invoice is goods, a storno too", () => {
  assert.deepEqual(goodsOf([["", 100], ["Lalele", 20]], { history: goodsHistory() }), ["webshop_goods", [true, true], true]);
  assert.deepEqual(goodsOf([["", -100]], { history: goodsHistory() }), ["webshop_goods", [true], true]);
});
test("goods stay a question at a new supplier and at one that was booked elsewhere too", () => {
  assert.equal(goodsOf([["", 100]], { history: history(invoice([["", 101, FLOWER]]), invoice([["", 102, FLOWER]])) })[0], "yellow");
  assert.deepEqual(goodsOf([["", 100]], { history: goodsHistory(invoice([["", 30, RENT]])) }), ["yellow", [false], false]);
  assert.equal(goodsOf([["", 100]], { history: goodsHistory() }, { company: "mag" })[0], "yellow");
});
test("the rounding line of the NEXUS import does not spoil the supplier, and is not goods itself", () => {
  const rounding = "Diferente calcul zecimale import eFactura din SPV";
  const h = goodsHistory(invoice([["", 50, FLOWER], [rounding, 0.01, { productId: "P-R", account: "473.01" }]]));
  assert.deepEqual(goodsOf([["", 100]], { history: h }), ["webshop_goods", [true], true]);
  assert.deepEqual(goodsOf([["", 100], [rounding, 0.01]], { history: goodsHistory() }), ["yellow", [true, false], false]);
});
test("mixed invoice: the wording decides, and only the other lines count", () => {
  const h = history(...[1, 2, 3].map(n => invoice([["Trandafiri", 100 + n, FLOWER], ["Transport", 20 + n, FREIGHT]])));
  assert.deepEqual(goodsOf([["Trandafiri", 101.5], ["Transport", 21.5]], { history: h }), ["green", [true, false], false]);
  assert.deepEqual(goodsOf([["Trandafiri", 101.5], ["Ambalaj", 21.5]], { history: h }), ["yellow", [true, false], false]);
  // roses always went to 371, but to several products: no question for a goods line
  h.add(invoice([["Trandafiri", 90, VASE]], { date: "2025-12-20" }));
  assert.deepEqual(goodsOf([["Trandafiri", 101.5], ["Transport", 21.5]], { history: h })[0], "green");
  assert.equal(goodsOf([["Transport", 21.5]], { history: h })[1][0], false);
});
test("rules: 371 for a wording or a supplier is goods, another account is not, and a wording booked elsewhere stays out", () => {
  const goods = rule({ kind: "webshop_goods", text: undefined, target: undefined }), h = threeRents();
  assert.deepEqual(goodsOf([["Trandafiri", 60], ["Chirie", 40]], { history: h, rules: [goods] }), ["green", [true, false], false]);
  assert.equal(goodsOf([["", 100]], { history: goodsHistory(invoice([["", 30, RENT]])), rules: [goods] })[0], "webshop_goods");
  assert.equal(goodsOf([["Lalele", 100]], { history: h, rules: [rule({ text: "Lalele", target: FLOWER })] })[0], "webshop_goods");
  assert.equal(goodsOf([["Lalele", 100]], { history: h, rules: [rule({ kind: "supplier", text: undefined, target: FLOWER })] })[0], "webshop_goods");
  assert.equal(goodsOf([["Trandafiri", 100]], { history: goodsHistory(), rules: [rule({ text: "Trandafiri", target: RENT })] })[1][0], false);
  assert.equal(goodsOf([["Lalele", 100]], { history: goodsHistory(), rules: [goods, rule({ kind: "supplier", text: undefined, target: RENT })] })[1][0], false);
  assert.equal(goodsOf([["Lalele", 100]], { history: goodsHistory(), rules: [{ ...goods, active: false }, { ...rule({ target: RENT }), text: "Lalele", active: false }] })[0], "webshop_goods");
});
test("webshop suppliers keep their own mark, and an invoice that is already in stays that", () => {
  const h = new History();
  for (let n = 0; n < WEBSHOP_RUN; n++) h.add(invoice([["Rosa", 50 + n, FLOWER]], { viaWebshop: true, date: `2025-1${n % 3}-0${1 + (n % 9)}` }));
  assert.deepEqual(goodsOf([["Rosa", 55.5]], { history: h }), ["webshop_goods", [true], false]);
  const inv = invoice([["", 77, FLOWER]]), g = goodsHistory(); g.add(inv);
  assert.equal(propose(inv, { history: g }).status, "already_in");
});
