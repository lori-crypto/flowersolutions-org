// Webshop -> org copy of the pre-order lines (/api/webshop-sync), read side.
//
// Why item pages (card 74fa9b98, 2026-12-17): the old read paged ORDERS 1000 at a time with every order's items
// embedded. One page grew to ~25 000 items (2 119 orders, 50 668 items measured 2026-12-17) and the webshop database
// cancelled it ("canceling statement due to statement timeout"); the copy last succeeded on 2026-11-22. Here the
// ITEMS are paged (keyset on order_items.id, `pageSize` per request), each with its order's shop and delivery date,
// so one statement reads at most `pageSize` items however large the history gets.
// The result is the same set of lines as before: every order line with quantity > 0 whose order has a delivery date.
// Card fc4f7230 (sql/54): each line also carries the product's NEXUS code (cod_extern), so the statistics can take the
// line's VAT rate from the product's invoices (the webshop price is gross); an item without its own category falls
// back to the product's category (the VAT fallback is by category).
// Card 5aaaca3c: only ACTIVE delivery cycles count, for the days and for the order lines alike. A cycle switched off in
// the webshop (a prepared special list, 2027-02-25) was taken for the next main delivery day. The copy is a full
// replacement, so a cycle switched off later disappears at the next run.

export type WebshopLine = {
  order_id: number;
  delivery_date: string;
  company: string | null;
  nexus_id_client: string | null;
  den_produs: string | null;
  quantity: number;
  unit_price: number;
  value: number;
  category: string | null;
  subcategory: string | null;
  is_extra: boolean;
  cod_extern: string | null;
};

type One<T> = T | T[] | null | undefined;
const one = <T,>(v: One<T>): T | null => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null));

export type CycleRow = { delivery_date: string; active: boolean | null };

type ItemRow = {
  id: number;
  order_id: number;
  den_produs: string | null; quantity: number | null; unit_price: number | null; category: string | null; is_extra: boolean | null;
  products: One<{ subcategory: string | null; cod_extern?: string | number | null; category?: string | null }>;
  orders: One<{ work_points: One<{ company: string | null; nexus_id_client: string | number | null }>; delivery_cycles: One<CycleRow> }>;
};

export const ITEM_SELECT =
  "id, order_id, den_produs, quantity, unit_price, category, is_extra, products(subcategory, cod_extern, category)," +
  "orders(work_points(company, nexus_id_client), delivery_cycles(delivery_date, active))";

/** The delivery days to copy: each day once, active cycles only. */
export function activeDays(cycles: CycleRow[]): string[] {
  return Array.from(new Set(cycles.filter((c) => c.active === true).map((c) => String(c.delivery_date).slice(0, 10)))).sort();
}

/** One webshop line -> one org row; null when it does not count (quantity <= 0, no delivery date, inactive cycle). */
export function toLine(it: ItemRow): WebshopLine | null {
  const q = Number(it.quantity) || 0;
  if (q <= 0) return null;
  const o = one(it.orders);
  const wp = one(o?.work_points);
  const dc = one(o?.delivery_cycles);
  const date = String(dc?.delivery_date ?? "").slice(0, 10);
  if (!date || dc?.active !== true) return null;
  const price = Number(it.unit_price) || 0;
  const prod = one(it.products);
  return {
    order_id: it.order_id,
    delivery_date: date,
    company: (wp?.company ?? "").trim() || null,
    nexus_id_client: wp?.nexus_id_client != null ? String(wp.nexus_id_client).trim() : null,
    den_produs: (it.den_produs ?? "").trim() || null,
    quantity: q,
    unit_price: price,
    value: Math.round(q * price * 100) / 100,
    category: (it.category ?? "").trim() || (prod?.category ?? "").trim() || null,
    subcategory: (prod?.subcategory ?? "").trim() || null,
    is_extra: !!it.is_extra,
    cod_extern: prod?.cod_extern != null ? String(prod.cod_extern).trim() || null : null,
  };
}

// The minimal client surface used here (supabase-js query builder), so a test can pass a fake.
type Page = { data: unknown[] | null; error: { message: string } | null };
export type WsClient = {
  from(table: "order_items"): {
    select(cols: string): { gt(col: "id", v: number): { order(col: "id", o: { ascending: boolean }): { limit(n: number): PromiseLike<Page> } } };
  };
};

/** Reads every order line, `pageSize` items per request. Throws with the webshop's message on the first failed page. */
export async function readWebshopLines(ws: WsClient, pageSize = 1000, maxPages = 1000): Promise<{ rows: WebshopLine[]; items: number; orders: number; pages: number }> {
  const rows: WebshopLine[] = [];
  const orderIds = new Set<number>();
  let last = 0, items = 0, pages = 0;
  for (;;) {
    if (pages >= maxPages) throw new Error(`more than ${maxPages} pages of ${pageSize}`);
    const { data, error } = await ws.from("order_items").select(ITEM_SELECT).gt("id", last).order("id", { ascending: true }).limit(pageSize);
    if (error) throw new Error(error.message);
    pages++;
    const page = (data ?? []) as ItemRow[];
    for (const it of page) {
      items++;
      const l = toLine(it);
      if (l) { rows.push(l); orderIds.add(l.order_id); }
    }
    if (page.length < pageSize) break;
    last = Number(page[page.length - 1].id);
  }
  return { rows, items, orders: orderIds.size, pages };
}
