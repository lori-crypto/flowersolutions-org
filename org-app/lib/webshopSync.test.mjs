// lib/webshopSync.ts (card 74fa9b98). No network: the webshop client is a fake that serves order_items by keyset.
// Run (Node >= 23.6 strips the TS types):  node --test org-app/lib/webshopSync.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { activeDays, readWebshopLines, toLine, ITEM_SELECT } from "./webshopSync.ts";

const app = join(dirname(fileURLToPath(import.meta.url)), "..");

// fake supabase-js builder: from("order_items").select(cols).gt("id", n).order("id").limit(k)
function fakeWs(items, { failAt = -1 } = {}) {
  const calls = [];
  return {
    calls,
    from(t) {
      assert.equal(t, "order_items");
      return { select(cols) { return { gt(col, v) { return { order(c, o) { return { limit(k) {
        calls.push({ cols, gt: v, limit: k, asc: o.ascending });
        if (calls.length - 1 === failAt) return Promise.resolve({ data: null, error: { message: "canceling statement due to statement timeout" } });
        const page = items.filter((i) => i.id > v).sort((a, b) => a.id - b.id).slice(0, k);
        return Promise.resolve({ data: page, error: null });
      } }; } }; } }; } };
    },
  };
}
const item = (id, o) => ({
  id, order_id: o.order_id ?? 10, den_produs: o.den ?? " Rosa ", quantity: "q" in o ? o.q : 5, unit_price: o.p ?? 1.234, category: "cat" in o ? o.cat : "Flori",
  is_extra: o.extra ?? null, products: "products" in o ? o.products : { subcategory: " Trandafir " },
  orders: "orders" in o ? o.orders : { work_points: { company: " Shop A ", nexus_id_client: 42 }, delivery_cycles: { delivery_date: "2026-12-16T00:00:00", active: true } },
});

test("one line: same mapping as the old route (trim, string id, rounding, date cut)", () => {
  assert.deepEqual(toLine(item(1, {})), {
    order_id: 10, delivery_date: "2026-12-16", company: "Shop A", nexus_id_client: "42", den_produs: "Rosa",
    quantity: 5, unit_price: 1.234, value: 6.17, category: "Flori", subcategory: "Trandafir", is_extra: false,
    cod_extern: null,
  });
});

test("skipped like before: quantity <= 0 or null, order without delivery date", () => {
  assert.equal(toLine(item(1, { q: 0 })), null);
  assert.equal(toLine(item(1, { q: -3 })), null);
  assert.equal(toLine(item(1, { q: null })), null);
  assert.equal(toLine(item(1, { orders: { work_points: null, delivery_cycles: null } })), null);
  assert.equal(toLine(item(1, { orders: null })), null);
});

test("embedded arrays and nulls (supabase-js may give either)", () => {
  const l = toLine(item(1, { products: [{ subcategory: null }], orders: [{ work_points: [{ company: null, nexus_id_client: null }], delivery_cycles: [{ delivery_date: "2026-12-09", active: true }] }] }));
  assert.equal(l.delivery_date, "2026-12-09"); assert.equal(l.company, null); assert.equal(l.nexus_id_client, null); assert.equal(l.subcategory, null);
});

test("keyset paging: every item read once, bounded page size, stops on a short page", async () => {
  const items = Array.from({ length: 2503 }, (_, i) => item(i * 3 + 1, { order_id: 100 + (i % 7), q: i % 10 === 0 ? 0 : 2 }));
  const ws = fakeWs(items);
  const r = await readWebshopLines(ws, 1000);
  assert.equal(r.items, 2503);
  assert.equal(r.pages, 3);
  assert.equal(r.rows.length, 2503 - 251);                 // every 10th has quantity 0
  assert.equal(r.orders, 7);
  assert.deepEqual(ws.calls.map((c) => c.gt), [0, items[999].id, items[1999].id]);
  assert.ok(ws.calls.every((c) => c.limit === 1000 && c.asc === true && c.cols === ITEM_SELECT));
});

test("exact multiple of the page size: one extra empty page, nothing lost", async () => {
  const items = Array.from({ length: 2000 }, (_, i) => item(i + 1, {}));
  const r = await readWebshopLines(fakeWs(items), 1000);
  assert.equal(r.items, 2000); assert.equal(r.pages, 3);
});

test("a failed page throws (the route then answers 502 before deleting anything)", async () => {
  const items = Array.from({ length: 1500 }, (_, i) => item(i + 1, {}));
  await assert.rejects(readWebshopLines(fakeWs(items, { failAt: 1 }), 1000), /statement timeout/);
  const s = readFileSync(join(app, "app/api/webshop-sync/route.ts"), "utf8");
  const read = s.indexOf("readWebshopLines(ws"), del = s.indexOf('.from("webshop_cycles").delete()');
  assert.ok(read > 0 && del > read, "the read is before the first delete");
  assert.match(s.slice(read, del), /catch \(e\) \{\s*return NextResponse\.json\(\{ error: "webshop rendelések: "/);
  assert.doesNotMatch(s, /from\("orders"\)/, "no embedded-orders read left");
});

test("the item select embeds the fields the old select read, plus the product's code and category (sql/54)", () => {
  for (const f of ["den_produs", "quantity", "unit_price", "category", "is_extra", "products(subcategory, cod_extern, category)", "work_points(company, nexus_id_client)", "delivery_cycles(delivery_date, active)"])
    assert.ok(ITEM_SELECT.includes(f), f);
});

test("fc4f7230: the product's NEXUS code is carried (trimmed, numbers as text); no product -> null", () => {
  assert.equal(toLine(item(1, { products: { subcategory: null, cod_extern: " 1017300974961 " } })).cod_extern, "1017300974961");
  assert.equal(toLine(item(1, { products: [{ subcategory: null, cod_extern: 4711 }] })).cod_extern, "4711");
  assert.equal(toLine(item(1, { products: { subcategory: null, cod_extern: "  " } })).cod_extern, null);
  assert.equal(toLine(item(1, { products: null })).cod_extern, null);
});

test("fc4f7230: an item without category takes the product's category; its own category wins", () => {
  assert.equal(toLine(item(1, { cat: null, products: { subcategory: null, category: " Cserepes növények " } })).category, "Cserepes növények");
  assert.equal(toLine(item(1, { cat: "Vágott virág", products: { subcategory: null, category: "Cserepes növények" } })).category, "Vágott virág");
  assert.equal(toLine(item(1, { cat: "", products: null })).category, null);
});

const on = (d) => ({ delivery_date: d, active: true }), off = (d) => ({ delivery_date: d, active: false });

test("5aaaca3c: an inactive cycle gives no delivery day (2027-02-25); one day once, also when only one of its cycles is active", () => {
  assert.deepEqual(activeDays([on("2026-12-16"), on("2026-12-23T00:00:00"), off("2027-02-25")]), ["2026-12-16", "2026-12-23"]);
  assert.deepEqual(activeDays([off("2026-12-20"), on("2026-12-20"), on("2026-12-20")]), ["2026-12-20"]);
  assert.deepEqual(activeDays([off("2027-02-25"), { delivery_date: "2027-03-08", active: null }]), []);
});

test("5aaaca3c: a cycle switched off after it was copied drops out at the next run, its day and its lines", async () => {
  const line = (id, c) => item(id, { order_id: id, orders: { work_points: null, delivery_cycles: c } });
  const before = await readWebshopLines(fakeWs([line(1, on("2026-12-23")), line(2, on("2027-02-25"))]));
  assert.deepEqual(before.rows.map((r) => r.delivery_date), ["2026-12-23", "2027-02-25"]);
  const after = await readWebshopLines(fakeWs([line(1, on("2026-12-23")), line(2, off("2027-02-25"))]));
  assert.deepEqual(after.rows.map((r) => r.delivery_date), ["2026-12-23"]);
  assert.equal(after.orders, 1);
  assert.deepEqual(activeDays([on("2026-12-23"), off("2027-02-25")]), ["2026-12-23"]);
  // the route replaces both tables completely, so nothing of the earlier copy stays
  const s = readFileSync(join(app, "app/api/webshop-sync/route.ts"), "utf8");
  assert.match(s, /\.select\("delivery_date, active"\)/);
  assert.match(s, /activeDays\(/);
  assert.match(s, /from\("webshop_cycles"\)\.delete\(\)\.neq\("delivery_date", "1900-01-01"\)/);
  assert.match(s, /from\("webshop_order_lines"\)\.delete\(\)\.neq\("id", 0\)/);
});

test("5aaaca3c: the page has a card of its own for 'no next delivery' (no 0 RON, no percentage)", () => {
  const p = readFileSync(join(app, "app/statisztika/page.tsx"), "utf8");
  const i = p.indexOf('!sorted.some(r => r.k === "orders")');
  assert.ok(i > 0);
  const card = p.slice(i, p.indexOf("{sorted.map(", i));
  assert.match(card, /t\("prog_no_next"\)/);
  assert.doesNotMatch(card, /RON|fmtMoney|prog-pct/);
});
