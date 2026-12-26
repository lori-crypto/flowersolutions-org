// Invented data. Run: node --test lib/invoiceDecide.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { decideEach } from "./invoiceDecide.ts";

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

test("when even the check fails, nothing is written", async () => {
  const d = db();
  const r = await decideEach(L("a", "b"), async () => { throw new Error("no network"); }, d.one);
  assert.deepEqual(r, { saved: 0, skipped: 0, left: 2, error: "no network" });
  assert.deepEqual(d.log, []);
});
