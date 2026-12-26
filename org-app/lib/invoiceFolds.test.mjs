// Invented data. Run: node --test lib/invoiceFolds.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readClosed, saveClosed } from "./invoiceFolds.ts";

const box = (init = {}) => { const m = new Map(Object.entries(init)); return { m, store: () => ({ getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }) }; };
const DEC = new Date("2026-12-26T14:00:00Z"), KEY = "fsorg-inv-closed:fs";
const ids = (b, c = "fs") => [...readClosed(c, b.store).keys()];

test("closing and opening is remembered per company, only the id and the month", () => {
  const b = box();
  saveClosed("fs", ["a", "b"], true, ["a", "b", "c"], DEC, b.store);
  saveClosed("mag", ["m"], true, ["m"], DEC, b.store);
  saveClosed("fs", ["a"], false, ["a", "b", "c"], DEC, b.store);
  assert.equal(b.m.get(KEY), '{"b":"2026-12"}');
  assert.deepEqual(ids(b, "mag"), ["m"]);
});

test("what another tab stored in the meantime stays", () => {
  const b = box({ [KEY]: '{"x":"2026-12"}' });
  saveClosed("fs", ["a"], true, ["a", "x"], DEC, b.store);
  assert.deepEqual(ids(b).sort(), ["a", "x"]);
});

test("clean-up: gone invoices and closings older than a year are dropped, over a year change too", () => {
  const b = box({ [KEY]: '{"gone":"2026-12","old":"2025-11","edge":"2025-12"}' });
  saveClosed("fs", ["a"], true, ["a", "old", "edge"], DEC, b.store);
  assert.deepEqual(ids(b).sort(), ["a", "edge"]);
});

test("broken content and a browser without storage do no harm", () => {
  for (const bad of ["{", "null", "5", "[1]", '{"a":1,"b":"x"}']) assert.equal(readClosed("fs", box({ [KEY]: bad }).store).size, 0, bad);
  const none = () => { throw new Error("SecurityError"); };
  assert.equal(readClosed("fs", none).size, 0);
  assert.doesNotThrow(() => saveClosed("fs", ["a"], true, ["a"], DEC, none));
});
