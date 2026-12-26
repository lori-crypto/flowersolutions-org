// Proof that nothing in this repository can send anything to ANAF (card a9dc716e): marveen's and Lori's condition.
// Two sides: what the source holds, and what the client does when it is pushed. The daily run's own calls are counted
// in anaf-letolto.test.mjs. Run: node --test anaf-letolto/readonly.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import * as anaf from "./anaf.mjs";

globalThis.fetch = async u => { throw new Error("real network call: " + u); };
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKIP = new Set(["node_modules", ".next", ".git"]);
const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(f =>
  SKIP.has(f.name) ? [] : f.isDirectory() ? walk(join(dir, f.name)) : f.isFile() ? [join(dir, f.name)] : []);
const files = walk(ROOT).filter(f => /\.(mjs|cjs|js|ts|tsx|mts|py|sh|json)$/.test(f) && !/\.test\.mjs$/.test(f));
const code = f => readFileSync(f, "utf8").split("\n").filter(l => !/^\s*(\/\/|\/?\*|#)/.test(l)).join("\n"); // comments may name what is missing

test("ANAF's address stands in one file only, with exactly these three addresses", () => {
  assert.ok(files.length > 50, "the search looked at the repository");
  const hits = files.filter(f => /anaf\.ro|mfinante\.gov\.ro/i.test(code(f))).map(f => relative(ROOT, f));
  assert.deepEqual(hits, [join("anaf-letolto", "anaf.mjs")]);
  const src = code(join(ROOT, "anaf-letolto", "anaf.mjs"));
  assert.deepEqual([...src.matchAll(/https?:\/\/[^"'`\s]+/g)].map(m => m[0]).sort(), [
    "https://api.anaf.ro/prod/FCTEL/rest/", "https://logincert.anaf.ro/anaf-oauth2/v1/authorize", "https://logincert.anaf.ro/anaf-oauth2/v1/token"]);
});

test("no upload, message or conversion call by name, and one POST: the token", () => {
  const src = code(join(ROOT, "anaf-letolto", "anaf.mjs"));
  assert.doesNotMatch(src, /upload|transformare|validare|stareMesaj|\bPUT\b|\bPATCH\b|\bDELETE\b|FormData|createReadStream|node:https?|child_process/i);
  assert.equal(src.match(/method:/g).length, 2);
  assert.equal(src.match(/"POST"/g).length, 1);
  assert.match(src, /send\(fetcher, TOKEN, \{\s*method: "POST"/);
  assert.match(src, /send\(fetcher, `\$\{API\}\$\{call\}\?/);
  assert.equal(src.match(/\bfetcher\(/g).length, 1); // everything goes through send()
  assert.equal(src.match(/\bsend\(fetcher, /g).length, 3); // its own head, the token, the two reading calls
});

test("what the client gives out cannot be turned into another call", async () => {
  assert.deepEqual(Object.keys(anaf).sort(), ["ACCESS_DAYS", "AnafError", "LIST_DAYS", "REFRESH_DAYS", "anafTime", "authorizeUrl", "download", "exchangeCode", "freshToken", "listReceived"]);
  const calls = [], fetcher = async (url, init) => { calls.push({ u: new URL(url), init }); return new Response("{}"); }, token = { access: "a" };
  for (const nasty of ["../upload?standard=UBL", "x/../../upload", "1#", "1&cif=2", "https://api.anaf.ro/prod/FCTEL/rest/upload"]) {
    await anaf.listReceived(token, nasty, nasty, nasty, { fetcher }).catch(() => {});
    await anaf.download(token, nasty, { fetcher }).catch(() => {});
  }
  await anaf.download(token, "12", { fetcher }).catch(() => {});
  assert.equal(calls.length, 6); // the five lists and the one good id
  for (const { u, init } of calls) {
    assert.equal(u.origin, "https://api.anaf.ro");
    assert.match(u.pathname, /^\/prod\/FCTEL\/rest\/(listaMesajePaginatieFactura|descarcare)$/);
    assert.deepEqual([init.method, init.body, init.redirect], ["GET", undefined, "error"]);
  }
});
