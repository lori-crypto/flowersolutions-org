-- ============================================================
-- 51_sec_k4_cron_fejlec.sql — Biztonsági javítás (audit 2026-12-06, K4)
--
-- MI: az öt pg_cron szinkron-job (sync-orders-quick, sync-webshop-2h,
--     sync-sales-today, sync-orders-full, sync-casa-2h) újraütemezése úgy,
--     hogy a CRON_SECRET az Authorization fejlécben megy, nem az URL-ben.
--     Az időzítések és a címek azonosak a 20-as és a 24-es fájléval.
-- MIÉRT: az URL-ben küldött titok bekerült a Vercel kérésnaplóba. Az új
--     alkalmazás-verzió a ?secret= paramétert már NEM fogadja el
--     (org-app/lib/cronAuth.ts), csak a fejlécet.
--
-- FUTTATÁS (FONTOS, a sorrend számít):
--   1) Ezt a fájlt az új alkalmazás-verzió telepítése (git push) ELŐTT
--      futtasd le. A jelenlegi (régi) verzió a fejlécet is elfogadja, így a
--      szinkron a váltás alatt végig működik. Ha a telepítés megelőzi ezt a
--      fájlt, a 2 óránkénti szinkronok 401-et kapnak, amíg le nem fut.
--   2) Futtatás előtt az alábbi EGYETLEN helyen cseréld ki az
--      IDE_A_CRON_SECRET szöveget a CRON_SECRET értékére
--      (Vercel → Project → Settings → Environment Variables).
--      Ha a csere elmarad, a fájl hibával megáll, és semmit nem módosít.
--   3) A kitöltött fájlt NE mentsd el (se a gitbe, se a Supabase SQL Editor
--      mentett lekérdezései közé).
-- MEGJEGYZÉS: a titok a cron.job tábla parancsszövegében továbbra is
--     olvasható annak, aki az adatbázist adminként eléri (ez eddig is így
--     volt). A fejléc a kérésnaplóból és az URL-ből veszi ki.
-- Idempotens: újrafuttatáskor a meglévő jobokat lecseréli.
-- Előfeltétel: 20, 24 (pg_cron, pg_net).
-- ============================================================

do $do$
declare
  v_secret text := 'IDE_A_CRON_SECRET';   -- ← EZT az egy értéket cseréld ki
  v_base   text := 'https://org.flowersolutions.ro/api/';
  j record;
begin
  if v_secret like 'IDE\_A\_%' or length(v_secret) < 16 then
    raise exception 'Előbb írd be a CRON_SECRET értékét a v_secret sorba (semmi nem változott).';
  end if;

  for j in
    select * from (values
      ('sync-orders-quick', '10 */2 * * *', 'orders-sync?quick=1', 120000),
      ('sync-webshop-2h',   '20 */2 * * *', 'webshop-sync',        120000),
      ('sync-sales-today',  '30 */2 * * *', 'sales-sync?today=1',  120000),
      ('sync-orders-full',  '50 0 * * *',   'orders-sync',         300000),
      ('sync-casa-2h',      '40 */2 * * *', 'casa-sync',           300000)
    ) as v(jobname, schedule, path, timeout_ms)
  loop
    if exists (select 1 from cron.job where jobname = j.jobname) then
      perform cron.unschedule(j.jobname);
    end if;
    perform cron.schedule(j.jobname, j.schedule, format(
      $cmd$select net.http_get(url := %L, headers := jsonb_build_object('Authorization', %L), timeout_milliseconds := %s);$cmd$,
      v_base || j.path, 'Bearer ' || v_secret, j.timeout_ms));
  end loop;
end $do$;

-- Ellenőrzés 1: az öt job be van-e ütemezve, és maradt-e URL-ben titok.
-- Elvárt: 5 sor, a titok_az_urlben oszlop mindenhol false.
-- (A parancs szövegét szándékosan nem írjuk ki, mert benne van a titok.)
select jobname, schedule, active,
       command like '%secret=%' as titok_az_urlben,
       command like '%Authorization%' as fejlecben_megy
  from cron.job
 where jobname like 'sync-%'
 order by jobname;

-- Ellenőrzés 2 (a következő futás után, kb. 2 órán belül): a legutóbbi
-- válaszok állapotkódja. Elvárt: 200. A 401 azt jelenti, hogy a beírt
-- titok nem egyezik a Vercel CRON_SECRET értékével.
--   select id, status_code, created from net._http_response order by created desc limit 10;
