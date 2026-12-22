// Builds the srcdoc of a post tool. The frame runs with sandbox="allow-scripts" and WITHOUT
// allow-same-origin: the page gets an opaque origin, so it cannot reach the login token.

export const TOOL_MAX_BYTES = 5 * 1024 * 1024; // same limit as the check in sql/55

// No network at all: a tool holds business data, and it is a self-contained file anyway.
// This applies even while the app's own CSP is Report-Only.
const TOOL_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

// In a srcdoc document "#tab" links resolve against the PARENT's URL, so a click would load the
// app itself into the frame, which X-Frame-Options / frame-ancestors blocks: the tool turns into
// an error page. Setting location.hash stays inside the document and still fires hashchange.
// (<base href="about:srcdoc"> would also do, but the app's base-uri 'self' forbids it.)
const HASH_LINKS =
  'document.addEventListener("click",function(e){' +
  'var a=e.target&&e.target.closest?e.target.closest(\'a[href^="#"]\'):null;' +
  "if(!a||e.defaultPrevented)return;" +
  'e.preventDefault();location.hash=a.getAttribute("href")})';

/** Prepended, not inserted into <head>: this way it precedes every script of the page, whatever its
 *  markup looks like. A srcdoc document never falls into quirks mode, so the late doctype is harmless. */
export function toolSrcDoc(html: string): string {
  return `<meta http-equiv="Content-Security-Policy" content="${TOOL_CSP}"><script>${HASH_LINKS}</script>${html}`;
}

export type ToolFileError = "size" | "encoding" | "not_html";

/** Checks an uploaded file. Accented text saved in another encoding would be stored garbled, so non-UTF-8 is refused. */
export function readToolFile(buf: ArrayBuffer): { html: string } | { error: ToolFileError } {
  if (buf.byteLength > TOOL_MAX_BYTES) return { error: "size" };
  let html: string;
  try { html = new TextDecoder("utf-8", { fatal: true }).decode(buf); }
  catch { return { error: "encoding" }; }
  // Postgres text cannot hold NUL
  if (html.includes("\u0000") || !/<(!doctype html|html|head|body|div|main|section|table)\b/i.test(html)) {
    return { error: "not_html" };
  }
  return { html };
}
