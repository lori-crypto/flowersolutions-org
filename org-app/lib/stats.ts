import { supabase } from "./supabaseClient";

export type StatRow = {
  label: string; invoices: number; qty: number;
  net: number; gross: number; cost: number | null;
  // valós nettó csak a beszerzési értékkel rendelkező sorokon — az árrés ebből számolandó (SQL 44)
  net_c: number;
};
export type CompareRow = {
  week: string; client: string;
  // webshop pre-order: gross (order_ron) and net (order_net, by the product's VAT rate; SQL 54)
  order_ron: number; order_net: number; nexus_net: number; nexus_gross: number;
};

const fail = (e: { message?: string } | null) => { if (e) throw new Error(e.message || "DB hiba"); };

export async function statSales(p: {
  from: string; to: string; dim: string;
  client?: string; grupa?: string; q?: string; inv?: boolean;
  years?: number[];
}): Promise<StatRow[]> {
  const { data, error } = await supabase.rpc("app_stat_sales", {
    p_from: p.from, p_to: p.to, p_dim: p.dim,
    p_client: p.client || null, p_grupa: p.grupa || null, p_q: p.q || null,
    p_inv: !!p.inv,
    p_years: p.years?.length ? p.years : null,
  });
  fail(error);
  return ((data as StatRow[]) ?? []).map(r => ({
    ...r,
    invoices: Number(r.invoices) || 0, qty: Number(r.qty) || 0,
    net: Number(r.net) || 0, gross: Number(r.gross) || 0,
    cost: r.cost == null ? null : Number(r.cost),
    net_c: Number(r.net_c) || 0,
  }));
}

// wsOnly (SQL 54, H5): only the webshop clients' invoices
export async function statCompare(from: string, to: string, wsOnly = false): Promise<CompareRow[]> {
  const { data, error } = await supabase.rpc("app_stat_compare", { p_from: from, p_to: to, p_ws_only: wsOnly });
  fail(error);
  return ((data as CompareRow[]) ?? []).map(r => ({
    ...r,
    order_ron: Number(r.order_ron) || 0,
    order_net: Number(r.order_net) || 0,
    nexus_net: Number(r.nexus_net) || 0,
    nexus_gross: Number(r.nexus_gross) || 0,
  }));
}

export type ProgressRow = {
  k: "year" | "month" | "week" | "orders";
  cur_from: string; cur_to: string;
  prev_from: string; prev_same_to: string; prev_full_to: string;
  cur: number; prev_same: number; prev_full: number;
  // "orders" row (SQL 54): cur / prev_* are gross, these the net next to them; null on the other rows
  cur_net: number | null; prev_net: number | null;
  src: "webshop" | "nexus" | null;
};

export async function statProgress(): Promise<ProgressRow[]> {
  const { data, error } = await supabase.rpc("app_stat_progress");
  fail(error);
  return ((data as ProgressRow[]) ?? []).map(r => ({
    ...r,
    cur: Number(r.cur) || 0,
    prev_same: Number(r.prev_same) || 0,
    prev_full: Number(r.prev_full) || 0,
    cur_net: r.cur_net == null ? null : Number(r.cur_net),
    prev_net: r.prev_net == null ? null : Number(r.prev_net),
  }));
}

export async function statOptions(): Promise<{ clients: string[]; grupak: string[] }> {
  const { data, error } = await supabase.rpc("app_stat_options");
  fail(error);
  const rows = (data as { kind: string; label: string }[]) ?? [];
  return {
    clients: rows.filter(r => r.kind === "client").map(r => r.label)
      .sort((a, b) => a.localeCompare(b, "hu")),
    grupak: rows.filter(r => r.kind === "grupa").map(r => r.label)
      .sort((a, b) => a.localeCompare(b, "hu")),
  };
}

export async function statProductSearch(q: string): Promise<string[]> {
  const { data, error } = await supabase.rpc("app_stat_product_search", { p_q: q });
  fail(error);
  return ((data as { label: string }[]) ?? []).map(r => r.label);
}

// gross and net of every series (SQL 54); wsOnly (H5): only the webshop clients' invoices and last-year data
export type CompareWeek = {
  week: string; week_end: string; is_future: boolean;
  cur_order: number; cur_order_net: number; cur_gross: number; cur_net: number;
  ly_from: string; ly_to: string; ly_order: number; ly_order_net: number;
  ly_gross: number; ly_net: number;
};

export async function statCompareWeeks(from: string, to: string, wsOnly = false): Promise<CompareWeek[]> {
  const { data, error } = await supabase.rpc("app_stat_compare_weeks", { p_from: from, p_to: to, p_ws_only: wsOnly });
  fail(error);
  return ((data as CompareWeek[]) ?? []).map(r => ({
    ...r,
    cur_order: Number(r.cur_order) || 0, cur_order_net: Number(r.cur_order_net) || 0,
    cur_gross: Number(r.cur_gross) || 0, cur_net: Number(r.cur_net) || 0,
    ly_order: Number(r.ly_order) || 0, ly_order_net: Number(r.ly_order_net) || 0,
    ly_gross: Number(r.ly_gross) || 0, ly_net: Number(r.ly_net) || 0,
  }));
}

export async function getCycles(): Promise<string[]> {
  const { data, error } = await supabase.from("webshop_cycles")
    .select("delivery_date").order("delivery_date");
  fail(error);
  return ((data as { delivery_date: string }[]) ?? []).map(c => c.delivery_date);
}
