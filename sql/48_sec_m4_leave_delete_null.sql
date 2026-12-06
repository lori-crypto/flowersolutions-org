-- ============================================================
-- 48_sec_m4_leave_delete_null.sql — Biztonsági javítás (audit 2026-12-06, M4)
--
-- MI:
--   1) app_leave_delete(): a függvény elején ellenőrzi, hogy a hívóhoz
--      tartozik-e (aktív) személy; a saját-bejegyzés feltétel NULL-biztos
--      (is distinct from).
--   2) A függvény futtatási joga visszavonva a public és az anon szereptől.
--   3) Általános takarítás: MINDEN public sémabeli app_* függvényről
--      visszavonjuk a public és az anon futtatási jogát. Az authenticated
--      és a service_role joga pontosan úgy marad, ahogy a futtatás előtt
--      volt (előbb megmérjük, utána visszaadjuk). Kivétel: az
--      app_login_email_for_phone, amit a jelenlegi belépő oldal még
--      bejelentkezés nélkül hív (ezt az 53-as fájl vonja vissza, a
--      telepítés után).
-- MIÉRT: a 37-es fájl szerinti app_leave_delete nem nézte, hogy a hívó
--     személye (me) NULL-e. NULL esetén az „e.person_id <> me” feltétel
--     értéke NULL, ami nem dob hibát, így személy nélküli hívó (akár a
--     nyilvános anon kulccsal) törölhetett jövőbeli szabadság-bejegyzést.
--     A Supabase alapból mindenkinek ad futtatási jogot az új függvényekre.
-- NEM VÁLTOZIK: a HR, az ügyelet-jogú és a saját bejegyzését törlő kolléga
--     viselkedése azonos a 37-es fájléval.
-- Idempotens. Előfeltétel: 37, 42, 46. Futtatás: a 47 után.
-- ============================================================

create or replace function app_leave_delete(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  me uuid := app_current_person();
  priv boolean;
  e leave_entries;
  t leave_types;
begin
  if me is null then
    raise exception 'A fiókodhoz nincs személy rendelve — szólj az adminnak.';
  end if;
  select * into e from leave_entries where id = p_id;
  if not found then return; end if;
  select * into t from leave_types where code = e.type_code;
  priv := app_has_cap('hr') or (e.type_code = 'ugyelet' and app_has_cap('szabadsag.ugyelet'));
  if not priv then
    if e.person_id is distinct from me then raise exception 'Csak a saját bejegyzésedet törölheted.'; end if;
    if e.day < current_date then raise exception 'Múltbeli bejegyzést csak a HR módosíthat.'; end if;
    if not coalesce(t.self_service, false) then raise exception 'Ezt a bejegyzést csak a HR kezelheti.'; end if;
  end if;
  delete from leave_entries where id = p_id;
end $$;

revoke execute on function app_leave_delete(uuid) from public, anon;
grant execute on function app_leave_delete(uuid) to authenticated;

-- ── Általános: app_* függvények ne legyenek hívhatók bejelentkezés nélkül ──
do $$
declare
  f record;
  had_auth boolean;
  had_srv boolean;
begin
  for f in
    select p.oid, p.oid::regprocedure as sig, p.proname
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname like 'app\_%'
       and p.prokind = 'f'
       and p.proname <> 'app_login_email_for_phone'
  loop
    had_auth := has_function_privilege('authenticated', f.oid, 'execute');
    had_srv  := has_function_privilege('service_role', f.oid, 'execute');
    execute format('revoke execute on function %s from public, anon', f.sig);
    if had_auth then
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
    if had_srv then
      execute format('grant execute on function %s to service_role', f.sig);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';

-- Ellenőrzés: mely app_* / temp_* függvényt hívhatja még az anon szerep.
-- Elvárt: app_login_email_for_phone (az 53-as fájlig), temp_ingest, temp_health.
select p.oid::regprocedure as fuggveny
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.prokind = 'f'
   and (p.proname like 'app\_%' or p.proname like 'temp\_%')
   and has_function_privilege('anon', p.oid, 'execute')
 order by 1;
