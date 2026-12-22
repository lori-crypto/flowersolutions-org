-- ============================================================
-- 55_poszt_eszkozok.sql — Munkaeszközök a posztleírás oldalán (kártya e735c994, Lori 2026-12-22)
--
-- MI: új tábla, post_tools: a poszthoz csatolt önálló HTML-lapok (az első: „Hartă conturi
--     furnizori” az Elokonyvelo posztnál). A posztleírás oldalon gombbal nyílnak ki.
--       • olvasás: app_can_read_post(post_id): betöltő, delegált, HR, szerkesztő;
--       • írás: app_has_cap('posztleiras.szerkesztes') (az admin is);
--       • anon: semmilyen jog.
-- MIÉRT A TÁBLÁBAN a HTML: üzleti adat (beszállítói könyvelés), nem kerülhet a public/ mappába,
--     a git repóba vagy belépés nélküli címre. Így ugyanaz az RLS védi, mint a leírást.
-- MÉRET: legfeljebb 5 MB laponként (check). A lista a html oszlop nélkül kér, a tartalom
--     csak nyitáskor töltődik le; a méretet a html_bytes generált oszlop adja.
-- AUDIT: saját trigger. Az általános app_audit() a teljes sort naplózná, vagyis minden
--     cserénél a régi ÉS az új lap teljes szövege (2 × 850 KB) az audit_log-ba kerülne.
--     Itt a html helyett csak a mérete és az md5-je kerül a naplóba.
--     KÖVETKEZMÉNY: a lecserélt vagy törölt lap a naplóból NEM állítható vissza.
--
-- SORREND: ELŐBB ez az SQL, UTÁNA a kód kiadása. Fordított sorrendnél sincs törés: a felület
--     tábla nélkül egyszerűen nem mutatja az eszközöket.
-- Idempotens. Előfeltétel: 02, 08, 46.
-- VISSZAÁLLÍTÁS (a feltöltött lapok is törlődnek):
--   drop table if exists post_tools;
--   drop function if exists post_tools_touch();
--   drop function if exists post_tools_audit();
--   notify pgrst, 'reload schema';
-- ============================================================

create table if not exists post_tools (
  id         uuid primary key default gen_random_uuid(),
  post_id    uuid not null references ob_posts(id) on delete cascade,
  title_hu   text not null check (btrim(title_hu) <> ''),
  title_ro   text,
  sort       int  not null default 0,
  html       text not null check (btrim(html) <> '' and octet_length(html) <= 5 * 1024 * 1024),
  html_bytes int  generated always as (octet_length(html)) stored,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_by uuid,
  updated_at timestamptz not null default now()
);
create index if not exists post_tools_post_idx on post_tools (post_id, sort);

-- ── Ki és mikor módosította (a kliens nem írhatja felül) ────
create or replace function post_tools_touch()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := app_current_person();
    new.created_at := now();
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;
  new.updated_by := app_current_person();
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists post_tools_touch on post_tools;
create trigger post_tools_touch before insert or update on post_tools
  for each row execute function post_tools_touch();

-- ── Audit a html szövege nélkül ─────────────────────────────
create or replace function post_tools_audit()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  o jsonb;
  n jsonb;
begin
  if tg_op <> 'INSERT' then
    o := (to_jsonb(old) - 'html') || jsonb_build_object('html_md5', md5(old.html));
  end if;
  if tg_op <> 'DELETE' then
    n := (to_jsonb(new) - 'html') || jsonb_build_object('html_md5', md5(new.html));
  end if;
  insert into audit_log (person_id, table_name, row_id, action, before, after)
  values (app_current_person(), tg_table_name, coalesce(n, o)->>'id', lower(tg_op), o, n);
  return null;
end $$;

drop trigger if exists post_tools_audit on post_tools;
create trigger post_tools_audit after insert or update or delete on post_tools
  for each row execute function post_tools_audit();

-- Trigger functions run without EXECUTE; nobody has to call them directly.
revoke execute on function post_tools_touch() from public, anon, authenticated;
revoke execute on function post_tools_audit() from public, anon, authenticated;

-- ── Jogok és RLS ────────────────────────────────────────────
alter table post_tools enable row level security;

-- A Supabase alapból minden jogot megad az anon és az authenticated szerepnek is
-- (a TRUNCATE-et is, amire az RLS nem hat).
revoke all on table post_tools from public, anon, authenticated;
grant select, insert, update, delete on table post_tools to authenticated;

drop policy if exists pt_select on post_tools;
create policy pt_select on post_tools for select to authenticated
  using (app_can_read_post(post_id));

drop policy if exists pt_insert on post_tools;
create policy pt_insert on post_tools for insert to authenticated
  with check ((select app_has_cap('posztleiras.szerkesztes')));

drop policy if exists pt_update on post_tools;
create policy pt_update on post_tools for update to authenticated
  using ((select app_has_cap('posztleiras.szerkesztes')))
  with check ((select app_has_cap('posztleiras.szerkesztes')));

drop policy if exists pt_delete on post_tools;
create policy pt_delete on post_tools for delete to authenticated
  using ((select app_has_cap('posztleiras.szerkesztes')));

notify pgrst, 'reload schema';

-- Ellenőrzés 1: elvárt 4 sor (pt_delete, pt_insert, pt_select, pt_update)
select policyname, cmd, roles from pg_policies
 where schemaname = 'public' and tablename = 'post_tools' order by policyname;

-- Ellenőrzés 2: elvárt: csak authenticated, DELETE / INSERT / SELECT / UPDATE (4 sor)
select grantee, privilege_type from information_schema.role_table_grants
 where table_schema = 'public' and table_name = 'post_tools'
   and grantee in ('anon', 'authenticated', 'PUBLIC')
 order by grantee, privilege_type;
