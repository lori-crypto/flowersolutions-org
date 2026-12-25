-- ============================================================
-- 57_szamla_javaslat.sql — Beszállítói számlák könyvelési javaslatai (kártya 56928d9c, Lori 2026-12-25)
--
-- MI: az (a) szakasz táblái. A gép javasol, a NEXUS-ba SEMMI nem kerül innen.
--       inv_suppliers      beszállító cégenként (fs / mag) és adószámonként
--       inv_invoices       számlafej, az inv_lines a sorai
--       inv_rules          tanult szabályok: termék + kontó + TVA-kezelés egy szövegre vagy a beszállítóra
--       inv_proposals      a gép javaslata soronként, az indokaival (org-app/lib/invoiceEngine.ts)
--       inv_decisions      az ember döntése soronként; a legutolsó az érvényes
--       inv_products       a NEXUS termékei, amelyekre eddig könyveltek: a termékkereső ebből keres
--       inv_closed_months  lezárt hónapok cégenként
--       inv_log            napló: ki, mikor, melyik számlán, mit
-- KI LÁTJA: csak akinek „szamlabevitel” joga van, és az admin (app_has_cap minden jogot megad neki).
--     A HR nem. A jogot ez a fájl NEM adja oda senkinek, azt az admin teszi (Kollégák oldal).
-- PRÓBA: a régi, már könyvelt számlán (source = 'trial') hozott szabály trial jelölést kap, és éles számla
--     javaslatába nem kerülhet be. Élessé egyenként vagy egyszerre ember teszi (trial = false), névvel.
-- FELÜLET: inv_decide() a döntés, kérésre a belőle hozott szabállyal; inv_undo_rule() a szabály visszavonása.
-- NEXUS (3089-es és 4411-es leírás): serie_document 10, numar_document 20, id_document 25, denumire_sup 250
--     karakter; validare = 0 a validálatlan bevitel; data_anaf + id_solicitare az ANAF-üzenet. A határokat a
--     motor nézi (number_format), a tábla nem dob el hosszabb számot. Bevitel innen továbbra sincs.
-- KI ÍRJA: a beszállítót, a számlát, a sort, a terméket és a javaslatot csak a gép (service_role). Az ember szabályt,
--     döntést és hónapzárást ír, a saját nevében: a nevet és az időt a trigger tölti ki.
-- SEMMI NEM TÖRLŐDIK: a DELETE és a TRUNCATE minden táblán hibát ad, a service_role-nak is.
--     Szabályt csak kikapcsolni lehet, visszakapcsolni nem: az új döntés új sor, a „replaces” mutatja,
--     melyiket váltotta le. A gép nem hozhat szabályt oda, ahol ember már kikapcsolt egyet.
-- SZEMÉLYI SZÁM: a magánszemély beszállító adószáma a személyi száma. Csak az inv_suppliers.tax_id
--     oszlopban áll, amit a felület nem olvashat (oszlopjog), helyette a tax_id_shown jár, takarva.
--     A napló nem tartalmaz adószámot, nevet, szöveget és összeget, csak azonosítókat és kódokat.
--     Az általános app_audit() ezért itt szándékosan nincs bekötve.
--
-- Idempotens. Előfeltétel: 01, 46. A kód kiadása előtt vagy után is futhat, ma semmi nem olvassa.
-- VISSZAÁLLÍTÁS (a bevitt adat is elvész):
--   drop function if exists inv_decide(uuid, bigint, text, text, text, text, text), inv_undo_rule(uuid);
--   drop table if exists inv_log, inv_closed_months, inv_products, inv_decisions, inv_proposals, inv_rules,
--                        inv_lines, inv_invoices, inv_suppliers;
--   drop function if exists inv_no_delete(), inv_no_change(), inv_keep_facts(), inv_stamp_rule(), inv_check_proposal(),
--                           inv_stamp_decision(), inv_after_decision(), inv_stamp_month(), inv_write_log();
--   delete from capabilities where key = 'szamlabevitel';   -- a kiosztott jogokat is elveszi
--   notify pgrst, 'reload schema';
-- ============================================================

insert into capabilities (key, description) values
  ('szamlabevitel', 'Beszállítói számlák könyvelési javaslatai')
on conflict (key) do nothing;

-- ── Beszállítók ─────────────────────────────────────────────
create table if not exists inv_suppliers (
  id           uuid primary key default gen_random_uuid(),
  company      text not null check (company in ('fs', 'mag')),
  -- as normTaxId() writes it: no spaces, no RO prefix
  tax_id       text not null check (tax_id ~ '^[A-Z0-9]+$' and tax_id !~ '^RO[0-9]'),
  name         text not null check (btrim(name) <> ''),
  is_person    boolean generated always as (tax_id ~ '^[1-9][0-9]{12}$') stored,
  tax_id_shown text generated always as (
    case when tax_id ~ '^[1-9][0-9]{12}$' then left(tax_id, 1) || '***********' || right(tax_id, 1) else tax_id end) stored,
  created_at   timestamptz not null default now(),
  unique (company, tax_id),
  unique (id, company)
);

-- ── Számlák ─────────────────────────────────────────────────
create table if not exists inv_invoices (
  id            uuid primary key default gen_random_uuid(),
  company       text not null check (company in ('fs', 'mag')),
  -- trial: an old, already booked invoice replayed to try the screen
  source        text not null check (source in ('anaf', 'upload', 'trial')),
  source_ref    text not null check (btrim(source_ref) <> ''),   -- ANAF message id, file hash or NEXUS id_document
  status        text not null default 'new' check (status in
                  ('new', 'green', 'yellow', 'already_in', 'webshop_goods', 'wrong_company', 'unreadable', 'decided', 'rejected')),
  supplier_id   uuid,
  series        text not null default '',
  number        text,
  doc_date      date,
  due_date      date,
  currency      text,
  storno        boolean not null default false,
  net           numeric(14,2),
  vat           numeric(14,2),
  gross         numeric(14,2),
  reasons       text[] not null default '{}',   -- invoice-level reason codes of the engine
  nexus_id      text,                           -- id_document in NEXUS, once it is found there
  anaf_request_id numeric(18,0),                -- id_solicitare and data_anaf of the NEXUS import
  anaf_date     date,
  xml_path      text,                           -- private storage, never the content
  xml_sha256    text check (xml_sha256 ~ '^[0-9a-f]{64}$'),
  received_at   timestamptz not null default now(),
  foreign key (supplier_id, company) references inv_suppliers (id, company),
  unique (company, source, source_ref),
  -- an unreadable file has no fields yet; everything else must be complete
  check (status = 'unreadable' or (supplier_id is not null and number is not null and doc_date is not null
         and currency is not null and net is not null and vat is not null and gross is not null))
);
create index if not exists inv_invoices_supplier_idx on inv_invoices (supplier_id, doc_date);
create index if not exists inv_invoices_status_idx on inv_invoices (company, status);

create table if not exists inv_lines (
  id            uuid primary key default gen_random_uuid(),
  invoice_id    uuid not null references inv_invoices(id),
  line_no       int  not null check (line_no > 0),
  text          text not null default '',
  text_norm     text not null default '',       -- normText() of the engine
  quantity      numeric,
  unit          text,
  unit_price    numeric,
  net           numeric(14,2) not null,
  vat_rate      numeric(5,2)  not null,
  vat_treatment text not null default 'normal' check (vat_treatment in ('normal', 'reverse')),
  unique (invoice_id, line_no),
  unique (id, invoice_id)
);

-- ── Szabályok ───────────────────────────────────────────────
create table if not exists inv_rules (
  id                uuid primary key default gen_random_uuid(),
  supplier_id       uuid not null references inv_suppliers(id),   -- the company comes with it
  kind              text not null check (kind in ('text', 'supplier', 'webshop_goods')),
  text_norm         text,
  product_id        text,
  product_name      text,
  account           text,
  vat_treatment     text check (vat_treatment in ('normal', 'reverse')),
  origin            text not null default 'person' check (origin in ('person', 'machine')),
  source_invoice_id uuid,
  source_line_id    uuid,
  replaces          uuid references inv_rules(id),
  trial             boolean not null default false,               -- made on a trial invoice, not live yet
  live_by           uuid references persons(id),
  live_at           timestamptz,
  created_by        uuid references persons(id),
  created_at        timestamptz not null default now(),
  active            boolean not null default true,
  disabled_by       uuid references persons(id),
  disabled_at       timestamptz,
  foreign key (source_invoice_id) references inv_invoices(id),
  foreign key (source_line_id, source_invoice_id) references inv_lines (id, invoice_id),
  check ((kind = 'text') = (text_norm is not null and btrim(text_norm) <> '')),
  check (kind = 'webshop_goods' or (btrim(coalesce(product_id, '')) <> '' and btrim(coalesce(account, '')) <> '' and vat_treatment is not null)),
  -- a person's rule always tells on which invoice it was made
  check (origin = 'machine' or source_invoice_id is not null)
);
create unique index if not exists inv_rules_one_active
  on inv_rules (supplier_id, kind, coalesce(text_norm, ''), trial) where active;

-- ── Javaslatok és döntések ──────────────────────────────────
create table if not exists inv_proposals (
  id            bigint generated always as identity primary key,
  line_id       uuid not null references inv_lines(id),
  green         boolean not null,
  source        text check (source in ('rule', 'history', 'tip')),
  rule_id       uuid references inv_rules(id),
  product_id    text,
  product_name  text,
  account       text,
  reasons       text[] not null default '{}',
  similar_to    jsonb not null default '{"latest": [], "textTargets": []}',  -- History.similar() of the engine
  created_at    timestamptz not null default now(),
  check ((rule_id is not null) = (source is not null and source = 'rule')),
  check (not green or (source is not null and source in ('rule', 'history') and product_id is not null and account is not null and reasons = '{}'))
);
create index if not exists inv_proposals_line_idx on inv_proposals (line_id, id desc);

create table if not exists inv_decisions (
  id            bigint generated always as identity primary key,
  line_id       uuid not null references inv_lines(id),
  proposal_id   bigint references inv_proposals(id),
  product_id    text not null check (btrim(product_id) <> ''),
  product_name  text,
  account       text not null check (btrim(account) <> ''),
  vat_treatment text not null check (vat_treatment in ('normal', 'reverse')),
  decided_by    uuid not null references persons(id),
  decided_at    timestamptz not null default now()
);
create index if not exists inv_decisions_line_idx on inv_decisions (line_id, id desc);

-- ── Termékek a keresőhöz ────────────────────────────────────
create table if not exists inv_products (
  company     text not null check (company in ('fs', 'mag')),
  product_id  text not null check (btrim(product_id) <> ''),
  name        text not null,
  account     text not null check (btrim(account) <> ''),   -- the one it was booked to most often
  used        int  not null default 0,                      -- on how many invoices
  last_used   date,
  updated_at  timestamptz not null default now(),
  primary key (company, product_id)
);

-- ── Lezárt hónapok ──────────────────────────────────────────
create table if not exists inv_closed_months (
  id          uuid primary key default gen_random_uuid(),
  company     text not null check (company in ('fs', 'mag')),
  month       date not null check (extract(day from month) = 1),
  closed_by   uuid not null references persons(id),
  closed_at   timestamptz not null default now(),
  reopened_by uuid references persons(id),
  reopened_at timestamptz
);
create unique index if not exists inv_closed_months_one_open on inv_closed_months (company, month) where reopened_at is null;

-- ── Napló ───────────────────────────────────────────────────
create table if not exists inv_log (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  person_id  uuid,                              -- empty = the machine
  invoice_id uuid references inv_invoices(id),
  rule_id    uuid references inv_rules(id),
  event      text not null,
  detail     jsonb not null default '{}'        -- ids and codes only, see the header
);
create index if not exists inv_log_invoice_idx on inv_log (invoice_id, id);
create index if not exists inv_log_rule_idx on inv_log (rule_id, id);

-- ── Semmi nem törlődik, a lezárt sor nem íródik át ──────────
create or replace function inv_no_delete()
returns trigger language plpgsql set search_path = public as $$
begin
  raise exception 'A számla-javaslatok tábláiból nem lehet törölni. / Din tabelele de propuneri nu se poate șterge.';
end $$;

create or replace function inv_no_change()
returns trigger language plpgsql set search_path = public as $$
begin
  raise exception 'Ez a sor nem módosítható, új sor kell helyette. / Acest rând nu se modifică, trebuie un rând nou.';
end $$;

do $$
declare t text;
begin
  foreach t in array array['inv_suppliers', 'inv_invoices', 'inv_lines', 'inv_rules', 'inv_proposals',
                           'inv_decisions', 'inv_products', 'inv_closed_months', 'inv_log'] loop
    execute format('drop trigger if exists %I on %I', t || '_no_delete', t);
    execute format('create trigger %I before delete on %I for each row execute function inv_no_delete()', t || '_no_delete', t);
    execute format('drop trigger if exists %I on %I', t || '_no_truncate', t);
    execute format('create trigger %I before truncate on %I for each statement execute function inv_no_delete()', t || '_no_truncate', t);
  end loop;
  foreach t in array array['inv_lines', 'inv_proposals', 'inv_decisions', 'inv_log'] loop
    execute format('drop trigger if exists %I on %I', t || '_no_change', t);
    execute format('create trigger %I before update on %I for each row execute function inv_no_change()', t || '_no_change', t);
  end loop;
end $$;

-- What the supplier wrote is kept as it was first read. Only an unreadable file can be read again.
create or replace function inv_keep_facts()
returns trigger language plpgsql set search_path = public as $$
declare
  free text[] := case tg_table_name when 'inv_suppliers' then array['name', 'is_person', 'tax_id_shown']
                                    else array['status', 'reasons', 'nexus_id', 'xml_path'] end;
begin
  if tg_table_name = 'inv_invoices' and to_jsonb(old)->>'status' = 'unreadable' then
    free := free || array['supplier_id', 'series', 'number', 'doc_date', 'due_date', 'currency', 'storno', 'net', 'vat', 'gross'];
  end if;
  if (to_jsonb(new) - free) is distinct from (to_jsonb(old) - free) then
    raise exception 'A számla és a beszállító beolvasott adata nem írható át. / Datele citite ale facturii și ale furnizorului nu se modifică.';
  end if;
  return new;
end $$;
drop trigger if exists inv_suppliers_keep on inv_suppliers;
create trigger inv_suppliers_keep before update on inv_suppliers for each row execute function inv_keep_facts();
drop trigger if exists inv_invoices_keep on inv_invoices;
create trigger inv_invoices_keep before update on inv_invoices for each row execute function inv_keep_facts();

-- ── Ki és mikor: a kliens nem írhatja felül ─────────────────
create or replace function inv_stamp_rule()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  me uuid := app_current_person();
begin
  if tg_op = 'INSERT' then
    -- signed in: always a person's rule; the machine (service_role) can only make machine rules
    new.origin      := case when me is null then 'machine' else 'person' end;
    new.created_by  := me;
    new.created_at  := now();
    new.active      := true;
    new.disabled_by := null;
    new.disabled_at := null;
    new.trial       := coalesce((select i.source = 'trial' from inv_invoices i where i.id = new.source_invoice_id), false);
    new.live_by     := null;
    new.live_at     := null;
    if new.source_invoice_id is not null and not exists (
         select 1 from inv_invoices i where i.id = new.source_invoice_id and i.supplier_id = new.supplier_id) then
      raise exception 'A szabály és a számla beszállítója nem egyezik. / Furnizorul regulii și al facturii diferă.';
    end if;
    if new.replaces is not null and not exists (
         select 1 from inv_rules r where r.id = new.replaces and r.supplier_id = new.supplier_id) then
      raise exception 'A leváltott szabály más beszállítóé. / Regula înlocuită aparține altui furnizor.';
    end if;
    if me is null and exists (
         select 1 from inv_rules r where r.supplier_id = new.supplier_id and r.kind = new.kind
            and r.text_norm is not distinct from new.text_norm and not r.active and r.disabled_by is not null) then
      raise exception 'rule was switched off by a person, the machine cannot bring it back';
    end if;
    return new;
  end if;
  -- a trial rule made live: a person's decision, nothing else changes on it
  if old.active and new.active and old.trial and not new.trial and me is not null
     and (to_jsonb(new) - '{trial,live_by,live_at}'::text[]) = (to_jsonb(old) - '{trial,live_by,live_at}'::text[]) then
    new.live_by := me;
    new.live_at := now();
    return new;
  end if;
  if not old.active or new.active
     or (to_jsonb(new) - '{active,disabled_by,disabled_at}'::text[])
        is distinct from (to_jsonb(old) - '{active,disabled_by,disabled_at}'::text[]) then
    raise exception 'Szabályt csak kikapcsolni vagy próbából élesíteni lehet, a változás új szabály. / Regula se poate doar dezactiva sau activa din probă, modificarea este o regulă nouă.';
  end if;
  new.disabled_by := me;
  new.disabled_at := now();
  return new;
end $$;
drop trigger if exists inv_rules_stamp on inv_rules;
create trigger inv_rules_stamp before insert or update on inv_rules for each row execute function inv_stamp_rule();

create or replace function inv_check_proposal()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.rule_id is not null and exists (
       select 1 from inv_rules r, inv_lines l join inv_invoices i on i.id = l.invoice_id
        where r.id = new.rule_id and l.id = new.line_id and (i.supplier_id <> r.supplier_id or (r.trial and i.source <> 'trial'))) then
    raise exception 'a trial rule, or another supplier''s rule, cannot propose on this invoice';
  end if;
  return new;
end $$;
drop trigger if exists inv_proposals_check on inv_proposals;
create trigger inv_proposals_check before insert on inv_proposals for each row execute function inv_check_proposal();

create or replace function inv_stamp_decision()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.decided_by := app_current_person();   -- not null: the machine cannot decide
  new.decided_at := now();
  if new.proposal_id is not null and not exists (
       select 1 from inv_proposals p where p.id = new.proposal_id and p.line_id = new.line_id) then
    raise exception 'A javaslat nem ehhez a sorhoz tartozik. / Propunerea nu aparține acestui rând.';
  end if;
  return new;
end $$;
drop trigger if exists inv_decisions_stamp on inv_decisions;
create trigger inv_decisions_stamp before insert on inv_decisions for each row execute function inv_stamp_decision();

-- Every line has a decision: the invoice is done.
create or replace function inv_after_decision()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update inv_invoices i set status = 'decided'
   where i.id = (select l.invoice_id from inv_lines l where l.id = new.line_id)
     and i.status in ('new', 'green', 'yellow')
     and not exists (select 1 from inv_lines l where l.invoice_id = i.id
                        and not exists (select 1 from inv_decisions d where d.line_id = l.id));
  return null;
end $$;
drop trigger if exists inv_decisions_after on inv_decisions;
create trigger inv_decisions_after after insert on inv_decisions for each row execute function inv_after_decision();

create or replace function inv_stamp_month()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.closed_by   := app_current_person();
    new.closed_at   := now();
    new.reopened_by := null;
    new.reopened_at := null;
    return new;
  end if;
  if old.reopened_at is not null
     or (to_jsonb(new) - '{reopened_by,reopened_at}'::text[]) is distinct from (to_jsonb(old) - '{reopened_by,reopened_at}'::text[]) then
    raise exception 'Hónapzárást csak újranyitni lehet. / Închiderea lunii se poate doar redeschide.';
  end if;
  new.reopened_by := app_current_person();
  new.reopened_at := now();
  return new;
end $$;
drop trigger if exists inv_closed_months_stamp on inv_closed_months;
create trigger inv_closed_months_stamp before insert or update on inv_closed_months
  for each row execute function inv_stamp_month();

-- ── Napló-írás ──────────────────────────────────────────────
create or replace function inv_write_log()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  me uuid := app_current_person();
begin
  if tg_table_name = 'inv_invoices' then
    if tg_op = 'UPDATE' and new.status = old.status and new.reasons = old.reasons
       and new.nexus_id is not distinct from old.nexus_id then return null; end if;
    insert into inv_log (person_id, invoice_id, event, detail)
    values (me, new.id, case tg_op when 'INSERT' then 'invoice_received' else 'invoice_changed' end,
            jsonb_build_object('status', new.status, 'reasons', new.reasons, 'nexus_id', new.nexus_id)
            || case tg_op when 'UPDATE' then jsonb_build_object('old_status', old.status) else '{}' end);
  elsif tg_table_name = 'inv_rules' then
    insert into inv_log (person_id, invoice_id, rule_id, event, detail)
    values (me, new.source_invoice_id, new.id,
            case when tg_op = 'INSERT' then 'rule_made' when new.active then 'rule_made_live' else 'rule_disabled' end,
            jsonb_build_object('kind', new.kind, 'origin', new.origin, 'trial', new.trial, 'replaces', new.replaces,
                               'product_id', new.product_id, 'account', new.account));
  elsif tg_table_name = 'inv_proposals' then
    insert into inv_log (person_id, invoice_id, rule_id, event, detail)
    select me, l.invoice_id, new.rule_id, 'proposed',
           jsonb_build_object('line_id', new.line_id, 'green', new.green, 'source', new.source, 'reasons', new.reasons,
                              'product_id', new.product_id, 'account', new.account)
      from inv_lines l where l.id = new.line_id;
  elsif tg_table_name = 'inv_decisions' then
    insert into inv_log (person_id, invoice_id, event, detail)
    select me, l.invoice_id, 'decided',
           jsonb_build_object('line_id', new.line_id, 'proposal_id', new.proposal_id,
                              'product_id', new.product_id, 'account', new.account)
      from inv_lines l where l.id = new.line_id;
  else
    insert into inv_log (person_id, event, detail)
    values (me, case tg_op when 'INSERT' then 'month_closed' else 'month_reopened' end,
            jsonb_build_object('company', new.company, 'month', new.month));
  end if;
  return null;
end $$;

do $$
declare t text;
begin
  foreach t in array array['inv_invoices', 'inv_rules', 'inv_proposals', 'inv_decisions', 'inv_closed_months'] loop
    execute format('drop trigger if exists %I on %I', t || '_log', t);
    execute format('create trigger %I after insert or update on %I for each row execute function inv_write_log()', t || '_log', t);
  end loop;
end $$;

-- ── A felület két hívása ────────────────────────────────────
-- Both run with the caller's own rights: the policies below decide, not these functions.

-- The decision on one line, and on request (p_rule: 'text' or 'supplier') the rule made from it.
create or replace function inv_decide(p_line uuid, p_proposal bigint, p_product_id text, p_product_name text,
                                      p_account text, p_vat_treatment text, p_rule text default null)
returns jsonb language plpgsql security invoker set search_path = public as $$
declare
  ln      record;
  prev    inv_rules%rowtype;
  made    uuid;
  decided bigint;
begin
  if p_rule is not null and p_rule not in ('text', 'supplier') then
    raise exception 'unknown rule kind: %', p_rule;
  end if;
  select l.text_norm, i.id as invoice_id, i.supplier_id, i.source = 'trial' as trial into ln
    from inv_lines l join inv_invoices i on i.id = l.invoice_id where l.id = p_line;
  if not found then
    raise exception 'Nincs ilyen számlasor. / Nu există acest rând de factură.';
  end if;
  insert into inv_decisions (line_id, proposal_id, product_id, product_name, account, vat_treatment)
  values (p_line, p_proposal, p_product_id, p_product_name, p_account, p_vat_treatment) returning id into decided;

  if p_rule is not null then
    if p_rule = 'text' and btrim(ln.text_norm) = '' then
      raise exception 'Ennek a sornak nincs szövege, erre nem lehet szabályt hozni. / Rândul nu are text, nu se poate face o regulă.';
    end if;
    select r.* into prev from inv_rules r
     where r.supplier_id = ln.supplier_id and r.kind = p_rule and r.active and r.trial = ln.trial
       and r.text_norm is not distinct from case p_rule when 'text' then ln.text_norm end;
    if found and prev.product_id = p_product_id and prev.account = p_account and prev.vat_treatment = p_vat_treatment then
      return jsonb_build_object('decision_id', decided, 'rule_id', prev.id, 'new_rule', false);
    end if;
    if prev.id is not null then
      update inv_rules set active = false where id = prev.id;
    end if;
    insert into inv_rules (supplier_id, kind, text_norm, product_id, product_name, account, vat_treatment,
                           source_invoice_id, source_line_id, replaces)
    values (ln.supplier_id, p_rule, case p_rule when 'text' then ln.text_norm end, p_product_id, p_product_name, p_account,
            p_vat_treatment, ln.invoice_id, p_line, prev.id) returning id into made;
  end if;
  return jsonb_build_object('decision_id', decided, 'rule_id', made, 'new_rule', made is not null);
end $$;

-- "Only this time": the rule goes, the one it replaced comes back as a new row. The decision stays.
create or replace function inv_undo_rule(p_rule uuid)
returns uuid language plpgsql security invoker set search_path = public as $$
declare
  r    inv_rules%rowtype;
  back uuid;
begin
  update inv_rules set active = false where id = p_rule and active returning * into r;
  if not found then
    raise exception 'Ez a szabály már nem él. / Regula nu mai este activă.';
  end if;
  insert into inv_rules (supplier_id, kind, text_norm, product_id, product_name, account, vat_treatment,
                         source_invoice_id, source_line_id, replaces)
  select o.supplier_id, o.kind, o.text_norm, o.product_id, o.product_name, o.account, o.vat_treatment,
         r.source_invoice_id, r.source_line_id, r.id
    from inv_rules o where o.id = r.replaces returning id into back;
  return back;
end $$;

-- Trigger functions run without EXECUTE; nobody has to call them directly.
revoke execute on function inv_no_delete(), inv_no_change(), inv_keep_facts(), inv_stamp_rule(), inv_check_proposal(),
                           inv_stamp_decision(), inv_after_decision(), inv_stamp_month(), inv_write_log() from public, anon, authenticated;
revoke execute on function inv_decide(uuid, bigint, text, text, text, text, text), inv_undo_rule(uuid) from public, anon;
grant execute on function inv_decide(uuid, bigint, text, text, text, text, text), inv_undo_rule(uuid) to authenticated;

-- ── Jogok és RLS ────────────────────────────────────────────
-- A Supabase alapból minden jogot megad az anon és az authenticated szerepnek, ezért előbb elvesszük.
do $$
declare t text;
begin
  foreach t in array array['inv_suppliers', 'inv_invoices', 'inv_lines', 'inv_rules', 'inv_proposals',
                           'inv_decisions', 'inv_products', 'inv_closed_months', 'inv_log'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on table %I from public, anon, authenticated', t);
    execute format('drop policy if exists %I on %I', t || '_select', t);
    execute format('create policy %I on %I for select to authenticated using ((select app_has_cap(''szamlabevitel'')))', t || '_select', t);
    if t <> 'inv_suppliers' then
      execute format('grant select on table %I to authenticated', t);
    end if;
  end loop;
  foreach t in array array['inv_rules', 'inv_decisions', 'inv_closed_months'] loop
    execute format('grant insert on table %I to authenticated', t);
    execute format('drop policy if exists %I on %I', t || '_insert', t);
    execute format('create policy %I on %I for insert to authenticated with check ((select app_has_cap(''szamlabevitel'')))', t || '_insert', t);
  end loop;
  foreach t in array array['inv_rules', 'inv_closed_months'] loop
    execute format('drop policy if exists %I on %I', t || '_update', t);
    execute format('create policy %I on %I for update to authenticated using ((select app_has_cap(''szamlabevitel''))) '
                   'with check ((select app_has_cap(''szamlabevitel'')))', t || '_update', t);
  end loop;
end $$;

-- Every column but tax_id: select=* fails here on purpose.
grant select (id, company, name, is_person, tax_id_shown, created_at) on table inv_suppliers to authenticated;
grant update (active, trial) on table inv_rules to authenticated;
grant update (reopened_at) on table inv_closed_months to authenticated;

notify pgrst, 'reload schema';

-- Ellenőrzés 1: elvárt 14 sor: 9 SELECT, 3 INSERT, 2 UPDATE, mind {authenticated}
select tablename, policyname, cmd, roles from pg_policies
 where schemaname = 'public' and tablename like 'inv\_%' order by tablename, cmd;

-- Ellenőrzés 2: elvárt 11 sor, csak authenticated: 8 SELECT (az inv_suppliers nincs köztük) és 3 INSERT
select table_name, grantee, privilege_type from information_schema.role_table_grants
 where table_schema = 'public' and table_name like 'inv\_%' and grantee in ('anon', 'authenticated', 'PUBLIC')
 order by table_name, privilege_type;

-- Ellenőrzés 3: elvárt: false (a felület nem olvashat adószámot)
select has_column_privilege('authenticated', 'public.inv_suppliers', 'tax_id', 'select') as tax_id_readable;

-- Ellenőrzés 4: kik látják a modult a futtatás után (elvárt: csak az adminok, amíg a jogot ki nem osztják)
select p.name, array_agg(pc.capability order by pc.capability) as jogok
  from persons p join person_capabilities pc on pc.person_id = p.id
 where p.active and pc.capability in ('admin', 'szamlabevitel') group by p.name order by p.name;
