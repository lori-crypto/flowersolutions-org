"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { withAuthRetry } from "@/lib/supabaseClient";
import { useI18n } from "@/lib/i18n";
import {
  PostTool, ToolVersion, loadPostTools, loadToolHtml, loadToolVersions, restoreToolVersion, saveTool, deleteTool,
} from "@/lib/posttools";
import { readToolFile, toolSrcDoc } from "@/lib/toolFrame";

type Open = { id: string; srcDoc: string | null; err: string };

/** Tools attached to a post: self-contained HTML pages, opened in place by a button. */
export default function PostTools({ postId, editing }: { postId: string; editing: boolean }) {
  const { t, pick } = useI18n();
  const [tools, setTools] = useState<PostTool[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [listErr, setListErr] = useState("");
  const [open, setOpen] = useState<Open | null>(null);
  const [full, setFull] = useState(false);
  const [form, setForm] = useState<Partial<PostTool> | null>(null);
  const request = useRef(0); // only the latest opening may fill the frame

  // Starting to edit the description closes the open tool: it would push the editor below the screen.
  // It can be opened again while editing.
  const [wasEditing, setWasEditing] = useState(editing);
  if (editing !== wasEditing) {
    setWasEditing(editing);
    if (editing) { setOpen(null); setFull(false); }
  }

  const reload = useCallback(async () => {
    try {
      const r = await withAuthRetry(() => loadPostTools(postId));
      setTools(r?.tools ?? []); setCanEdit(r?.canEdit ?? false); setListErr("");
    } catch (e) { setListErr((e as Error).message); }
  }, [postId]);

  useEffect(() => { (async () => { await reload(); })(); }, [reload]);

  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setFull(false); };
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => { document.body.style.overflow = before; window.removeEventListener("keydown", onKey); };
  }, [full]);

  function close() { request.current++; setOpen(null); setFull(false); }

  async function show(id: string) {
    const mine = ++request.current;
    setFull(false);
    setOpen({ id, srcDoc: null, err: "" });
    try {
      const html = await withAuthRetry(() => loadToolHtml(id));
      // cur is null when editing closed the tool meanwhile: a late answer must not reopen it
      if (mine === request.current) setOpen(cur => cur && { id, srcDoc: toolSrcDoc(html), err: "" });
    } catch (e) {
      if (mine === request.current) setOpen(cur => cur && { id, srcDoc: null, err: (e as Error).message });
    }
  }

  async function remove(tool: PostTool) {
    if (!confirm(`${pick(tool.title_hu, tool.title_ro)}\n\n${t("pt_del_confirm")}`)) return;
    try {
      await withAuthRetry(() => deleteTool(tool.id));
      if (open?.id === tool.id) close();
      await reload();
    } catch (e) { alert((e as Error).message); }
  }

  if (!tools.length && !canEdit && !listErr) return null;

  return (
    <div className="pt-list">
      {listErr && <div className="fhint">{t("pt_load_err")}: {listErr}</div>}
      {tools.map(tool => {
        const title = pick(tool.title_hu, tool.title_ro);
        const isOpen = open?.id === tool.id;
        return (
          <div key={tool.id}>
            <div className="pt-row">
              <button className="admin-toggle" aria-expanded={isOpen}
                      onClick={() => isOpen ? close() : show(tool.id)}>
                🧰 {title} {isOpen ? "▴" : "▾"}
              </button>
              {canEdit && <>
                <button className="mini-btn" title={t("pt_edit")} aria-label={`${t("pt_edit")}: ${title}`}
                        onClick={() => setForm(tool)}>✎</button>
                <button className="mini-btn" title={t("delete")} aria-label={`${t("delete")}: ${title}`}
                        onClick={() => remove(tool)}>✕</button>
              </>}
            </div>
            {isOpen && (
              // The same element becomes full screen, so the frame is not reloaded and keeps its state.
              <div className={full ? "pt-view full" : "pt-view"}>
                <div className="pt-bar">
                  <b>{title}</b>
                  <button className="mini-btn" onClick={() => setFull(v => !v)}>
                    {full ? `✕ ${t("pt_exit_full")}` : `⛶ ${t("pt_full")}`}
                  </button>
                </div>
                {open.srcDoc !== null
                  ? <iframe className="pt-frame" title={title} sandbox="allow-scripts"
                            referrerPolicy="no-referrer" srcDoc={open.srcDoc} />
                  : <div className="center-msg">
                      {open.err ? `${t("pt_load_err")}: ${open.err}` : t("loading")}
                    </div>}
              </div>
            )}
          </div>
        );
      })}
      {canEdit && (
        <button className="add-btn" onClick={() => setForm({ sort: Math.max(0, ...tools.map(x => x.sort)) + 1 })}>
          ＋ {t("pt_add")}
        </button>
      )}
      {form && (
        <ToolForm init={form} postId={postId} onClose={() => setForm(null)}
                  onSaved={async replaced => {
                    const id = form.id;
                    setForm(null);
                    await reload();
                    if (replaced && id && open?.id === id) await show(id);
                  }} />
      )}
    </div>
  );
}

function ToolForm({ init, postId, onClose, onSaved }: {
  init: Partial<PostTool>; postId: string;
  onClose: () => void; onSaved: (replaced: boolean) => Promise<void>;
}) {
  const { t, lang } = useI18n();
  const [titleHu, setTitleHu] = useState(init.title_hu ?? "");
  const [titleRo, setTitleRo] = useState(init.title_ro ?? "");
  const [sort, setSort] = useState(String(init.sort ?? 1));
  const [html, setHtml] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [versions, setVersions] = useState<ToolVersion[]>([]);
  const when = (iso: string) => new Date(iso).toLocaleString(lang === "ro" ? "ro-RO" : "hu-HU",
    { timeZone: "Europe/Bucharest", dateStyle: "medium", timeStyle: "short" });

  useEffect(() => {
    const id = init.id;
    if (!id) return;
    let live = true;
    withAuthRetry(() => loadToolVersions(id))
      .then(v => { if (live) setVersions(v); })
      .catch(e => { if (live) setErr((e as Error).message); });
    return () => { live = false; };
  }, [init.id]);

  async function restore(v: ToolVersion) {
    if (!confirm(`${t("pt_replaced")}: ${when(v.replaced_at)}\n\n${t("pt_restore_confirm")}`)) return;
    setBusy(true); setErr("");
    try {
      await withAuthRetry(() => restoreToolVersion(v.id));
      await onSaved(true);
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  }

  async function pickFile(file: File | undefined) {
    setErr(""); setHtml(undefined);
    if (!file) return;
    try {
      const r = readToolFile(await file.arrayBuffer());
      if ("error" in r) setErr(t(`pt_err_${r.error}`)); else setHtml(r.html);
    } catch (e) { setErr((e as Error).message); }
  }

  async function save() {
    setBusy(true); setErr("");
    try {
      await withAuthRetry(() => saveTool({
        id: init.id, post_id: postId, title_hu: titleHu, title_ro: titleRo,
        sort: Math.trunc(Number(sort)) || 0, html,
      }));
      await onSaved(html !== undefined);
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  }

  return (
    <div className="overlay" onClick={e => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="modal">
        <h3>{init.id ? t("pt_edit") : t("pt_add")}</h3>
        <label htmlFor="pt-hu">{t("pt_name")} (HU)</label>
        <input id="pt-hu" type="text" value={titleHu} onChange={e => setTitleHu(e.target.value)} autoFocus />
        <label htmlFor="pt-ro">{t("pt_name")} (RO)</label>
        <input id="pt-ro" type="text" value={titleRo} onChange={e => setTitleRo(e.target.value)} />
        <label htmlFor="pt-sort">{t("pt_sort")}</label>
        <input id="pt-sort" type="text" inputMode="numeric" value={sort} onChange={e => setSort(e.target.value)} />
        <label htmlFor="pt-file">{init.id ? t("pt_file_replace") : t("pt_file")}</label>
        <input id="pt-file" type="file" accept=".html,.htm,text/html" onChange={e => pickFile(e.target.files?.[0])} />
        <div className="fhint">{t("pt_file_hint")}</div>
        {init.id && init.updated_at && (
          <div className="fhint">
            {t("pt_current")}: {Math.round((init.html_bytes ?? 0) / 1024)} KB · {
              when(init.updated_at)}
          </div>
        )}
        {versions.length > 0 && (
          <details className="pt-versions">
            <summary>{t("pt_versions")} ({versions.length})</summary>
            {versions.map(v => (
              <div key={v.id} className="pt-version">
                <span>{t("pt_replaced")}: {when(v.replaced_at)} · {Math.round(v.html_bytes / 1024)} KB</span>
                <button className="mini-btn" disabled={busy} onClick={() => restore(v)}>{t("pt_restore")}</button>
              </div>
            ))}
          </details>
        )}
        {err && <div className="err">{err}</div>}
        <div className="btns">
          <button className="btn-cancel" disabled={busy} onClick={onClose}>{t("cancel")}</button>
          <button className="btn-save" onClick={save}
                  disabled={busy || !titleHu.trim() || (!init.id && html === undefined)}>{t("save")}</button>
        </div>
      </div>
    </div>
  );
}
