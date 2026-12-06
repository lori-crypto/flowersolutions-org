-- ============================================================
-- 47_sec_m3_olvasas_aktiv_szemelyhez.sql — Biztonsági javítás
-- (audit 2026-12-06, M3; az M2 olvasási fele is ez)
--
-- MI: minden olyan olvasási szabály, ami eddig
--       for select to authenticated using (true)
--     volt, mostantól azt követeli, hogy a hívóhoz AKTÍV persons sor
--     tartozzon:  using ((select app_is_active_person())).
--     Érintett táblák (21): persons, capabilities, org_settings, ob_groups,
--     ob_divisions, ob_departments, ob_posts, ob_post_holders, leave_boards,
--     board_members, leave_types, leave_entries, blackout_periods,
--     leave_rules, leave_quotas, holidays, cash_units, cash_vehicles,
--     cash_categories, cash_quicklabels, cash_nexus_rev.
-- MIÉRT: az „authenticated” szerep önmagában nem bizonyítja, hogy a hívó
--     kolléga. Ha a Supabase-ben az önregisztráció nincs letiltva, bárki
--     szerezhet ilyen tokent, és olvashatta a személyes adatokat. Ugyanez
--     állt az inaktívvá tett kollégára (M2).
-- NEM VÁLTOZIK: aktív kollégának pontosan ugyanaz látszik, mint eddig
--     (a szigorúbb, modul szerinti szűkítés a 50-es fájlban van). Az írási
--     szabályok, a service kulcs (fali kijelző, szinkron, Telegram) és a
--     SECURITY DEFINER függvények működése változatlan.
-- FIGYELEM: a régi 01, 02, 04, 23, 24 fájlok újrafuttatása visszatenné a
--     „using (true)” szabályokat. Ha valamelyiket újra kell futtatni,
--     utána ezt a fájlt is futtasd le újra.
-- GAZDA-LÉPÉS (ettől független, de kell): Supabase → Authentication →
--     Sign In / Providers → „Allow new users to sign up” KI.
-- Idempotens. Előfeltétel: 46 (app_is_active_person). Futtatás: 46 után.
-- ============================================================

do $$
declare
  r record;
begin
  for r in
    select * from (values
      ('persons',          'persons_select'),
      ('capabilities',     'capabilities_select'),
      ('org_settings',     'org_settings_select'),
      ('ob_groups',        'ob_groups_select'),
      ('ob_divisions',     'ob_divisions_select'),
      ('ob_departments',   'ob_departments_select'),
      ('ob_posts',         'ob_posts_select'),
      ('ob_post_holders',  'ob_post_holders_select'),
      ('leave_boards',     'leave_boards_select'),
      ('board_members',    'board_members_select'),
      ('leave_types',      'leave_types_select'),
      ('leave_entries',    'leave_entries_select'),
      ('blackout_periods', 'blackout_periods_select'),
      ('leave_rules',      'leave_rules_select'),
      ('leave_quotas',     'leave_quotas_select'),
      ('holidays',         'holidays_select'),
      ('cash_units',       'cu_sel'),
      ('cash_vehicles',    'cv_sel'),
      ('cash_categories',  'cc_sel'),
      ('cash_quicklabels', 'cq_sel'),
      ('cash_nexus_rev',   'cnr_sel')
    ) as v(tbl, pol)
  loop
    if to_regclass('public.' || r.tbl) is null then
      raise notice 'kihagyva (nincs ilyen tábla): %', r.tbl;
      continue;
    end if;
    execute format('drop policy if exists %I on %I', r.pol, r.tbl);
    execute format('create policy %I on %I for select to authenticated
                    using ((select app_is_active_person()))', r.pol, r.tbl);
  end loop;
end $$;

notify pgrst, 'reload schema';

-- Ellenőrzés: maradt-e feltétel nélküli szabály a public sémában.
-- Elvárt eredmény: 0 sor. Ha van sor, azt a szabályt is át kell írni.
select tablename, policyname, cmd, roles, qual, with_check
  from pg_policies
 where schemaname = 'public' and (qual = 'true' or with_check = 'true')
 order by tablename, policyname;
