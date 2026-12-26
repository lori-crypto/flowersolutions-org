#!/usr/bin/env node
// Commands of the e-Factura downloader. See README.md. Node >= 22, no packages.
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { freshToken } from "./anaf.mjs";
import { inbox } from "./inbox.mjs";
import { alerts, daily, probe } from "./run.mjs";
import { askHidden, lock, readSecret, writeSecret } from "./secrets.mjs";

const HELP = `Használat: node main.mjs <parancs>
  kulcsok-anaf         az ANAF-nál kapott Client ID, Secret és visszahívási cím bevitele (a beírt kulcs nem látszik)
  kulcsok-management   a Management rendszer címe és a letöltő kulcsa (a beírt kulcs nem látszik)
  proba                cégenként igen / nem: van-e joga a digitális aláírásnak; semmit nem tölt le
  letolt [--notify]    a napi futás; --notify: hiba esetén Telegram-üzenet
  allapot              mi van beállítva, meddig él a belépés; kulcsot nem ír ki
  belepes              egyszeri belépés digitális aláírással (még nincs kész: a gép és az aláírás típusa dönti el)`;
const NOTIFY = process.env.ANAF_NOTIFY || "/Users/lorand/marveen/scripts/notify.sh";
const day = ms => (ms ? new Date(ms).toLocaleDateString("sv-SE", { timeZone: "Europe/Bucharest" }) : "nincs");
const stop = text => { console.error(text); process.exitCode = 1; };

async function askOpen(question) {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try { return (await rl.question(question)).trim(); } finally { rl.close(); }
}
function address(text, plainAllowed) {
  const u = new URL(text);
  if (u.protocol !== "https:" && !(plainAllowed && u.protocol === "http:" && u.hostname === "localhost")) throw new Error("https cím kell");
  return u.href;
}

const COMMANDS = {
  async "kulcsok-anaf"() {
    const redirectUri = address(await askOpen("Visszahívási cím (Callback URL), pontosan ahogy az ANAF-nál áll: "), true);
    const clientId = await askHidden("Client ID (nem látszik): "), clientSecret = await askHidden("Client Secret (nem látszik): ");
    if (clientId.length < 16 || clientSecret.length < 16) return stop("Túl rövid, valószínűleg nem a teljes kulcs. Semmit nem mentettem.");
    writeSecret("app.json", { clientId, clientSecret, redirectUri });
    console.log("Elmentve.");
  },
  async "kulcsok-management"() {
    const url = new URL(address(await askOpen("A Management rendszer címe (https://...): "), false)).origin;
    const key = await askHidden("A letöltő kulcsa (nem látszik): ");
    if (key.length < 32) return stop("Túl rövid, legalább 32 karakter kell. Semmit nem mentettem.");
    writeSecret("inbox.json", { url, key });
    console.log("Elmentve.");
  },
  async belepes() { stop("Ez a parancs még nincs kész: előbb el kell dőlnie, melyik gépen van a digitális aláírás."); },
  async proba() {
    const free = lock();
    try {
      const token = await freshToken(readSecret("app.json"), readSecret("token.json"), t => writeSecret("token.json", t));
      for (const c of await probe(token)) console.log(`${c.name}: ${c.right ? "igen" : c.right === false ? "nem, erre a cégre nincs jog az SPV-ben" : `nem derült ki (${c.code})`}`);
    } finally { free(); }
  },
  async letolt(args) {
    const free = lock();
    try {
      const link = readSecret("inbox.json");
      if (!link) return stop("Hiányzik a Management kulcsa: node main.mjs kulcsok-management");
      console.log(`--- ${new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" })}`);
      const result = await daily({ app: readSecret("app.json"), token: readSecret("token.json"), saveToken: t => writeSecret("token.json", t), box: inbox(link) });
      const told = alerts(readSecret("state.json"), result);
      if (args.includes("--notify")) {
        for (const text of told.texts) execFileSync("/bin/bash", [NOTIFY, text], { stdio: "ignore", timeout: 60_000 });
        writeSecret("state.json", told.state); // only once they went out: what was not sent is sent tomorrow
      }
      for (const text of told.texts) console.log("jelzés: " + text);
      if (result.companies.some(c => !c.ok || c.compareError)) process.exitCode = 1;
    } finally { free(); }
  },
  async allapot() {
    const app = readSecret("app.json"), token = readSecret("token.json"), link = readSecret("inbox.json");
    console.log(`ANAF-alkalmazás: ${app ? "megvan" : "nincs"}\nManagement-kulcs: ${link ? "megvan" : "nincs"}`);
    console.log(token ? `Belépés: megvan, a hozzáférés ${day(token.accessUntil)}-ig, a megújítás ${day(token.refreshUntil)}-ig él` : "Belépés: nincs");
  },
};

const [name, ...args] = process.argv.slice(2);
if (!Object.hasOwn(COMMANDS, name ?? "")) { console.log(HELP); process.exitCode = name ? 1 : 0; }
else {
  // only our own codes and texts: a system error may quote a file's content or an address
  try { await COMMANDS[name](args); } catch (e) { stop(`Megállt: ${e?.code ?? "unexpected"}`); }
}
