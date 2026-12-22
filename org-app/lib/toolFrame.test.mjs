// Run: node --test lib/toolFrame.test.mjs   (Node 22.18+ strips the types)
import test from "node:test";
import assert from "node:assert/strict";
import { toolSrcDoc, readToolFile, TOOL_MAX_BYTES } from "./toolFrame.ts";

const buf = (s) => new TextEncoder().encode(s).buffer;

test("the policy and the hash-link fix come before anything the page contains", () => {
  const page = "<!DOCTYPE html><html><head><script>x</script></head><body><!-- <head> --></body></html>";
  const doc = toolSrcDoc(page);
  assert.ok(doc.startsWith('<meta http-equiv="Content-Security-Policy"'));
  assert.ok(doc.endsWith(page));
  assert.match(doc, /default-src 'none'/);
  assert.doesNotMatch(doc, /connect-src|https?:/);
});

test("accented UTF-8 pages are read unchanged", () => {
  const page = "<!doctype html><p>Hartă conturi, őű</p>";
  assert.deepEqual(readToolFile(buf(page)), { html: page });
});

test("other encodings, other files and oversized files are refused", () => {
  assert.deepEqual(readToolFile(new Uint8Array([0x3c, 0x70, 0x3e, 0xe1, 0x3c]).buffer), { error: "encoding" });
  assert.deepEqual(readToolFile(buf("a,b,c")), { error: "not_html" });
  assert.deepEqual(readToolFile(buf("")), { error: "not_html" });
  assert.deepEqual(readToolFile(buf("<html>\u0000</html>")), { error: "not_html" });
  assert.deepEqual(readToolFile(new ArrayBuffer(TOOL_MAX_BYTES + 1)), { error: "size" });
});
