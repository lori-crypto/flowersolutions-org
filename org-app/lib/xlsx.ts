// A small .xlsx writer for the browser: a few sheets of text, numbers and dates, no dependency. Text is always stored as
// text (never as a formula), and it stays text when somebody edits the cell in Excel (quotePrefix).
export type Cell = string | number | { date: string } | { count: number } | null; // number: an amount; date: YYYY-MM-DD
export type Row = { cells: Cell[]; look?: "head" | "mark" };
export type Sheet = { name: string; widths: number[]; rows: Row[]; freeze?: boolean };

const esc = (s: string) => s.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const col = (i: number): string => (i >= 26 ? col(Math.floor(i / 26) - 1) : "") + String.fromCharCode(65 + (i % 26));
const serial = (d: string) => Date.parse(d + "T00:00:00Z") / 86400000 + 25569;
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main", REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG = "http://schemas.openxmlformats.org/package/2006";

// cellXfs: text, amount, date, count; the four plain, then on yellow, then as a header
const STYLES = `${XML}<styleSheet xmlns="${MAIN}"><numFmts count="1"><numFmt numFmtId="164" formatCode="dd\\.mm\\.yyyy"/></numFmts>`
  + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
  + '<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
  + ["FFFFF3CD", "FFE8ECF1"].map(c => `<fill><patternFill patternType="solid"><fgColor rgb="${c}"/></patternFill></fill>`).join("") + "</fills>"
  + '<borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="12">'
  + [[0, 0], [0, 2], [1, 3]].flatMap(([font, fill]) => ['numFmtId="49" quotePrefix="1"', 'numFmtId="4"', 'numFmtId="164"', 'numFmtId="1"']
    .map(f => `<xf ${f} fontId="${font}" fillId="${fill}" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/>`)).join("") + "</cellXfs></styleSheet>";

function sheetXml(s: Sheet): string {
  const rows = s.rows.map((r, y) => `<row r="${y + 1}">` + r.cells.map((c, x) => {
    const at = col(x) + (y + 1), look = (kind: number) => kind + (r.look === "head" ? 8 : r.look === "mark" ? 4 : 0);
    if (c === null || c === "") return `<c r="${at}" s="${look(0)}"/>`;
    if (typeof c === "number") return `<c r="${at}" s="${look(1)}"><v>${c}</v></c>`;
    if (typeof c === "object" && "count" in c) return `<c r="${at}" s="${look(3)}"><v>${c.count}</v></c>`;
    if (typeof c === "object") return `<c r="${at}" s="${look(2)}"><v>${serial(c.date)}</v></c>`;
    return `<c r="${at}" s="${look(0)}" t="inlineStr"><is><t xml:space="preserve">${esc(c.slice(0, 32000))}</t></is></c>`;
  }).join("") + "</row>").join("");
  return `${XML}<worksheet xmlns="${MAIN}"><sheetViews><sheetView workbookViewId="0">`
    + (s.freeze ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' : "") + "</sheetView></sheetViews>"
    + `<cols>${s.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols><sheetData>${rows}</sheetData></worksheet>`;
}

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
const crc32 = (b: Uint8Array) => { let c = ~0; for (const x of b) c = TABLE[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
/** A zip archive with the files stored as they are. */
function zip(files: [string, string][]): Uint8Array<ArrayBuffer> {
  const enc = new TextEncoder(), parts: Uint8Array[] = [], index: Uint8Array[] = [];
  const record = (sign: number, words: [number, 2 | 4][]) => {
    const v = new DataView(new ArrayBuffer(4 + words.reduce((s, w) => s + w[1], 0)));
    v.setUint32(0, sign, true);
    let at = 4;
    for (const [n, size] of words) { if (size === 2) v.setUint16(at, n, true); else v.setUint32(at, n, true); at += size; }
    return new Uint8Array(v.buffer);
  };
  let at = 0;
  for (const [name, text] of files) {
    const n = enc.encode(name), b = enc.encode(text);
    const common: [number, 2 | 4][] = [[20, 2], [0x800, 2], [0, 2], [0, 2], [0x21, 2], [crc32(b), 4], [b.length, 4], [b.length, 4], [n.length, 2], [0, 2]];
    parts.push(record(0x04034b50, common), n, b);
    index.push(record(0x02014b50, [[20, 2], ...common, [0, 2], [0, 2], [0, 2], [0, 4], [at, 4]]), n);
    at += 30 + n.length + b.length;
  }
  const size = index.reduce((s, x) => s + x.length, 0), all = [...parts, ...index, record(0x06054b50, [[0, 2], [0, 2], [files.length, 2], [files.length, 2], [size, 4], [at, 4], [0, 2]])];
  const out = new Uint8Array(all.reduce((s, x) => s + x.length, 0));
  let to = 0;
  for (const x of all) { out.set(x, to); to += x.length; }
  return out;
}

export function xlsx(sheets: Sheet[]): Uint8Array<ArrayBuffer> {
  const n = sheets.map((_, i) => i + 1), type = "application/vnd.openxmlformats-officedocument.spreadsheetml.";
  return zip([
    ["[Content_Types].xml", `${XML}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>`
      + `<Override PartName="/xl/workbook.xml" ContentType="${type}sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${type}styles+xml"/>`
      + n.map(i => `<Override PartName="/xl/worksheets/sheet${i}.xml" ContentType="${type}worksheet+xml"/>`).join("") + "</Types>"],
    ["_rels/.rels", `${XML}<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `${XML}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>`
      + sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("") + "</sheets></workbook>"],
    ["xl/_rels/workbook.xml.rels", `${XML}<Relationships xmlns="${PKG}/relationships">`
      + n.map(i => `<Relationship Id="rId${i}" Type="${REL}/worksheet" Target="worksheets/sheet${i}.xml"/>`).join("")
      + `<Relationship Id="rId${n.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`],
    ["xl/styles.xml", STYLES],
    ...sheets.map((s, i): [string, string] => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)]),
  ]);
}
