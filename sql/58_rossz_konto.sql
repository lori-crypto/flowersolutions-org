-- ============================================================
-- 58_rossz_konto.sql — "Rossz kontó" jelölés a számla-javaslatok képernyőn (kártya c43144de, Lori 2026-12-26)
--
-- MIÉRT: Lori egy nyomással meg akarja jelölni azt a már könyvelt sort, ahol a termék jó, de a kontó rossz, és
--     ebből havonta csoportosított jelentést kér. A helyes kontó később is megadható, ezért az inv_decisions-be
--     nem fér bele (ott a kontó kötelező, és a döntés nem vonható vissza).
-- MI: egy új tábla, inv_account_marks. Soronként a legutolsó jelölés az érvényes:
--       wrong    rossz kontóra könyvelték; correct_account a helyes, üres = még hiányzik
--       fine     a gép gyanúsnak jelezte ("ellenőrizd"), de a könyvelés jó
--       undone   a jelölés visszavonva, mintha nem is lett volna
--     A könyvelt terméket és kontót a trigger írja be a sor tárolt könyveléséből, a felület nem adhatja meg.
-- MIT NEM: meglévő táblát, adatot, jogot nem módosít. A NEXUS-ba semmi nem kerül innen.
-- KI LÁTJA ÉS ÍRJA: akinek „szamlabevitel” joga van, és az admin, mint a többi inv_ táblánál. Az írás a saját
--     nevében megy (a nevet és az időt a trigger tölti ki), sor nem módosítható és nem törölhető.
--
-- Idempotens. Előfeltétel: 57. A kód kiadása előtt vagy után is futhat: amíg nem fut le, a "Rossz kontó" gomb nem
-- látszik, minden más a régi módon működik. Futtatás: Supabase SQL Editor, CSAK Lori jóváhagyásával.
-- VISSZAÁLLÍTÁS (a jelölések is elvesznek):
--   drop table if exists inv_account_marks;
--   drop function if exists inv_stamp_mark(), inv_log_mark();
--   notify pgrst, 'reload schema';
-- ============================================================

create table if not exists inv_account_marks (
  id              bigint generated always as identity primary key,
  line_id         uuid not null references inv_lines(id),
  verdict         text not null check (verdict in ('wrong', 'fine', 'undone')),
  correct_account text check (correct_account ~ '^[0-9.]{3,17}$'),  -- empty: not known yet
  product_id      text not null default '',     -- as it was booked when the mark was made, filled by the trigger
  product_name    text,
  booked_account  text not null default '' check (btrim(booked_account) <> ''),
  marked_by       uuid not null references persons(id),
  marked_at       timestamptz not null default now(),
  check (correct_account is null or verdict = 'wrong'),
  check (correct_account is distinct from booked_account)
);
create index if not exists inv_account_marks_line_idx on inv_account_marks (line_id, id desc);

create or replace function inv_stamp_mark()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  real jsonb;
begin
  new.marked_by := app_current_person();   -- not null: the machine cannot mark
  new.marked_at := now();
  select p.similar_to -> 'booked' into real from inv_proposals p where p.line_id = new.line_id order by p.id desc limit 1;
  if btrim(coalesce(real ->> 'account', '')) = '' then
    raise exception 'Ennek a sornak nincs tárolt könyvelése, nem jelölhető. / Rândul nu are o înregistrare salvată, nu se poate marca.';
  end if;
  new.product_id     := coalesce(real ->> 'product_id', '');
  new.product_name   := real ->> 'product_name';
  new.booked_account := real ->> 'account';
  return new;
end $$;
drop trigger if exists inv_account_marks_stamp on inv_account_marks;
create trigger inv_account_marks_stamp before insert on inv_account_marks for each row execute function inv_stamp_mark();

create or replace function inv_log_mark()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into inv_log (person_id, invoice_id, event, detail)
  select new.marked_by, l.invoice_id, 'account_marked',
         jsonb_build_object('line_id', new.line_id, 'verdict', new.verdict, 'product_id', new.product_id,
                            'booked_account', new.booked_account, 'correct_account', new.correct_account)
    from inv_lines l where l.id = new.line_id;
  return null;
end $$;
drop trigger if exists inv_account_marks_log on inv_account_marks;
create trigger inv_account_marks_log after insert on inv_account_marks for each row execute function inv_log_mark();

-- Semmi nem törlődik és nem íródik át (az 57 közös függvényei)
drop trigger if exists inv_account_marks_no_delete on inv_account_marks;
create trigger inv_account_marks_no_delete before delete on inv_account_marks for each row execute function inv_no_delete();
drop trigger if exists inv_account_marks_no_truncate on inv_account_marks;
create trigger inv_account_marks_no_truncate before truncate on inv_account_marks for each statement execute function inv_no_delete();
drop trigger if exists inv_account_marks_no_change on inv_account_marks;
create trigger inv_account_marks_no_change before update on inv_account_marks for each row execute function inv_no_change();

revoke execute on function inv_stamp_mark(), inv_log_mark() from public, anon, authenticated;

alter table inv_account_marks enable row level security;
revoke all on table inv_account_marks from public, anon, authenticated;
grant select on table inv_account_marks to authenticated;
grant insert (line_id, verdict, correct_account) on table inv_account_marks to authenticated;
drop policy if exists inv_account_marks_select on inv_account_marks;
create policy inv_account_marks_select on inv_account_marks for select to authenticated using ((select app_has_cap('szamlabevitel')));
drop policy if exists inv_account_marks_insert on inv_account_marks;
create policy inv_account_marks_insert on inv_account_marks for insert to authenticated with check ((select app_has_cap('szamlabevitel')));

notify pgrst, 'reload schema';

-- Ellenőrzés: elvárt 2 sor, INSERT és SELECT, mindkettő {authenticated}
select policyname, cmd, roles from pg_policies where schemaname = 'public' and tablename = 'inv_account_marks' order by cmd;
