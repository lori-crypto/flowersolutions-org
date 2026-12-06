import { timingSafeEqual } from "crypto";
import type { NextRequest } from "next/server";

// KIZÁRÓLAG szerveroldalon! A szinkron- és karbantartó végpontok közös védelme.
// A CRON_SECRET-et CSAK az Authorization fejlécben fogadjuk el
// ("Authorization: Bearer <CRON_SECRET>"), URL-paraméterként nem: az URL bekerül
// a kérésnaplókba, a pg_cron job szövegébe és a böngésző előzményeibe.
//   • Vercel cron: magától ezt a fejlécet küldi
//   • pg_cron + pg_net: headers := ... (sql/51)
//   • kézi hívás:  curl -H "Authorization: Bearer $CRON_SECRET" <cím>

const clean = (v?: string) => (v ?? "").trim().replace(/^["']+|["']+$/g, "");

export function cronAuthOk(req: NextRequest): boolean {
  const secret = clean(process.env.CRON_SECRET);
  if (!secret) return false;
  const given = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const a = Buffer.from(secret), b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}
