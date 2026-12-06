import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

// Belépés telefonszámmal, szerveroldalon (audit 2026-12-06, K5).
// A telefonszám + jelszó párost EGY lépésben ellenőrizzük, és a fiók email címét
// soha nem adjuk ki: a válasz vagy egy kész munkamenet, vagy egy általános hiba.
// A kikeresést kéréskorlát védi (sql/52: app_login_phone_lookup — telefonszámonként
// és IP-címenként, 15 perces ablakban).

export const dynamic = "force-dynamic";

const clean = (v?: string) => (v ?? "").trim().replace(/^["']+|["']+$/g, "");
const digitsOf = (v: string) => v.replace(/[^0-9]/g, "");
const bad = () => NextResponse.json({ error: "login" }, { status: 401 });

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null) as { phone?: string; password?: string } | null;
  const phone = String(body?.phone ?? "").slice(0, 40);
  const password = String(body?.password ?? "");
  if (digitsOf(phone).length < 6 || !password || password.length > 200) return bad();

  const url = clean(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const anon = clean(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  if (!url || !anon) return NextResponse.json({ error: "hiányzó Supabase env" }, { status: 500 });

  // Vercelen az x-real-ip / x-forwarded-for első eleme a kliens címe (a platform állítja be)
  const ip = (req.headers.get("x-real-ip")
    ?? (req.headers.get("x-forwarded-for") ?? "").split(",")[0]).trim();

  const db = supabaseAdmin();
  let email: string | null = null;
  const { data, error } = await db.rpc("app_login_phone_lookup", { p_phone: phone, p_ip: ip });
  if (error) {
    if (!/PGRST202|schema cache|does not exist/i.test(`${error.code ?? ""} ${error.message ?? ""}`)) {
      console.error("login-phone lookup:", error.message);
      return NextResponse.json({ error: "server" }, { status: 500 });
    }
    // Az 52-es SQL még nem futott le: ugyanaz a kikeresés kéréskorlát NÉLKÜL,
    // hogy a telefonos belépés a két lépés (SQL, telepítés) sorrendjétől függetlenül menjen.
    console.warn("login-phone: az sql/52 még nem futott le, kéréskorlát nélkül keresünk");
    const { data: rows, error: pe } = await db.from("persons")
      .select("email, phone").eq("active", true)
      .not("email", "is", null).not("user_id", "is", null).not("phone", "is", null);
    if (pe) {
      console.error("login-phone persons:", pe.message);
      return NextResponse.json({ error: "server" }, { status: 500 });
    }
    const want = digitsOf(phone);
    email = ((rows ?? []) as { email: string | null; phone: string | null }[])
      .find(p => digitsOf(p.phone ?? "") === want)?.email ?? null;
  } else {
    const res = (data ?? {}) as { blocked?: boolean; email?: string | null };
    if (res.blocked) return NextResponse.json({ error: "rate" }, { status: 429 });
    email = res.email ?? null;
  }
  if (!email) return bad();

  const sb = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: signed, error: se } = await sb.auth.signInWithPassword({ email, password });
  if (se || !signed.session) return bad();

  return NextResponse.json({
    access_token: signed.session.access_token,
    refresh_token: signed.session.refresh_token,
  }, { headers: { "Cache-Control": "no-store" } });
}
