-- ============================================================
-- 46_sec_m2_inaktiv_kizaras.sql — Biztonsági javítás (audit 2026-12-06, M2)
--
-- MI:
--   • app_current_person(): csak AKTÍV személyt ad vissza
--     (inaktív kollégánál NULL, mintha nem lenne személy a fiókhoz);
--   • app_is_active_person(): új segéd az olvasási szabályokhoz
--     (a 47-es fájl ezt használja a „using (true)” helyett);
--   • app_can_read_post(): a posztbetöltő és a delegált ág is csak
--     aktív személyre igaz.
-- MIÉRT: a kolléga inaktívvá tétele eddig csak a képességeket vette el
--     (app_has_cap nézi az active mezőt), a személy-azonosítás nem.
--     Az inaktív kolléga a régi jelszavával belépve szabadságot írhatott
--     magának (app_leave_add), látta a saját jogait és posztleírásait.
-- HATÁS: inaktív kollégánál minden „me”-re épülő RPC a meglévő
--     „A fiókodhoz nincs személy rendelve” hibát adja; az audit naplóban
--     az ilyen hívó person_id-ja üres. A teljes olvasási kizárás a 47-es
--     fájllal együtt él.
-- A fiók tiltása (Supabase Auth ban) NEM ebben a fájlban van: lásd a
--     javítási jelentés M2 pontját (gazda-lépés a Supabase felületén).
-- Idempotens. Előfeltétel: 01, 08. Futtatás: a 45 után, a 47 előtt.
-- ============================================================

create or replace function app_current_person()
returns uuid language sql stable security definer set search_path = public as $$
  select id from persons where user_id = auth.uid() and active
$$;

create or replace function app_is_active_person()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from persons where user_id = auth.uid() and active)
$$;
revoke execute on function app_is_active_person() from public, anon;
grant execute on function app_is_active_person() to authenticated;

-- Olvasási jog a posztleíráshoz: betöltő VAGY delegált VAGY HR/szerkesztő
-- (változás a 08-hoz képest: p.active a két személyes ágban)
create or replace function app_can_read_post(p_post uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select app_has_cap('hr') or app_has_cap('posztleiras.szerkesztes')
    or exists (select 1 from ob_post_holders h
               join persons p on p.id = h.person_id
               where h.post_id = p_post and h.valid_to is null
                 and p.user_id = auth.uid() and p.active)
    or exists (select 1 from description_access a
               join persons p on p.id = a.person_id
               where a.post_id = p_post and p.user_id = auth.uid() and p.active
                 and (a.valid_to is null or a.valid_to >= current_date))
$$;

notify pgrst, 'reload schema';

-- Ellenőrzés: van-e inaktív személy élő fiókkal (ezeket érdemes a
-- Supabase → Authentication → Users oldalon tiltani is)
select p.name, p.email from persons p
 where not p.active and p.user_id is not null order by p.name;
