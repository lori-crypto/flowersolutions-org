// NEXUS read API v3, server side only. Reading only: the path is always /read/, there is no other call here.
const clean = (v?: string) => (v ?? "").trim().replace(/^["']+|["']+$/g, "");

export type NexusAccess = { host: string; key: string };

/** Each company has its own key. Null when it is not set on this server. */
export function nexusAccess(company: "fs" | "mag"): NexusAccess | null {
  const host = clean(process.env.NEXUS_HOST).replace(/\/+$/, "");
  const key = clean(company === "fs" ? process.env.NEXUS_API_KEY : process.env.NEXUS_MAG_API_KEY);
  return host && key ? { host, key } : null;
}

export async function nexusRead(a: NexusAccess, view: string, body: Record<string, unknown>): Promise<Record<string, unknown>[]> {
  const resp = await fetch(`${a.host}/api/v3/read/${encodeURIComponent(view)}`, {
    method: "POST", cache: "no-store", signal: AbortSignal.timeout(60_000),
    headers: { Authorization: "Basic " + Buffer.from(a.key + ":").toString("base64"), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!resp.ok) throw new Error(`NEXUS ${view}: HTTP ${resp.status}`);
  const d = await resp.json() as { isError?: unknown; result?: unknown };
  // the message of NEXUS may repeat the request, so it is not passed on
  if (d.isError && d.isError !== "0") throw new Error(`NEXUS ${view}: hiba`);
  const rows = typeof d.result === "string" ? JSON.parse(d.result) : d.result;
  if (!Array.isArray(rows)) throw new Error(`NEXUS ${view}: váratlan válasz`);
  return rows;
}
