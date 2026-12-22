-- ============================================================
-- 56_poszt_eszkoz_verziok.sql — Munkaeszközök: korábbi változatok és gépi frissítés (kártya 8a485c4f, Lori 2026-12-22)
--
-- MI:
--   1) post_tool_versions: ha egy eszköz lapja lecserélődik, a régi lap ide kerül. Eszközönként a
--      legutóbbi 5 marad. Csak a szerkesztő látja; írni közvetlenül senki nem tudja.
--   2) app_post_tool_restore(változat): a szerkesztő visszateszi a korábbi lapot (a mostani is
--      megmarad változatként, tehát a visszaállítás is visszavonható).
--   3) post_tool_push_keys + app_post_tool_push(eszköz, kulcs, html): a heti frissítő szkript
--      feltöltő útja. EGY kulcs EGY eszköz lapját cserélheti, semmi mást: nem olvas, nem töröl,
--      nem hoz létre, címet sem ír át.
-- MIÉRT NEM a service_role kulcs: az az egész adatbázist írja-olvassa az RLS megkerülésével. Ha a
--      Mac minin lévő fájl kiszivárog, ezzel a kulccsal legfeljebb ezt az egy lapot lehet lecserélni,
--      és az is visszaállítható.
-- A KULCS a Mac minin születik és ott marad; ide csak a SHA-256 lenyomata kerül, amiből nem fejthető
--      vissza. Kulcs nélkül (üres post_tool_push_keys) a gépi feltöltés ki van kapcsolva.
--      Bekapcsolás:  insert into post_tool_push_keys (tool_id, key_sha256) values ('<eszköz id>', '<lenyomat>')
--                    on conflict (tool_id) do update set key_sha256 = excluded.key_sha256;
--      Kikapcsolás:  delete from post_tool_push_keys where tool_id = '<eszköz id>';
-- MARAD VESZTESÉG: az eszköz TÖRLÉSE a változatait is törli.
--
-- SORREND: az 55 után, a kód kiadása előtt. Idempotens. Előfeltétel: 55.
-- VISSZAÁLLÍTÁS:
--   drop trigger if exists post_tools_keep_version on post_tools;
--   drop function if exists app_post_tool_push(uuid, text, text);
--   drop function if exists app_post_tool_restore(uuid);
--   drop function if exists post_tools_keep_version();
--   drop table if exists post_tool_push_keys; drop table if exists post_tool_versions;
--   notify pgrst, 'reload schema';
-- ============================================================

-- ── 1) Korábbi változatok ───────────────────────────────────
create table if not exists post_tool_versions (
  id          uuid primary key default gen_random_uuid(),
  seq         bigint generated always as identity,
  tool_id     uuid not null references post_tools(id) on delete cascade,
  html        text not null,
  html_bytes  int  generated always as (octet_length(html)) stored,
  replaced_at timestamptz not null default now()
);
create index if not exists post_tool_versions_tool_idx on post_tool_versions (tool_id, seq desc);

create or replace function post_tools_keep_version()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into post_tool_versions (tool_id, html) values (old.id, old.html);
  delete from post_tool_versions v
   where v.tool_id = old.id
     and v.seq not in (select k.seq from post_tool_versions k where k.tool_id = old.id order by k.seq desc limit 5);
  return null;
end $$;
revoke execute on function post_tools_keep_version() from public, anon, authenticated;

drop trigger if exists post_tools_keep_version on post_tools;
create trigger post_tools_keep_version after update on post_tools
  for each row when (old.html is distinct from new.html)
  execute function post_tools_keep_version();

alter table post_tool_versions enable row level security;
revoke all on table post_tool_versions from public, anon, authenticated;
grant select on table post_tool_versions to authenticated;
drop policy if exists ptv_select on post_tool_versions;
create policy ptv_select on post_tool_versions for select to authenticated
  using ((select app_has_cap('posztleiras.szerkesztes')));

-- ── 2) Visszaállítás ────────────────────────────────────────
create or replace function app_post_tool_restore(p_version uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v post_tool_versions;
begin
  if not app_has_cap('posztleiras.szerkesztes') then
    raise exception 'Ehhez szerkesztői jogosultság kell. / Este nevoie de drept de editare.';
  end if;
  select * into v from post_tool_versions where id = p_version;
  if not found then
    raise exception 'Ez a változat már nincs meg. / Această versiune nu mai există.';
  end if;
  update post_tools set html = v.html where id = v.tool_id;
end $$;
revoke execute on function app_post_tool_restore(uuid) from public, anon, authenticated;
grant execute on function app_post_tool_restore(uuid) to authenticated;

-- ── 3) Gépi feltöltés ───────────────────────────────────────
create table if not exists post_tool_push_keys (
  tool_id      uuid primary key references post_tools(id) on delete cascade,
  key_sha256   text not null check (key_sha256 ~ '^[0-9a-f]{64}$'),
  created_at   timestamptz not null default now(),
  last_push_at timestamptz
);
-- No policy and no grant: only the owner (SQL Editor) and the function below reach it.
alter table post_tool_push_keys enable row level security;
revoke all on table post_tool_push_keys from public, anon, authenticated;

create or replace function app_post_tool_push(p_tool uuid, p_key text, p_html text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  was text;
begin
  -- one answer for a wrong key, an unknown tool and a tool without a key: nothing to probe
  if p_key is null or length(p_key) < 32 or not exists (
       select 1 from post_tool_push_keys k
        where k.tool_id = p_tool and k.key_sha256 = encode(sha256(convert_to(p_key, 'UTF8')), 'hex')) then
    raise exception 'push refused' using errcode = '42501';
  end if;
  select html into was from post_tools where id = p_tool for update;
  if p_html is null or octet_length(p_html) < octet_length(was) / 2 then
    raise exception 'push refused: the new page is less than half of the current one';
  end if;
  if p_html <> was then
    update post_tools set html = p_html where id = p_tool;
  end if;
  update post_tool_push_keys set last_push_at = now() where tool_id = p_tool;
  return jsonb_build_object('md5', md5(p_html), 'changed', p_html <> was);
end $$;
revoke execute on function app_post_tool_push(uuid, text, text) from public, anon, authenticated;
grant execute on function app_post_tool_push(uuid, text, text) to anon;

notify pgrst, 'reload schema';

-- Ellenőrzés 1: elvárt 1 sor: post_tool_versions | authenticated | SELECT
select table_name, grantee, privilege_type from information_schema.role_table_grants
 where table_schema = 'public' and table_name in ('post_tool_versions', 'post_tool_push_keys')
   and grantee in ('anon', 'authenticated', 'PUBLIC');

-- Ellenőrzés 2: elvárt: push: anon true, authenticated false; restore: anon false, authenticated true
select p.proname, has_function_privilege('anon', p.oid, 'execute') as anon,
       has_function_privilege('authenticated', p.oid, 'execute') as authenticated
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname in ('app_post_tool_push', 'app_post_tool_restore') order by 1;
