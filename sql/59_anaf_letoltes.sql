-- ============================================================
-- 59_anaf_letoltes.sql — e-Factura napi letöltés az ANAF-tól, mindkét cégnek (kártya a9dc716e, Lori 2026-12-26)
--
-- MIÉRT: a Mac mini naponta letölti a kapott e-Factura számlákat, és átadja a Management rendszernek
--     (org-app/app/api/szamla-anaf). Ez a fájl a helyét készíti elő: minden ANAF-üzenetnek legyen nyoma és sorsa.
-- MI: két új tábla és egy zárt tárhely:
--       inv_anaf_messages   egy sor = egy ANAF-üzenet cégenként; a (cég, üzenetszám) kulcs zárja ki a duplát
--       inv_anaf_runs       letöltésenként egy sor: mikor, mettől meddig, hány üzenet, sikerült-e
--       szamla-xml          a letöltött ZIP-ek (a számla XML-je és a minisztérium aláírása), nem nyilvános
--     A számla maga a meglévő inv_invoices / inv_lines táblákba kerül, source = 'anaf'.
-- MIT NEM: meglévő táblát, adatot, jogot, függvényt nem módosít. A NEXUS-ba semmi nem kerül innen.
--     Token, jelszó nincs benne: az csak a Mac minin van, külön fájlban.
-- KI LÁTJA: akinek „szamlabevitel” joga van, és az admin, mint a többi inv_ táblánál. Csak olvasni tud.
-- KI ÍRJA: csak a gép (service_role). A sorok nem törölhetők.
-- SZEMÉLYES ADAT: az üzenet szövegében benne lehet a kibocsátó adószáma, magánszemélynél a személyi száma.
--     Ezért a szöveget nem tároljuk, csak a számokat és a típust.
--
-- Egy tranzakció, idempotens. Előfeltétel: 57. A kód kiadása előtt vagy után is futhat: amíg nem fut le, a letöltő
-- hibával megáll, minden más a régi módon működik. Futtatás: Supabase SQL Editor, CSAK Lori jóváhagyásával.
-- VISSZAÁLLÍTÁS (a letöltések nyoma elvész; a már beolvasott számlák az inv_invoices táblában maradnak):
--   drop table if exists inv_anaf_messages, inv_anaf_runs;
--   drop policy if exists szamla_xml_select on storage.objects;
--   A tárhelyet a Supabase felületén kell üríteni és törölni (Storage > szamla-xml), SQL-ből nem lehet.
--   notify pgrst, 'reload schema';
-- ============================================================

begin;

create table if not exists inv_anaf_messages (
  company          text not null check (company in ('fs', 'mag')),
  message_id       text not null check (message_id ~ '^[0-9]{1,20}$'),  -- "id" of the ANAF list, the download goes by it
  request_id       numeric(18,0),                                       -- "id_solicitare", what NEXUS keeps too
  anaf_at          timestamptz not null,                                -- when ANAF made the message
  kind             text not null check (btrim(kind) <> ''),             -- "tip", as ANAF writes it
  status           text not null default 'listed' check (status in
                     ('listed', 'stored', 'read', 'lost')),             -- lost: ANAF does not give it any more
  zip_path         text,
  attempts         int  not null default 0,
  last_error       text,                                                -- a code, never ANAF's text
  invoice_id       uuid unique references inv_invoices(id),
  nexus_candidates text[] not null default '{}',                        -- similar NEXUS invoices, when it is not sure
  first_seen       timestamptz not null default now(),
  stored_at        timestamptz,
  primary key (company, message_id),
  check (status not in ('stored', 'read') or (zip_path is not null and stored_at is not null)),
  check ((status = 'read') = (invoice_id is not null))
);
create index if not exists inv_anaf_messages_open_idx on inv_anaf_messages (company, status) where status in ('listed', 'stored');

create table if not exists inv_anaf_runs (
  id           bigint generated always as identity primary key,
  company      text not null check (company in ('fs', 'mag')),
  started_at   timestamptz not null default now(),
  finished_at  timestamptz,
  window_from  timestamptz not null,
  window_to    timestamptz not null,
  ok           boolean,                          -- empty: still running, or broke off
  listed       int,                              -- received invoices on ANAF's list
  added        int,                              -- of these new to us
  error        text,                             -- a code
  check (window_from < window_to),
  check ((ok is null) = (finished_at is null)),
  check (ok is distinct from false or error is not null)
);
create index if not exists inv_anaf_runs_ok_idx on inv_anaf_runs (company, window_to desc) where ok;

-- Semmi nem törlődik (az 57 közös függvénye)
do $$
declare t text;
begin
  foreach t in array array['inv_anaf_messages', 'inv_anaf_runs'] loop
    execute format('drop trigger if exists %I on %I', t || '_no_delete', t);
    execute format('create trigger %I before delete on %I for each row execute function inv_no_delete()', t || '_no_delete', t);
    execute format('drop trigger if exists %I on %I', t || '_no_truncate', t);
    execute format('create trigger %I before truncate on %I for each statement execute function inv_no_delete()', t || '_no_truncate', t);
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on table %I from public, anon, authenticated', t);
    execute format('grant select on table %I to authenticated', t);
    execute format('drop policy if exists %I on %I', t || '_select', t);
    execute format('create policy %I on %I for select to authenticated using ((select app_has_cap(''szamlabevitel'')))', t || '_select', t);
  end loop;
end $$;

-- ── Zárt tárhely ────────────────────────────────────────────
-- No insert, update or delete policy: only the server writes here.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('szamla-xml', 'szamla-xml', false, 31457280, array['application/zip'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists szamla_xml_select on storage.objects;
create policy szamla_xml_select on storage.objects for select to authenticated
  using (bucket_id = 'szamla-xml' and (select app_has_cap('szamlabevitel')));

notify pgrst, 'reload schema';

commit;

-- Ellenőrzés 1: elvárt 2 sor, mindkettő SELECT, {authenticated}
select tablename, policyname, cmd, roles from pg_policies
 where schemaname = 'public' and tablename in ('inv_anaf_messages', 'inv_anaf_runs') order by tablename;

-- Ellenőrzés 2: elvárt 2 sor, csak authenticated SELECT
select table_name, grantee, privilege_type from information_schema.role_table_grants
 where table_schema = 'public' and table_name in ('inv_anaf_messages', 'inv_anaf_runs') and grantee in ('anon', 'authenticated', 'PUBLIC')
 order by table_name;

-- Ellenőrzés 3: elvárt: public = false. Alatta minden tárhely-szabály: a szamla-xml csak a szamla_xml_select sorban
-- szerepelhet, és nem lehet olyan sor, amelyik tárhely megnevezése nélkül enged
select id, public, file_size_limit, allowed_mime_types from storage.buckets where id = 'szamla-xml';
select policyname, cmd, roles, qual, with_check from pg_policies where schemaname = 'storage' order by policyname;
