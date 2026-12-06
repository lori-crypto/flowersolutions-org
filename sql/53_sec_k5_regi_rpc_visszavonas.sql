-- ============================================================
-- 53_sec_k5_regi_rpc_visszavonas.sql — Biztonsági javítás
-- (audit 2026-12-06, K5, második lépés)
--
-- MI: a régi app_login_email_for_phone függvény futtatási jogának
--     visszavonása minden kliens-szereptől (public, anon, authenticated).
--     A függvény megmarad (visszaállítható), csak kívülről nem hívható.
-- MIÉRT: ez a függvény adta ki bejelentkezés nélkül a telefonszámhoz
--     tartozó emailt. Az új belépő oldal már nem használja.
-- FUTTATÁS: KIZÁRÓLAG az új alkalmazás-verzió telepítése UTÁN, miután a
--     telefonszámos belépést az új verzión kipróbáltad. Ha a telepítés
--     előtt fut le, a RÉGI belépő oldalon a telefonszámos belépés
--     „hibás adatok” üzenettel elhal (az emailes belépés közben is megy).
-- VISSZAÁLLÍTÁS, ha kell:
--     grant execute on function app_login_email_for_phone(text) to anon, authenticated;
-- Idempotens. Előfeltétel: 33, 52 és a telepített új verzió.
-- ============================================================

revoke execute on function app_login_email_for_phone(text) from public, anon, authenticated;

notify pgrst, 'reload schema';

-- Ellenőrzés: elvárt f, f
select has_function_privilege('anon', 'app_login_email_for_phone(text)', 'execute') as anon,
       has_function_privilege('authenticated', 'app_login_email_for_phone(text)', 'execute') as authenticated;
