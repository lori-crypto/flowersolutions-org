// ZIP reading and the comparison with NEXUS (card a9dc716e), on invented files. No database, no network.
// Run: node --test org-app/lib/anafInbox.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { crc32, deflateRawSync } from "node:zlib";
import { unzip, BadZip } from "./zip.ts";
import { openZip } from "./anafInbox.ts";
import { BookedIndex, lineFit, sameWording, sentTwice } from "./invoiceCompare.ts";
import { bookedInvoices } from "./invoiceNexus.ts";

// A ZIP as ANAF's could look like; `o` spoils one thing in it.
function zip(files, o = {}) {
  const parts = [], dir = [];
  let at = 0;
  for (const [name, text, stored] of files) {
    const raw = Buffer.from(text), data = stored ? raw : deflateRawSync(raw), n = Buffer.from(name), h = Buffer.alloc(30), c = Buffer.alloc(46);
    const crc = o.crc ?? crc32(raw), size = o.size ?? raw.length;
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(stored ? 0 : 8, 8); h.writeUInt32LE(crc, 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(size, 22); h.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(o.flags ?? 0, 8); c.writeUInt16LE(o.method ?? (stored ? 0 : 8), 10); c.writeUInt32LE(crc, 16); c.writeUInt32LE(data.length, 20);
    c.writeUInt32LE(size, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    parts.push(h, n, data); dir.push(c, n); at += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(dir), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, cd, end]);
}
const names = z => unzip(z).map(f => [f.name, Buffer.from(f.data).toString()]);

test("a ZIP: packed and stored files, folders left out", () => {
  assert.deepEqual(names(zip([["a.xml", "<a/>".repeat(100)], ["d/", "", true], ["b.xml", "áő", true]])), [["a.xml", "<a/>".repeat(100)], ["b.xml", "áő"]]);
  assert.deepEqual(names(zip([])), []);
  assert.deepEqual(names(new Uint8Array(Buffer.concat([Buffer.from("junk before"), zip([["a", "x"]])])).subarray(11)), [["a", "x"]]); // a view into a bigger buffer
});

test("a ZIP that is cut, damaged, encrypted or blown up is refused", () => {
  const good = zip([["a.xml", "x".repeat(5000)]]);
  for (const b of [Buffer.alloc(0), Buffer.from("PK"), good.subarray(0, good.length - 30), zip([["a", "x"]], { crc: 1 }), zip([["a", "x"]], { flags: 1 }), zip([["a", "x"]], { method: 12 }),
    zip([["a", "x".repeat(5000)]], { size: 10 }), zip([["a", "x"]], { size: 50 * 1024 * 1024 }), zip(Array.from({ length: 11 }, (_, i) => ["f" + i, "x"]))]) assert.throws(() => unzip(b), BadZip);
});

const NS = `xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"`;
const party = (tag, id) => `<cac:${tag}><cac:Party><cac:PartyTaxScheme><cbc:CompanyID>${id}</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme><cac:PartyLegalEntity><cbc:RegistrationName>Proba SRL</cbc:RegistrationName></cac:PartyLegalEntity></cac:Party></cac:${tag}>`;
const INVOICE = `<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" ${NS}><cbc:ID>AB 7</cbc:ID><cbc:IssueDate>2026-12-01</cbc:IssueDate><cbc:DocumentCurrencyCode>RON</cbc:DocumentCurrencyCode>${party("AccountingSupplierParty", "RO111222")}${party("AccountingCustomerParty", "RO35975113")}<cac:TaxTotal><cbc:TaxAmount currencyID="RON">21</cbc:TaxAmount></cac:TaxTotal><cac:LegalMonetaryTotal><cbc:TaxExclusiveAmount>100</cbc:TaxExclusiveAmount><cbc:TaxInclusiveAmount>121</cbc:TaxInclusiveAmount></cac:LegalMonetaryTotal><cac:InvoiceLine><cbc:ID>1</cbc:ID><cbc:InvoicedQuantity unitCode="H87">4</cbc:InvoicedQuantity><cbc:LineExtensionAmount>100</cbc:LineExtensionAmount><cac:Item><cbc:Name>Hartie</cbc:Name><cac:ClassifiedTaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>21</cbc:Percent></cac:ClassifiedTaxCategory></cac:Item><cac:Price><cbc:PriceAmount>25</cbc:PriceAmount></cac:Price></cac:InvoiceLine></Invoice>`;
const SIGNATURE = `<Signature xmlns="http://www.w3.org/2000/09/xmldsig#"><SignedInfo/></Signature>`;

test("one message: the invoice is taken, the signature beside it is not", () => {
  const got = openZip(zip([["semnatura_1.xml", SIGNATURE], ["1.xml", INVOICE]]), "fs");
  assert.deepEqual([got.invoice.series, got.invoice.number, got.invoice.gross, got.invoice.company], ["AB", "7", 121, "fs"]);
  assert.deepEqual(got.invoice.lines, [{ text: "Hartie", net: 100, vatRate: 21, vatTreatment: "normal", quantity: 4, unit: "H87", unitPrice: 25 }]);
  assert.match(got.sha256, /^[0-9a-f]{64}$/);
});

test("a message without exactly one readable invoice says why", () => {
  const why = (...files) => openZip(zip(files), "fs").code;
  assert.equal(why(["s.xml", SIGNATURE]), "not_invoice");
  assert.equal(why(["a.xml", INVOICE], ["b.xml", INVOICE]), "two_invoices");
  assert.equal(why(["s.xml", SIGNATURE], ["a.xml", INVOICE.replace("<cbc:IssueDate>2026-12-01</cbc:IssueDate>", "")]), "missing");
  assert.equal(why(["a.xml", "<Invoice"]), "malformed");
  assert.equal(openZip(Buffer.from("nothing"), "fs").code, "bad_zip");
});

// ── NEXUS ──
let next = 0;
function booked(o = {}, lines = [{ net: 100 }]) {
  const id = "N" + ++next, net = lines.reduce((s, l) => s + l.net, 0);
  return [{ id_document: id, id_extern: o.ext ?? "", moneda: "RON", tip_document: "Factura", data_cr: "2026-12-02T10:00", cif_furnizor: "RO111222", den_furnizor: "Proba", serie_document: "AB", numar_document: "7", data_document: "2026-12-01", valoare: net, valoare_cu_tva: o.total ?? net * 1.21, ...o },
    lines.map(l => ({ id_document: id, denumire_sup: l.text ?? "Hartie", cantitate: 1, pret_achizitie: l.net, cota_tva_int: l.rate ?? 21, id_produs: "P", den_produs: "P", cont_produs: "604", corectie_tva: l.corr ?? 0 }))];
}
const index = (...bs) => new BookedIndex(bookedInvoices("fs", bs.map(b => b[0]), bs.flatMap(b => b[1])));
const inv = (o = {}) => ({ company: "fs", supplierTaxId: "111222", series: "AB", number: "7", date: "2026-12-01", storno: false, net: 100, vat: 21, gross: 121, lines: [], ...o });

test("in NEXUS: supplier, date, value and number; the way the number is written does not matter", () => {
  const is = (i, ...b) => index(...b).find(i) !== null;
  assert.ok(is(inv(), booked()));
  assert.ok(is(inv({ supplierTaxId: "RO 111222" }), booked({ serie_document: "", numar_document: "AB0007" }))); // other cut, leading zeros
  assert.ok(is(inv({ gross: 121.02 }), booked({ total: 121.02 }, [{ net: 100, corr: 0.02 }]))); // the bookkeeper's VAT correction
  assert.ok(is(inv({ number: "7A", series: "" }), booked({ serie_document: "", numar_document: "7A" })));
  for (const [i, b] of [[inv({ date: "2026-12-02" }), booked()], [inv({ gross: 122 }), booked()], [inv({ number: "8" }), booked()], [inv({ supplierTaxId: "111223" }), booked()], [inv(), booked({ anulare: true })],
    [inv({ series: "", number: "" }), booked({ serie_document: "", numar_document: "" })]]) assert.equal(is(i, b), false);
  // two that would do: the one with the same series
  const a = booked({ serie_document: "XX" }), b = booked();
  assert.equal(index(a, b).find(inv()).inv.id, b[0].id_document);
});

test("the same invoice sent twice: the later message is the odd one", () => {
  const list = [["100", inv()], ["99", inv({ supplierTaxId: "RO111222" })], ["101", inv({ number: "8" })], ["102", inv({ gross: 120 })]].map(([messageId, i]) => ({ messageId, inv: i }));
  assert.deepEqual([...sentTwice(list)], ["100"]);
});

test("how the lines were booked", () => {
  const l = (net, rate = 21, text = "Hartie") => ({ text, net, vatRate: rate, vatTreatment: "normal" });
  assert.equal(lineFit([l(1), l(2)], [l(2), l(1.04)]), "same");
  assert.equal(lineFit([l(1), l(2), l(5, 11)], [l(3), l(5, 11)]), "per_rate");
  assert.equal(lineFit([l(1), l(2, 11)], [l(3)]), "regrouped");
  assert.equal(lineFit([l(1)], [l(2)]), "different");
  assert.equal(lineFit([l(1)], [l(1), l(0.01, 21, "DIFERENTE CALCUL ZECIMALE IMPORT EFACTURA")]), "same"); // NEXUS adds that line itself
  assert.equal(sameWording([l(1, 21, "Chirie 12"), l(1, 21, "Chirie 11"), l(2)], [l(1, 21, "CHIRIE"), l(2, 21, "Altceva")]), 1);
});
