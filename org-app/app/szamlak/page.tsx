"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase, withAuthRetry, signOutAndGo } from "@/lib/supabaseClient";
import { useI18n } from "@/lib/i18n";
import { TopNav, fetchMyCaps, capHas, routeForCaps, NoAccessScreen } from "@/lib/TopNav";
import type { Company, Place, Reason } from "@/lib/invoiceEngine";
import { accountName } from "@/lib/invoiceAccounts";
import { groupOf, lineKind, isMissed, differs, waiting, type Group, type LineKind } from "@/lib/invoiceGroups";
import { readClosed, saveClosed } from "@/lib/invoiceFolds";
import {
  loadTrial, loadMonth, findProducts, decide, markGoods, undoRule, switchOff, makeLive,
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
  const [filter, setFilter] = useState<Group>("open");
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set()); // invoice ids, both companies
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);

  const refresh = useCallback(async (c: Company) => {
    try {
      const d = await withAuthRetry(() => loadTrial(c));
      setClosed(now => new Set([...now, ...readClosed(c).keys()]));
      setData(d);
    } catch (e) { setMsg({ text: (e as Error).message, bad: true }); }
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
    setCompany(c); setData(null); setMsg(null); setBusy(true);
    await refresh(c);
    setBusy(false);
  };
  const load = async () => {
    setBusy(true); setMsg({ text: t("inv_loading") });
    try {
      const r = await loadMonth(company, month);
      await refresh(company);
      setMsg({ text: t("inv_loaded").replace("{n}", String(r.invoices)).replace("{a}", String(r.added)).replace("{p}", String(r.proposals)) });
    } catch (e) { setMsg({ text: t((e as Error).message === "no_key" ? "inv_no_key" : "inv_failed"), bad: true }); }
    finally { setBusy(false); }
  };
  /** Runs one write, then shows what is stored now. */
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true); setMsg(null);
    try { await withAuthRetry(async () => { await fn(); }); }
    catch (e) { setMsg({ text: (e as Error).message, bad: true }); }
    await refresh(company);
    setBusy(false);
  };

  if (may === false) return <NoAccessScreen active="invoices" />;
  if (!may) return <div className="center-msg">{t("loading")}</div>;

  const count = (f: Group) => data?.invoices.filter(i => groupOf(i, data) === f).length ?? 0;
  const missed = data?.invoices.filter(i => isMissed(i, data)).length ?? 0;
  const shown = data?.invoices.filter(i => groupOf(i, data) === filter) ?? [];
  const trialRules = data?.rules.filter(r => r.trial) ?? [];
  const fold = (ids: string[], shut: boolean) => {
    setClosed(now => { const next = new Set(now); for (const id of ids) if (shut) next.add(id); else next.delete(id); return next; });
    saveClosed(company, ids, shut, data?.invoices.map(i => i.id) ?? []);
  };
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
            <input type="month" value={month} disabled={busy} onChange={e => setMonth(e.target.value)} />
          </label>
          <button className="inv-btn main" disabled={busy || !month} onClick={load}>
            {t(data?.invoices.length ? "inv_recalc" : "inv_load")}
          </button>
        </div>
        {msg && <div className={"inv-msg" + (msg.bad ? " bad" : "")} role="status">{msg.text}</div>}

        <div className="inv-tabs">
          <button className={tab === "list" ? "on" : ""} onClick={() => setTab("list")}>{t("inv_tab_list")} ({data?.invoices.length ?? 0})</button>
          <button className={tab === "rules" ? "on" : ""} onClick={() => setTab("rules")}>{t("inv_tab_rules")} ({trialRules.length})</button>
        </div>

        {!data ? <div className="center-msg">{t("loading")}</div> : tab === "rules"
          ? <Rules rules={data.rules} busy={busy} onLive={goLive} onOff={id => act(() => switchOff(id))} />
          : <>
              <div className="inv-chips">
                {(["open", "goods", "green", "done", "other"] as Group[]).map(f => (
                  <button key={f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>
                    {t("inv_f_" + f)} ({count(f)}{f === "goods" && missed > 0 ? ", " + t("inv_missed_n").replace("{n}", String(missed)) : ""})</button>
                ))}
                {shown.length > 0 && <div className="inv-folds">
                  <button className="inv-link" disabled={shown.every(i => closed.has(i.id))} onClick={() => fold(shown.map(i => i.id), true)}>{t("inv_close_all")}</button>
                  <button className="inv-link" disabled={!shown.some(i => closed.has(i.id))} onClick={() => fold(shown.map(i => i.id), false)}>{t("inv_open_all")}</button>
                </div>}
              </div>
              {filter === "goods" && missed > 0 && <p className="muted inv-hint">{t("inv_missed_hint").replace("{n}", String(missed))}</p>}
              {!shown.length && <div className="center-msg">{t(data.invoices.length ? "inv_none" : "inv_no_data")}</div>}
              {shown.map(i => <Invoice key={i.id} inv={i} data={data} company={company} busy={busy} act={act}
                shut={closed.has(i.id)} onFold={shut => fold([i.id], shut)} />)}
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

type Act = (fn: () => Promise<unknown>) => Promise<void>;
function Invoice({ inv, data, company, busy, act, shut, onFold }: {
  inv: InvoiceRow; data: TrialData; company: Company; busy: boolean; act: Act; shut: boolean; onFold: (shut: boolean) => void;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState<ReadonlySet<string>>(new Set()); // lines with the product search open
  const edit = (id: string, on: boolean) => setEditing(now => { const next = new Set(now); if (on) next.add(id); else next.delete(id); return next; });
  const head = useRef<HTMLDivElement>(null), wasAt = useRef<number | null>(null);
  const toggle = () => { wasAt.current = head.current!.getBoundingClientRect().top; onFold(!shut); };
  // the header stays where it was clicked, whatever the page does below it
  useLayoutEffect(() => {
    if (wasAt.current === null) return;
    window.scrollBy(0, head.current!.getBoundingClientRect().top - Math.max(0, wasAt.current));
    wasAt.current = null;
  }, [shut]);
  const left = waiting(inv, data);
  const group = groupOf(inv, data), asked = ["green", "yellow", "new", "decided"].includes(inv.status); // the others were never up for a decision
  const own = data.rules.filter(r => r.inv_suppliers.id === inv.inv_suppliers.id), goodsRule = own.find(r => r.kind === "webshop_goods");
  return (
    <section className={"inv-card " + group + (shut ? " shut" : "")}>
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
        {shut && <div className="left">
          {editing.size > 0 && <span className="inv-why">{t("inv_unsaved")}</span>}
          <span className={"inv-why" + (left ? "" : " goods")}>{t("inv_waiting").replace("{n}", String(left))}</span>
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
            <button className="inv-link" disabled={busy} onClick={() => act(() => switchOff(goodsRule.id))}>{t("inv_rule_undo")}</button></div>
        : !own.some(r => r.kind === "supplier") && <div className="inv-acts"><button className="inv-btn" disabled={busy}
            onClick={() => { if (confirm(t("inv_goods_sure").replace("{n}", inv.inv_suppliers.name))) act(() => markGoods(inv)); }}>{t("inv_goods_btn")}</button></div>)}
      {inv.inv_lines.map(l => {
        const decision = data.decisions.get(l.id);
        // a rule that came back after an undo carries this line too, but it is not what was decided here
        const rule = decision && data.rules.find(r => r.source_line_id === l.id && r.product_id === decision.product_id && r.account === decision.account);
        return <Line key={l.id} line={l} head={inv.reasons} proposal={data.proposals.get(l.id)} decision={decision} kind={lineKind(l, data)} off={differs(l, data)} asked={asked} rule={rule} company={company} busy={busy} act={act}
          editing={editing.has(l.id)} setEditing={on => edit(l.id, on)} />;
      })}
      </div>
    </section>
  );
}

function Line({ line, head, proposal: p, decision, kind, off, asked, rule, company, busy, act, editing, setEditing }: {
  line: LineRow; head: Reason[]; proposal?: ProposalRow; decision?: Decision; kind: LineKind; off: boolean; asked: boolean; rule?: RuleRow; company: Company; busy: boolean; act: Act;
  editing: boolean; setEditing: (on: boolean) => void;
}) {
  const { t } = useI18n();
  const own = p?.reasons.filter(r => !head.includes(r)) ?? [];
  const offer: Pick | null = p?.product_id && p.account ? { product_id: p.product_id, name: p.product_name, account: p.account } : null;
  const save = (pick: Pick, kind: "text" | "supplier" | null) => act(async () => { await decide(line, p?.id ?? null, pick, kind); setEditing(false); });
  const quiet = kind === "goods" || kind === "rounding"; // nothing to decide
  const wrong = kind === "missed" && off; // goods, but tipped elsewhere: "Good" would only store the mistake
  const booked = p?.similar_to.booked;
  const past = p?.similar_to, latest = past?.latest ?? [], places = past?.places ?? past?.textTargets ?? [];
  const sameText = past?.places ? past.basis === "text" : places.length > 0;
  const warn = !decision && !quiet && sameText && places.length > 1; // then the list stands in the open, not in the fold
  const list = <Places list={places} count={past?.placeCount ?? places.length} />;

  return (
    <div className="inv-line">
      <div className="inv-text">
        <span>{line.text.trim() || (booked ? <><i>{booked.product_name || booked.product_id}</i> <span className="muted">({t("inv_no_text")})</span></> : "–")}</span>
        <span className="muted">{money(line.net)} · {line.vat_treatment === "reverse" ? t("inv_reverse") : `${t("inv_vat")} ${line.vat_rate}%`}</span>
      </div>

      {decision
        ? <div className="inv-offer done">✓ {t("inv_decided")}: <Target name={decision.product_name} id={decision.product_id} account={decision.account} /></div>
        : quiet ? <div className="inv-offer">{kind === "goods" ? <Goods /> : <span className="inv-why goods">{t("inv_rounding")}</span>} <span className="muted">{t("inv_goods_line")}</span></div>
        : <div className={"inv-offer" + (p?.green ? " green" : "")}>
            {offer ? <><Target name={offer.name} id={offer.product_id} account={offer.account} /> <span className="muted">{t("inv_src_" + p!.source)}</span></>
              : <span className="muted">{t("inv_no_proposal")}</span>}
            <Reasons codes={own} />
          </div>}
      {booked && <div className="inv-booked">{t("inv_booked")}: <Target name={booked.product_name} id={booked.product_id} account={booked.account} />
        {off && <span className="inv-why off">{t("inv_off")}</span>}
        {kind === "missed" && <> <Goods /> <span className="muted">{t("inv_goods_line")}</span></>}</div>}
      {rule && <div className="inv-note">
        {t(rule.kind === "supplier" ? "inv_rule_made_s" : "inv_rule_made")} {t("inv_rule_recalc")}{" "}
        <button className="inv-link" disabled={busy} onClick={() => act(() => undoRule(rule.id))}>{t("inv_rule_undo")}</button>
      </div>}

      {warn && <div className="inv-note warn">{t("inv_targets")}{list}</div>}
      {p && <details className="inv-past"><summary>{t("inv_past")}</summary>
        {warn ? <p className="muted">{t("inv_places_above")}</p>
          : places.length > 0 && <>{t(sameText ? "inv_places_text" : line.text.trim() ? "inv_places_other" : "inv_places_blank")}{list}</>}
        {!past?.places && latest.length > 0 && <p className="muted">{t("inv_places_later")}</p>}
        {latest.length ? <>{t("inv_latest")}<ul>{latest.map(x => <li key={x.invoiceId}><span className="muted">{x.date}</span> {x.text || "–"} → <Target name={x.productName} id={x.productId} account={x.account} /></li>)}</ul></>
          : <p className="muted">{t("inv_no_latest")}</p>}
      </details>}

      {editing ? <Finder company={company} canText={!!line.text_norm} start={offer} busy={busy} onSave={save} onClose={() => setEditing(false)} />
        : asked && <div className="inv-acts">
            {!decision && !quiet && offer && !wrong && <button className="inv-btn main" disabled={busy} onClick={() => save(offer, null)}>{t("inv_ok")}</button>}
            {!decision && !quiet && offer && !wrong && p!.source === "tip" && line.text_norm && <button className="inv-btn" disabled={busy} onClick={() => save(offer, "text")}>{t("inv_ok_rule")}</button>}
            <button className="inv-btn" disabled={busy} onClick={() => setEditing(true)}>{t("inv_change")}</button>
          </div>}
    </div>
  );
}

function Finder({ company, canText, start, busy, onSave, onClose }: {
  company: Company; canText: boolean; start: Pick | null; busy: boolean; onSave: (p: Pick, kind: "text" | "supplier" | null) => void; onClose: () => void;
}) {
  const { t } = useI18n();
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
        {canText && <button className="inv-btn main" disabled={busy || !ready} onClick={() => onSave(pick!, "text")}>{t("inv_save_text")}</button>}
        <button className="inv-btn" disabled={busy || !ready} onClick={() => onSave(pick!, null)}>{t("inv_save_once")}</button>
        <button className="inv-btn" disabled={busy || !ready} onClick={() => onSave(pick!, "supplier")}>{t("inv_save_supplier")}</button>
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
