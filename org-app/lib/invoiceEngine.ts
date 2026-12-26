// Proposal engine for supplier invoices (card 56928d9c, plan points 2 and 4).
// Pure code: no database, no NEXUS, no clock. It only says what it would book and why;
// nothing here writes anywhere. Reasons are codes, the screen translates them.

export type Company = "fs" | "mag";
export type VatTreatment = "normal" | "reverse"; // reverse = taxare inversă
export type Target = { productId: string; account: string };

export type InvoiceLine = { text: string; net: number; vatRate: number; vatTreatment: VatTreatment };
export type Invoice = {
  company: Company;
  supplierTaxId: string;
  buyerTaxId?: string;        // unknown for replayed NEXUS invoices
  series: string;
  number: string;
  date: string;               // YYYY-MM-DD
  storno: boolean;
  net: number; vat: number; gross: number;
  lines: InvoiceLine[];
};
export type BookedInvoice = Omit<Invoice, "lines"> & {
  id: string;
  viaWebshop?: boolean;       // the webshop's import entered it (NEXUS id_extern SIV... or BLF...)
  lines: (InvoiceLine & Target & { productName?: string })[];
};

// "text": this wording at this supplier; "supplier": everything else at this supplier;
// "webshop_goods": what this supplier sends is goods, except a wording that was booked elsewhere.
export type Rule = {
  id: string; company: Company; supplierTaxId: string; active: boolean;
  trial?: boolean;            // made while trying the screen: counts only in a trial until a person makes it live
  kind: "text" | "supplier" | "webshop_goods";
  text?: string;
  target?: Target;
  vatTreatment?: VatTreatment;
};

export type Reason =
  | "new_supplier"        // fewer than 3 earlier invoices
  | "no_basis"            // known supplier, but nothing repeated often enough for this line
  | "ambiguous"           // the same key went to more than one product or account
  | "rule_conflict"       // supplier-wide rule against a wording that was always booked elsewhere
  | "storno"
  | "fixed_asset"
  | "advance"
  | "outlier"
  | "total_mismatch"
  | "unknown_vat"
  | "number_format"       // the series or the number does not fit in the NEXUS field
  | "vat_treatment"
  | "closed_month"
  | "possible_duplicate"
  | "goods";              // not a question: goods for sale, no proposal needed

export type LineProposal = {
  target: Target | null;
  source: "rule" | "history" | "tip" | null; // a tip is never green
  ruleId: string | null;
  reasons: Reason[];
  goods: boolean;             // goods for sale: nothing to decide on this line, whatever the reasons say
};
export type Proposal = {
  // webshop_goods: with the reason "goods" every line is goods; without it the webshop enters the supplier's invoices
  status: "green" | "yellow" | "already_in" | "webshop_goods" | "wrong_company";
  reasons: Reason[];          // invoice level
  lines: LineProposal[];
  matches: string[];          // ids of booked invoices that made it already_in / possible_duplicate
};

export const MIN_INVOICES = 3;
export const OUTLIER_FACTOR = 1.5;
// A tip against the product's habit, measured on 2026: at 90% the habit was right 10 times and the tip twice, at 80% 11 and 11.
const USUAL_INVOICES = 5, USUAL_SHARE = 0.9;
export const DUPLICATE_DAYS = 7;    // same value within this many days: maybe the same invoice
export const WEBSHOP_RUN = 10;      // this many invoices in a row entered by the webshop: its goods go there
export const NEXUS_SERIES_MAX = 10; // serie_document varchar(10), numar_document varchar(20): NEXUS docs 3089, 4411
export const NEXUS_NUMBER_MAX = 20;
const ENERGY = "6051";              // energy is billed for earlier periods too, at the rate of that period
const ASSET = ["20", "21", "23"];
const ADVANCE = "409";
const GOODS = "371";
const IMPORT_ROUNDING = "DIFERENTE CALCUL ZECIMALE IMPORT EFACTURA"; // a line NEXUS adds by itself, never on the supplier's invoice

// ── Normalising ──────────────────────────────────────────────

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase();
const MONTHS = new RegExp("\\b(" + [
  "IANUARIE", "FEBRUARIE", "MARTIE", "APRILIE", "MAI", "IUNIE", "IULIE", "AUGUST", "SEPTEMBRIE",
  "OCTOMBRIE", "NOIEMBRIE", "DECEMBRIE", "IAN", "FEB", "MAR", "APR", "IUN", "IUL", "AUG", "SEPT",
  "SEP", "OCT", "NOI", "NOV", "DEC",
].join("|") + ")\\b", "g");

/** Rule key of a line text. Digits and month names go, otherwise every month looks like a new item. */
export function normText(text: string): string {
  return plain(text).replace(/\d+/g, " ").replace(MONTHS, " ").replace(/[^A-Z]+/g, " ").trim();
}

/** "RO 123" and "123" are the same supplier; other countries keep their prefix. */
export function normTaxId(id: string): string {
  return id.toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^RO(?=\d)/, "");
}

const normAccount = (a: string) => a.replace(/\s/g, "");
export const isGoods = (account: string) => normAccount(account).startsWith(GOODS);
export const isImportRounding = (text: string) => normText(text).startsWith(IMPORT_ROUNDING);
export const normNumber = (i: { series: string; number: string }) => plain(i.series + i.number).replace(/[^A-Z0-9]/g, "");
export const digits = (n: string) => n.replace(/\D/g, "").replace(/^0+/, "");
const dayNo = (d: string) => Date.parse(d.slice(0, 10) + "T00:00:00Z") / 86400000;
const near = (a: number, b: number, tolerance: number) => Math.abs(a - b) <= tolerance + 1e-6;

const OLD_RATES = [0, 5, 9, 19];
/** Romanian rates by invoice date. Anything else is a question, except in rateFits(). */
export function vatRatesOn(date: string): number[] {
  return date >= "2025-08-01" ? [0, 11, 21] : OLD_RATES;
}

// ── What has been booked so far ──────────────────────────────

type Booking = { invoiceId: string; target: Target; vatTreatment: VatTreatment; date: string; text: string; productName: string };
type Seen = { id: string; full: string; digits: string; date: string; gross: number; viaWebshop: boolean };

/** Where lines like this one went: on how many invoices, and the date of the latest. */
export type Place = { productId: string; productName: string; account: string; invoices: number; last: string };
/** What the screen shows next to a line. Both lists come from the same bookings, the closest ones there are. */
export type Similar = {
  latest: { invoiceId: string; date: string; text: string; productId: string; productName: string; account: string }[];
  basis: "text" | "vat" | "supplier" | null; // the same wording, or only the supplier's lines with this VAT rate, or any of its lines
  places: Place[];            // most frequent first, at most PLACES_SHOWN
  placeCount: number;         // how many there are in all
};
const PLACES_SHOWN = 10;

const same = (a: Target, b: Target) => a.productId === b.productId && a.account === b.account;

/** Remembers booked invoices per company and supplier. Add them in the order they were entered. */
export class History {
  private keys = new Map<string, Booking[]>();
  private largest = new Map<string, number>();
  private invoices = new Map<string, Seen[]>();
  private products = new Map<string, Map<string, Set<string>>>(); // product -> account -> invoices

  add(inv: BookedInvoice) {
    const s = supplierKey(inv);
    for (const l of inv.lines) {
      const b: Booking = {
        invoiceId: inv.id, vatTreatment: l.vatTreatment,
        target: { productId: l.productId, account: normAccount(l.account) },
        date: inv.date.slice(0, 10), text: l.text, productName: l.productName ?? "",
      };
      for (const k of lineKeys(s, l)) push(this.keys, k, b);
      if (b.target.productId && b.target.account) {
        const on = this.products.get(b.target.productId) ?? new Map<string, Set<string>>();
        this.products.set(b.target.productId, on.set(b.target.account, (on.get(b.target.account) ?? new Set()).add(inv.id)));
      }
    }
    this.largest.set(s, Math.max(this.largest.get(s) ?? 0, Math.abs(inv.net)));
    push(this.invoices, s, {
      id: inv.id, full: normNumber(inv), digits: digits(inv.number), date: inv.date.slice(0, 10), gross: inv.gross,
      viaWebshop: inv.viaWebshop ?? false,
    });
  }

  bookings(key: string): Booking[] { return this.keys.get(key) ?? []; }
  /** The account a product nearly always goes to, whoever sent it; null when there is no such habit. */
  usualAccount(productId: string): string | null {
    const on = [...this.products.get(productId) ?? []].map(([account, invs]) => ({ account, n: invs.size })), all = on.reduce((s, x) => s + x.n, 0);
    return on.find(x => x.n >= USUAL_INVOICES && x.n / all >= USUAL_SHARE)?.account ?? null;
  }
  largestNet(supplier: string): number { return this.largest.get(supplier) ?? 0; }
  seen(supplier: string): Seen[] { return this.invoices.get(supplier) ?? []; }

  /** The supplier's latest invoices were all entered by the webshop. One entered by hand and it is a question again. */
  goesToWebshop(supplier: string): boolean {
    const last = this.seen(supplier).slice(-WEBSHOP_RUN);
    return last.length === WEBSHOP_RUN && last.every(s => s.viaWebshop);
  }

  similar(inv: { company: Company; supplierTaxId: string }, line: InvoiceLine, count = 3): Similar {
    const keys = lineKeys(supplierKey(inv), line), at = keys.findIndex(k => this.bookings(k).length);
    const list = at < 0 ? [] : this.bookings(keys[at]);
    const latest = new Map<string, Booking>(); // one line per invoice
    for (const b of [...list].reverse()) if (latest.size < count && !latest.has(b.invoiceId)) latest.set(b.invoiceId, b);
    const places = new Map<string, { of: Booking; last: string; invoices: Set<string> }>();
    for (const b of list) {
      const k = `${b.target.productId}|${b.target.account}`;
      const p = places.get(k) ?? { of: b, last: b.date, invoices: new Set() };
      p.of = b; p.invoices.add(b.invoiceId);
      if (b.date > p.last) p.last = b.date; // the bookings stand in the order of entry, not of the invoice dates
      places.set(k, p);
    }
    return {
      latest: [...latest.values()].map(b => ({ invoiceId: b.invoiceId, date: b.date, text: b.text, productName: b.productName, ...b.target })),
      basis: at < 0 ? null : (["supplier", "vat", "text"] as const)[keys.length - 1 - at],
      places: [...places.values()].map(p => ({ productName: p.of.productName, ...p.of.target, invoices: p.invoices.size, last: p.last }))
        .sort((a, b) => b.invoices - a.invoices || (a.last < b.last ? 1 : a.last > b.last ? -1 : 0)).slice(0, PLACES_SHOWN),
      placeCount: places.size,
    };
  }
}

function push<T>(m: Map<string, T[]>, k: string, v: T) {
  const a = m.get(k);
  if (a) a.push(v); else m.set(k, [v]);
}

const supplierKey = (i: { company: Company; supplierTaxId: string }) => `${i.company}|${normTaxId(i.supplierTaxId)}`;

/** From the most to the least specific: wording, VAT rate, supplier. */
function lineKeys(supplier: string, l: InvoiceLine): string[] {
  const t = normText(l.text);
  return [...(t ? [`${supplier}|T|${t}`] : []), `${supplier}|V|${l.vatRate}`, `${supplier}|S`];
}

/** Always booked the same way, on at least 3 different invoices. */
function unanimous(list: Booking[]): Booking | null {
  if (!list.length || !list.every(b => same(b.target, list[0].target))) return null;
  return new Set(list.map(b => b.invoiceId)).size >= MIN_INVOICES ? list[list.length - 1] : null;
}

/** Always booked as goods, on at least 3 different invoices; which product it was does not matter. */
const alwaysGoods = (list: Booking[]) =>
  list.every(b => isGoods(b.target.account)) && new Set(list.map(b => b.invoiceId)).size >= MIN_INVOICES;

// ── Proposal ─────────────────────────────────────────────────

export type Context = {
  history: History;
  rules?: Rule[];
  ownTaxId?: string;          // tax id of the company that must be the buyer
  closedMonths?: string[];    // YYYY-MM
  tolerance?: number;         // allowed difference in the totals, in the invoice currency
  taken?: ReadonlySet<string>; // ids of booked invoices known to be some other invoice: no duplicates of this one
  trial?: boolean;            // trying the screen on old invoices: trial rules count too, before the live ones
};

export function propose(inv: Invoice, ctx: Context): Proposal {
  const supplier = supplierKey(inv);
  const rules = (ctx.rules ?? []).filter(r => r.active && (ctx.trial || !r.trial) && supplierKey(r) === supplier)
    .sort((a, b) => Number(b.trial ?? false) - Number(a.trial ?? false));
  const isNew = ctx.history.seen(supplier).length < MIN_INVOICES;
  const lines = inv.lines.map(l => proposeLine(l, supplier, rules, isNew, ctx.history));

  const reasons: Reason[] = [];
  const storno = inv.storno || inv.net < 0 || inv.gross < 0;
  if (storno) reasons.push("storno");
  else if (Math.abs(inv.net) > OUTLIER_FACTOR * ctx.history.largestNet(supplier)) reasons.push("outlier");
  if (!totalsMatch(inv, ctx.tolerance ?? 0.01)) reasons.push("total_mismatch");
  if (inv.lines.some(l => !rateFits(l, inv.date, storno, supplier, ctx.history))) reasons.push("unknown_vat");
  if (inv.series.trim().length > NEXUS_SERIES_MAX || inv.number.trim().length > NEXUS_NUMBER_MAX) reasons.push("number_format");
  if (ctx.closedMonths?.includes(inv.date.slice(0, 7))) reasons.push("closed_month");

  const twins = findTwins(inv, ctx.history.seen(supplier).filter(s => !ctx.taken?.has(s.id)));
  if (twins.similar.length) reasons.push("possible_duplicate");

  const webshop = ctx.history.goesToWebshop(supplier), allGoods = lines.length > 0 && lines.every(l => l.goods);
  if (allGoods && !webshop) reasons.push("goods");

  const status: Proposal["status"] =
    ctx.ownTaxId && inv.buyerTaxId !== undefined && normTaxId(inv.buyerTaxId) !== normTaxId(ctx.ownTaxId) ? "wrong_company"
    : twins.exact.length ? "already_in"
    : webshop || allGoods ? "webshop_goods"
    : reasons.length || !lines.length || lines.some(l => !l.goods && l.reasons.length) ? "yellow"
    : "green";
  return { status, reasons, lines, matches: twins.exact.length ? twins.exact : twins.similar };
}

function proposeLine(l: InvoiceLine, supplier: string, rules: Rule[], isNew: boolean, history: History): LineProposal {
  const text = normText(l.text);
  const keys = lineKeys(supplier, l);
  const reasons: Reason[] = [];
  let out: Omit<LineProposal, "reasons" | "goods">;
  let expected: VatTreatment | undefined;

  const exact = rules.find(r => r.kind === "text" && r.target && text !== "" && normText(r.text ?? "") === text);
  const rule = exact ?? rules.find(r => r.kind === "supplier" && r.target);
  if (rule?.target) {
    const target = { productId: rule.target.productId, account: normAccount(rule.target.account) };
    out = { target, source: "rule", ruleId: rule.id };
    expected = rule.vatTreatment;
    const habit = !exact && text ? unanimous(history.bookings(keys[0])) : null;
    if (habit && !same(habit.target, target)) reasons.push("rule_conflict");
  } else {
    let hit: Booking | null = null;
    for (const k of keys) if ((hit = unanimous(history.bookings(k)))) break;
    if (hit) {
      out = { target: hit.target, source: "history", ruleId: null };
      expected = hit.vatTreatment;
    } else {
      const list = keys.map(k => history.bookings(k)).find(b => b.length) ?? [];
      const last = list.at(-1)?.target ?? null;
      // the latest booking may have been a mistake: the tip takes the account the product usually goes to
      out = { target: last && { ...last, account: history.usualAccount(last.productId) ?? last.account }, source: last ? "tip" : null, ruleId: null };
      reasons.push(isNew ? "new_supplier" : list.some(b => !same(b.target, list[0].target)) ? "ambiguous" : "no_basis");
    }
  }

  const account = out.target?.account ?? "";
  if (ASSET.some(p => account.startsWith(p))) reasons.push("fixed_asset");
  if (account.startsWith(ADVANCE)) reasons.push("advance");
  if (expected && expected !== l.vatTreatment) reasons.push("vat_treatment");
  return { ...out, reasons, goods: goodsLine() };

  /** Goods only when a rule or the earlier bookings leave no doubt: the wording first, then all the supplier ever sent. */
  function goodsLine(): boolean {
    if (exact?.target) return isGoods(exact.target.account);
    const sameText = text ? history.bookings(keys[0]) : [];
    if (isImportRounding(text) || sameText.some(b => !isGoods(b.target.account))) return false;
    if (rule?.target) return isGoods(rule.target.account);
    return rules.some(r => r.kind === "webshop_goods") || alwaysGoods(sameText)
      || alwaysGoods(history.bookings(`${supplier}|S`).filter(b => !isImportRounding(b.text)));
  }
}

/** Old rates: a storno repeats the rate of the original; 19% passes on a wording that was always booked as energy. */
function rateFits(l: InvoiceLine, date: string, storno: boolean, supplier: string, history: History): boolean {
  if (vatRatesOn(date).includes(l.vatRate)) return true;
  if (storno) return OLD_RATES.includes(l.vatRate);
  if (l.vatRate !== 19 || !normText(l.text)) return false;
  return unanimous(history.bookings(lineKeys(supplier, l)[0]))?.target.account.startsWith(ENERGY) ?? false;
}

/** Lines against the net total, VAT recomputed per rate, net + VAT against the gross total. */
function totalsMatch(inv: Invoice, tolerance: number): boolean {
  const base = new Map<number, number>();
  for (const l of inv.lines) if (l.vatTreatment === "normal") base.set(l.vatRate, (base.get(l.vatRate) ?? 0) + l.net);
  const vat = [...base].reduce((sum, [rate, net]) => sum + net * rate / 100, 0);
  return near(inv.lines.reduce((sum, l) => sum + l.net, 0), inv.net, tolerance)
    && near(vat, inv.vat, tolerance)
    && near(inv.net + inv.vat, inv.gross, tolerance);
}

/** Same number and date: it is in. Same number otherwise, or same value within a week: a person decides. */
function findTwins(inv: Invoice, seen: Seen[]): { exact: string[]; similar: string[] } {
  const full = normNumber(inv), num = digits(inv.number), date = inv.date.slice(0, 10);
  const exact: string[] = [], similar: string[] = [];
  for (const s of seen) {
    const sameValue = near(s.gross, inv.gross, 0.005);
    if (full !== "" && s.full === full && s.date === date && sameValue) exact.push(s.id);
    else if ((full !== "" && s.full === full)
      || (num !== "" && s.digits === num && s.date.slice(0, 4) === date.slice(0, 4))
      || (sameValue && Math.abs(dayNo(s.date) - dayNo(date)) <= DUPLICATE_DAYS)) similar.push(s.id);
  }
  return { exact, similar };
}
