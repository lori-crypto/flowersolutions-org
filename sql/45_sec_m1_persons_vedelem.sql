-- ============================================================
-- 45_sec_m1_persons_vedelem.sql — Biztonsági javítás (audit 2026-12-06, M1)
--
-- MI: BEFORE trigger a persons táblán, ami a kliensről (bejelentkezett
--     felhasználóként) érkező írásoknál:
--       • senkinek nem engedi a user_id beállítását vagy átírását
--         (a fiók-összekapcsolást kizárólag a szerveroldali
--         /api/create-user útvonal végzi, service kulccsal);
--       • nem admin hívónak (pl. HR) nem engedi admin jogú személy
--         sorának módosítását vagy törlését.
-- MIÉRT: a persons_hr_write szabály (SQL 07) a HR-nek a tábla minden
--     oszlopát írhatóvá teszi. A jogosultság viszont a persons.user_id
--     oszlopon múlik: aki a saját auth-azonosítóját egy admin személy
--     sorába írta, az admin lett. Ugyanígy az admin sorát inaktívvá
--     lehetett tenni (kizárás).
-- NEM VÁLTOZIK: a HR továbbra is felvehet kollégát, és szerkesztheti a
--     nevet, emailt, telefont, nyelvet, aktív jelzőt (nem admin soron).
--     A service kulcs, az SQL Editor és a pg_cron (auth.uid() üres)
--     korlátozás nélkül ír, ahogy eddig.
-- Idempotens. Előfeltétel: 01, 07, 19.
-- Futtatási sorrend: 45 → 46 → 47 → 48 → 49 → 50 → 51 → 52, a telepítés
--     (deploy) után 53.
-- ============================================================

create or replace function app_persons_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  target uuid;
begin
  -- service kulcs / SQL Editor / pg_cron: nincs bejelentkezett felhasználó
  if auth.uid() is null then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.user_id is not null then
      raise exception 'A belépési fiók csak a „Fiók létrehozása” gombbal kapcsolható személyhez. / Contul se leagă doar cu butonul „Creează cont”.';
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' and new.user_id is distinct from old.user_id then
    raise exception 'A belépési fiók hozzárendelése innen nem módosítható. / Legătura cu contul nu poate fi modificată de aici.';
  end if;

  target := old.id;
  if not app_is_admin() and exists (
    select 1 from person_capabilities pc
    where pc.person_id = target and pc.capability = 'admin'
  ) then
    raise exception 'Admin jogú kolléga adatait csak admin módosíthatja. / Datele unui coleg cu drept de admin pot fi modificate doar de un admin.';
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

revoke execute on function app_persons_guard() from public, anon, authenticated;

drop trigger if exists persons_guard on persons;
create trigger persons_guard before insert or update or delete on persons
  for each row execute function app_persons_guard();

notify pgrst, 'reload schema';

-- Ellenőrzés: a trigger fent van-e
select tgname, tgenabled from pg_trigger
 where tgrelid = 'persons'::regclass and not tgisinternal order by tgname;
