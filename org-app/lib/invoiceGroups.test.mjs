import { test } from "node:test";
import assert from "node:assert/strict";
import { groupOf, lineKind } from "./invoiceGroups.ts";

const ROUNDING = "DIFERENTE CALCUL ZECIMALE IMPORT EFACTURA 0.01";
const tip = (account, more = {}) => ({ account, green: false, reasons: ["ambiguous"], ...more });
const goods = { account: "371.01", green: false, reasons: ["goods"] };
const green = account => ({ account, green: true, reasons: [] });
const none = { account: null, green: false, reasons: ["new_supplier"] };

/** lines: a proposal, or [proposal, { text, decided }]. */
function group(status, ...lines) {
  const data = { proposals: new Map(), decisions: new Map() };
  const inv_lines = lines.map((l, k) => {
    const [p, o = {}] = Array.isArray(l) ? l : [l];
    if (p) data.proposals.set(String(k), p);
    if (o.decided) data.decisions.set(String(k), {});
    return { id: String(k), text: o.text ?? "" };
  });
  return groupOf({ status, inv_lines }, data);
}
const rounding = [tip("473.01"), { text: ROUNDING }], done = p => [p, { decided: true }];

test("goods tips only: probably goods, with any 371 sub-account and beside sure goods", () => {
  assert.equal(group("yellow", tip("371.02.02")), "probable");
  assert.equal(group("yellow", tip("371"), goods, tip("371.01", { reasons: ["storno", "new_supplier"] })), "probable");
});
test("a green 371 is probably goods, never green", () => {
  assert.equal(group("green", green("371.01")), "probable");
  assert.equal(group("green", green("371.01"), green("628.01")), "green");
});
test("one line that is not goods keeps the invoice a question", () => {
  assert.equal(group("yellow", tip("371.01"), tip("628.01")), "open");
  assert.equal(group("yellow", tip("371.01"), none), "open");
  assert.equal(group("yellow", tip("371.01"), green("628.01")), "open");
  assert.equal(group("yellow", tip("3711")), "probable"); // a 371 sub-account written without the dot
  assert.equal(group("yellow", tip("381")), "open");
});
test("no tip stays a question", () => {
  assert.equal(group("yellow", none), "open");
  assert.equal(group("new", null), "open");
  assert.equal(group("yellow"), "open");
});
test("the rounding line of the NEXUS import never asks", () => {
  assert.equal(group("yellow", goods, rounding), "probable");
  assert.equal(group("yellow", green("628.01"), rounding), "green");
  assert.equal(group("yellow", tip("628.01"), rounding), "open");
  assert.equal(group("yellow", done(tip("628.01")), rounding), "done");
  assert.equal(group("yellow", rounding), "open"); // nothing else on it: let a person look
});
test("decided: when only goods and rounding are left; a goods tip is still probable", () => {
  assert.equal(group("yellow", done(tip("628.01")), goods), "done");
  assert.equal(group("yellow", done(tip("628.01")), tip("371.01")), "probable");
  assert.equal(group("yellow", done(tip("628.01")), tip("624")), "open");
  assert.equal(group("decided", done(none)), "done");
});
test("what needs no proposal stays where it was", () => {
  for (const s of ["webshop_goods", "already_in", "wrong_company", "rejected", "unreadable"]) assert.equal(group(s, tip("371.01")), "other");
});
test("a decision wins over everything the machine says about the line", () => {
  const data = { proposals: new Map([["a", goods]]), decisions: new Map([["a", {}]]) };
  assert.equal(lineKind({ id: "a", text: ROUNDING }, data), "decided");
});
