// Invented sample files in the shape of CIUS-RO. Run: node --test lib/invoiceXml.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readInvoice, splitNumber, MAX_CHARS } from "./invoiceXml.ts";
import { History, propose } from "./invoiceEngine.ts";

const NS = `xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"`;
const party = (tag, name, tax) => `<cac:${tag}><cac:Party>${tax}<cac:PartyLegalEntity><cbc:RegistrationName>${name}</cbc:RegistrationName><cbc:CompanyID>J40/1/2020</cbc:CompanyID></cac:PartyLegalEntity></cac:Party></cac:${tag}>`;
const vatId = (id, scheme = "VAT") => `<cac:PartyTaxScheme><cbc:CompanyID>${id}</cbc:CompanyID><cac:TaxScheme><cbc:ID>${scheme}</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>`;
const cat = (tag, code, rate) => `<cac:${tag}><cbc:ID>${code}</cbc:ID>${rate === null ? "" : `<cbc:Percent>${rate}</cbc:Percent>`}<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:${tag}>`;
const line = (n, text, net, code = "S", rate = 21, L = "InvoiceLine") => `<cac:${L}><cbc:ID>${n}</cbc:ID><cbc:LineExtensionAmount currencyID="RON">${net}</cbc:LineExtensionAmount><cac:Item><cbc:Name>${text}</cbc:Name>${cat("ClassifiedTaxCategory", code, rate)}</cac:Item></cac:${L}>`;
/** One invoice; every part can be replaced. */
function xml(o = {}) {
  const root = o.root ?? "Invoice", d = {
    id: "ABC 00123", issued: "2026-12-01", due: "<cbc:DueDate>2026-12-31</cbc:DueDate>", currency: "RON",
    supplier: party("AccountingSupplierParty", "Furnizor &amp; Fiii SRL", vatId("RO12345678")), buyer: party("AccountingCustomerParty", "Client SRL", vatId("RO87654321")),
    extra: "", tax: `<cac:TaxTotal><cbc:TaxAmount currencyID="RON">21.00</cbc:TaxAmount></cac:TaxTotal>`, net: "100.00", gross: "121.00",
    lines: line(1, "Chirie decembrie", "100.00", "S", 21, root + "Line"), ...o,
  };
  return `<?xml version="1.0" encoding="UTF-8"?>\n<${root} xmlns="urn:oasis:names:specification:ubl:schema:xsd:${root}-2" ${NS}><cbc:ID>${d.id}</cbc:ID><cbc:IssueDate>${d.issued}</cbc:IssueDate>${d.due}<cbc:DocumentCurrencyCode>${d.currency}</cbc:DocumentCurrencyCode>${d.supplier}${d.buyer}${d.extra}${d.tax}<cac:LegalMonetaryTotal><cbc:LineExtensionAmount currencyID="RON">0</cbc:LineExtensionAmount><cbc:TaxExclusiveAmount currencyID="RON">${d.net}</cbc:TaxExclusiveAmount><cbc:TaxInclusiveAmount currencyID="RON">${d.gross}</cbc:TaxInclusiveAmount></cac:LegalMonetaryTotal>${d.lines}</${root}>`;
}
const ok = s => { const r = readInvoice(s, "fs"); assert.ok(r.ok, JSON.stringify(r)); return r.invoice; };
const fails = (s, code, field) => assert.deepEqual(readInvoice(s, "fs"), { ok: false, code, ...(field ? { field } : {}) });

test("a plain invoice", () => {
  assert.deepEqual(ok(xml()), {
    company: "fs", supplierTaxId: "RO12345678", buyerTaxId: "RO87654321", supplierName: "Furnizor & Fiii SRL", documentId: "ABC 00123",
    series: "ABC", number: "00123", date: "2026-12-01", dueDate: "2026-12-31", currency: "RON", storno: false, net: 100, vat: 21, gross: 121,
    lines: [{ text: "Chirie decembrie", net: 100, vatRate: 21, vatTreatment: "normal" }],
  });
  assert.equal(readInvoice(xml(), "mag").invoice.company, "mag");
});

test("bytes, a byte order mark, other prefixes, CDATA and comments read the same", () => {
  const plain = ok(xml());
  assert.deepEqual(ok(new TextEncoder().encode("\uFEFF" + xml())), plain);
  assert.deepEqual(ok("\uFEFF" + xml()), plain);
  assert.deepEqual(ok(xml().replaceAll("cbc:", "x:").replaceAll(":cbc=", ":x=").replaceAll("cac:", "y:").replaceAll(":cac=", ":y=")), plain);
  assert.deepEqual(ok(xml().replace("Chirie decembrie", "<!-- a > b --><![CDATA[Chirie]]>\n   decembrie")), plain);
  assert.equal(ok(xml({ lines: line(1, "Ghiveci &#537;i p&#x103;m&#226;nt &lt;5L&gt;", "100.00") })).lines[0].text, "Ghiveci și pământ <5L>");
});

test("a credit note and a negative invoice are both a storno with negative amounts", () => {
  const credit = ok(xml({ root: "CreditNote", due: "<cac:PaymentMeans><cbc:PaymentDueDate>2026-12-15</cbc:PaymentDueDate></cac:PaymentMeans>" }));
  assert.deepEqual([credit.storno, credit.net, credit.vat, credit.gross, credit.lines[0].net, credit.dueDate], [true, -100, -21, -121, -100, "2026-12-15"]);
  const minus = ok(xml({ net: "-100.00", gross: "-121.00", tax: xmlTax("-21.00"), lines: line(1, "Chirie", "-100.00") }));
  assert.deepEqual([minus.storno, minus.net, minus.vat, minus.gross, minus.lines[0].net], [true, -100, -21, -121, -100]);
  const counted = line(1, "Chirie", "100", "S", 21, "CreditNoteLine").replace("<cbc:LineExt", '<cbc:CreditedQuantity unitCode="H87">4</cbc:CreditedQuantity><cbc:LineExt').replace("</cac:Item>", "</cac:Item><cac:Price><cbc:PriceAmount>25</cbc:PriceAmount></cac:Price>");
  const c = ok(xml({ root: "CreditNote", lines: counted })).lines[0];
  assert.deepEqual([c.quantity, c.unit, c.unitPrice, c.net], [-4, "H87", 25, -100]);
  // a returned item on a normal invoice does not make it a storno
  assert.equal(ok(xml({ lines: line(1, "Chirie", "150") + line(2, "Retur", "-50") })).storno, false);
  assert.ok(Object.is(ok(xml({ root: "CreditNote", tax: xmlTax("0") })).vat, 0));
  // a credit note written with minus signs gives money back twice over: read as it stands, but still a storno
  const odd = ok(xml({ root: "CreditNote", net: "-100", gross: "-121" }));
  assert.deepEqual([odd.storno, odd.net], [true, 100]);
});
const xmlTax = (v, cur = "RON") => `<cac:TaxTotal><cbc:TaxAmount currencyID="${cur}">${v}</cbc:TaxAmount></cac:TaxTotal>`;

test("reverse charge, exempt and out-of-scope lines", () => {
  const inv = ok(xml({ lines: line(1, "Cereale", "60", "AE", 0) + line(2, "Asigurare", "30", "E", 0) + line(3, "Taxa", "10", "O", null) }));
  assert.deepEqual(inv.lines.map(l => [l.vatRate, l.vatTreatment]), [[0, "reverse"], [0, "normal"], [0, "normal"]]);
  fails(xml({ lines: line(1, "Chirie", "100", "S", null) }), "missing", "InvoiceLine/ClassifiedTaxCategory/Percent");
});

test("a discount or charge on the whole document becomes a line, so the lines add up", () => {
  const ac = (on, v, why) => `<cac:AllowanceCharge><cbc:ChargeIndicator>${on}</cbc:ChargeIndicator>${why ? `<cbc:AllowanceChargeReason>${why}</cbc:AllowanceChargeReason>` : ""}<cbc:Amount currencyID="RON">${v}</cbc:Amount>${cat("TaxCategory", "S", 21)}</cac:AllowanceCharge>`;
  const inv = ok(xml({ extra: ac("false", "10.00", "") + ac("true", "5.00", "Transport"), net: "95.00", gross: "114.95", tax: xmlTax("19.95") }));
  assert.deepEqual(inv.lines.map(l => [l.text, l.net]), [["Chirie decembrie", 100], ["REDUCERE", -10], ["Transport", 5]]);
  assert.ok(!propose(inv, { history: new History() }).reasons.includes("total_mismatch"));
  // the discount of a single line is already in the line's net, it is not counted twice
  const own = line(1, "Chirie", "100.00").replace("<cac:Item>", ac("false", "7.00", "") + "<cac:Item>");
  assert.equal(ok(xml({ lines: own })).lines.length, 1);
});

test("the VAT total in the invoice's currency counts, not its value in lei", () => {
  const eur = xml({ currency: "EUR", tax: xmlTax("106.98", "RON") + xmlTax("21.00", "EUR") });
  assert.deepEqual([ok(eur).currency, ok(eur).vat], ["EUR", 21]);
  fails(xml({ currency: "EUR", tax: xmlTax("106.98", "RON") }), "missing", "TaxTotal/TaxAmount");
});

test("tax ids: VAT first, then the tax registration, never the trade register number", () => {
  const S = tax => xml({ supplier: party("AccountingSupplierParty", "X", tax) });
  assert.equal(ok(S(vatId("999", "TAX") + vatId("RO111"))).supplierTaxId, "RO111");
  assert.equal(ok(S(vatId("999", "TAX"))).supplierTaxId, "999");
  fails(S(""), "missing", "AccountingSupplierParty");
  assert.equal(ok(S("").replace("J40/1/2020", "12345678")).supplierTaxId, "12345678");
  fails(xml({ buyer: "" }), "missing", "AccountingCustomerParty");
});

test("series and number are cut at the last space, the rest is left as written", () => {
  assert.deepEqual(["ABC 00123", "PS99 nr. 9999", "NPE-123456789", " 77 "].map(s => splitNumber(s.trim())),
    [{ series: "ABC", number: "00123" }, { series: "PS99 nr.", number: "9999" }, { series: "", number: "NPE-123456789" }, { series: "", number: "77" }]);
});

test("what cannot be read says why, and nothing is guessed", () => {
  fails("", "malformed");
  fails("%PDF-1.7", "malformed");
  fails(xml().slice(0, -5), "malformed");
  fails(xml().replace("</cbc:ID>", "</cbc:Id>"), "malformed");
  fails(xml().replace("</Invoice>", ""), "malformed");
  fails(xml().replace("<cbc:ID>", "<cbc:ID junk>"), "malformed");
  fails(xml() + "<a/>", "malformed");
  fails(xml({ id: "A & B" }), "malformed");
  fails(xml({ id: "&nbsp;1" }), "malformed");
  fails(xml({ id: "&#0;1" }), "malformed");
  fails(xml().replace("<Invoice ", '<Invoice a="1" a="2" '), "malformed");
  fails(xml().replace("<cbc:ID>", "<zzz:ID>").replace("</cbc:ID>", "</zzz:ID>"), "malformed");
  fails(xml().replace("?>", '?><!DOCTYPE x [<!ENTITY a "b">]>'), "malformed");
  fails("<a>".repeat(100) + "</a>".repeat(100), "malformed");
  fails(`<Signature xmlns="http://www.w3.org/2000/09/xmldsig#"/>`, "not_invoice");
  fails(xml().replace("xsd:Invoice-2", "xsd:Order-2"), "not_invoice");
  fails(new Uint8Array([0x3c, 0x61, 0xff, 0x3e]), "encoding");
  fails(new TextEncoder().encode(xml().replace("UTF-8", "ISO-8859-2")), "encoding");
  fails("x".repeat(MAX_CHARS + 1), "too_big");
  for (const [o, code, field] of [
    [{ id: " " }, "missing", "ID"], [{ issued: "" }, "missing", "IssueDate"], [{ issued: "2026-02-30" }, "bad_value", "IssueDate"], [{ issued: "01.12.2026" }, "bad_value", "IssueDate"],
    [{ due: "<cbc:DueDate>soon</cbc:DueDate>" }, "bad_value", "DueDate"], [{ currency: "lei!" }, "bad_value", "DocumentCurrencyCode"], [{ net: "100,00" }, "bad_value", "LegalMonetaryTotal/TaxExclusiveAmount"],
    [{ gross: "" }, "missing", "LegalMonetaryTotal/TaxInclusiveAmount"], [{ gross: "1e3" }, "bad_value", "LegalMonetaryTotal/TaxInclusiveAmount"], [{ tax: "" }, "missing", "TaxTotal/TaxAmount"], [{ lines: "" }, "missing", "InvoiceLine"],
    [{ lines: line(1, "Chirie", "abc") }, "bad_value", "LineExtensionAmount"]]) fails(xml(o), code, field);
  assert.equal(ok(xml({ issued: "2026-12-01+02:00", due: "" })).date, "2026-12-01");
});

test("read, then proposed: three booked rents make the fourth green, another buyer is refused", () => {
  const h = new History();
  for (const m of ["09", "10", "11"]) h.add({ ...ok(xml({ id: "ABC 00" + m, issued: `2026-${m}-01`, lines: line(1, "Chirie luna " + m, "100") })), id: m, lines: [{ text: "Chirie luna " + m, net: 100, vatRate: 21, vatTreatment: "normal", productId: "P1", account: "628.01" }] });
  const p = propose(ok(xml()), { history: h, ownTaxId: "87654321" });
  assert.deepEqual([p.status, p.lines[0].target], ["green", { productId: "P1", account: "628.01" }]);
  assert.equal(propose(ok(xml()), { history: h, ownTaxId: "RO1" }).status, "wrong_company");
});
