// Invented data. Run: node --test lib/invoiceGroups.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { groupOf, entryMonth, lineKind, isMissed, differs, waiting, sameAs, asBooked, allBooked, tellApart } from "./invoiceGroups.ts";

const ROUNDING = "DIFERENTE CALCUL ZECIMALE IMPORT EFACTURA 0.01";
const real = (account, product_id = "P1") => ({ product_id, product_name: "X", account });
// what the machine said (account or null) and how it was really booked (undefined: stored before that was kept)
const line = (account, booked, more = {}) => ({
  product_id: account && "P1", account, green: false, reasons: ["ambiguous"],
  similar_to: booked ? { booked: typeof booked === "string" ? real(booked) : booked } : {}, ...more,
});
const sure = booked => line("371.01", booked, { reasons: ["goods"] });
const green = (account, booked) => line(account, booked, { green: true, reasons: [] });

// lines: a proposal, or [proposal, { text, decided }]
function invoice(status, ...lines) {
  const data = { proposals: new Map(), decisions: new Map() };
  const inv_lines = lines.map((l, k) => {
    const [p, o = {}] = Array.isArray(l) ? l : [l];
    if (p) data.proposals.set(String(k), p);
    if (o.decided) data.decisions.set(String(k), typeof o.decided === "object" ? o.decided : { product_id: "P1", account: "628.01" });
    return { id: String(k), text: o.text ?? "" };
  });
  return [{ status, inv_lines }, data];
}
const group = (...a) => groupOf(...invoice(...a));
const missed = (...a) => isMissed(...invoice(...a));
const off = (p, o) => { const [i, d] = invoice("yellow", [p, o]); return differs(i.inv_lines[0], d); };
const rounding = [line("473.01", "473.01"), { text: ROUNDING }], done = p => [p, { decided: true }];

test("really booked as goods: on the goods list, marked when the machine would have asked", () => {
  for (const said of [null, "371.01", "473.01"]) {
    assert.equal(group("yellow", line(said, "371.02.02")), "goods");
    assert.equal(missed("yellow", line(said, "371.02.02")), true);
  }
  assert.deepEqual([group("webshop_goods", sure("371.01")), missed("webshop_goods", sure("371.01"))], ["goods", false]);
  assert.deepEqual([group("yellow", sure("371.01"), rounding), missed("yellow", sure("371.01"), rounding)], ["goods", false]);
  assert.deepEqual([group("yellow", sure("371.01"), line(null, "371.01")), missed("yellow", sure("371.01"), line(null, "371.01"))], ["goods", true]);
});
test("a green 371 is goods and was not missed; a green one really booked elsewhere stays green and differs", () => {
  assert.deepEqual([group("green", green("371.01", "371.01")), missed("green", green("371.01", "371.01"))], ["goods", false]);
  assert.deepEqual([group("green", green("371.01", "628.01")), off(green("371.01", "628.01"))], ["green", true]);
});
test("a tip to 371 alone does not make it goods", () => {
  assert.equal(group("yellow", line("371.01", "473.01")), "open");
  assert.equal(group("yellow", line("371.01")), "open");
});
test("mixed invoice: the goods line asks nothing, the others decide", () => {
  assert.equal(group("yellow", line(null, "371.01"), line("628.01", "628.01")), "open");
  assert.equal(group("yellow", line(null, "371.01"), green("628.01", "628.01")), "green");
  assert.equal(group("yellow", line(null, "371.01"), done(line("628.01", "628.01"))), "done");
  assert.equal(missed("yellow", line(null, "371.01"), line("628.01", "628.01")), false);
});
test("the rounding line of the NEXUS import never asks", () => {
  assert.equal(group("yellow", green("628.01", "628.01"), rounding), "green");
  assert.equal(group("yellow", line("628.01", "628.01"), rounding), "open");
  assert.equal(group("yellow", done(line("628.01", "628.01")), rounding), "done");
  assert.equal(group("yellow", rounding), "open"); // nothing else on it: let a person look
});
test("months stored before the real booking was kept still work", () => {
  assert.equal(group("yellow", null), "open");
  assert.equal(group("yellow"), "open");
  assert.equal(group("yellow", sure(), rounding), "goods");
  assert.equal(group("green", green("371.01")), "goods");
  assert.equal(group("green", green("628.01")), "green");
  assert.equal(off(line("628.01")), false);
});
test("what was never up for a decision, and what is decided", () => {
  for (const s of ["already_in", "wrong_company", "rejected", "unreadable"]) assert.equal(group(s, line("371.01", "371.01")), "other");
  assert.equal(group("decided", done(line(null, "371.01"))), "done");
  const [i, d] = invoice("yellow", [sure("371.01"), { text: ROUNDING, decided: true }]);
  assert.equal(lineKind(i.inv_lines[0], d), "decided");
});
test("differs: another account or product, but goods against goods is the same", () => {
  assert.equal(off(line("628.01", "628.01")), false);
  assert.equal(off(line("628.01", "624")), true);
  assert.equal(off(line("628.01", real("628.01", "P2"))), true);
  assert.equal(off(line("371.01", real("371.02.02", "P2"))), false);
  assert.equal(off(line("371.01", "473.01")), true);
  assert.equal(off(line(null, "624")), false); // no proposal, nothing to compare
  assert.equal(off(...rounding), false);
  assert.equal(off(sure("628.01")), true);
  assert.equal(off(line("628.01", "371.01", { reasons: ["goods"] })), false); // said to be goods, and it was
  assert.equal(off(line("628.01", "628.01"), { decided: { product_id: "P1", account: "624" } }), true); // the decision counts, not the proposal
  assert.equal(off(line("624", "628.01"), { decided: true }), false);
});

test("waiting: questions and unapproved green lines, never goods, rounding, decided lines or an invoice that was not asked", () => {
  const n = (...a) => waiting(...invoice(...a));
  assert.equal(n("yellow", line("628.01"), green("628.01", "628.01"), sure("371.01"), rounding, done(line("628.01"))), 2);
  assert.equal(n("yellow", line("628.01", "371.01")), 0, "missed goods");
  assert.equal(n("new", null), 1, "no proposal at all");
  assert.equal(n("green", done(green("628.01"))), 0);
  for (const s of ["decided", "webshop_goods", "already_in", "rejected"]) assert.equal(n(s, line("628.01")), 0, s);
});

test("sameAs: the same wording, VAT and proposal; never empty texts, decided lines or goods", () => {
  const tip = line("628.01"), rows = [
    [tip, "CHIRIE"], [tip, "CHIRIE"], [green("628.01"), "CHIRIE"], [line("611.02"), "CHIRIE"], [line("628.01", null, { product_id: "P2" }), "CHIRIE"],
    [null, "CHIRIE"], [tip, "CHIRIE", "reverse"], [tip, "TRANSPORT"], [tip, "CHIRIE", "normal", true], [sure("371.01"), "CHIRIE"], [tip, ""], [tip, ""], [tip, " "], [tip, " "],
  ];
  const data = { proposals: new Map(), decisions: new Map() };
  const lines = rows.map(([p, text_norm, vat_treatment = "normal", decided], k) => {
    if (p) data.proposals.set(String(k), p);
    if (decided) data.decisions.set(String(k), { product_id: "P1", account: "628.01" });
    return { id: String(k), text: text_norm, text_norm, vat_treatment };
  });
  const same = (k, by) => sameAs(lines[k], lines, data, by).map(l => +l.id);
  assert.deepEqual(same(0, "offer"), [1, 2]);
  assert.deepEqual(same(0, "text"), [1, 2, 3, 4, 5]);
  assert.deepEqual([same(3, "offer"), same(4, "offer"), same(6, "text"), same(7, "text")], [[], [], [], []]);
  assert.deepEqual([same(5, "offer"), same(5, "text")], [[], [0, 1, 2, 3, 4]], "no proposal: nothing to say yes to, but one choice serves all");
  for (const k of [8, 9, 10, 11, 12, 13]) assert.deepEqual([same(k, "offer"), same(k, "text")], [[], []], "line " + k);
});

test("as it was booked: only on waiting lines with a product and an account; the whole invoice only when every one has it", () => {
  const all = (...a) => { const [i, d] = invoice(...a); return allBooked(i, d).map(l => +l.id); };
  const none = line(null, "624"), one = (p, o) => { const [i, d] = invoice("yellow", [p, o]); return asBooked(i.inv_lines[0], d)?.account ?? null; };
  assert.deepEqual([one(none), one(line("628.01", "624")), one(green("624", "624"))], ["624", "624", "624"]);
  assert.deepEqual([one(line("628.01")), one(line(null, real("624", ""))), one(line(null, real("")))], [null, null, null]);
  assert.deepEqual([one(...done(none)), one(line(null, "371.01")), one(sure("371.01")), one(...rounding)], [null, null, null, null]);
  assert.deepEqual(all("yellow", none, line("628.01", "611"), green("628.01", "628.01"), sure("371.01"), line(null, "371.01"), rounding, done(none)), [0, 1, 2]);
  assert.deepEqual([all("yellow", none, line("628.01")), all("decided", none), all("yellow", done(none))], [[], [], []]);
});

test("sameAs by the real booking", () => {
  const p = [line(null, "624"), line("628.01", "624"), line(null, "611"), line(null), line(null, real("624", "P2")), line(null, "371.01")];
  const data = { proposals: new Map(p.map((x, k) => [String(k), x])), decisions: new Map() };
  const lines = p.map((_, k) => ({ id: String(k), text: "X", text_norm: "X", vat_treatment: "normal" }));
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(k => sameAs(lines[k], lines, data, "booked").map(l => +l.id)), [[1], [0], [], [], [], []]);
});

test("tellApart: the account, else the product's name, else its number", () => {
  const c = (product_id, name, account) => ({ product_id, name, account }), long = "Servicii de transport international ";
  assert.deepEqual(tellApart(c("1", "A", "627"), c("1", "A", "624")), ["627", "624"]);
  assert.deepEqual(tellApart(c("1", "Curier", "624"), c("2", "Transport", "624")), ["Curier", "Transport"]);
  assert.deepEqual(tellApart(c("1", "Curier", "624"), c("2", long, "624")), ["Curier", "Servicii de transport internati…"]);
  assert.deepEqual(tellApart(c("1", long + "A", "624"), c("2", long + "B", "624")), ["1", "2"]);
  assert.deepEqual([tellApart(c("1", null, "624"), c("2", "B", "624")), tellApart(c("1", " ", "624"), c("2", "B", "624"))], [["1", "2"], ["1", "2"]]);
});

test("the month of entry, not of the date; by the date until it is stored", () => {
  const inv = { doc_date: "2026-10-31", inv_lines: [{ id: "a" }, { id: "b" }] }, on = booked => ({ proposals: new Map([["b", { similar_to: { booked } }]]) });
  assert.equal(entryMonth(inv, on({ ...real("611"), entered: "2026-11-03" })), "2026-11");
  assert.equal(entryMonth(inv, on(real("611"))), "2026-10");
  assert.equal(entryMonth({ ...inv, inv_lines: [] }, on(null)), "2026-10");
});
