-- ============================================================
-- 52_sec_k5_telefonos_belepes.sql — Biztonsági javítás (audit 2026-12-06, K5)
--
-- MI: a telefonszámos belépés szerveroldali útvonalra kerül
--     (org-app/app/api/login-phone), ami a telefonszám + jelszó párost egy
--     lépésben ellenőrzi, és az email címet soha nem adja ki. Ehhez itt:
--       • login_phone_attempts: a próbálkozások naplója (a telefonszám és
--         az IP-cím csak lenyomatként, 1 nap után törlődik);
--       • app_login_phone_lookup(p_phone, p_ip): kéréskorláttal védett
--         kikeresés, KIZÁRÓLAG a service kulccsal hívható.
--         Korlát 15 percre: telefonszámonként 10, IP-címenként 30 próba.
-- MIÉRT: az app_login_email_for_phone (SQL 33) bejelentkezés nélkül,
--     korlát nélkül megmondta bármely telefonszámról, hogy tartozik-e hozzá
--     fiók, és visszaadta a fiók emailjét (címgyűjtés, célzott adathalászat).
-- FUTTATÁS: az új alkalmazás-verzió telepítése ELŐTT. A régi belépő oldal
--     ettől még változatlanul működik (a régi függvényhez ez a fájl nem
--     nyúl). A régi függvény visszavonása külön fájl: 53, a telepítés UTÁN.
-- Idempotens. Előfeltétel: 01, 33.
-- ============================================================

create table if not exists login_phone_attempts (
  id         bigserial primary key,
  at         timestamptz not null default now(),
  phone_hash text not null,
  ip_hash    text not null
);
create index if not exists login_phone_attempts_phone_idx on login_phone_attempts (phone_hash, at);
create index if not exists login_phone_attempts_ip_idx on login_phone_attempts (ip_hash, at);

-- RLS bekapcsolva, szabály nélkül: kliensről elérhetetlen (csak a lenti függvény írja)
alter table login_phone_attempts enable row level security;

create or replace function app_login_phone_lookup(p_phone text, p_ip text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  digits text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  ph text := encode(sha256(convert_to(digits, 'UTF8')), 'hex');
  ih text := encode(sha256(convert_to(coalesce(nullif(p_ip, ''), '-'), 'UTF8')), 'hex');
  n_phone int;
  n_ip int;
  v_email text;
begin
  delete from login_phone_attempts where at < now() - interval '1 day';

  select count(*) filter (where phone_hash = ph), count(*) filter (where ip_hash = ih)
    into n_phone, n_ip
    from login_phone_attempts
   where at > now() - interval '15 minutes' and (phone_hash = ph or ip_hash = ih);

  if n_phone >= 10 or n_ip >= 30 then
    return jsonb_build_object('blocked', true);
  end if;

  insert into login_phone_attempts (phone_hash, ip_hash) values (ph, ih);

  -- ugyanaz a szabály, mint a 33-as fájlban: aktív személy, van fiókja,
  -- legalább 6 számjegy, pontos szám-egyezés
  if length(digits) >= 6 then
    select p.email into v_email from persons p
     where p.active
       and p.email is not null
       and p.user_id is not null
       and regexp_replace(coalesce(p.phone, ''), '[^0-9]', '', 'g') = digits
     limit 1;
  end if;

  return jsonb_build_object('blocked', false, 'email', v_email);
end $$;

revoke execute on function app_login_phone_lookup(text, text) from public, anon, authenticated;
grant execute on function app_login_phone_lookup(text, text) to service_role;

notify pgrst, 'reload schema';

-- Ellenőrzés: a függvényt csak a service_role hívhatja (elvárt: f, f, t)
select has_function_privilege('anon', 'app_login_phone_lookup(text, text)', 'execute') as anon,
       has_function_privilege('authenticated', 'app_login_phone_lookup(text, text)', 'execute') as authenticated,
       has_function_privilege('service_role', 'app_login_phone_lookup(text, text)', 'execute') as service_role;
