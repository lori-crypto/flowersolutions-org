"use client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase, withAuthRetry, signOutAndGo } from "@/lib/supabaseClient";
import { useI18n } from "@/lib/i18n";
import { TopNav, fetchMyCaps, capHas, routeForCaps, NoAccessScreen } from "@/lib/TopNav";
import type { Company, Place, Reason } from "@/lib/invoiceEngine";
import { accountName } from "@/lib/invoiceAccounts";
import { groupOf, entryMonth, lineKind, isMissed, differs, waiting, sameAs, asBooked, allBooked, tellApart, type Group, type LineKind } from "@/lib/invoiceGroups";
import { wrongLines, wrongMonths, offerAccount, sameMarked, isAccount, loadedMonths, type Wrong } from "@/lib/invoiceWrong";
import { wrongReport } from "@/lib/invoiceReport";
import { xlsx } from "@/lib/xlsx";
import { readClosed, saveClosed } from "@/lib/invoiceFolds";
import {
  loadTrial, loadMonth, findProducts, decideLines, correctLines, markLines, markGoods, undoRule, switchOff, makeLive,
  type TrialData, type InvoiceRow, type LineRow, type Pick, type ProductRow, type ProposalRow, type Decision, type RuleRow,
} from "@/lib/invoices";

// Számla-javaslatok, PRÓBA mód (56928d9c, a terv 4.2. pontja): régi, már könyvelt számlákon.
// Innen a NEXUS-ba semmi nem megy; a döntés és a szabály a saját inv_ tábláinkba kerül.

const money = (n: number) => n.toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const lastMonth = () => { const d = new Date(); return new Date(Date.UTC(d.getFullYear(), d.getMonth() - 1, 1)).toISOString().slice(0, 7); };

export default function SzamlakPage() {
  const { t, lang, setLang } = useI18n();
  const router = useRouter();
  const [may, setMay] = useState<boolean | null>(null);
  const [company, setCompany] = useState<Company>("fs");
  const [month, setMonth] = useState(lastMonth);
  const [data, setData] = useState<TrialData | null>(null);
  const [tab, setTab] = useState<"list" | "rules">("list");
  const [filter, setFilter] = useState<Group | "wrong">("open");
  const [period, setPeriod] = useState(""); // of the wrong accounts: a year or a month, by the date of the invoice
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set()); // invoice ids, both companies
  // What was worked on stays in the list it was opened from, until the person moves on. With `shut` it is finished: folded
  // here only, not among the closed ones the browser keeps.
  const [held, setHeld] = useState<ReadonlyMap<string, Held>>(new Map());
  const [note, setNote] = useState<Note | null>(null); // the last answer to a button, shown beside it
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const [stopped, setStopped] = useState<string | null>(null); // the month where loading the year broke off
  const moveOn = () => { setHeld(new Map()); setNote(null); };

  const refresh = useCallback(async (c: Company, along?: (d: TrialData) => void) => {
    try {
      const d = await withAuthRetry(() => loadTrial(c));
      setClosed(now => new Set([...now, ...readClosed(c).keys()]));
      along?.(d); // drawn together with the new data
      setData(d);
      return true;
    } catch (e) { setMsg({ text: (e as Error).message, bad: true }); return false; }
  }, []);

  useEffect(() => {
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { router.replace("/login"); return; }
      const caps = await fetchMyCaps();
      if (!capHas(caps, "szamlabevitel")) {
        const target = routeForCaps(caps);
        if (target) { router.replace(target); return; }
        setMay(false); return;
      }
      setMay(true);
      await refresh("fs");
    })();
  }, [router, refresh]);

  const switchCompany = async (c: Company) => {
    setCompany(c); setData(null); setMsg(null); setStopped(null); moveOn(); setBusy(true);
    await refresh(c);
    setBusy(false);
  };
  const load = async () => {
    setBusy(true); setMsg({ text: t("inv_loading") });
    try {
      const r = await loadMonth(company, month);
      await refresh(company, moveOn);
      setMsg({ text: t("inv_loaded").replace("{n}", String(r.invoices)).replace("{a}", String(r.added)).replace("{p}", String(r.proposals)) });
    } catch (e) { setMsg({ text: t((e as Error).message === "no_key" ? "inv_no_key" : "inv_failed"), bad: true }); }
    finally { setBusy(false); }
  };
  /** One month after the other, the newest last: every load leaves its own history in the product search. */
  const loadYear = async () => {
    const year = month.slice(0, 4), now = new Date().toISOString().slice(0, 7), all = Array.from({ length: 12 }, (_, k) => `${year}-${String(k + 1).padStart(2, "0")}`).filter(m => m <= now);
    const from = stopped && all.includes(stopped) ? all.indexOf(stopped) : 0;
    if (!all.length || (!from && !confirm(t("inv_year_sure").replace("{y}", year).replace("{n}", String(all.length))))) return;
    setBusy(true); setStopped(null); moveOn();
    let added = 0, failed: string | null = null, why = "inv_failed";
    for (const m of all.slice(from)) {
      setMsg({ text: t("inv_year_now").replace("{m}", m).replace("{k}", String(all.indexOf(m) + 1)).replace("{n}", String(all.length)) });
      try { added += (await loadMonth(company, m)).added; }
      catch (e) { failed = m; if ((e as Error).message === "no_key") why = "inv_no_key"; break; }
    }
    const fresh = await refresh(company);
    setStopped(failed);
    if (failed) setMsg({ bad: true, text: t("inv_year_stopped").replace("{m}", failed) + " " + t(why) });
    else if (fresh) setMsg({ text: t("inv_year_done").replace("{y}", year).replace("{a}", String(added)) });
    setBusy(false);
  };
  /** Runs one write, then shows what is stored now. */
  const act: Act = async (fn, at) => {
    setBusy(true); setMsg(null); setNote(null);
    let said: Said | null = null;
    try { said = await withAuthRetry(async () => (await fn()) ?? null); }
    catch (e) { said = { bad: true, text: at ? t("inv_not_saved") + " " + (e as Error).message : (e as Error).message }; }
    const wait = (d: TrialData | null) => { const i = d?.invoices.find(x => x.id === at?.inv); return i && d ? waiting(i, d) : 0; };
    let finished = false;
    const fresh = await refresh(company, d => {
      if (!at) return;
      finished = !at.stay && (at.goods ? !said?.bad : wait(data) > 0 && wait(d) === 0);
      setHeld(now => new Map(now).set(at.inv, finished ? { shut: true, goods: at.goods } : now.get(at.inv) ?? {}));
    });
    if (finished && said?.bad) said = null; // the answer got lost, the saving did not
    if (!fresh && !said?.bad) said = { bad: true, text: t("inv_stale") };
    if (said) { setMsg(said); if (at) setNote({ ...at, ...said }); }
    setBusy(false);
  };

  const wrong = useMemo(() => (data ? wrongLines(data) : new Map<string, Wrong>()), [data]);
  const months = useMemo(() => wrongMonths(data?.invoices ?? [], wrong), [data, wrong]);

  if (may === false) return <NoAccessScreen active="invoices" />;
  if (!may) return <div className="center-msg">{t("loading")}</div>;

  const here = data?.invoices.filter(i => entryMonth(i, data) === month) ?? []; // every list but the wrong accounts shows the month of entry, like the picker
  const elsewhere = new Map<string, number>(); // the other months with something to decide
  if (data) for (const i of data.invoices) { const m = entryMonth(i, data); if (m !== month && groupOf(i, data) === "open") elsewhere.set(m, (elsewhere.get(m) ?? 0) + 1); }
  const count = (f: Group) => (data ? here.filter(i => groupOf(i, data) === f).length : 0);
  const missed = here.filter(i => isMissed(i, data!)).length;
  const isWrong = (i: InvoiceRow) => i.inv_lines.some(l => wrong.has(l.id));
  const sureN = months.reduce((s, m) => s + m.invoices.size, 0), checkN = (data?.invoices.filter(isWrong).length ?? 0) - sureN; // invoices; the second: with nothing but suspicions
  const years = [...new Set(months.map(m => m.month.slice(0, 4)))], span = period && [...years, ...months.map(m => m.month)].includes(period) ? period : years[0] ?? "";
  const listed = months.filter(m => m.month.startsWith(span)), checks = listed.flatMap(m => m.rows).filter(r => r.wrong.state === "check");
  const shown = data?.invoices.filter(i => held.has(i.id) || (filter === "wrong" ? isWrong(i) && i.doc_date.startsWith(span) : entryMonth(i, data) === month && groupOf(i, data) === filter)) ?? [];
  const isShut = (id: string) => held.get(id)?.shut ?? closed.has(id);
  const trialRules = data?.rules.filter(r => r.trial) ?? [];
  const fold = (ids: string[], shut: boolean) => {
    const own = ids.filter(id => held.get(id)?.shut !== undefined), kept = ids.filter(id => !own.includes(id));
    if (own.length) setHeld(now => new Map([...now].map(([id, h]) => [id, own.includes(id) ? { ...h, shut } : h])));
    if (!kept.length) return;
    setClosed(now => { const next = new Set(now); for (const id of kept) if (shut) next.add(id); else next.delete(id); return next; });
    saveClosed(company, kept, shut, data?.invoices.map(i => i.id) ?? []);
  };
  const settle = (ask: string, verdict: "wrong" | "fine") => {
    if (confirm(t(ask).replace("{n}", String(checks.length)))) act(() => markLines(checks.map(r => ({ line_id: r.line.id, verdict, correct_account: verdict === "wrong" ? r.wrong.correct : null }))));
  };
  const download = () => {
    const name = company === "fs" ? "Flower Solutions" : "Magnolia";
    const file = new Blob([xlsx(wrongReport(listed, name, span, loadedMonths(data!.invoices, span.slice(0, 4))))], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    const a = document.createElement("a"), url = URL.createObjectURL(file);
    a.href = url; a.download = `conturi_gresite_${company === "fs" ? "FS" : "Magnolia"}_${span}.xlsx`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };
  const card = (i: InvoiceRow) => <Invoice key={i.id} inv={i} data={data!} wrong={wrong} only={filter === "wrong"} company={company} busy={busy} act={act}
    shut={isShut(i.id)} held={held.get(i.id)} note={note?.inv === i.id ? note : null} onFold={shut => fold([i.id], shut)} />;
  const goLive = (ids: string[]) => act(async () => {
    if ((await makeLive(ids)).length) throw new Error(t("inv_rule_conflict"));
  });

  return (
    <>
      <header className="appbar">
        <span className="t">{t("inv_title")}</span>
        <TopNav active="invoices" />
        <span className="sp" />
        <select className="lang-select" value={lang} onChange={e => setLang(e.target.value as "hu" | "ro")}>
          <option value="hu">HU — magyar</option>
          <option value="ro">RO — română</option>
        </select>
        <button className="lang-btn" onClick={() => signOutAndGo()}>{t("sign_out")}</button>
      </header>
      <div className="inv-trial" role="note">{t("inv_trial_banner")}</div>

      <main className="inv-wrap">
        <div className="inv-bar">
          <label>{t("inv_company")}
            <select value={company} disabled={busy} onChange={e => switchCompany(e.target.value as Company)}>
              <option value="fs">Flower Solutions</option>
              <option value="mag">Magnolia</option>
            </select>
          </label>
          <label>{t("inv_month")}
            <input type="month" value={month} disabled={busy} onChange={e => { setMonth(e.target.value); moveOn(); }} />
          </label>
          <button className="inv-btn main" disabled={busy || !month} onClick={load}>
            {t("inv_load")}
          </button>
          <button className="inv-btn" disabled={busy || !month} onClick={loadYear}>
            {stopped?.startsWith(month.slice(0, 4)) ? t("inv_year_on").replace("{m}", stopped) : t("inv_year").replace("{y}", month.slice(0, 4))}
          </button>
        </div>
        {msg && <div className={"inv-msg" + (msg.bad ? " bad" : "")} role="status">{msg.text}</div>}

        <div className="inv-tabs">
          <button className={tab === "list" ? "on" : ""} onClick={() => setTab("list")}>{t("inv_tab_list")} ({here.length})</button>
          <button className={tab === "rules" ? "on" : ""} onClick={() => setTab("rules")}>{t("inv_tab_rules")} ({trialRules.length})</button>
        </div>

        {!data ? <div className="center-msg">{t("loading")}</div> : tab === "rules"
          ? <Rules rules={data.rules} busy={busy} onLive={goLive} onOff={id => act(() => switchOff(id))} />
          : <>
              <div className="inv-chips">
                {(["open", "goods", "green", "done", "other"] as Group[]).map(f => (
                  <button key={f} className={filter === f ? "on" : ""} onClick={() => { setFilter(f); moveOn(); }}>
                    {t("inv_f_" + f)} ({count(f)}{f === "goods" && missed > 0 ? ", " + t("inv_missed_n").replace("{n}", String(missed)) : ""})</button>
                ))}
                <button className={"bad" + (filter === "wrong" ? " on" : "")} onClick={() => { setFilter("wrong"); moveOn(); }}>
                  {t("inv_f_wrong")} ({sureN}{checkN > 0 && ", " + t("inv_check_n").replace("{n}", String(checkN))})</button>
                {shown.length > 0 && <div className="inv-folds">
                  <button className="inv-link" disabled={shown.every(i => isShut(i.id))} onClick={() => fold(shown.map(i => i.id), true)}>{t("inv_close_all")}</button>
                  <button className="inv-link" disabled={!shown.some(i => isShut(i.id))} onClick={() => fold(shown.map(i => i.id), false)}>{t("inv_open_all")}</button>
                </div>}
              </div>
              {filter === "goods" && missed > 0 && <p className="muted inv-hint">{t("inv_missed_hint").replace("{n}", String(missed))}</p>}
              {filter === "wrong" && <>
                <p className="muted inv-hint">{t("inv_wrong_hint")}</p>
                <Loaded invoices={data.invoices} year={span.slice(0, 4)} />
                {months.length > 0 && <div className="inv-bar inv-hint"><label>{t("inv_period")}
                  <select value={span} disabled={busy} onChange={e => { setPeriod(e.target.value); moveOn(); }}>
                    {years.map(y => <optgroup key={y} label={y}>
                      <option value={y}>{y}, {t("inv_whole_year")}</option>
                      {months.filter(m => m.month.startsWith(y)).map(m => <option key={m.month} value={m.month}>{m.month}</option>)}
                    </optgroup>)}
                  </select></label>
                  <button className="inv-btn" disabled={busy || !listed.length} onClick={download}>{t("inv_excel")}</button>
                  {data.marks && checks.length > 1 && <>
                    <button className="inv-btn" disabled={busy} onClick={() => settle("inv_check_yes_sure", "wrong")}>{t("inv_check_yes_all").replace("{n}", String(checks.length))}</button>
                    <button className="inv-btn" disabled={busy} onClick={() => settle("inv_check_no_sure", "fine")}>{t("inv_check_no_all").replace("{n}", String(checks.length))}</button>
                  </>}
                </div>}
              </>}
              {filter !== "wrong" && elsewhere.size > 0 && <div className="inv-note inv-hint">{t("inv_elsewhere")}{" "}
                {[...elsewhere].sort().map(([m, n]) => <button key={m} className="inv-link" disabled={busy} onClick={() => { setMonth(m); setFilter("open"); moveOn(); }}>{m} ({n})</button>)}</div>}
              {!shown.length && <div className="center-msg">{t((filter === "wrong" ? data.invoices : here).length ? "inv_none" : "inv_no_data")}</div>}
              {filter !== "wrong" ? shown.map(card) : [...new Set(shown.map(i => i.doc_date.slice(0, 7)))].map(k => {
                const m = months.find(x => x.month === k);
                return <section key={k}>
                  <h3 className="inv-h inv-month"><span>{new Date(k + "-15").toLocaleDateString(lang === "ro" ? "ro-RO" : "hu-HU", { year: "numeric", month: "long" })}</span>
                    <span className="muted">{t("inv_wrong_sum").replace("{i}", String(m?.invoices.size ?? 0)).replace("{n}", String(m?.sure ?? 0)).replace("{s}", money(m?.net ?? 0))}{m && m.check > 0 && <> · {t("inv_check_sum").replace("{n}", String(m.check))}</>}</span></h3>
                  {shown.filter(i => i.doc_date.startsWith(k)).map(card)}
                </section>;
              })}
            </>}
      </main>
    </>
  );
}

function Reasons({ codes }: { codes: Reason[] }) {
  const { t } = useI18n();
  return <>{codes.map(r => <span key={r} className="inv-why">{t("inv_r_" + r)}</span>)}</>;
}
function Goods() {
  const { t } = useI18n();
  return <span className="inv-why goods">{t("inv_r_goods")}</span>;
}
const Target = ({ name, id, account }: { name: string | null; id: string; account: string }) => (
  <><b>{name || id}</b> <Account no={account} /></>
);
/** The number and its name; only the number when the account has no name. */
function Account({ no }: { no: string }) {
  const name = accountName(no);
  return <span className="inv-acct"><b>{no}</b>{name && " " + name}</span>;
}

function Places({ list, count }: { list: (Omit<Place, "last"> & { last?: string })[]; count: number }) {
  const { t } = useI18n();
  return (
    <ul>
      {list.map(x => <li key={x.productId + "|" + x.account}><Target name={x.productName} id={x.productId} account={x.account} />{" "}
        {t("inv_times").replace("{n}", String(x.invoices))}{x.last && ", " + t("inv_last").replace("{d}", x.last)}</li>)}
      {count > list.length && <li className="muted">{t("inv_places_more").replace("{n}", String(count - list.length))}</li>}
    </ul>
  );
}

/** Which invoices the list was made from, so that a month that was never loaded does not look like one without a mistake. */
function Loaded({ invoices, year }: { invoices: InvoiceRow[]; year: string }) {
  const { t } = useI18n();
  const y = year || invoices[0]?.doc_date.slice(0, 4);
  if (!y) return null;
  const { loaded, none } = loadedMonths(invoices, y);
  return <div className="inv-note inv-hint">
    {t("inv_loaded_months")} {loaded.map(m => `${m.month} (${m.n})`).join(", ") || "–"}.
    {none.length > 0 && <> <b>{t("inv_not_loaded")} {none.join(", ")}.</b></>} {t("inv_loaded_late")}
  </div>;
}

type Held = { shut?: boolean; goods?: boolean };
type Said = { text: string; bad?: boolean };
type At = { inv: string; line?: string; goods?: boolean; stay?: boolean }; // whose button it was; goods: "This is goods"; stay: the invoice is not folded after it
type Note = Said & At;
type Act = (fn: () => Promise<Said | null | void>, at?: At) => Promise<void>;
function Beside({ note }: { note: Note | null }) {
  const at = useRef<HTMLDivElement>(null);
  // lines saved above it lose their buttons, and Safari lets the page slide away with that
  useEffect(() => { at.current?.scrollIntoView({ block: "nearest" }); }, [note]);
  return note && <div ref={at} className={"inv-msg" + (note.bad ? " bad" : "")} role="alert">{note.text}</div>;
}

function Invoice({ inv, data, wrong, only, company, busy, act, shut, held, note, onFold }: {
  inv: InvoiceRow; data: TrialData; wrong: Map<string, Wrong>; only: boolean; // only: the list of wrong accounts, the other lines are pale
  company: Company; busy: boolean; act: Act; shut: boolean; held?: Held; note: Note | null; onFold: (shut: boolean) => void;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState<ReadonlySet<string>>(new Set()); // lines with the product search open
  const edit = (id: string, on: boolean) => setEditing(now => { const next = new Set(now); if (on) next.add(id); else next.delete(id); return next; });
  const head = useRef<HTMLDivElement>(null), wasAt = useRef<number | null>(null);
  const toggle = () => { wasAt.current = head.current!.getBoundingClientRect().top; onFold(!shut); };
  const finished = shut && !!held?.shut;
  // the header stays where it was clicked, whatever the page does below it
  useLayoutEffect(() => {
    const top = head.current!.getBoundingClientRect().top;
    if (wasAt.current !== null) window.scrollBy(0, top - Math.max(0, wasAt.current));
    else if (finished && top < 0) window.scrollBy(0, top - 12); // finished with a button far below its header
    wasAt.current = null;
  }, [shut, finished]);
  const left = waiting(inv, data);
  const group = groupOf(inv, data), asked = ["green", "yellow", "new", "decided"].includes(inv.status); // the others were never up for a decision
  const own = data.rules.filter(r => r.inv_suppliers.id === inv.inv_suppliers.id), goodsRule = own.find(r => r.kind === "webshop_goods");
  const ready = held && left === 0 && group === "done" ? "inv_all_done" : held?.goods && goodsRule ? "inv_goods_done" : null;
  const others = (l: LineRow, by: "text" | "offer" | "booked") => sameAs(l, inv.inv_lines, data, by).filter(x => !editing.has(x.id)); // another choice was begun there
  const bookedPick = (l: LineRow): Pick | null => { const b = asBooked(l, data); return b && { product_id: b.product_id, name: b.product_name || null, account: b.account }; };
  const wholly = allBooked(inv, data).filter(l => !editing.has(l.id)), again = !!note?.bad && !note.line; // what is left of it after an error may be one line
  // `line`: whose button it was; without it the button of the whole invoice
  const save = (lines: LineRow[], pick: (l: LineRow) => Pick, rule: "text" | "supplier" | null, line?: LineRow) => act(async () => {
    const r = await decideLines(lines, data, pick, rule, line && data.decisions.has(line.id) ? line.id : undefined);
    if (r.left) return { bad: true, text: (r.saved ? t("inv_part_saved").replace("{k}", String(r.saved)).replace("{n}", String(r.left)) : t("inv_not_saved")) + " " + r.error };
    if (line) edit(line.id, false);
    return r.skipped ? { text: t("inv_skipped").replace("{n}", String(r.skipped)) } : null;
  }, { inv: inv.id, line: line?.id });
  // marked lines whose saving broke off half-way: the next press takes all of them again, whatever each looks like by then
  const [begun, setBegun] = useState<ReadonlyMap<string, string[]>>(new Map());
  const together = (l: LineRow) => { // the marked lines that get one answer with this one, itself the last
    const alike = sameMarked(l, inv.inv_lines, data).filter(x => !editing.has(x.id)), again = begun.get(l.id) ?? [];
    return [...inv.inv_lines.filter(x => x.id !== l.id && (alike.includes(x) || again.includes(x.id))), l];
  };
  const correct = (lines: LineRow[], pick: Pick, rule: "text" | "supplier" | null, line: LineRow) => act(async () => {
    const r = await correctLines(lines, data, pick, rule);
    setBegun(now => { const next = new Map(now); if (r.left) next.set(line.id, lines.map(l => l.id)); else next.delete(line.id); return next; });
    if (r.left) return { bad: true, text: (r.unmarked ? t("inv_wrong_unmarked") : r.saved ? t("inv_part_saved").replace("{k}", String(r.saved)).replace("{n}", String(r.left)) : t("inv_not_saved")) + " " + r.error };
    edit(line.id, false);
    return r.skipped ? { text: t("inv_skipped").replace("{n}", String(r.skipped)) } : null;
  }, { inv: inv.id, line: line.id, stay: true });
  const mark = (lines: LineRow[], line: LineRow, verdict: "wrong" | "fine" | "undone", account: string | null = null) =>
    act(() => markLines(lines.map(l => ({ line_id: l.id, verdict, correct_account: account }))), { inv: inv.id, line: line.id, stay: true });
  return (
    <section className={"inv-card " + group + (shut ? " shut" : "") + (ready ? " ready" : "")}>
      <div className="inv-head" ref={head} onClick={e => {
        if ((e.target as Element).closest("a, button") || window.getSelection()?.type === "Range") return; // its own job, or copying the number
        toggle();
      }}>
        <button type="button" className="inv-fold" aria-expanded={!shut} aria-controls={"inv-" + inv.id}
          aria-label={`${t("inv_details")}: ${inv.inv_suppliers.name} ${inv.series} ${inv.number}`} onClick={toggle} />
        <div className="who">
          <b>{inv.inv_suppliers.name}</b>
          <span className="muted">{!shut && inv.inv_suppliers.tax_id_shown + " · "}{inv.series} {inv.number} · {inv.doc_date}</span>
        </div>
        {(shut || ready) && <div className="left">
          {note?.bad && <span className="inv-why off">{t("inv_not_saved")}</span>}
          {shut && editing.size > 0 && <span className="inv-why">{t("inv_unsaved")}</span>}
          {ready ? <span className="inv-why ready">{t(ready)}</span> : <span className={"inv-why" + (left ? "" : " goods")}>{t("inv_waiting").replace("{n}", String(left))}</span>}
        </div>}
        <div className="sum">{money(inv.gross)} {inv.currency}{!shut && <span className="muted">{t("inv_net")} {money(inv.net)} · {t("inv_vat")} {money(inv.vat)}</span>}</div>
      </div>
      {/* hidden, not removed: a choice begun in it is still there when it opens */}
      <div id={"inv-" + inv.id} hidden={shut}>
      {!asked && <div className="inv-whys">{inv.reasons.includes("goods") ? <Goods /> : <span className="inv-why goods">{t("inv_s_" + inv.status)}</span>}</div>}
      {group === "goods" && isMissed(inv, data) && <div className="inv-whys"><span className="inv-why">{t("inv_missed")}</span></div>}
      {asked && inv.reasons.length > 0 && group !== "done" && <div className="inv-whys"><Reasons codes={inv.reasons} /></div>}
      {asked && (group === "open" || group === "goods") && (goodsRule
        ? <div className="inv-note">{t("inv_goods_made")}{" "}
            <button className="inv-link" disabled={busy} onClick={() => act(() => switchOff(goodsRule.id), { inv: inv.id })}>{t("inv_rule_undo")}</button></div>
        : !own.some(r => r.kind === "supplier") && <div className="inv-acts"><button className="inv-btn" disabled={busy}
            onClick={() => { if (confirm(t("inv_goods_sure").replace("{n}", inv.inv_suppliers.name))) act(() => markGoods(inv), { inv: inv.id, goods: true }); }}>{t("inv_goods_btn")}</button></div>)}
      {wholly.length > (again ? 0 : 1) && <div className="inv-acts"><button className="inv-btn" disabled={busy}
        onClick={() => save(wholly, l => bookedPick(l)!, null)}>{t("inv_all_booked").replace("{n}", String(wholly.length))}</button></div>}
      {!note?.line && <Beside note={note} />}
      {inv.inv_lines.map(l => {
        const decision = data.decisions.get(l.id);
        // a rule that came back after an undo carries this line too, but it is not what was decided here
        const rule = decision && data.rules.find(r => r.source_line_id === l.id && r.product_id === decision.product_id && r.account === decision.account);
        const w = wrong.get(l.id), booked = data.proposals.get(l.id)?.similar_to.booked, bad = w?.state === "check" && !only ? undefined : w;
        const marked = w?.state === "marked", group = marked ? together(l) : [];
        const offered = booked ? offerAccount(l.id, data, { booked: w?.booked ?? booked, correct: null, product: w?.product }) : "";
        const real: Pick | null = booked?.product_id ? { product_id: booked.product_id, name: booked.product_name || null, account: booked.account } : null;
        const stands = decision ? { product_id: decision.product_id, name: decision.product_name, account: decision.account } : real;
        // a decision on another account says "wrong" by itself: taking back only the mark would change nothing
        const back = marked && real && decision && decision.account !== real.account ? (lines: LineRow[]) => { correct(lines, real, null, l); } : undefined;
        return <Line key={l.id} line={l} pale={only && !w} bad={bad} canMark={!!data.marks && !!booked?.account} alike={marked ? group.slice(0, -1) : sameMarked(l, inv.inv_lines, data)}
          offered={offered} start={marked && stands ? { ...stands, account: w.correct || offered || stands.account } : null} onAsBooked={back}
          onMark={(lines, verdict, account) => marked && decision && stands && account ? correct(lines, { ...stands, account }, null, l) : mark(lines, l, verdict, account)} head={inv.reasons} proposal={data.proposals.get(l.id)} decision={decision} kind={lineKind(l, data)} off={differs(l, data)} asked={asked} rule={rule} company={company} busy={busy}
          booked={bookedPick(l)} same={others(l, "offer").length + 1} sameBooked={others(l, "booked").length + 1} sameText={marked ? group.length : others(l, "text").length + 1} note={note?.line === l.id ? note : null}
          onUndo={id => act(() => undoRule(id), { inv: inv.id, line: l.id })}
          onSave={(pick, kind, from) => marked ? correct(from ? group : [l], pick, kind, l) : save([...(from ? others(l, from) : []), l], () => pick, kind, l)}
          editing={editing.has(l.id)} setEditing={on => edit(l.id, on)} />;
      })}
      </div>
    </section>
  );
}

// `from`: together with the lines of the same proposal, real booking or wording; null: this line only
type Save = (pick: Pick, rule: "text" | "supplier" | null, from: "offer" | "booked" | "text" | null) => void;
function Line({ line, pale, bad, canMark, alike, offered, start, onAsBooked, onMark, head, proposal: p, decision, kind, off, asked, rule, company, busy, booked: real, same, sameBooked, sameText, note, onUndo, onSave, editing, setEditing }: {
  line: LineRow; pale: boolean;
  bad?: Wrong; canMark: boolean; alike: LineRow[]; offered: string; // alike: the lines one press marks together with this one
  start: Pick | null; // on a marked line: the answer that stands, where choosing another product begins
  onAsBooked?: (lines: LineRow[]) => void; // stands in for taking back the mark
  onMark: (lines: LineRow[], verdict: "wrong" | "fine" | "undone", account?: string | null) => void;
  head: Reason[]; proposal?: ProposalRow; decision?: Decision; kind: LineKind; off: boolean; asked: boolean; rule?: RuleRow; company: Company; busy: boolean;
  booked: Pick | null; // how it was really booked, while the line waits
  same: number; sameBooked: number; sameText: number; // how many lines wait for the same answer, this one included
  note: Note | null; onUndo: (rule: string) => void; onSave: Save;
  editing: boolean; setEditing: (on: boolean) => void;
}) {
  const { t } = useI18n();
  const many = (key: string, n: number, x = "") => (n > 1 ? t(key + "_n").replace("{n}", String(n)) : t(key)).replace("{x}", () => x);
  const own = p?.reasons.filter(r => !head.includes(r)) ?? [];
  const offer: Pick | null = p?.product_id && p.account ? { product_id: p.product_id, name: p.product_name, account: p.account } : null;
  const quiet = kind === "goods" || kind === "rounding"; // nothing to decide
  const wrong = kind === "missed" && off; // goods, but tipped elsewhere: "Good" would only store the mistake
  const booked = p?.similar_to.booked;
  const other = real && (offer?.product_id !== real.product_id || offer.account !== real.account) ? real : null; // "Good" would not say this
  // the machine and the real booking say different things: the buttons name what differs, and none of them stands out
  const [mine, theirs] = offer && other ? tellApart(offer, other) : ["", ""];
  const past = p?.similar_to, latest = past?.latest ?? [], places = past?.places ?? past?.textTargets ?? [];
  const textPlaces = past?.places ? past.basis === "text" : places.length > 0;
  const warn = !decision && !quiet && textPlaces && places.length > 1; // then the list stands in the open, not in the fold
  const list = <Places list={places} count={past?.placeCount ?? places.length} />;

  return (
    <div className={"inv-line" + (pale ? " pale" : bad ? " bad" : "")}>
      <div className="inv-text">
        <span>{line.text.trim() || (booked ? <><i>{booked.product_name || booked.product_id}</i> <span className="muted">({t("inv_no_text")})</span></> : "–")}</span>
        <span className="muted">{money(line.net)} · {line.vat_treatment === "reverse" ? t("inv_reverse") : `${t("inv_vat")} ${line.vat_rate}%`}</span>
      </div>

      {decision
        ? <div className="inv-offer done">✓ {t("inv_decided")}: <Target name={decision.product_name} id={decision.product_id} account={decision.account} /></div>
        : quiet ? <div className="inv-offer">{kind === "goods" ? <Goods /> : <span className="inv-why goods">{t("inv_rounding")}</span>} <span className="muted">{t("inv_goods_line")}</span></div>
        : <div className={"inv-offer" + (p?.green && !other ? " green" : "")}>
            {offer ? <>{t("inv_offer")}: <Target name={offer.name} id={offer.product_id} account={offer.account} /> <span className="muted">{t("inv_src_" + p!.source)}</span></>
              : <span className="muted">{t("inv_no_proposal")}</span>}
            <Reasons codes={own} />
          </div>}
      {booked && <div className="inv-booked">{t("inv_booked")}: <Target name={booked.product_name} id={booked.product_id} account={booked.account} />
        {off && <span className="inv-why off">{t("inv_off")}</span>}
        {kind === "missed" && <> <Goods /> <span className="muted">{t("inv_goods_line")}</span></>}</div>}
      {bad && <WrongBox key={[bad.state, bad.correct, bad.product?.id].join()} bad={bad} onAsBooked={onAsBooked && (one => onAsBooked(one ? [line] : [...alike, line]))} canMark={canMark} offered={offered} busy={busy} n={alike.length + 1}
        onMark={(verdict, account, one) => onMark(one ? [line] : [...alike, line], verdict, account)} />}
      {rule && <div className="inv-note">
        {t(rule.kind === "supplier" ? "inv_rule_made_s" : "inv_rule_made")} {t("inv_rule_recalc")}{" "}
        <button className="inv-link" disabled={busy} onClick={() => onUndo(rule.id)}>{t("inv_rule_undo")}</button>
      </div>}

      {warn && <div className="inv-note warn">{t("inv_targets")}{list}</div>}
      {p && <details className="inv-past"><summary>{t("inv_past")}</summary>
        {warn ? <p className="muted">{t("inv_places_above")}</p>
          : places.length > 0 && <>{t(textPlaces ? "inv_places_text" : line.text.trim() ? "inv_places_other" : "inv_places_blank")}{list}</>}
        {!past?.places && latest.length > 0 && <p className="muted">{t("inv_places_later")}</p>}
        {latest.length ? <>{t("inv_latest")}<ul>{latest.map(x => <li key={x.invoiceId}><span className="muted">{x.date}</span> {x.text || "–"} → <Target name={x.productName} id={x.productId} account={x.account} /></li>)}</ul></>
          : <p className="muted">{t("inv_no_latest")}</p>}
      </details>}

      {editing ? <Finder company={company} canText={!!line.text_norm} start={start ?? offer ?? (booked?.product_id ? { product_id: booked.product_id, name: booked.product_name || null, account: booked.account } : null)} busy={busy} same={sameText} onSave={onSave} onClose={() => setEditing(false)} />
        : bad?.state === "marked" ? canMark && <div className="inv-acts"><button className="inv-btn" disabled={busy} onClick={() => setEditing(true)}>{t("inv_change")}</button></div>
        : bad?.state !== "check" && (asked || canMark) && <div className="inv-acts">
            {asked && <>
            {!decision && !quiet && offer && !wrong && <>
              <button className={"inv-btn" + (other ? "" : " main")} disabled={busy} onClick={() => onSave(offer, null, "offer")}>{many(other ? "inv_ok_offer" : "inv_ok", same, mine)}</button>
              {same > 1 && <button className="inv-btn" disabled={busy} onClick={() => onSave(offer, null, null)}>{t("inv_only_this")}{other && ": " + mine}</button>}
              {p!.source === "tip" && line.text_norm && <button className="inv-btn" disabled={busy} onClick={() => onSave(offer, "text", "offer")}>{many(other ? "inv_ok_offer_rule" : "inv_ok_rule", same, mine)}</button>}
            </>}
            {other && <>
              <button className={"inv-btn" + (offer ? "" : " main")} disabled={busy} onClick={() => onSave(other, null, "booked")}>{many(offer ? "inv_ok_real" : "inv_ok_booked", sameBooked, theirs)}</button>
              {!offer && sameBooked > 1 && <button className="inv-btn" disabled={busy} onClick={() => onSave(other, null, null)}>{t("inv_only_this")}</button>}
              {line.text_norm.trim() && <button className="inv-btn" disabled={busy} onClick={() => onSave(other, "text", "booked")}>{many(offer ? "inv_ok_real_rule" : "inv_ok_booked_rule", sameBooked, theirs)}</button>}
            </>}
            <button className="inv-btn" disabled={busy} onClick={() => setEditing(true)}>{t("inv_change")}</button>
            </>}
            {canMark && !bad && <>
              <button className="inv-btn bad" disabled={busy} onClick={() => onMark([...alike, line], "wrong")}>{many("inv_wrong", alike.length + 1)}</button>
              {alike.length > 0 && <button className="inv-btn bad" disabled={busy} onClick={() => onMark([line], "wrong")}>{t("inv_wrong_one")}</button>}
            </>}
          </div>}
      <Beside note={note} />
    </div>
  );
}

/** Booked to a wrong account: what it should have been, and the way back. The offered account counts only when it is saved. */
function WrongBox({ bad, canMark, offered, busy, n, onAsBooked, onMark }: {
  bad: Wrong; onAsBooked?: (one: boolean) => void; canMark: boolean; offered: string; busy: boolean; n: number; onMark: (verdict: "wrong" | "fine" | "undone", account: string | null, one: boolean) => void;
}) {
  const { t } = useI18n();
  const [account, setAccount] = useState(bad.correct ?? offered);
  const many = (key: string) => (n > 1 ? t(key + "_n").replace("{n}", String(n)) : t(key));
  const ready = isAccount(account) && account !== bad.booked.account && account !== bad.correct;
  return (
    <div className={"inv-wrong" + (bad.state === "check" ? " check" : "")}>
      <div><b>{t(bad.state === "check" ? "inv_check" : bad.product ? "inv_wrong_both" : "inv_wrong")}.</b> {t("inv_wrong_was")}: <Account no={bad.booked.account} />{bad.state !== "check" || !bad.basis ? ", " : ". "}
        {bad.product && <>{t("inv_wrong_product")}: <b>{bad.product.name || bad.product.id}</b>, </>}
        {bad.state !== "check" ? <>{t("inv_wrong_right")}: {bad.correct ? <Account no={bad.correct} /> : <b className="inv-why off">{t("inv_wrong_missing")}</b>}</>
          : bad.basis ? t("inv_check_usual").replace("{all}", String(bad.basis.all)).replace("{n}", String(bad.basis.n)).replace("{x}", () => bad.correct!)
          : <>{t("inv_wrong_right")}: {bad.correct ? <Account no={bad.correct} /> : t("inv_wrong_missing")}. {t("inv_check_known")}</>}</div>
      {canMark && bad.state === "check" && <div className="inv-acts">
        <button className="inv-btn bad" disabled={busy} onClick={() => onMark("wrong", bad.correct, true)}>{t("inv_check_yes")}{bad.correct && ": " + bad.correct}</button>
        <button className="inv-btn" disabled={busy} onClick={() => onMark("fine", null, true)}>{t("inv_check_no")}</button>
      </div>}
      {canMark && bad.state === "marked" && <form className="inv-acts" onSubmit={e => { e.preventDefault(); if (ready && !busy) onMark("wrong", account, false); }}>
        <input value={account} aria-label={t("inv_wrong_right")} inputMode="decimal" onChange={e => setAccount(e.target.value.replace(/\s/g, ""))} />
        <span className="inv-acct-name" aria-live="polite">{accountName(account)}</span>
        <button className="inv-btn" disabled={busy || !ready}>{many("inv_wrong_save")}</button>
        {n > 1 && <button type="button" className="inv-btn" disabled={busy || !ready} onClick={() => onMark("wrong", account, true)}>{t("inv_only_this")}</button>}
        <button type="button" className="inv-link" disabled={busy} onClick={() => (onAsBooked ? onAsBooked(false) : onMark("undone", null, false))}>{many(onAsBooked ? "inv_ok_booked" : "inv_wrong_undo")}</button>
        {n > 1 && <button type="button" className="inv-link" disabled={busy} onClick={() => (onAsBooked ? onAsBooked(true) : onMark("undone", null, true))}>{t(onAsBooked ? "inv_ok_booked_one" : "inv_wrong_undo_one")}</button>}
      </form>}
    </div>
  );
}

function Finder({ company, canText, start, busy, same, onSave, onClose }: {
  company: Company; canText: boolean; start: Pick | null; busy: boolean; same: number; onSave: Save; onClose: () => void;
}) {
  const { t } = useI18n();
  const many = (key: string) => same > 1 ? t(key + "_n").replace("{n}", String(same)) : t(key);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<ProductRow[] | null>(null);
  const [err, setErr] = useState("");
  const [pick, setPick] = useState<Pick | null>(start);

  useEffect(() => {
    if (q.trim().length < 2) return;
    let live = true; // a slower answer to an older search must not overwrite the newer one
    const h = setTimeout(() => {
      findProducts(company, q).then(
        r => { if (live) { setHits(r); setErr(""); } },
        e => { if (live) { setHits(null); setErr((e as Error).message); } });
    }, 250);
    return () => { live = false; clearTimeout(h); };
  }, [q, company]);

  const ready = !!pick && /^[\d.]{3,17}$/.test(pick.account);
  return (
    <div className="inv-find">
      <input autoFocus value={q} placeholder={t("inv_find")} aria-label={t("inv_find")} onChange={e => { setQ(e.target.value); setPick(null); }} />
      {err && <div className="inv-msg bad">{err}</div>}
      {q.trim().length >= 2 && hits && (hits.length
        ? <ul className="inv-hits">{hits.map(h => (
            <li key={h.product_id}>
              <button className={pick?.product_id === h.product_id ? "on" : ""} onClick={() => setPick({ product_id: h.product_id, name: h.name, account: h.account })}>
                <Target name={h.name} id={h.product_id} account={h.account} /> <span className="muted">{t("inv_times").replace("{n}", String(h.used))}</span>
              </button>
            </li>))}</ul>
        : <p className="muted">{t("inv_find_none")}</p>)}
      {pick && <div className="inv-pick">{t("inv_product")}: <b>{pick.name || pick.product_id}</b>
        <label>{t("inv_account")} <input value={pick.account} onChange={e => setPick({ ...pick, account: e.target.value.replace(/\s/g, "") })} /></label>
        <span className="inv-acct-name" aria-live="polite">{accountName(pick.account)}</span>
      </div>}
      <div className="inv-acts">
        {canText && <button className="inv-btn main" disabled={busy || !ready} onClick={() => onSave(pick!, "text", "text")}>{many("inv_save_text")}</button>}
        <button className="inv-btn" disabled={busy || !ready} onClick={() => onSave(pick!, null, "text")}>{many("inv_save_once")}</button>
        {same > 1 && <button className="inv-btn" disabled={busy || !ready} onClick={() => onSave(pick!, null, null)}>{t("inv_only_this")}</button>}
        <button className="inv-btn" disabled={busy || !ready} onClick={() => onSave(pick!, "supplier", "text")}>{many("inv_save_supplier")}</button>
        <button className="inv-link" onClick={onClose}>{t("inv_cancel")}</button>
      </div>
    </div>
  );
}

function Rules({ rules, busy, onLive, onOff }: { rules: RuleRow[]; busy: boolean; onLive: (ids: string[]) => void; onOff: (id: string) => void }) {
  const { t } = useI18n();
  const trial = rules.filter(r => r.trial), live = rules.filter(r => !r.trial);
  const row = (r: RuleRow) => (
    <div key={r.id} className="inv-card inv-rule">
      <b>{r.inv_suppliers.name}</b>{" "}
      <span className="muted">{t(r.kind === "text" ? "inv_rule_text" : "inv_rule_supplier")}{r.text_norm ? `: ${r.text_norm}` : ""} · {r.created_at.slice(0, 10)}</span>
      <div>→ {r.kind === "webshop_goods" ? <Goods /> : <Target name={r.product_name} id={r.product_id ?? ""} account={r.account ?? ""} />}</div>
      <div className="inv-acts">
        {r.trial && <button className="inv-btn main" disabled={busy} onClick={() => onLive([r.id])}>{t("inv_rule_live")}</button>}
        <button className="inv-btn" disabled={busy} onClick={() => onOff(r.id)}>{t("inv_rule_off")}</button>
      </div>
    </div>
  );
  return (
    <>
      <p className="muted inv-hint">{t("inv_rules_hint")}</p>
      {trial.length > 1 && <button className="inv-btn main inv-hint" disabled={busy}
        onClick={() => { if (confirm(t("inv_rule_live_sure").replace("{n}", String(trial.length)))) onLive(trial.map(r => r.id)); }}>
        {t("inv_rule_live_all").replace("{n}", String(trial.length))}</button>}
      {trial.length ? trial.map(row) : <div className="center-msg">{t("inv_rules_none")}</div>}
      {live.length > 0 && <><h3 className="inv-h">{t("inv_live_rules")}</h3>{live.map(row)}</>}
    </>
  );
}
