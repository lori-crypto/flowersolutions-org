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
| `node main.mjs kulcsok-anaf` | Client ID, Secret és visszahívási cím bevitele. A beírt kulcs nem látszik. |
| `node main.mjs kulcsok-management` | A Management címe és a letöltő kulcsa. A beírt kulcs nem látszik. |
| `node main.mjs belepes` | Egyszeri belépés digitális aláírással. **Még nincs kész.** |
| `node main.mjs proba` | Cégenként igen vagy nem: van-e joga az aláírásnak. Semmit nem tölt le. |
| `node main.mjs letolt` | A napi futás. `--notify` kapcsolóval hiba esetén Telegram-üzenet megy. |
| `node main.mjs allapot` | Mi van beállítva, meddig él a belépés. Kulcsot nem ír ki. |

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
node --test anaf-letolto/anaf-letolto.test.mjs anaf-letolto/readonly.test.mjs org-app/lib/anafInbox.test.mjs
```
