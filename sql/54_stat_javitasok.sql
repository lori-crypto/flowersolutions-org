-- ============================================================
-- 54_stat_javitasok.sql — Statisztika: az audit H1–H5 javításai (kártya fc4f7230, Lori 2026-12-21)
--
--  H1  Haladás / Előrendelések: a következő szállítás értéke a WEBSHOP-előrendelésekből jön
--      (webshop_order_lines), bruttó ÉS nettó. A tavalyi párja a tavalyi megfelelő szállítás
--      NEXUS-SZÁMLÁZÁSA (sales_lines, Factura), bruttó és nettó. Ha a következő szállítási nap
--      nem webshop-ciklus, a NEXUS-rendelések adják (src = 'nexus').
--      A tavalyi ablak EGY beállítás (stat_ly_order_window): 'delivery' = a szállítás napján és
--      az azt követő napon kelt számlák (Lori döntése, az a) változat); 'week' = a szállítástól
--      a következő fő szállítási nap előtti napig.
--  H2  Szállítási-nap naptár: fő szállítási nap az a nap, amelyre legalább
--      stat_main_day_min_orders() (20) NEXUS-rendelés szól, PLUSZ minden webshop-ciklus napja.
--      Így a vasárnapi karácsonyi szállítás (2025-12-21) is fő nap. A tavalyi pár a (nap − 364)-hez
--      legközelebbi fő nap ±4 napon belül. Mindhárom RPC (progress, compare, compare_weeks) ezt használja.
--      A 20-as küszöb (mérve 2026-12-21, 199 nap): 161 nap 40 fölött, a többi legfeljebb 17,
--      kivéve 2026-06-14 (25) és 2026-07-19 (37, webshop-ciklus is). A szerdai fő napok 43 és 99 között.
--  H3  Árrés: a számla kedvezmény-sorát (DISCOUNT…, 709-es számla) a számla többi sorára osztja
--      szét nettó érték arányában (nettó és bruttó is), így a termék- és ügyfél-bontás is helyes.
--      A sztornó sorok (negatív beszerzési érték) a bevételben is benne vannak (net_c: val_pu <> 0).
--      Ha a számlának nincs más sora (a többi sor nettója 0), a kedvezmény-sor saját sorként marad.
--  H4  Ügyfél-bontás és -szűrő NEXUS-ügyfélazonosító (id_client) szerint, címke a legutóbbi név.
--      A 2026-06-30 előtti export-sorokban nincs id_client: ezeket a név alapján a
--      stat_client_names tábla kapcsolja az azonosítóhoz (éjjelente frissül, pg_cron).
--  H5  Összevetés: p_ws_only kapcsoló — csak a webshop-ügyfelek (webshop_order_lines.nexus_id_client)
--      számlái és tavalyi adatai. Az alapértelmezés false (a régi viselkedés), a felület küldi.
--  ÁFA a webshop-sorokra: a webshop ára bruttó (nexus-sync: pret_vanzare_tva). A kulcs termékenként a
--      legutóbbi NEXUS-számlasorból jön (cod_ext, 2025-08-01 utáni, legalább 5 RON nettó), ha nincs,
--      kategóriából (Cserepes növények, Plante direct Olanda: 11%, minden más 21% — a webshop
--      admin/foto oldalának szabálya). Ehhez a webshop_order_lines új cod_extern oszlopa kell,
--      amit a /api/webshop-sync tölt.
--
-- SORREND: ELŐBB ez az SQL, UTÁNA a kód kiadása (az új szinkron a cod_extern oszlopba ír).
--   Ha a régi kód fut még az SQL után, az semmit nem tör: a cod_extern üres marad, a kulcs
--   a kategóriából jön.
-- Idempotens. Előfeltétel: 10, 16, 17, 18, 44.
-- Futási idő: két új index a sales_lines-on (rövid írás-zár a létrehozás alatt).
-- VISSZAÁLLÍTÁS: sql/12 (app_stat_options), sql/17 (app_stat_progress), sql/18 (app_stat_compare_weeks)
--   és sql/44 (app_stat_sales, app_stat_compare) újrafuttatása; előtte
--   drop function app_stat_progress(); drop function app_stat_compare(date, date, boolean);
--   drop function app_stat_compare_weeks(date, date, boolean);
--   select cron.unschedule('stat-client-names');
--   A cod_extern oszlop, a stat_client_names tábla és a segédfüggvények maradhatnak (nem zavarnak).
-- ============================================================

-- ── One-line settings ────────────────────────────────────────
-- H2: a delivery day is a main day from this many NEXUS orders on (webshop cycles always are).
create or replace function stat_main_day_min_orders() returns int
language sql immutable as $$ select 20 $$;

-- H1: last year's pre-order comparison window: 'delivery' (invoices dated on the delivery day and the
-- day after) or 'week' (invoices from the delivery day to the day before the next main delivery day).
create or replace function stat_ly_order_window() returns text
language sql immutable as $$ select 'delivery' $$;

-- VAT rate of a webshop line without invoice history, by the webshop category (admin/foto CAT_TO_TVA).
create or replace function stat_vat_by_category(p_cat text) returns numeric
language sql immutable as $$
  select case when p_cat in ('Cserepes növények', 'Plante direct Olanda') then 11 else 21 end::numeric
$$;

-- ── Columns and indexes ──────────────────────────────────────
alter table webshop_order_lines add column if not exists cod_extern text;

-- latest invoice line of a product (VAT rate lookup)
create index if not exists sales_lines_prod_fact
  on sales_lines(cod_ext, data_doc desc, id desc) where tip_doc = 'Factura';
-- exact client-name lookup, case-insensitive (client filter)
create index if not exists sales_lines_cli_up on sales_lines(upper(nume_cli));

-- ── H2: delivery-day calendar ────────────────────────────────
create or replace function stat_main_days()
returns table(d date)
language sql stable set search_path = public as $$
  select o.data_livrare from nexus_orders o
  group by o.data_livrare having count(*) >= stat_main_day_min_orders()
  union
  select c.delivery_date from webshop_cycles c
$$;

-- last year's matching main day: nearest to (d - 364) within ±4 days, else d - 364
create or replace function stat_ly_day(p_d date, p_cal date[]) returns date
language sql immutable as $$
  select coalesce(
    (select c from unnest(p_cal) c
      where c between p_d - 368 and p_d - 360
      order by abs(c - (p_d - 364)), c limit 1),
    p_d - 364)
$$;

-- first main day after d (null if none)
create or replace function stat_next_day(p_d date, p_cal date[]) returns date
language sql immutable as $$
  select min(c) from unnest(p_cal) c where c > p_d
$$;

-- ── VAT split of the webshop pre-order lines ─────────────────
create or replace function stat_ws_lines(p_from date, p_to date)
returns table(delivery_date date, order_id bigint, company text, nexus_id_client text,
              gross numeric, net numeric, vat_rate numeric)
language sql stable set search_path = public as $$
  with w as (
    select * from webshop_order_lines x where x.delivery_date between p_from and p_to
  ),
  rt as (
    select c.cod_extern,
      (select round(100 * (s.real_gross - s.real_net) / s.real_net)
         from sales_lines s
        where s.cod_ext = c.cod_extern and s.tip_doc = 'Factura'
          and s.data_doc >= date '2025-08-01'   -- RO VAT rates 21/11 since 2025-08-01
          and s.real_net >= 5                   -- tiny lines carry rounding noise
        order by s.data_doc desc, s.id desc limit 1) as rate
    from (select distinct w.cod_extern from w where w.cod_extern is not null) c
  )
  select w.delivery_date, w.order_id, w.company, w.nexus_id_client, w.value,
         round(w.value / (1 + coalesce(rt.rate, stat_vat_by_category(w.category)) / 100.0), 2),
         coalesce(rt.rate, stat_vat_by_category(w.category))
  from w left join rt on rt.cod_extern = w.cod_extern
$$;

-- ── H4: name -> NEXUS client id (for the export rows without id_client) ──
create table if not exists stat_client_names (
  name_key     text primary key,          -- upper(trim(nume_cli))
  id_client    text not null,
  refreshed_at timestamptz not null default now()
);
alter table stat_client_names enable row level security;  -- no policy: only the stat functions read it

create or replace function stat_refresh_client_names() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  delete from stat_client_names where true;
  -- one id per name (measured 2026-12-21: no name with two ids); min() only breaks a tie
  insert into stat_client_names(name_key, id_client)
  select u.k, min(u.idc) from (
    select upper(trim(s.nume_cli)) as k, s.id_client as idc from sales_lines s
     where s.id_client is not null and s.nume_cli is not null group by 1, 2
    union all
    select upper(trim(o.nume_cli)), o.id_client from nexus_orders o
     where o.id_client is not null and o.nume_cli is not null group by 1, 2
  ) u
  where u.k <> ''
  group by u.k;
  get diagnostics n = row_count;
  return n;
end $$;

select stat_refresh_client_names() as stat_client_names_rows;

-- ── H3 + H4: Eladó ───────────────────────────────────────────
drop function if exists app_stat_sales(date, date, text, text, text, text, boolean, int[]);

create or replace function app_stat_sales(
  p_from date, p_to date, p_dim text,
  p_client text default null, p_grupa text default null, p_q text default null,
  p_inv boolean default false, p_years int[] default null
) returns table(label text, invoices bigint, qty numeric, net numeric, gross numeric, cost numeric, net_c numeric)
language plpgsql stable security definer set search_path = public as $$
declare
  v_keys text[];
begin
  if not app_has_cap('hr') then raise exception 'Nincs jogosultság.'; end if;
  -- exact client name (any of its spellings): filter by its client key(s); otherwise a substring search
  if p_client is not null then
    select array_agg(distinct coalesce(s.id_client, cn.id_client, 'név:' || upper(trim(s.nume_cli))))
      into v_keys
      from sales_lines s
      left join stat_client_names cn on s.id_client is null and cn.name_key = upper(trim(s.nume_cli))
     where upper(s.nume_cli) = upper(trim(p_client));
  end if;
  return query
  with b as (
    select s.*,
      coalesce(s.id_client, cn.id_client, 'név:' || coalesce(upper(trim(s.nume_cli)), '—')) as ckey,
      (upper(trim(coalesce(s.denumire, ''))) like 'DISCOUNT%'
        or coalesce(s.cod_ext, '') = 'DISCOUNT' or coalesce(s.cont, '') like '709%') as is_disc
    from sales_lines s
    left join stat_client_names cn on s.id_client is null and cn.name_key = upper(trim(s.nume_cli))
    where s.data_doc between p_from and p_to
      and (p_years is null or extract(year from s.data_doc)::int = any(p_years))
      and s.tip_doc = 'Factura'
  ),
  bc as (
    select b.* from b
    where p_client is null
       or (v_keys is not null and b.ckey = any(v_keys))
       or (v_keys is null and b.nume_cli ilike '%' || p_client || '%')
  ),
  inv as (
    select bc.*,
      sum(case when bc.is_disc then 0 else bc.real_net end) over w as inv_net,
      sum(case when bc.is_disc then bc.real_net else 0 end) over w as disc_net,
      sum(case when bc.is_disc then bc.real_gross else 0 end) over w as disc_gross,
      first_value(bc.nume_cli) over (partition by bc.ckey order by bc.data_doc desc, bc.id desc) as cli_name
    from bc
    window w as (partition by bc.source, bc.seria, bc.nr, bc.data_doc)
  ),
  f as (
    -- the discount is spread over the invoice's other lines by net value; a discount line is kept
    -- as its own row only when there is nothing to spread it over
    select i.*,
      case when not i.is_disc and i.inv_net <> 0
           then coalesce(i.real_net, 0) + i.disc_net * coalesce(i.real_net, 0) / i.inv_net
           else coalesce(i.real_net, 0) end as net_a,
      case when not i.is_disc and i.inv_net <> 0
           then coalesce(i.real_gross, 0) + i.disc_gross * coalesce(i.real_net, 0) / i.inv_net
           else coalesce(i.real_gross, 0) end as gross_a,
      case p_dim
        when 'day'         then to_char(i.data_doc, 'YYYY-MM-DD')
        when 'month'       then to_char(i.data_doc, 'YYYY-MM')
        when 'year'        then to_char(i.data_doc, 'YYYY')
        when 'client'      then i.ckey
        when 'client_year' then to_char(i.data_doc, 'YYYY') || '¦' || i.ckey
        when 'grupa'       then coalesce(i.grupa, '—')
        when 'clasa'       then coalesce(i.grupa, '—') || ' / ' || coalesce(i.clasa, '—')
        when 'subclasa'    then coalesce(i.clasa, '—') || ' / ' || coalesce(i.subclasa, '—')
        when 'product'     then coalesce(nullif(trim(i.cod_ext), ''), 'név:' || coalesce(i.denumire, '—'))
        else 'Összesen'
      end as k
    from inv i
    where not (i.is_disc and i.inv_net <> 0)
      and (p_grupa is null or i.grupa = p_grupa)
      and (p_q is null or i.denumire ilike '%' || p_q || '%')
  )
  select
    case p_dim
      when 'product'     then max(coalesce(f.denumire, '—'))
      when 'client'      then max(coalesce(f.cli_name, '—'))
      when 'client_year' then max(to_char(f.data_doc, 'YYYY')) || '¦' || max(coalesce(f.cli_name, '—'))
      else f.k end as label,
    case when p_inv then count(distinct (f.seria, f.nr)) else 0 end as invoices,
    sum(f.cantitate) as qty,
    round(sum(f.net_a), 2) as net,
    round(sum(f.gross_a), 2) as gross,
    sum(f.val_pu) as cost,
    -- storno lines (negative cost) count on both sides
    round(sum(case when coalesce(f.val_pu, 0) <> 0 then f.net_a else 0 end), 2) as net_c
  from f
  group by f.k
  order by 1;
end $$;

grant execute on function app_stat_sales(date, date, text, text, text, text, boolean, int[]) to authenticated;

-- H4: one client option per client key, labelled with its latest name
create or replace function app_stat_options()
returns table(kind text, label text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not app_has_cap('hr') then raise exception 'Nincs jogosultság.'; end if;
  return query
  select 'client'::text, x.nm from (
    select distinct on (coalesce(n.idc, cn.id_client, 'név:' || upper(trim(n.nume_cli))))
           n.nume_cli as nm
    from (select s.nume_cli, max(s.data_doc) as last_doc, max(s.id_client) as idc
            from sales_lines s where s.nume_cli is not null group by s.nume_cli) n
    left join stat_client_names cn on n.idc is null and cn.name_key = upper(trim(n.nume_cli))
    order by coalesce(n.idc, cn.id_client, 'név:' || upper(trim(n.nume_cli))), n.last_doc desc
  ) x
  union all
  select 'grupa'::text, s.grupa from sales_lines s
    where s.grupa is not null group by s.grupa;
end $$;

grant execute on function app_stat_options() to authenticated;

-- ── H1 + H2: Haladás ─────────────────────────────────────────
drop function if exists app_stat_progress();

create or replace function app_stat_progress()
returns table(k text, cur_from date, cur_to date, prev_from date, prev_same_to date,
              prev_full_to date, cur numeric, prev_same numeric, prev_full numeric,
              cur_net numeric, prev_net numeric, src text)
language plpgsql stable security definer set search_path = public as $$
declare
  today date := (now() at time zone 'Europe/Bucharest')::date;
  y_start date := date_trunc('year', today)::date;
  m_start date := date_trunc('month', today)::date;
  ly_date date := (today - interval '1 year')::date;
  ly_y_start date := date_trunc('year', ly_date)::date;
  ly_y_end date := (date_trunc('year', ly_date) + interval '1 year - 1 day')::date;
  ly_m_start date := date_trunc('month', ly_date)::date;
  ly_m_end date := (date_trunc('month', ly_date) + interval '1 month - 1 day')::date;
  ly_m_same date := least((ly_m_start + (today - m_start))::date, ly_m_end);
  cal date[];
  w_start date; w_end_full date;
  lw_start date; lw_end date;
  next_liv date; ly_liv date; ly_liv_to date;
  o_src text;
  o_gross numeric; o_net numeric;
  ly_gross numeric; ly_net numeric;
begin
  if not app_has_cap('hr') then raise exception 'Nincs jogosultság.'; end if;

  cal := array(select m.d from stat_main_days() m order by 1);

  -- delivery week: from the last main day up to today; full week ends before the next main day
  select max(c) into w_start from unnest(cal) c where c <= today;
  if w_start is null then w_start := date_trunc('week', today)::date; end if;
  w_end_full := coalesce(stat_next_day(w_start, cal) - 1, w_start + 6);

  -- last year's week: the matching main day, up to the day before the next main day (max 10 days)
  lw_start := stat_ly_day(w_start, cal);
  lw_end := stat_next_day(lw_start, cal) - 1;
  if lw_end is null or lw_end > lw_start + 9 then lw_end := lw_start + (w_end_full - w_start); end if;

  -- next delivery (pre-order card) and its pair last year
  select min(c) into next_liv from unnest(cal) c where c >= today;
  if next_liv is not null then
    if exists (select 1 from webshop_cycles c where c.delivery_date = next_liv) then
      o_src := 'webshop';
      select coalesce(sum(w.gross), 0), coalesce(sum(w.net), 0) into o_gross, o_net
        from stat_ws_lines(next_liv, next_liv) w;
    else
      o_src := 'nexus';
      select coalesce(sum(o.valoare_tva), 0), coalesce(sum(o.valoare), 0) into o_gross, o_net
        from nexus_orders o where o.data_livrare = next_liv;
    end if;
    ly_liv := stat_ly_day(next_liv, cal);
    if stat_ly_order_window() = 'week' then
      ly_liv_to := least(coalesce(stat_next_day(ly_liv, cal) - 1, ly_liv + 6), ly_liv + 9);
    else
      ly_liv_to := ly_liv + 1;
    end if;
    select coalesce(sum(s.real_gross), 0), coalesce(sum(s.real_net), 0) into ly_gross, ly_net
      from sales_lines s where s.tip_doc = 'Factura' and s.data_doc between ly_liv and ly_liv_to;
  end if;

  return query
  select 'year'::text, y_start, today, ly_y_start, ly_date, ly_y_end,
    (select coalesce(sum(s.real_net),0) from sales_lines s
      where s.tip_doc='Factura' and s.data_doc between y_start and today),
    (select coalesce(sum(s.real_net),0) from sales_lines s
      where s.tip_doc='Factura' and s.data_doc between ly_y_start and ly_date),
    (select coalesce(sum(s.real_net),0) from sales_lines s
      where s.tip_doc='Factura' and s.data_doc between ly_y_start and ly_y_end),
    null::numeric, null::numeric, 'nexus'::text
  union all
  select 'month', m_start, today, ly_m_start, ly_m_same, ly_m_end,
    (select coalesce(sum(s.real_net),0) from sales_lines s
      where s.tip_doc='Factura' and s.data_doc between m_start and today),
    (select coalesce(sum(s.real_net),0) from sales_lines s
      where s.tip_doc='Factura' and s.data_doc between ly_m_start and ly_m_same),
    (select coalesce(sum(s.real_net),0) from sales_lines s
      where s.tip_doc='Factura' and s.data_doc between ly_m_start and ly_m_end),
    null, null, 'nexus'
  union all
  -- week: compared with last year's FULL week; cur_to = this week's last day (the card title), the sums run to today
  select 'week', w_start, w_end_full, lw_start, lw_end, lw_end,
    (select coalesce(sum(s.real_net),0) from sales_lines s
      where s.tip_doc='Factura' and s.data_doc between w_start and today),
    (select coalesce(sum(s.real_net),0) from sales_lines s
      where s.tip_doc='Factura' and s.data_doc between lw_start and lw_end),
    (select coalesce(sum(s.real_net),0) from sales_lines s
      where s.tip_doc='Factura' and s.data_doc between lw_start and lw_end),
    null, null, 'nexus'
  union all
  -- pre-orders: gross is the main figure (cur / prev_*), net next to it (cur_net / prev_net)
  select 'orders', next_liv, next_liv, ly_liv, ly_liv_to, ly_liv_to,
    o_gross, ly_gross, ly_gross, o_net, ly_net, o_src
  where next_liv is not null;
end $$;

grant execute on function app_stat_progress() to authenticated;

-- ── H2 + H5 + net: Összevetés, heti sorozatok ────────────────
drop function if exists app_stat_compare_weeks(date, date);

create or replace function app_stat_compare_weeks(p_from date, p_to date, p_ws_only boolean default false)
returns table(week date, week_end date, is_future boolean,
              cur_order numeric, cur_order_net numeric, cur_gross numeric, cur_net numeric,
              ly_from date, ly_to date, ly_order numeric, ly_order_net numeric,
              ly_gross numeric, ly_net numeric)
language plpgsql stable security definer set search_path = public as $$
declare
  today date := (now() at time zone 'Europe/Bucharest')::date;
  cal date[];
begin
  if not app_has_cap('hr') then raise exception 'Nincs jogosultság.'; end if;
  cal := array(select m.d from stat_main_days() m order by 1);
  return query
  with st as (
    -- every main day in the range, plus the next one (one future week)
    select c as d from unnest(cal) c where c between p_from and p_to
    union
    select stat_next_day((select max(c) from unnest(cal) c where c between p_from and p_to), cal)
  ),
  wks as (
    select st.d as wk, coalesce(stat_next_day(st.d, cal) - 1, st.d + 6) as wke
    from st where st.d is not null
  ),
  ly as (
    select x.wk, x.wke, stat_ly_day(x.wk, cal) as lyf from wks x
  ),
  l as (
    select y.wk, y.wke, y.lyf,
           least(coalesce(stat_next_day(y.lyf, cal) - 1, y.lyf + (y.wke - y.wk)), y.lyf + 9) as lyt
    from ly y
  ),
  rng as (
    select min(l.wk) as c0, max(l.wke) as c1, min(l.lyf) as l0, max(l.lyt) as l1 from l
  ),
  wsids as (
    select distinct x.nexus_id_client as id from webshop_order_lines x where x.nexus_id_client is not null
  ),
  wsd as (   -- webshop pre-orders per delivery day
    select w.delivery_date as d, sum(w.gross) as g, sum(w.net) as n
    from rng, stat_ws_lines(rng.c0, rng.c1) w
    group by 1
  ),
  sld as (   -- invoices per day (this year's weeks and last year's)
    select s.data_doc as d, sum(s.real_gross) as g, sum(s.real_net) as n
    from rng, sales_lines s
    left join stat_client_names cn on s.id_client is null and cn.name_key = upper(trim(s.nume_cli))
    where s.tip_doc = 'Factura'
      and (s.data_doc between rng.c0 and rng.c1 or s.data_doc between rng.l0 and rng.l1)
      and (not p_ws_only or coalesce(s.id_client, cn.id_client) in (select id from wsids))
    group by 1
  ),
  nod as (   -- last year's NEXUS orders per delivery day
    select o.data_livrare as d, sum(o.valoare_tva) as g, sum(o.valoare) as n
    from rng, nexus_orders o
    where o.data_livrare between rng.l0 and rng.l1
      and (not p_ws_only or o.id_client in (select id from wsids))
    group by 1
  )
  select l.wk, l.wke, l.wk > today,
    coalesce((select sum(x.g) from wsd x where x.d between l.wk and l.wke), 0),
    coalesce((select sum(x.n) from wsd x where x.d between l.wk and l.wke), 0),
    coalesce((select sum(x.g) from sld x where x.d between l.wk and l.wke), 0),
    coalesce((select sum(x.n) from sld x where x.d between l.wk and l.wke), 0),
    l.lyf, l.lyt,
    coalesce((select sum(x.g) from nod x where x.d between l.lyf and l.lyt), 0),
    coalesce((select sum(x.n) from nod x where x.d between l.lyf and l.lyt), 0),
    coalesce((select sum(x.g) from sld x where x.d between l.lyf and l.lyt), 0),
    coalesce((select sum(x.n) from sld x where x.d between l.lyf and l.lyt), 0)
  from l
  order by l.wk;
end $$;

grant execute on function app_stat_compare_weeks(date, date, boolean) to authenticated;

-- ── H2 + H5 + net: Összevetés, ügyfelenként ──────────────────
drop function if exists app_stat_compare(date, date);

create or replace function app_stat_compare(p_from date, p_to date, p_ws_only boolean default false)
returns table(week date, client text, order_ron numeric, order_net numeric,
              nexus_net numeric, nexus_gross numeric)
language plpgsql stable security definer set search_path = public as $$
begin
  if not app_has_cap('hr') then raise exception 'Nincs jogosultság.'; end if;
  return query
  with cal as (
    select m.d from stat_main_days() m
  ),
  idmap as (
    select w.nexus_id_client, max(w.company) as company
    from webshop_order_lines w
    where w.nexus_id_client is not null
    group by w.nexus_id_client
  ),
  ord as (
    select (select max(c.d) from cal c where c.d <= w.delivery_date) as wk,
           coalesce(nullif(trim(w.company), ''), '—') as cli,
           sum(w.gross) as order_ron, sum(w.net) as order_net
    from stat_ws_lines(p_from, p_to) w
    group by 1, 2
  ),
  sal0 as (
    select s.data_doc as d,
      coalesce(m.company, nullif(trim(s.nume_cli), ''), '—') as cli,
      sum(s.real_net) as net, sum(s.real_gross) as gross
    from sales_lines s
    left join idmap m on m.nexus_id_client = s.id_client
    where s.data_doc between p_from and p_to and s.tip_doc = 'Factura'
      and (not p_ws_only or m.nexus_id_client is not null)
    group by 1, 2
  ),
  sal as (
    select (select max(c.d) from cal c where c.d <= x.d) as wk, x.cli,
           sum(x.net) as net, sum(x.gross) as gross
    from sal0 x
    group by 1, 2
  )
  select coalesce(o.wk, sa.wk) as week,
         coalesce(o.cli, sa.cli) as client,
         round(coalesce(o.order_ron, 0), 2),
         round(coalesce(o.order_net, 0), 2),
         round(coalesce(sa.net, 0), 2),
         round(coalesce(sa.gross, 0), 2)
  from ord o
  full outer join sal sa on sa.wk = o.wk and sa.cli = o.cli
  where coalesce(o.wk, sa.wk) is not null
    and coalesce(o.wk, sa.wk) >= date '2026-07-22'  -- webshop go-live
  order by 1, 2;
end $$;

grant execute on function app_stat_compare(date, date, boolean) to authenticated;

-- ── Helpers are internal: not callable through the API ───────
revoke execute on function stat_main_days() from public, anon, authenticated;
revoke execute on function stat_ws_lines(date, date) from public, anon, authenticated;
revoke execute on function stat_refresh_client_names() from public, anon, authenticated;

-- ── H4: nightly refresh of the name map (after the night loads; pg_cron runs in UTC) ──
do $do$
begin
  if exists (select 1 from cron.job where jobname = 'stat-client-names') then
    perform cron.unschedule('stat-client-names');
  end if;
end $do$;
select cron.schedule('stat-client-names', '15 4 * * *', $$ select stat_refresh_client_names(); $$);

notify pgrst, 'reload schema';

select 'Statisztika H1–H5 (sql/54) kész' as status,
       (select count(*) from stat_client_names) as client_names,
       (select count(*) from stat_main_days()) as main_days;
