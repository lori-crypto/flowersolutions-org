// Account number -> Romanian name for the invoice screen (card 56928d9c), the same names as on the account map page.
// Only names live here. An account that is in neither list has no name on the screen either: never fill one in from
// memory, take it from the map or from NEXUS.

/** Names NEXUS itself gives to exactly this account, spelled as NEXUS spells them. */
const NEXUS: Record<string, string> = {
  "208.02": "RUE 1236- DIGITALIZAREA ALTE IMOBILIZARI NECORPOR",
  "214": "MOBILIER, BIROTICA SI ALTE M.F.",
  "214.01": "MOBILIER, BIROTICA SI ALTE M.F.",
  "3028": "ALTE MATERIALE CONSUMABILE",
  "303": "MATERIALE DE NAT. OBIECTE DE INVENTAR",
  "6022.01": "Cheltuieli privind combustibilii 100%",
  "609": "REDUCERI COMERCIALE PRIMITE",
  "626": "CH.POSTALE SI TAXE DE TELECOMUNICATII",
  "628.01": "CH.CU ALTE SERVICII EXECUTATE DE TERTI",
  // goods: the map leaves them out, NEXUS names them
  "371.01": "MARFURI CU RIDICATA",
  "371.02.01": "MARFURI CU AMANUNTUL 11%",
  "371.02.02": "MARFURI CU AMANUNTUL 21%",
};

/** Standard chart of accounts, by the number before the first dot: also names the sub-accounts NEXUS has no name for. */
const STANDARD: Record<string, string> = {
  "167": "Alte împrumuturi și datorii asimilate",
  "208": "Alte imobilizări necorporale",
  "2131": "Echipamente tehnologice (mașini, utilaje și instalații de lucru)",
  "2133": "Mijloace de transport",
  "214": "Mobilier, aparatură birotică, echipamente de protecție și alte active corporale",
  "231": "Imobilizări corporale în curs de execuție",
  "3024": "Piese de schimb",
  "3028": "Alte materiale consumabile",
  "303": "Materiale de natura obiectelor de inventar",
  "4091": "Furnizori - debitori pentru cumpărări de bunuri de natura stocurilor",
  "4092": "Furnizori - debitori pentru prestări de servicii",
  "4093": "Avansuri acordate pentru imobilizări corporale",
  "471": "Cheltuieli înregistrate în avans",
  "473": "Decontări din operațiuni în curs de clarificare",
  "5328": "Alte valori",
  "6022": "Cheltuieli privind combustibilii",
  "604": "Cheltuieli privind materialele nestocate",
  "6051": "Cheltuieli privind consumul de energie",
  "6052": "Cheltuieli privind consumul de apă",
  "6053": "Cheltuieli privind consumul de gaze naturale",
  "609": "Reduceri comerciale primite",
  "611": "Cheltuieli cu întreținerea și reparațiile",
  "615": "Cheltuieli cu pregătirea personalului",
  "622": "Cheltuieli privind comisioanele și onorariile",
  "6231": "Cheltuieli de protocol",
  "6232": "Cheltuieli de reclamă și publicitate",
  "624": "Cheltuieli cu transportul de bunuri și personal",
  "625": "Cheltuieli cu deplasări, detașări și transferări",
  "626": "Cheltuieli poștale și taxe de telecomunicații",
  "627": "Cheltuieli cu serviciile bancare și asimilate",
  "628": "Alte cheltuieli cu serviciile executate de terți",
  "6581": "Despăgubiri, amenzi și penalități",
  "6582": "Donații acordate",
  "6584": "Cheltuieli cu sumele sau bunurile acordate ca sponsorizări",
  "666": "Cheltuieli privind dobânzile",
  "668": "Alte cheltuieli financiare",
  "767": "Venituri din sconturi obținute",
  // Not on the map: 6123 and 618 came with OMF 2649/2023, which changed OMFP 1802/2014. The names were taken from
  // several professional sites that agree (web search, 2026-12-26); the official text itself was not opened.
  "6123": "Cheltuieli cu chiriile",
  "618": "Cheltuieli de consultanță",
};

const own = (list: Record<string, string>, key: string) => (Object.hasOwn(list, key) ? list[key] : "");

/** The account's name, or "" when nobody gave it one. */
export function accountName(account: string): string {
  const a = account.replace(/\s/g, "");
  return own(NEXUS, a) || own(STANDARD, a.split(".")[0]);
}
