-- ============================================================
-- 50_sec_k2_modul_jogok_rls.sql — Biztonsági javítás (audit 2026-12-06, K2)
--
-- MI: a modul-jogok (SQL 32) mostantól az adatbázisban is érvényesülnek a
--     személyes, illetve érzékeny adatot tartalmazó tábláknál. KORLÁTOZÓ
--     (restrictive) olvasási szabályok, amelyek a meglévő szabályok MELLÉ
--     kerülnek, és azokat szűkítik:
--       • leave_entries (szabadság, betegszabadság, megjegyzés):
--           „szabadsag” modul-jog VAGY HR/admin VAGY a saját bejegyzés;
--       • leave_quotas (éves keret): a saját sor VAGY HR/admin;
--       • cash_nexus_rev (a lerakat napi készpénzes forgalma):
--           az egység tagja VAGY HR/admin (app_cash_member_of).
-- MIÉRT: a 32-es fájl csak a felületet szűrte. Akitől elvették a
--     „szabadsag” modult, az a REST-en át ugyanúgy olvasta, ki mikor volt
--     betegszabadságon és milyen megjegyzéssel; bármely bolti eladó látta
--     mások éves keretét és a lerakat napi árulását.
-- MIÉRT KORLÁTOZÓ SZABÁLY: a korlátozó szabály ÉS kapcsolatban áll a
--     többivel, így akkor is érvényben marad, ha egy régi fájl (04, 24, 47)
--     újrafuttatása visszateszi a megengedő olvasási szabályt.
-- NEM VÁLTOZIK a felületen:
--     • a szabadság oldal eddig is csak „szabadsag” joggal nyílt meg;
--     • a keretet a nem HR kolléga eddig is csak a sajátjára kérte le;
--     • a cash_nexus_rev táblát a kliens közvetlenül nem olvassa (a pénztár
--       RPC-i adják, azok SECURITY DEFINER-ek, rájuk a szabály nem hat);
--     • a fali kijelző, a szinkron és a Telegram a service kulccsal megy
--       (az RLS-t megkerüli), a beíró/módosító/törlő RPC-k szintén.
-- AMIT EZ A FÁJL NEM OLD MEG (felület-átírás kell hozzá, lásd a jelentést):
--     a megjegyzés és a betegszabadság-típus elrejtése a „szabadsag” jogú
--     kollégák elől, valamint a persons.email / persons.phone oszlop
--     HR-re szűkítése.
-- Idempotens. Előfeltétel: 23, 24, 32, 46. Futtatás: a 49 után.
-- ============================================================

-- ── Szabadság-bejegyzések ───────────────────────────────────
drop policy if exists leave_entries_k2_modul on leave_entries;
create policy leave_entries_k2_modul on leave_entries as restrictive
  for select to authenticated
  using ((select app_has_cap('szabadsag'))
         or (select app_has_cap('hr'))
         or person_id = (select app_current_person()));

-- ── Éves keretek ────────────────────────────────────────────
drop policy if exists leave_quotas_k2_sajat on leave_quotas;
create policy leave_quotas_k2_sajat on leave_quotas as restrictive
  for select to authenticated
  using (person_id = (select app_current_person())
         or (select app_has_cap('hr')));

-- ── A lerakat szinkronizált napi forgalma ───────────────────
drop policy if exists cnr_k2_tag on cash_nexus_rev;
create policy cnr_k2_tag on cash_nexus_rev as restrictive
  for select to authenticated
  using (app_cash_member_of(unit_id));

notify pgrst, 'reload schema';

-- Ellenőrzés 1: a három korlátozó szabály fent van-e (elvárt: 3 sor, RESTRICTIVE)
select tablename, policyname, permissive, cmd
  from pg_policies
 where schemaname = 'public'
   and policyname in ('leave_entries_k2_modul', 'leave_quotas_k2_sajat', 'cnr_k2_tag')
 order by tablename;

-- Ellenőrzés 2: aktív kollégák, akiknek NINCS „szabadsag” modul-joguk
-- (ők mostantól csak a saját bejegyzéseiket olvashatják; ha valakinek kell
-- a tábla, a Kollégák oldalon pipáld be nála a Szabadság modult)
select p.name
  from persons p
 where p.active and p.user_id is not null
   and not exists (select 1 from person_capabilities pc
                    where pc.person_id = p.id
                      and pc.capability in ('szabadsag', 'hr', 'admin'))
 order by p.name;
