import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { cronAuthOk } from "@/lib/cronAuth";
import { activeDays, readWebshopLines, type CycleRow, type WsClient } from "@/lib/webshopSync";

// Éjszakai webshop → org szinkron: előrendelés-sorok + szállítási ciklusok.
// Teljes csere (kis adatmennyiség), a webshop Supabase-éből olvasva.

export const maxDuration = 60;
export const dynamic = "force-dynamic";

const clean = (v?: string) => (v ?? "").trim().replace(/^["']+|["']+$/g, "");

export async function GET(req: NextRequest) {
  if (!cronAuthOk(req)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const wsUrl = clean(process.env.WEBSHOP_SUPABASE_URL);
  const wsKey = clean(process.env.WEBSHOP_SERVICE_KEY);
  if (!wsUrl || !wsKey) {
    return NextResponse.json({ error: "Hiányzó WEBSHOP_SUPABASE_URL / WEBSHOP_SERVICE_KEY env." }, { status: 500 });
  }
  const ws = createClient(wsUrl, wsKey, { auth: { persistSession: false } });
  const db = supabaseAdmin();

  // 1) szállítási ciklusok: csak az aktívak (5aaaca3c)
  const { data: cycles, error: ce } = await ws.from("delivery_cycles")
    .select("delivery_date, active").order("delivery_date");
  if (ce) return NextResponse.json({ error: "webshop ciklusok: " + ce.message }, { status: 502 });
  const cycleRows = activeDays((cycles ?? []) as CycleRow[]).map(d => ({ delivery_date: d }));

  // 2) rendelés-sorok: TÉTEL-lapokban (lib/webshopSync.ts). A régi, rendelésenként beágyazott 1000-es lap
  //    ~25 ezer tételt olvasott egy utasításban, és a webshop DB statement timeoutja megállította (74fa9b98).
  //    Minden olvasás a törlés ELŐTT történik: ha egy lap elbukik, a régi org-adat érintetlen marad.
  let read: Awaited<ReturnType<typeof readWebshopLines>>;
  try {
    read = await readWebshopLines(ws as unknown as WsClient, 1000);
  } catch (e) {
    return NextResponse.json({ error: "webshop rendelések: " + (e as Error).message }, { status: 502 });
  }
  const rows = read.rows;

  // 3) teljes csere
  const d1 = await db.from("webshop_cycles").delete().neq("delivery_date", "1900-01-01");
  if (d1.error) return NextResponse.json({ error: "ciklus-törlés: " + d1.error.message }, { status: 500 });
  if (cycleRows.length) {
    const i1 = await db.from("webshop_cycles").insert(cycleRows);
    if (i1.error) return NextResponse.json({ error: "ciklus-írás: " + i1.error.message }, { status: 500 });
  }
  const d2 = await db.from("webshop_order_lines").delete().neq("id", 0);
  if (d2.error) return NextResponse.json({ error: "sor-törlés: " + d2.error.message }, { status: 500 });
  for (let i = 0; i < rows.length; i += 1000) {
    const ins = await db.from("webshop_order_lines").insert(rows.slice(i, i + 1000));
    if (ins.error) return NextResponse.json({ error: "sor-írás: " + ins.error.message }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    ciklusok: cycleRows.length,
    inaktiv_ciklusok: (cycles ?? []).filter(c => c.active !== true).length,
    rendelesek: read.orders,          // rendelések, amelyeknek van legalább egy átvett sora
    tetelek: read.items,              // olvasott webshop-tételek (a 0 mennyiségűek is)
    lapok: read.pages,
    sorok: rows.length,
  });
}
