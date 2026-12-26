# e-Factura letöltő (ANAF)

Naponta letölti a két cég kapott e-Factura számláit az ANAF-tól, és átadja a Management rendszernek. A Mac minin fut, nem a szerveren. Csomag nem kell hozzá, csak Node 22 vagy újabb.

**Csak olvas.** Az ANAF-nak három címét hívja: üzenetlista, letöltés, token. Feltöltés, üzenetküldés nincs benne, ezt a `readonly.test.mjs` bizonyítja. A NEXUS-ba semmi nem kerül.

## Mi történik egy nap

1. Megújítja a belépést, ha 10 napon belül lejárna.
2. Cégenként lekéri a kapott számlák listáját: az utolsó sikeres letöltéstől, 3 nap ráhagyással; először 60 napra vissza.
3. Letölti azt, ami még nincs meg, a zárt tárhelyre teszi, és a Management beolvassa.
4. A Management összeveti a NEXUS-szal: bent van, hiányzik, vagy áru, amit a webshop visz be. A hiányzókra javaslatot tesz. Ha a NEXUS nem felel, nem ítél.

Ami nem jött le, azt a következő napokon újra próbálja. Ugyanaz a számla kétszer nem kerülhet be: a cég és az ANAF-üzenet száma együtt egyedi.

## Parancsok

| Parancs | Mit tesz |
|---|---|
| `node main.mjs kulcsok-anaf` | Client ID és Secret bevitele. A beírt kulcs nem látszik. |
| `node main.mjs kulcsok-management` | A Management címe és a letöltő kulcsa. A beírt kulcs nem látszik. |
| `node main.mjs cimek` | A két visszahívási cím, amit az ANAF-nál be kell jelenteni. |
| `node main.mjs belepes` | Egyszeri belépés digitális aláírással, egy másik gépről. |
| `node main.mjs belepes --masolas` | Tartalék: a böngésző címsorát kell bemásolni egy oldalra. |
| `node main.mjs proba` | Cégenként igen vagy nem: van-e joga az aláírásnak. Semmit nem tölt le. Ha az ANAF válasza ismeretlen, kiírja a mezőneveket, adat nélkül. |
| `node main.mjs letolt` | A napi futás. `--notify` kapcsolóval hiba esetén Telegram-üzenet megy. |
| `node main.mjs allapot` | Mi van beállítva, meddig él a belépés. Kulcsot nem ír ki. |

## Belépés egy másik gépről

A digitális aláírás USB-kulcs, és csak egy másik gépen működik. A token viszont a Mac minin marad.

1. A Mac minin elindul a `belepes`. Kiír egy linket, amely 20 percig él.
2. A másik gépen, ahol az USB-kulcs van, meg kell nyitni a linket, és belépni az ANAF-nál. A gépnek ugyanabban a Tailscale-hálózatban kell lennie.
3. Az ANAF a böngészőt a Mac mini Tailscale-címére küldi vissza. A program megkapja a kódot, és azonnal tokenre cseréli.

A link csak a Tailscale-hálózaton belül nyílik meg. A 8444-es portot a program nyitja meg a belépés idejére, utána bezárja. A Mac mini nyilvános címéhez (443) nem nyúl. A kódot csak az a böngésző hozhatja vissza, amelyik a linket megnyitotta.

**Tartalék (`--masolas`):** ha az ANAF nem fogadja el a Tailscale-címet. A böngésző ilyenkor egy nem létező oldalra jut, és a címsort 60 másodpercen belül be kell másolni a link oldalára.

Az ANAF űrlapján a "Callback URL 1" mellett van "+" gomb, ezért mindkét címet egyszerre kell bejelenteni.

## Titkok

A `~/.config/anaf-letolto/` mappában vannak (700), fájlonként 600-as joggal: `app.json`, `token.json`, `inbox.json`. A program nem olvas olyan fájlt, amit más is láthat, és nem ír git-repóba. A PIN és a digitális aláírás soha nem kerül ide, azt csak a böngésző látja.

A naplóba csak darabszám és hibakód kerül.

A Management oldalán az `ANAF_INBOX_SECRET` környezeti változó a párja az `inbox.json` kulcsának (legalább 32 karakter). Ez a kulcs csak a `/api/szamla-anaf` végpontot nyitja.

## Mikor szól

- Ha egy nap nem sikerült, azonnal; ha 2, majd ha 30 napja nem sikerül, újra.
- Ha a belépés 30, majd ha 7 napon belül lejár.
- Ha egy számla 2 napnál régebben az ANAF listáján van, de nem került be.

## Telepítés (csak Lori igenjével)

1. `sql/59_anaf_letoltes.sql` futtatása a Supabase-ben.
2. `ANAF_INBOX_SECRET` a Vercelen, majd a kód kiadása.
3. Ennek a mappának a másolata ide: `~/DEV/CLOUDE/ANAF-LETOLTO`.
4. Kulcsok, belépés, `proba`.
5. Egy kézi `letolt`, a számok átnézése.
6. Az ütemezés: `ro.flowersolutions.anaf-letolto.plist`, minden nap 5:30.

## Amit az első belépéskor ellenőrizni kell

Az ANAF e-Factura leírása (mfinante.gov.ro) innen nem nyílt meg. Amit másodkézből tudunk, az az `anaf.mjs`-ben `TO CONFIRM` jelet kapott: a hibaszövegek és az üzenet idejének alakja. Ha az ANAF mást válaszol, a program hibával megáll, nem veszi üres napnak.

## Teszt

```
node --test "anaf-letolto/*.test.mjs" "org-app/lib/*.test.mjs"
```
