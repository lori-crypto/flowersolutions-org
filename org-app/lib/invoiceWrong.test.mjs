// Invented data. Run: node --test lib/invoiceWrong.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { wrongLines, wrongMonths, offerAccount, sameMarked, isAccount } from "./invoiceWrong.ts";
import { groupOf, lineKind, waiting, differs } from "./invoiceGroups.ts";

// invoices: [doc_date, ...lines]; line: { a: booked account, p: product, t: text, d: decided account, dp: decided product, m: mark, c: its correct account, o: proposed account }
function make(...invoices) {
  const data = { invoices: [], proposals: new Map(), decisions: new Map(), marks: new Map(), usual: new Map(), rules: [] };
  invoices.forEach(([doc_date, ...lines], i) => data.invoices.push({
    id: "i" + i, doc_date, status: "yellow", inv_lines: lines.map((l, k) => {
      const id = i + "." + k, p = l.p ?? "P", t = l.t ?? "";
      data.proposals.set(id, { product_id: l.o ? p : null, account: l.o ?? null, green: false, reasons: [], similar_to: l.a ? { booked: { product_id: p, product_name: p, account: l.a } } : {} });
      if (l.d) data.decisions.set(id, { product_id: l.dp ?? p, account: l.d });
      if (l.m) data.marks.set(id, { line_id: id, verdict: l.m, correct_account: l.c ?? null, product_id: p, product_name: p, booked_account: l.was ?? l.a });
      return { id, text: t, text_norm: t.toUpperCase(), net: 100, vat_treatment: "normal" };
    }),
  }));
  return data;
}
const show = data => Object.fromEntries([...wrongLines(data)].map(([id, w]) => [id, [w.state, w.booked.account, String(w.correct), ...(w.basis ? [w.basis.n + "/" + w.basis.all] : [])].join(" ")]));
const times = (n, l) => Array.from({ length: n }, () => ["2026-01-10", l]);

test("a decision counts only when its account is another one", () => {
  assert.deepEqual(show(make(["2026-11-02", { a: "627", d: "624" }, { a: "624", d: "624", dp: "Q", p: "X" }, { a: "628", p: "Y" }, { d: "624", p: "Z" }])), { "0.0": "decided 627 624" });
});
test("a mark: with or without the right account, undone, and gone once it was corrected in NEXUS", () => {
  assert.deepEqual(show(make(["2026-11-02", { a: "627", m: "wrong", c: "624", p: "A" }, { a: "627", m: "wrong", p: "B" }, { a: "627", m: "undone", p: "C" }, { a: "627", m: "fine", p: "D" }])),
    { "0.0": "marked 627 624", "0.1": "marked 627 null" });
  assert.deepEqual(show(make(["2026-11-02", { a: "624", was: "627", m: "wrong", c: "624" }])), {});
  assert.deepEqual(show(make(["2026-11-02", { a: "627", m: "wrong", d: "624" }, { a: "627", m: "wrong", d: "627", p: "B" }])), { "0.0": "marked 627 624", "0.1": "marked 627 null" });
  assert.deepEqual(show(make(["2026-11-02", { a: "371.01", m: "wrong", c: "628" }])), { "0.0": "marked 371.01 628" }, "goods too, when the person says so");
});
test("a suspicion: the product usually goes elsewhere, on 5 other invoices and 80%", () => {
  const odd = ["2026-11-02", { a: "627" }];
  assert.deepEqual(show(make(...times(4, { a: "624" }), odd)), {});
  assert.deepEqual(show(make(...times(5, { a: "624" }), odd)), { "5.0": "check 627 624 5/5" });
  assert.deepEqual(show(make(...times(8, { a: "624" }), ["2026-02-01", { a: "628" }], ["2026-02-01", { a: "628" }], odd)), { "8.0": "check 628 624 8/10", "9.0": "check 628 624 8/10", "10.0": "check 627 624 8/10" });
  assert.deepEqual(show(make(...times(7, { a: "624" }), ["2026-02-01", { a: "628" }], ["2026-02-01", { a: "628" }], odd)), {}, "7 of 9 is under 80%");
  assert.deepEqual(show(make(["2026-01-10", ...Array(9).fill({ a: "624" })], odd)), {}, "nine lines of one invoice are one");
  assert.deepEqual(show(make(...times(9, { a: "624" }), ["2026-11-02", { a: "371.01" }, { a: "473.01", t: "DIFERENTE CALCUL ZECIMALE IMPORT EFACTURA 0.01" }])), {}, "goods and rounding never");
  for (const said of [{ m: "fine" }, { d: "627" }]) assert.deepEqual(show(make(...times(9, { a: "624" }), ["2026-11-02", { a: "627", ...said }])), {}, "the person has seen it");
  assert.deepEqual(show(make(...times(9, { a: "624" }), ["2026-11-02", { a: "627", m: "undone" }])), { "9.0": "check 627 624 9/9" });
});
test("one marked line brings up the same product on the same account, and the habit itself may be wrong", () => {
  assert.deepEqual(show(make(["2026-11-02", { a: "627", m: "wrong", c: "624" }], ["2026-10-02", { a: "627" }, { a: "628" }, { a: "627", p: "Q" }], ["2026-09-02", { a: "627", m: "fine" }])), { "0.0": "marked 627 624", "1.0": "check 627 624" });
  assert.deepEqual(show(make(["2026-11-02", { a: "627", m: "wrong" }], ["2026-10-02", { a: "627" }])), { "0.0": "marked 627 null", "1.0": "check 627 null" });
  assert.deepEqual(show(make(["2026-11-02", { a: "627", d: "624", dp: "OTHER" }], ["2026-10-02", { a: "627" }])), { "0.0": "decided 627 624" }, "there the product was wrong too");
  const s = show(make(...times(6, { a: "627" }), ["2026-11-02", { a: "627", m: "wrong", c: "624" }], ["2026-11-03", { a: "624" }]));
  assert.ok(!("7.0" in s), "the one that is right is not suspected"); assert.equal(Object.values(s).filter(x => x === "check 627 624").length, 6);
});
test("the account to offer: the product's usual one, else the machine's, else nothing", () => {
  const d = make(["2026-11-02", { a: "627", o: "628" }, { a: "627", p: "Q" }]), at = (id, p = "P") => offerAccount(id, d, { booked: { product_id: p, account: "627" }, correct: null });
  assert.deepEqual([at("0.0"), at("0.1", "Q")], ["628", ""]);
  d.usual.set("P", "624"); assert.equal(at("0.0"), "624");
  d.usual.set("P", "627"); assert.equal(at("0.0"), "628", "the usual one is the one it is on");
  assert.deepEqual(["624", "624.01", "62", "624a", "=1+1", ""].map(isAccount), [true, true, false, false, false, false]);
});
test("lines marked together: same text, same booking, same mark", () => {
  const L = { a: "627", t: "Transport" }, d = make(["2026-11-02", L, L, { ...L, a: "624" }, { ...L, t: "Altceva" }, { ...L, m: "wrong" }, { ...L, m: "wrong" }, { ...L, m: "wrong", c: "624" }, { ...L, d: "627" }, { ...L, d: "624" }, { a: "627" }, { a: "627" }, { ...L, m: "undone" }]);
  const lines = d.invoices[0].inv_lines, of = k => sameMarked(lines[k], lines, d).map(l => +l.id.slice(2));
  assert.deepEqual([of(0), of(4), of(6), of(8), of(9), of(2)], [[1, 7, 11], [5], [], [], [], []]);
});
test("the product was wrong too: decided or marked, and the pair is not carried over to other lines", () => {
  const right = d => Object.fromEntries([...wrongLines(d)].map(([id, w]) => [id, [w.state, w.product?.id, w.correct].join()]));
  const other = ["2026-10-02", { a: "627" }];
  for (const [said, is] of [[{ d: "624", dp: "Q" }, "decided,Q,624"], [{ m: "wrong", c: "624", d: "624", dp: "Q" }, "marked,Q,624"], [{ m: "wrong", d: "624", dp: "Q" }, "marked,Q,624"], [{ m: "wrong", d: "627", dp: "Q" }, "marked,Q,"]])
    assert.deepEqual(right(make(["2026-11-02", { a: "627", ...said }], other)), { "0.0": is }, "only itself: " + is);
  for (const said of [{ d: "624" }, { m: "wrong", c: "624", d: "624" }])
    assert.equal(right(make(["2026-11-02", { a: "627", ...said }], other))["1.0"], "check,,624", "the same product: carried over as before");
  assert.deepEqual(right(make(["2026-11-02", { a: "627", m: "undone", d: "627", dp: "Q" }], other)), {}, "only the product was wrong: not on this list");
  const d = make(["2026-11-02", { a: "627", m: "wrong", d: "627", dp: "Q" }]); d.usual.set("P", "624").set("Q", "605");
  assert.equal(offerAccount("0.0", d, wrongLines(d).get("0.0")), "605", "the usual account of the right product");
});
test("marked lines with another right product do not go together", () => {
  const M = { a: "627", t: "Transport", m: "wrong", c: "624" }, d = make(["2026-11-02", M, { ...M, d: "624", dp: "Q" }, { ...M, d: "627" }, { ...M, d: "624", dp: "Q" }]);
  const lines = d.invoices[0].inv_lines, of = k => sameMarked(lines[k], lines, d).map(l => +l.id.slice(2));
  assert.deepEqual([of(0), of(1)], [[2], [3]]);
});
test("a marked line waits for nothing, and its invoice goes where the other lines put it", () => {
  const see = (...lines) => { const d = make(["2026-11-02", ...lines]), i = d.invoices[0]; return [groupOf(i, d), waiting(i, d), lineKind(i.inv_lines[0], d), differs(i.inv_lines[0], d)].join(" "); };
  const M = { a: "627", o: "628", m: "wrong" };
  assert.deepEqual([see(M), see(M, { a: "628" }), see(M, { a: "371.01" }), see(M, { a: "628", d: "628" }), see({ ...M, m: "undone" }), see({ ...M, m: "fine" })],
    ["done 0 marked false", "open 1 marked false", "goods 0 marked false", "done 0 marked false", "open 1 question true", "open 1 question true"]);
});
test("by month: only what the person said is in the sum", () => {
  const d = make(["2026-10-31", { a: "627", m: "wrong" }, { a: "627", m: "wrong", p: "Q" }], ["2026-11-01", { a: "627" }, { a: "1", p: "X", d: "2" }], ["2026-11-05", { a: "5", p: "Y" }]);
  assert.deepEqual(wrongMonths(d.invoices, wrongLines(d)).map(m => [m.month, m.invoices.size, m.sure, m.check, m.net, m.rows.length]), [["2026-11", 1, 1, 1, 100, 2], ["2026-10", 1, 2, 0, 200, 2]]);
  const none = make(["2026-11-01", { a: "627", d: "624" }]); none.marks = null; // sql/58 not run
  assert.deepEqual(show(none), { "0.0": "decided 627 624" });
});
