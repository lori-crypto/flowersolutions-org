import { createHash, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { nexusAccess, nexusRead } from "@/lib/nexusRead";
import * as inbox from "@/lib/anafInbox";
import type { Company } from "@/lib/invoiceEngine";

// Az e-Factura letöltő (Mac mini, anaf-letolto/) fogadó végpontja (kártya a9dc716e).
// Saját kulcsa van (ANAF_INBOX_SECRET), más végpontot nem nyit. Az ANAF-ot innen semmi nem hívja, a NEXUS-ból csak olvas.

export const maxDuration = 300;
export const dynamic = "force-dynamic";

const clean = (v?: string) => (v ?? "").trim().replace(/^["']+|["']+$/g, "");
const sha = (s: string) => createHash("sha256").update(s).digest();
const ID = /^\d{1,20}$/, CODE = /^[a-z][a-z0-9_]{0,39}$/;

function allowed(req: NextRequest): boolean {
  const secret = clean(process.env.ANAF_INBOX_SECRET);
  const given = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  return secret.length >= 32 && timingSafeEqual(sha(secret), sha(given));
}
const bad = (what: string) => new inbox.InboxFail("bad_request", what, 400);

function messages(v: unknown): inbox.Message[] {
  if (!Array.isArray(v) || v.length > 500) throw bad("messages");
  return v.map(m => {
    const { id, requestId, at, kind } = (m ?? {}) as Record<string, unknown>;
    if (typeof id !== "string" || !ID.test(id) || typeof requestId !== "string" || !/^\d{0,18}$/.test(requestId)
      || typeof at !== "string" || isNaN(Date.parse(at)) || typeof kind !== "string" || !kind.trim() || kind.length > 60) throw bad("message");
    return { id, requestId, at: new Date(at).toISOString(), kind };
  });
}
const count = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : undefined);

export async function POST(req: NextRequest) {
  if (!allowed(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const b = (await req.json().catch(() => null) ?? {}) as Record<string, unknown>;
  const step = typeof b.step === "string" ? b.step : "";
  try {
    const db = supabaseAdmin();
    const company = (): Company => { if (b.company !== "fs" && b.company !== "mag") throw bad("company"); return b.company; };
    const id = () => { if (typeof b.id !== "string" || !ID.test(b.id)) throw bad("id"); return b.id; };
    const code = () => (typeof b.error === "string" && CODE.test(b.error) ? b.error : "unexpected");
    let out: object = {};
    switch (step) {
      case "start": out = await inbox.startRun(db, company()); break;
      case "list": out = await inbox.listMessages(db, company(), messages(b.messages)); break;
      case "finish": {
        const run = count(b.run);
        if (run === undefined || typeof b.ok !== "boolean") throw bad("run");
        await inbox.finishRun(db, run, b.ok, { listed: count(b.listed), added: count(b.added), error: code() });
        break;
      }
      case "need": out = await inbox.whatIsMissing(db, company()); break;
      case "slot": out = await inbox.uploadSlot(db, company(), id()); break;
      case "missed": await inbox.missed(db, company(), id(), code()); break;
      case "read": {
        if (!Array.isArray(b.ids) || !b.ids.length || b.ids.length > 20 || !b.ids.every(x => typeof x === "string" && ID.test(x))) throw bad("ids");
        out = await inbox.readStored(db, company(), b.ids);
        break;
      }
      case "compare": {
        const access = nexusAccess(company());
        if (!access) throw new inbox.InboxFail("nexus_key", "no NEXUS key", 409);
        out = { counts: await inbox.compareWithNexus(db, company(), (view, body) => nexusRead(access, view, body)) };
        break;
      }
      case "orphans": out = await inbox.orphans(db); break;
      default: throw bad("step");
    }
    return NextResponse.json({ ok: true, ...out });
  } catch (e) {
    const known = e instanceof inbox.InboxFail;
    console.error(`szamla-anaf ${step}:`, (e as Error).message);
    return NextResponse.json({ error: known ? e.code : "unexpected" }, { status: known ? e.status : 500 });
  }
}
