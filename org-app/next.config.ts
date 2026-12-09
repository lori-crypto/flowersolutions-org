import type { NextConfig } from "next";

// Biztonsági fejlécek minden válaszra (audit 2026-12-06, K7).
// A CSP szándékosan megengedő ott, ahol az alkalmazásnak kell:
//  • script-src / style-src 'unsafe-inline': a Next.js beágyazott indító szkriptjei,
//    a React style={{…}} attribútumai és a nyomtatási ablakok (window.open + document.write)
//    miatt — nonce-alapú szigorítás külön lépés lenne;
//  • connect-src: a Supabase (REST, Auth, Storage; wss a valós idejű csatornához);
//  • img-src data: blob: — beágyazott ikonok, helyben előállított képek.
// Amit ténylegesen ad: keretbe ágyazás tiltása (kattintás-eltérítés), idegen
// forrásból szkript nem töltődik, a böngésző idegen címre nem küld adatot,
// külső oldal felé nem megy Referer (a fali kijelző címében kulcs van).
const clean = (v?: string) => (v ?? "").trim().replace(/^["']+|["']+$/g, "");

let supabaseOrigin = "";
try { supabaseOrigin = new URL(clean(process.env.NEXT_PUBLIC_SUPABASE_URL)).origin; } catch { /* nincs beállítva */ }
const supabaseSrc = [
  supabaseOrigin,
  supabaseOrigin.replace(/^https:/, "wss:"),
  "https://*.supabase.co",
  "wss://*.supabase.co",
].filter((v, i, a) => v && a.indexOf(v) === i).join(" ");

const dev = process.env.NODE_ENV !== "production";

const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: ${supabaseSrc}`,
  "font-src 'self' data:",
  `connect-src 'self' ${supabaseSrc}${dev ? " ws: http://localhost:*" : ""}`,
  "manifest-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const securityHeaders = [
  // Report-Only first (owner decision 2026-12-09): violations only show in the browser console,
  // nothing is blocked. Switch the key to "Content-Security-Policy" after Friday's click-through.
  { key: "Content-Security-Policy-Report-Only", value: csp },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
