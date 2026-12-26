// Which invoices the person has closed on the trial screen (card d7092e57). Only a view: the ids and the month of closing,
// kept in this browser, nothing of the invoice itself and nothing in the database.
import type { Company } from "./invoiceEngine.ts";

const KEEP_MONTHS = 12;
const keyOf = (c: Company) => "fsorg-inv-closed:" + c;
const monthNo = (m: string) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7));
type Store = () => Pick<Storage, "getItem" | "setItem">; // a function: in a locked-down browser even naming localStorage throws

/** Closed invoice id -> the month it was closed in. */
export function readClosed(company: Company, store: Store = () => localStorage): Map<string, string> {
  try {
    const v: unknown = JSON.parse(store().getItem(keyOf(company)) ?? "{}");
    return new Map(Object.entries(v ?? {}).filter((e): e is [string, string] => typeof e[1] === "string" && /^\d{4}-\d{2}$/.test(e[1])));
  } catch { return new Map(); }
}

/** Closes or opens the given invoices on top of what is stored now (another tab may have written since). An id that is no
 *  longer among the company's invoices (`known`), or was closed more than a year ago, is dropped. */
export function saveClosed(company: Company, ids: string[], shut: boolean, known: Iterable<string>, now = new Date(), store: Store = () => localStorage) {
  const month = now.toISOString().slice(0, 7), all = readClosed(company, store), alive = new Set(known);
  for (const id of ids) if (shut) all.set(id, month); else all.delete(id);
  for (const [id, m] of all) if (!alive.has(id) || monthNo(month) - monthNo(m) > KEEP_MONTHS) all.delete(id);
  try { store().setItem(keyOf(company), JSON.stringify(Object.fromEntries(all))); } catch { /* private mode or full: it holds until the page is left */ }
}
