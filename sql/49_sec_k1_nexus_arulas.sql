-- ============================================================
-- 49_sec_k1_nexus_arulas.sql — Biztonsági javítás (audit 2026-12-06, K1)
--
-- MI: a LERAKAT napi zárásánál a „gép szerinti árulás” (nexus_revenue)
--     értékét a szerver a NEXUS-ból szinkronizált összegből
--     (cash_nexus_rev) veszi, ha arra a napra van ilyen sor:
--       • app_cash_save_day: nem HR hívónál a kliens által küldött
--         nexus_revenue mezőt figyelmen kívül hagyja, és a szinkronizált
--         összeget menti;
--       • app_cash_close_day: nem HR hívónál a lezárás pillanatában
--         érvényes szinkronizált összeggel számol (és azt menti a napra).
--     HR/admin hívónál a kézi érték továbbra is elfogadott (javítás,
--     kivételes eset). Ha a napra NINCS szinkronizált sor, a kézi beírás
--     marad, ahogy eddig (a felület is csak ekkor mutat beviteli mezőt).
-- MIÉRT: az eltérés képlete a lerakatnál
--     megszámolt + költség + sofőrnél - nexus_revenue.
--     A nexus_revenue a kliens mezője volt, így a pénztáros a saját
--     tokenjével közvetlenül hívva az RPC-t a tényleges pénzhez igazíthatta
--     az értéket, és a hiány 0 eltéréssel, indoklás nélkül zárult.
-- NEM VÁLTOZIK: a boltok zárása (ott a Z-jelentés számít), a
--     felülírás-védelem (SQL 35, p_expected), a visszatérési értékek.
--     A két függvény törzse a 35-ös (mentés) és a 29-es (lezárás) fájl
--     legutolsó változata, csak a NEXUS-érték kezelése módosult.
-- MELLÉKHATÁS: ha a szinkron a felület betöltése óta frissült, a lezárás
--     a frissebb összeggel számol, így az eltérés eltérhet attól, amit a
--     képernyő mutatott (ilyenkor indoklást kérhet). Frissítés után a
--     képernyő is az új összeget mutatja.
-- Idempotens. Előfeltétel: 24, 29, 35. Futtatás: a 48 után.
-- ============================================================

-- ── Mentés (alap: SQL 35) ───────────────────────────────────
create or replace function app_cash_save_day(p_unit uuid, p_payload jsonb,
                                             p_day date default null,
                                             p_expected timestamptz default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  eday date := coalesce(p_day, (now() at time zone 'Europe/Bucharest')::date);
  did uuid;
  cur_ver timestamptz;
  cur_status text;
  counted numeric := 0;
  m jsonb; e jsonb; pj jsonb;
  sync_rev numeric := null;   -- K1: a NEXUS-ból szinkronizált napi összeg (csak lerakat)
begin
  if not app_cash_can_edit_day(p_unit, eday) then raise exception 'Nincs jogosultság ehhez a naphoz.'; end if;

  -- K1: lerakatnál, ha van szinkronizált összeg, nem HR hívótól a kliens
  -- nexus_revenue mezőjét nem fogadjuk el
  if not app_has_cap('hr')
     and exists (select 1 from cash_units where id = p_unit and kind = 'lerakat') then
    select amount into sync_rev from cash_nexus_rev where unit_id = p_unit and day = eday;
  end if;

  select id, updated_at, status into did, cur_ver, cur_status
    from cash_days where unit_id = p_unit and day = eday for update;
  if did is null then
    insert into cash_days (unit_id, day) values (p_unit, eday) returning id, updated_at, status into did, cur_ver, cur_status;
  elsif p_expected is not null
        and abs(extract(epoch from (cur_ver - p_expected))) > 0.001 then
    -- valaki más mentett azóta, hogy ez a kliens betöltötte a napot
    raise exception 'STALE: A napot közben másik eszközön módosították. / Ziua a fost modificată între timp pe alt dispozitiv.';
  end if;
  if cur_status in ('lezart','elfogadva') then
    raise exception 'A nap le van zárva — előbb nyisd meg újra.';
  end if;

  delete from cash_monetar where day_id = did;
  for m in select * from jsonb_array_elements(coalesce(p_payload->'monetar', '[]'::jsonb)) loop
    if coalesce((m->>'qty')::int, 0) > 0 then
      insert into cash_monetar (day_id, denom, qty)
      values (did, (m->>'denom')::numeric, (m->>'qty')::int);
      counted := counted + (m->>'denom')::numeric * (m->>'qty')::int;
    end if;
  end loop;

  delete from cash_expenses where day_id = did;
  for e in select * from jsonb_array_elements(coalesce(p_payload->'expenses', '[]'::jsonb)) loop
    insert into cash_expenses (day_id, unit_id, day, kind, amount, category_id,
                               vehicle_id, client_name, description, created_by)
    values (did, p_unit, eday, 'koltseg',
            (e->>'amount')::numeric,
            nullif(e->>'category_id','')::uuid,
            nullif(e->>'vehicle_id','')::uuid,
            nullif(e->>'client_name',''),
            nullif(e->>'description',''),
            app_current_person());
  end loop;

  -- a nap sofőr-tételeinek cseréje: csak a még függőben lévőket cseréljük,
  -- a már beérkezettekhez nem nyúlunk
  delete from cash_pending where day_id = did and day = eday and status = 'fuggoben';
  for pj in select * from jsonb_array_elements(coalesce(p_payload->'pending', '[]'::jsonb)) loop
    if coalesce((pj->>'amount')::numeric, 0) <> 0 then
      insert into cash_pending (day_id, unit_id, day, amount, note, created_by)
      values (did, p_unit, eday, (pj->>'amount')::numeric,
              nullif(pj->>'note',''), app_current_person());
    end if;
  end loop;

  update cash_days set
    float_morning  = nullif(p_payload->>'float_morning','')::numeric,
    float_evening  = nullif(p_payload->>'float_evening','')::numeric,
    counted_cash   = counted,
    z_cash         = nullif(p_payload->>'z_cash','')::numeric,
    z_card         = nullif(p_payload->>'z_card','')::numeric,
    pos_settlement = nullif(p_payload->>'pos_settlement','')::numeric,
    nexus_revenue  = coalesce(sync_rev, nullif(p_payload->>'nexus_revenue','')::numeric, nexus_revenue),
    expl_cash      = nullif(p_payload->>'expl_cash',''),
    expl_card      = nullif(p_payload->>'expl_card',''),
    status         = case when status = 'visszakuldve' then 'nyitott' else status end
  where id = did
  returning updated_at into cur_ver;

  return jsonb_build_object('id', did, 'updated_at', cur_ver);
end $$;

grant execute on function app_cash_save_day(uuid, jsonb, date, timestamptz) to authenticated;

-- ── Lezárás (alap: SQL 29) ──────────────────────────────────
create or replace function app_cash_close_day(p_unit uuid, p_day date default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  eday date := coalesce(p_day, (now() at time zone 'Europe/Bucharest')::date);
  d cash_days%rowtype;
  ukind text;
  exp_total numeric;
  pend_total numeric;
  expected numeric;
  v_cash_diff numeric;
  v_card_diff numeric;
  auto_rev numeric;
begin
  if not app_cash_can_edit_day(p_unit, eday) then raise exception 'Nincs jogosultság ehhez a naphoz.'; end if;
  select * into d from cash_days where unit_id = p_unit and day = eday;
  if d.id is null then raise exception 'Előbb mentsd el a napot.'; end if;
  if d.status in ('lezart','elfogadva') then raise exception 'A nap már le van zárva.'; end if;
  select kind into ukind from cash_units where id = p_unit;
  select coalesce(sum(amount),0) into exp_total from cash_expenses where day_id = d.id;
  select coalesce(sum(amount),0) into pend_total from cash_pending where day_id = d.id and day = eday;

  if coalesce(d.counted_cash,0) = 0 and pend_total = 0 then
    raise exception 'Hiányzik a készpénz megszámolása (monetár).';
  end if;

  if ukind = 'bolt' then
    if d.z_cash is null or d.z_card is null or d.pos_settlement is null then
      raise exception 'Hiányzó Z-jelentés vagy POS érték.';
    end if;
    expected := d.z_cash - exp_total + coalesce(d.float_morning,0) - coalesce(d.float_evening,0);
    v_cash_diff := round((coalesce(d.counted_cash,0) + pend_total - expected) * 100) / 100;
    v_card_diff := round((d.z_card - d.pos_settlement) * 100) / 100;
    if abs(v_card_diff) > 1 and coalesce(d.expl_card,'') = '' then
      raise exception 'A kártya-eltéréshez indoklás szükséges. / Diferența card necesită explicație.';
    end if;
  else
    -- K1: ha van szinkronizált összeg, nem HR hívónál MINDIG azzal számolunk
    -- (HR-nél csak akkor, ha nincs kézi érték, ahogy eddig)
    select amount into auto_rev from cash_nexus_rev where unit_id = p_unit and day = eday;
    if auto_rev is not null
       and (d.nexus_revenue is null
            or (not app_has_cap('hr') and d.nexus_revenue is distinct from auto_rev)) then
      update cash_days set nexus_revenue = auto_rev where id = d.id;
      d.nexus_revenue := auto_rev;
    end if;
    if d.nexus_revenue is null then
      raise exception 'Hiányzik a gép szerinti árulás értéke (NEXUS szinkron).';
    end if;
    v_cash_diff := round((coalesce(d.counted_cash,0) + exp_total + pend_total - d.nexus_revenue) * 100) / 100;
    v_card_diff := null;
  end if;

  if abs(coalesce(v_cash_diff,0)) > 1 and coalesce(d.expl_cash,'') = '' then
    raise exception 'A készpénz-eltéréshez indoklás szükséges. / Diferența de numerar necesită explicație.';
  end if;

  update cash_days set
    status = 'lezart', closed_by = app_current_person(), closed_at = now(),
    cash_diff = v_cash_diff, card_diff = v_card_diff
  where id = d.id;

  return jsonb_build_object('cash_diff', v_cash_diff, 'card_diff', v_card_diff);
end $$;

grant execute on function app_cash_close_day(uuid, date) to authenticated;

notify pgrst, 'reload schema';

-- Ellenőrzés: lerakati napok, ahol a mentett érték eltér a szinkronizálttól
-- (tájékoztató lista az elmúlt 60 napról; a javítás előtti kézi átírások
-- vagy a lezárás után még nőtt NEXUS-összeg is itt jelenik meg)
select u.name_hu as egyseg, d.day, d.status, d.nexus_revenue as mentett,
       r.amount as szinkronizalt, d.nexus_revenue - r.amount as kulonbseg
  from cash_days d
  join cash_units u on u.id = d.unit_id and u.kind = 'lerakat'
  join cash_nexus_rev r on r.unit_id = d.unit_id and r.day = d.day
 where d.day >= current_date - 60
   and d.nexus_revenue is distinct from r.amount
 order by d.day desc;
