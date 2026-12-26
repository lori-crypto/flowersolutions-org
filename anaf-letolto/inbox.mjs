// The way into the Management system: /api/szamla-anaf takes the messages and hands out one upload address per ZIP.
// The key opens this endpoint only, it is not a database key.
export class InboxError extends Error { constructor(code) { super(code); this.name = "InboxError"; this.code = code; } }

const CODE = /^[a-z][a-z0-9_]{0,39}$/;

export function inbox({ url, key }, { fetcher = fetch } = {}) {
  const base = new URL(url);
  if (base.protocol !== "https:" && base.hostname !== "127.0.0.1") throw new InboxError("not_https");
  const send = async (to, init, timeout) => {
    try { return await fetcher(to, { ...init, redirect: "error", signal: AbortSignal.timeout(timeout) }); }
    catch { throw new InboxError("management_unreachable"); }
  };
  return {
    async step(step, body = {}) {
      const res = await send(new URL("/api/szamla-anaf", base).href, {
        method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify({ step, ...body }),
      }, 320_000); // the comparison reads two years of NEXUS
      const got = await res.json().catch(() => null);
      if (!res.ok || !got?.ok) throw new InboxError(res.status === 401 ? "management_key" : CODE.test(got?.error ?? "") ? got.error : `management_${res.status}`);
      return got;
    },
    /** Straight into the closed storage: a big attachment would not fit through the server. */
    async put(address, zip) {
      const res = await send(address, { method: "PUT", headers: { "Content-Type": "application/zip", "x-upsert": "true" }, body: zip }, 120_000);
      if (!res.ok) throw new InboxError(`storage_${res.status}`);
    },
  };
}
