import { supabase } from "./supabaseClient";

export type PostTool = {
  id: string; post_id: string; title_hu: string; title_ro: string | null;
  sort: number; html_bytes: number; updated_at: string;
};

// A page that has been replaced; the newest five are kept per tool (sql/56).
export type ToolVersion = { id: string; html_bytes: number; replaced_at: string };

const COLS = "id, post_id, title_hu, title_ro, sort, html_bytes, updated_at"; // never the html
const fail = (e: { message?: string } | null) => { if (e) throw new Error(e.message || "DB hiba"); };

/** The tools of a post, without their content. Returns null while sql/55 has not been run yet. */
export async function loadPostTools(postId: string): Promise<{ tools: PostTool[]; canEdit: boolean } | null> {
  const [toolsQ, capsQ] = await Promise.all([
    supabase.from("post_tools").select(COLS).eq("post_id", postId).order("sort").order("title_hu"),
    supabase.from("person_capabilities").select("capability"),
  ]);
  if (toolsQ.error && ["PGRST205", "42P01"].includes(toolsQ.error.code)) return null;
  fail(toolsQ.error); fail(capsQ.error);
  // Same rule as the write policies: "hr" alone may read every tool but cannot change one.
  const caps = new Set(((capsQ.data as { capability: string }[]) ?? []).map(c => c.capability));
  return {
    tools: (toolsQ.data as PostTool[]) ?? [],
    canEdit: caps.has("posztleiras.szerkesztes") || caps.has("admin"),
  };
}

export async function loadToolHtml(id: string): Promise<string> {
  const { data, error } = await supabase.from("post_tools").select("html").eq("id", id).single();
  fail(error);
  return (data as { html: string }).html;
}

/** html undefined = keep the stored page, change only the title / order. */
export async function saveTool(v: {
  id?: string; post_id: string; title_hu: string; title_ro: string; sort: number; html?: string;
}) {
  const row = {
    title_hu: v.title_hu.trim(), title_ro: v.title_ro.trim() || null, sort: v.sort,
    ...(v.html === undefined ? {} : { html: v.html }),
  };
  // .single(): an update that RLS filters out must be an error, not a silent no-op
  const { error } = v.id
    ? await supabase.from("post_tools").update(row).eq("id", v.id).select("id").single()
    : await supabase.from("post_tools").insert({ ...row, post_id: v.post_id }).select("id").single();
  fail(error);
}

// Empty while sql/56 has not been run yet.
export async function loadToolVersions(toolId: string): Promise<ToolVersion[]> {
  const { data, error } = await supabase.from("post_tool_versions")
    .select("id, html_bytes, replaced_at").eq("tool_id", toolId).order("seq", { ascending: false });
  if (error && ["PGRST205", "42P01"].includes(error.code)) return [];
  fail(error);
  return (data as ToolVersion[]) ?? [];
}

export async function restoreToolVersion(versionId: string) {
  const { error } = await supabase.rpc("app_post_tool_restore", { p_version: versionId });
  fail(error);
}

export async function deleteTool(id: string) {
  const { error } = await supabase.from("post_tools").delete().eq("id", id).select("id").single();
  fail(error);
}
