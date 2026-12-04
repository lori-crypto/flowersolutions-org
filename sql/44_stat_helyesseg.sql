-- ============================================================
-- 44_stat_helyesseg.sql — Statisztika: helyességi javítások (Lori, 2026-12-04)
--  1. Ügyfél-szűrő: ha a beírt név PONTOSAN egy ügyfél neve (kis/nagybetű mindegy), csak azt az
--     ügyfelet számolja (eddig részszóra keresett: „X" kiválasztásakor az „X 2" is beleszámított).
--     Ha nem pontos név, marad a részszavas keresés (gépelés közbeni szűkítés).
--  2. Termék-bontás: a NEXUS termékkód (cod_ext) szerint csoportosít, nem név szerint — az átnevezett
--     termék nem válik ketté. A címke a termék (legutóbbi ábécé szerinti) neve.
--  3. Árrés: új oszlop, net_c = a valós nettó CSAK azokon a sorokon, ahol van beszerzési érték.
--     Az árrés ebből számolandó (net_c - cost), különben a beszerzési ár nélküli sorok 100%-os
--     árrésként torzítanak.
--  4. Heti összevetés (app_stat_compare): ugyanaz a hét-naptár, mint a heti grafikonnál
--     (app_stat_compare_weeks: NEXUS-rendelések + webshop szállítási napjai, kedd–szombat), így a
--     két nézet összegei egyeznek. Eddig csak a webshop szállítási napjai voltak hét-határok.
-- Idempotens. Előfeltétel: 21, 18.
-- ============================================================

drop function if exists app_stat_sales(date, date, text, text, text, text, boolean, int[]);

create or replace function app_stat_sales(
  p_from date, p_to date, p_dim text,
  p_client text default null, p_grupa text default null, p_q text default null,
  p_inv boolean default false, p_years int[] default null
) returns table(label text, invoices bigint, qty numeric, net numeric, gross numeric, cost numeric, net_c numeric)
language plpgsql stable security definer set search_path = public as $$
declare
  v_exact boolean := false;
begin
  if not app_has_cap('hr') then raise exception 'Nincs jogosultság.'; end if;
  if p_client is not null then
    select exists(select 1 from sales_lines x where upper(x.nume_cli) = upper(trim(p_client))) into v_exact;
  end if;
  return query
  with f as (
    select s.*,
      case p_dim
        when 'day'         then to_char(s.data_doc, 'YYYY-MM-DD')
        when 'month'       then to_char(s.data_doc, 'YYYY-MM')
        when 'year'        then to_char(s.data_doc, 'YYYY')
        when 'client'      then coalesce(s.nume_cli, '—')
        when 'client_year' then to_char(s.data_doc, 'YYYY') || '¦' || coalesce(s.nume_cli, '—')
        when 'grupa'       then coalesce(s.grupa, '—')
        when 'clasa'       then coalesce(s.grupa, '—') || ' / ' || coalesce(s.clasa, '—')
        when 'subclasa'    then coalesce(s.clasa, '—') || ' / ' || coalesce(s.subclasa, '—')
        when 'product'     then coalesce(nullif(trim(s.cod_ext), ''), 'név:' || coalesce(s.denumire, '—'))
        else 'Összesen'
      end as k
    from sales_lines s
    where s.data_doc between p_from and p_to
      and (p_years is null or extract(year from s.data_doc)::int = any(p_years))
      and s.tip_doc = 'Factura'
      and (p_client is null
           or (v_exact and upper(s.nume_cli) = upper(trim(p_client)))
           or (not v_exact and s.nume_cli ilike '%' || p_client || '%'))
      and (p_grupa is null or s.grupa = p_grupa)
      and (p_q is null or s.denumire ilike '%' || p_q || '%')
  )
  select
    case when p_dim = 'product' then max(coalesce(f.denumire, '—')) else f.k end as label,
    case when p_inv then count(distinct (f.seria, f.nr)) else 0 end as invoices,
    sum(f.cantitate) as qty,
    sum(f.real_net) as net,
    sum(f.real_gross) as gross,
    sum(f.val_pu) as cost,
    sum(case when coalesce(f.val_pu, 0) > 0 then f.real_net else 0 end) as net_c
  from f
  group by f.k
  order by 1;
end $$;

grant execute on function app_stat_sales(date, date, text, text, text, text, boolean, int[]) to authenticated;

-- Heti „előrendelés vs számlázott" ügyfelenként — a heti grafikonnal azonos hét-naptárral
create or replace function app_stat_compare(p_from date, p_to date)
returns table(week date, client text, order_ron numeric, nexus_net numeric, nexus_gross numeric)
language plpgsql stable security definer set search_path = public as $$
begin
  if not app_has_cap('hr') then raise exception 'Nincs jogosultság.'; end if;
  return query
  with cal as (
    select distinct u.d from (
      select o.data_livrare as d from nexus_orders o
      union
      select c.delivery_date from webshop_cycles c
    ) u
    where extract(isodow from u.d) between 2 and 6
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
           sum(w.value) as order_ron
    from webshop_order_lines w
    where w.delivery_date between p_from and p_to
    group by 1, 2
  ),
  sal as (
    select
      (select max(c.d) from cal c where c.d <= s.data_doc) as wk,
      coalesce(m.company, nullif(trim(s.nume_cli), ''), '—') as cli,
      sum(s.real_net) as net, sum(s.real_gross) as gross
    from sales_lines s
    left join idmap m on m.nexus_id_client = s.id_client
    where s.data_doc between p_from and p_to and s.tip_doc = 'Factura'
    group by 1, 2
  )
  select coalesce(o.wk, sa.wk) as week,
         coalesce(o.cli, sa.cli) as client,
         round(coalesce(o.order_ron, 0), 2),
         round(coalesce(sa.net, 0), 2),
         round(coalesce(sa.gross, 0), 2)
  from ord o
  full outer join sal sa on sa.wk = o.wk and sa.cli = o.cli
  where coalesce(o.wk, sa.wk) is not null
    and coalesce(o.wk, sa.wk) >= date '2026-07-22'  -- a webshop éles indulása
  order by 1, 2;
end $$;

grant execute on function app_stat_compare(date, date) to authenticated;

select 'app_stat_sales (pontos ügyfél, termékkód, net_c) + app_stat_compare (közös hét-naptár) kész' as status;
