// Invented data. Run: node --test lib/invoiceDecide.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { correctEach, decideEach } from "./invoiceDecide.ts";

const L = (...ids) => ids.map(id => ({ id }));
/** A little database: what is decided, in what order, which line carried the rule, and the line that fails. */
function db(taken = [], failOn = null) {
  const s = { taken: new Set(taken), log: [], open: 0, failOn };
  s.now = async () => [...s.taken];
  s.one = async (l, last) => {
    assert.equal(++s.open, 1, "never two at the same time");
    await new Promise(r => setTimeout(r, 1));
    s.open--;
    if (l.id === s.failOn) throw new Error("no network");
    s.taken.add(l.id); s.log.push(l.id + (last ? "*" : ""));
  };
  return s;
}

test("one after the other, the last one carries the rule", async () => {
  const d = db();
  assert.deepEqual(await decideEach(L("a", "b", "c"), d.now, d.one), { saved: 3, skipped: 0, left: 0 });
  assert.deepEqual(d.log, ["a", "b", "c*"]);
});

test("an error in the middle: how many went, and pressing again does the rest only", async () => {
  const d = db([], "b");
  assert.deepEqual(await decideEach(L("a", "b", "c"), d.now, d.one), { saved: 1, skipped: 0, left: 2, error: "no network" });
  d.failOn = null;
  assert.deepEqual(await decideEach(L("b", "c"), d.now, d.one), { saved: 2, skipped: 0, left: 0 });
  assert.deepEqual(d.log, ["a", "b", "c*"]);
});

test("what somebody else decided meanwhile is not overwritten, and the rule still goes with a line that is saved", async () => {
  const d = db(["a", "c"]);
  assert.deepEqual(await decideEach(L("a", "b", "c"), d.now, d.one), { saved: 1, skipped: 2, left: 0 });
  assert.deepEqual(d.log, ["b*"]);
});

test("changing a decided line is wanted, the others stay protected", async () => {
  const d = db(["a", "c"]);
  assert.deepEqual(await decideEach(L("a", "c"), d.now, d.one, "c"), { saved: 1, skipped: 1, left: 0 });
  assert.deepEqual(d.log, ["c*"]);
});

const Q = { product_id: "Q", account: "624" };
/** The same with marks. `decided`: line -> [decision id, product, account]; `fail`: the line that fails, or "mark". */
function marked(decided = {}, fail = null) {
  const s = { d: new Map(Object.entries(decided).map(([l, [id, product_id, account]]) => [l, { id, product_id, account }])), marks: [], log: [], fail };
  let id = 100;
  s.go = (lines, rule = false, seen = s.d) => correctEach(L(...lines), Q, rule, new Map(seen), async () => new Map(s.d), async (l, last) => {
    if (l.id === s.fail) throw new Error("no network");
    s.d.set(l.id, { id: id++, ...Q }); s.log.push(l.id + (last ? "*" : ""));
  }, async ls => { if (s.fail === "mark") throw new Error("no network"); s.marks.push(ls.map(l => l.id).join("")); });
  return s;
}
test("marked lines: the decisions one by one, then all the marks at once; an earlier decision on the screen is replaced", async () => {
  const s = marked({ b: [1, "P", "627"] });
  assert.deepEqual(await s.go(["a", "b", "c"], true), { saved: 3, skipped: 0, left: 0 });
  assert.deepEqual([s.log, s.marks], [["a", "b", "c*"], ["abc"]]);
});
test("marked lines: broken off between the decisions, the next press does the rest and marks every line", async () => {
  const s = marked({}, "b");
  assert.deepEqual(await s.go(["a", "b", "c"]), { saved: 1, skipped: 0, left: 2, error: "no network" });
  assert.deepEqual(s.marks, []);
  s.fail = null;
  assert.deepEqual(await s.go(["a", "b", "c"], false, new Map()), { saved: 3, skipped: 0, left: 0 }, "even when the screen did not get the first one");
  assert.deepEqual([s.log, s.marks], [["a", "b", "c*"], ["abc"]]);
});
test("marked lines: broken off before the marks, nothing is decided twice, only the rule's line", async () => {
  const s = marked({}, "mark");
  assert.deepEqual(await s.go(["a", "b"]), { saved: 0, skipped: 0, left: 2, error: "no network", unmarked: true });
  s.fail = null;
  await s.go(["a", "b"]); assert.deepEqual([s.log, s.marks], [["a", "b*"], ["ab"]]);
  await s.go(["a", "b"], true); assert.deepEqual(s.log, ["a", "b*", "b*"]);
});
test("marked lines: what somebody else decided meanwhile gets neither a decision nor a mark", async () => {
  const s = marked({ a: [7, "X", "605"], b: [8, "X", "605"] });
  assert.deepEqual(await s.go(["a", "b", "c"], true, new Map([["b", { id: 8 }]])), { saved: 2, skipped: 1, left: 0 });
  assert.deepEqual([s.log, s.marks, s.d.get("a").product_id], [["b", "c*"], ["bc"], "X"]);
  assert.deepEqual(await marked({ a: [7, "X", "605"] }).go(["a"], true, new Map()), { saved: 0, skipped: 1, left: 0 });
  const e = await correctEach(L("a"), Q, false, new Map(), async () => { throw new Error("no network"); });
  assert.deepEqual(e, { saved: 0, skipped: 0, left: 1, error: "no network", unmarked: false });
});

test("when even the check fails, nothing is written", async () => {
  const d = db();
  const r = await decideEach(L("a", "b"), async () => { throw new Error("no network"); }, d.one);
  assert.deepEqual(r, { saved: 0, skipped: 0, left: 2, error: "no network" });
  assert.deepEqual(d.log, []);
});
