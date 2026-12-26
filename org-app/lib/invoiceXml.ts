// Reads one Romanian e-Factura (UBL 2.1, CIUS-RO) into the engine's Invoice (card 56928d9c, plan point 3).
// Pure code: a text in, an invoice or the reason why it cannot be read out. It never guesses a missing amount.
// Own small XML reader instead of a dependency: strict on form, no DOCTYPE and no custom entities at all.
import type { Invoice, InvoiceLine } from "./invoiceEngine.ts";

export type UnreadableCode =
  | "encoding"        // not UTF-8 text
  | "too_big"
  | "malformed"       // not well-formed XML, or a DOCTYPE in it
  | "not_invoice"     // well-formed, but not a UBL invoice (e.g. ANAF's signature file)
  | "missing"         // a required field is not there
  | "bad_value";      // it is there, but it is not a date, an amount or a rate
export type XmlLine = InvoiceLine & { quantity?: number; unit?: string; unitPrice?: number }; // only when the file has them
export type XmlInvoice = Omit<Invoice, "lines"> & {
  lines: XmlLine[];
  buyerTaxId: string;
  documentId: string;         // the number exactly as the supplier wrote it, series included
  dueDate: string | null;
  currency: string;
  supplierName: string;
};
export type ReadResult = { ok: true; invoice: XmlInvoice } | { ok: false; code: UnreadableCode; field?: string };

export const MAX_CHARS = 20_000_000; // attachments are embedded in the file
const MAX_DEPTH = 60;                // UBL needs about ten
const UBL = "urn:oasis:names:specification:ubl:schema:xsd:";
const CBC = UBL + "CommonBasicComponents-2", CAC = UBL + "CommonAggregateComponents-2";

class Unreadable extends Error {
  code: UnreadableCode; field?: string;
  constructor(code: UnreadableCode, field?: string) { super(code); this.code = code; this.field = field; }
}

// ── XML ──────────────────────────────────────────────────────

type Node = { ns: string; name: string; attrs: Record<string, string>; kids: Node[]; text: string };

const NAME = /^[\p{L}_][\p{L}\p{N}_.-]*(?::[\p{L}_][\p{L}\p{N}_.-]*)?$/u;
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decode(s: string): string {
  return s.replace(/&([^;&]{0,12};)?/g, (_, ref?: string) => {
    const r = ref?.slice(0, -1) ?? "";
    if (r in NAMED) return NAMED[r];
    const n = /^#x[0-9a-f]+$/i.test(r) ? parseInt(r.slice(2), 16) : /^#\d+$/.test(r) ? parseInt(r.slice(1), 10) : NaN;
    if (!(n === 9 || n === 10 || n === 13 || (n >= 32 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)))) throw new Unreadable("malformed");
    return String.fromCodePoint(n);
  });
}

function parseXml(xml: string): Node {
  const bad = () => new Unreadable("malformed");
  const upTo = (what: string, from: number) => { const at = xml.indexOf(what, from); if (at < 0) throw bad(); return at; };
  const stack: { node: Node; tag: string; scope: Record<string, string> }[] = [];
  let root: Node | null = null, i = 0;
  while (i < xml.length) {
    const lt = xml.indexOf("<", i), text = xml.slice(i, lt < 0 ? xml.length : lt), top = stack.at(-1);
    if (text) {
      if (top) top.node.text += decode(text);
      else if (text.trim()) throw bad();
    }
    if (lt < 0) break;
    if (xml.startsWith("<!--", lt)) { i = upTo("-->", lt + 4) + 3; continue; }
    if (xml.startsWith("<?", lt)) { i = upTo("?>", lt + 2) + 2; continue; }
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = upTo("]]>", lt + 9);
      if (!top) throw bad();
      top.node.text += xml.slice(lt + 9, end);
      i = end + 3; continue;
    }
    if (xml[lt + 1] === "!") throw bad();
    if (xml[lt + 1] === "/") {
      const end = upTo(">", lt);
      if (!top || xml.slice(lt + 2, end).trimEnd() !== top.tag) throw bad();
      stack.pop(); i = end + 1; continue;
    }
    // an opening tag: the closing ">" may also stand inside a quoted attribute
    let end = lt + 1, quote = "";
    for (; end < xml.length && (quote || xml[end] !== ">"); end++) {
      const c = xml[end];
      if (quote) { if (c === quote) quote = ""; } else if (c === '"' || c === "'") quote = c;
    }
    if (end >= xml.length) throw bad();
    const empty = xml[end - 1] === "/", body = xml.slice(lt + 1, empty ? end - 1 : end);
    const tag = /^[^\s/]*/.exec(body)![0], attrs: Record<string, string> = {}, scope = { ...top?.scope };
    if (!NAME.test(tag) || (!top && root) || stack.length >= MAX_DEPTH) throw bad();
    const attr = /\s+([^\s=]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;
    let at = tag.length;
    for (;;) {
      attr.lastIndex = at;
      const m = attr.exec(body);
      if (!m) break;
      if (!NAME.test(m[1]) || Object.hasOwn(attrs, m[1])) throw bad();
      attrs[m[1]] = decode(m[2] ?? m[3]);
      if (m[1] === "xmlns") scope[""] = attrs[m[1]];
      else if (m[1].startsWith("xmlns:")) scope[m[1].slice(6)] = attrs[m[1]];
      at = attr.lastIndex;
    }
    if (body.slice(at).trim()) throw bad();
    const colon = tag.indexOf(":"), prefix = colon < 0 ? "" : tag.slice(0, colon);
    if (prefix && !Object.hasOwn(scope, prefix)) throw bad();
    const node: Node = { ns: scope[prefix] ?? "", name: tag.slice(colon + 1), attrs, kids: [], text: "" };
    if (top) top.node.kids.push(node); else root = node;
    if (!empty) stack.push({ node, tag, scope });
    i = end + 1;
  }
  if (!root || stack.length) throw bad();
  return root;
}

// ── UBL ──────────────────────────────────────────────────────

/** All nodes at a path. The last step may be a basic field (cbc), every other step is a group (cac). */
function all(n: Node, path: string): Node[] {
  return path.split("/").reduce<Node[]>((from, step, k, steps) =>
    from.flatMap(x => x.kids.filter(c => c.name === step && (c.ns === CAC || (k === steps.length - 1 && c.ns === CBC)))), [n]);
}
const textOf = (n: Node | undefined) => (n?.text ?? "").replace(/\s+/g, " ").trim();
const get = (n: Node, path: string) => textOf(all(n, path)[0]);

function need(n: Node, path: string): string {
  const v = get(n, path);
  if (!v) throw new Unreadable("missing", path);
  return v;
}
function toNumber(v: string, path: string): number {
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(v)) throw new Unreadable("bad_value", path);
  return Number(v);
}
const amount = (n: Node, path: string) => toNumber(need(n, path), path);
function toDate(v: string, path: string): string {
  const d = /^(\d{4}-\d{2}-\d{2})(Z|[+-]\d{2}:\d{2})?$/.exec(v)?.[1];
  const day = d ? new Date(d + "T00:00:00Z") : null;
  if (!d || !day || isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== d) throw new Unreadable("bad_value", path);
  return d;
}

/** The VAT id; without one the tax registration; the trade register number (J40/...) is never a tax id. */
function taxId(party: Node | undefined): string {
  if (!party) return "";
  const schemes = all(party, "PartyTaxScheme");
  const vat = schemes.find(s => get(s, "TaxScheme/ID").toUpperCase() === "VAT" && get(s, "CompanyID"));
  const other = schemes.find(s => get(s, "CompanyID"));
  const legal = get(party, "PartyLegalEntity/CompanyID");
  return get(vat ?? other ?? party, "CompanyID") || (/^(RO)?\s*\d{2,13}$/i.test(legal) ? legal : "");
}

/** NEXUS keeps the series apart. Its own SPV assistant seems to cut at the last space, measured on the 2024-2026
 *  invoices; not confirmed by NEXUS. Matching joins the two again, so a wrong cut cannot hide a duplicate. */
export function splitNumber(id: string): { series: string; number: string } {
  const at = id.lastIndexOf(" ");
  return { series: id.slice(0, Math.max(at, 0)).trim(), number: id.slice(at + 1) };
}

function vatOf(category: Node | undefined, path: string): Pick<InvoiceLine, "vatRate" | "vatTreatment"> {
  if (!category) throw new Unreadable("missing", path);
  const code = need(category, "ID").toUpperCase(), percent = get(category, "Percent");
  if (code === "S" && !percent) throw new Unreadable("missing", path + "/Percent");
  return { vatRate: percent ? toNumber(percent, path + "/Percent") : 0, vatTreatment: code === "AE" ? "reverse" : "normal" };
}

/** Quantity and price are extra facts: a missing or odd one is left out, the line's net does not depend on it. */
function measure(l: Node, credit: boolean): Pick<XmlLine, "quantity" | "unit" | "unitPrice"> {
  const tag = credit ? "CreditedQuantity" : "InvoicedQuantity";
  const number = (path: string) => { const v = get(l, path); return /^[+-]?\d+(\.\d*)?$/.test(v) ? Number(v) : undefined; };
  const quantity = number(tag), unit = all(l, tag)[0]?.attrs.unitCode, unitPrice = number("Price/PriceAmount");
  return { ...(quantity !== undefined && { quantity: credit && quantity ? -quantity : quantity }), ...(unit && { unit }), ...(unitPrice !== undefined && { unitPrice }) };
}

function read(root: Node): XmlInvoice {
  const credit = root.name === "CreditNote" && root.ns === UBL + "CreditNote-2";
  if (!credit && !(root.name === "Invoice" && root.ns === UBL + "Invoice-2")) throw new Unreadable("not_invoice");
  // a credit note carries what is given back as positive amounts, NEXUS books it negative
  const sign = credit ? -1 : 1, signed = (v: number) => (v === 0 ? 0 : sign * v);

  const documentId = need(root, "ID"), currency = need(root, "DocumentCurrencyCode").toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Unreadable("bad_value", "DocumentCurrencyCode");
  const supplier = all(root, "AccountingSupplierParty/Party")[0], buyer = all(root, "AccountingCustomerParty/Party")[0];
  const supplierTaxId = taxId(supplier), buyerTaxId = taxId(buyer);
  if (!supplierTaxId) throw new Unreadable("missing", "AccountingSupplierParty");
  if (!buyerTaxId) throw new Unreadable("missing", "AccountingCustomerParty");
  const supplierName = get(supplier, "PartyLegalEntity/RegistrationName") || get(supplier, "PartyName/Name");
  if (!supplierName) throw new Unreadable("missing", "RegistrationName");

  const lineTag = credit ? "CreditNoteLine" : "InvoiceLine";
  const lines: XmlLine[] = all(root, lineTag).map(l => ({
    text: get(l, "Item/Name") || get(l, "Item/Description"),
    net: signed(amount(l, "LineExtensionAmount")),
    ...vatOf(all(l, "Item/ClassifiedTaxCategory")[0], lineTag + "/ClassifiedTaxCategory"),
    ...measure(l, credit),
  }));
  if (!lines.length) throw new Unreadable("missing", lineTag);
  // a discount or charge on the whole document is a line of its own, otherwise the lines do not add up to the net
  for (const a of all(root, "AllowanceCharge")) {
    const kind = need(a, "ChargeIndicator");
    if (kind !== "true" && kind !== "false") throw new Unreadable("bad_value", "ChargeIndicator");
    lines.push({
      text: get(a, "AllowanceChargeReason") || (kind === "true" ? "TAXA" : "REDUCERE"),
      net: signed((kind === "true" ? 1 : -1) * amount(a, "Amount")),
      ...vatOf(all(a, "TaxCategory")[0], "AllowanceCharge/TaxCategory"),
    });
  }

  // the VAT total may be there twice, once more in lei: the one in the invoice's currency counts
  const taxes = all(root, "TaxTotal").flatMap(t => all(t, "TaxAmount"));
  const tax = taxes.find(t => t.attrs.currencyID === currency) ?? (taxes.length === 1 && !taxes[0].attrs.currencyID ? taxes[0] : undefined);
  if (!tax) throw new Unreadable("missing", "TaxTotal/TaxAmount");
  const net = signed(amount(root, "LegalMonetaryTotal/TaxExclusiveAmount"));
  const gross = signed(amount(root, "LegalMonetaryTotal/TaxInclusiveAmount"));
  const due = get(root, "DueDate") || get(root, "PaymentMeans/PaymentDueDate");
  return {
    company: "fs", // the caller sets the real one: readInvoice()
    supplierTaxId, buyerTaxId, supplierName, documentId, ...splitNumber(documentId),
    date: toDate(need(root, "IssueDate"), "IssueDate"),
    dueDate: due ? toDate(due, "DueDate") : null,
    currency, storno: credit || gross < 0 || net < 0,
    net, vat: signed(toNumber(textOf(tax), "TaxTotal/TaxAmount")), gross, lines,
  };
}

/** company = whose ANAF mailbox the file came from; the engine compares the buyer's tax id with it. */
export function readInvoice(file: string | Uint8Array, company: Invoice["company"]): ReadResult {
  try {
    if (file.length > MAX_CHARS) throw new Unreadable("too_big");
    let xml: string;
    if (typeof file === "string") xml = file.replace(/^\uFEFF/, "");
    else {
      try { xml = new TextDecoder("utf-8", { fatal: true }).decode(file); } catch { throw new Unreadable("encoding"); }
      const declared = /^<\?xml[^>]*?\sencoding\s*=\s*["']([\w.-]+)["']/.exec(xml)?.[1] ?? "utf-8";
      if (!/^(utf-?8|us-ascii)$/i.test(declared)) throw new Unreadable("encoding");
    }
    return { ok: true, invoice: { ...read(parseXml(xml)), company } };
  } catch (e) {
    if (e instanceof Unreadable) return { ok: false, code: e.code, ...(e.field ? { field: e.field } : {}) };
    throw e;
  }
}
