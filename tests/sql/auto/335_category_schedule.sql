-- tests/sql/auto/335_category_schedule.sql
-- =============================================================================
-- CS1–CS10 — clichetul PERMANENT al mig 335 (lotul C4b): categoria cu program
-- („Mic dejun” 07:00–11:00, eventual doar unele zile), în fusul RESTAURANTULUI.
-- Autonom, ROLLBACK la final. Rulează pe starea FINALĂ a lanțului (asserțiile
-- din corpul migrației se evaluează o singură dată, la poziția 335).
--
-- Instantele sunt FIXE acolo unde se poate (helperii primesc `p_at`); unde
-- create_order folosește `now()`, ferestrele se construiesc RELATIV la ora de
-- perete de acum (ex. [acum+1h, acum+2h) nu conține niciodată „acum”, nici
-- peste miezul nopții), deci testul nu depinde de ora rulării.
-- Toate comparațiile sunt `is distinct from` (un NULL nu trece drept „bun”).
--
--   CS1  REGULA PURĂ (`category_schedule_open`): 07:00–11:00 → 06:59 nu, 07:00
--        da, 10:59 da, 11:00 NU (capăt exclusiv); zile {1} (luni): luni da,
--        duminică nu; peste miezul nopții 22:00–02:00 doar vineri (5): vineri
--        23:00 da, SÂMBĂTĂ 01:00 da (ziua de serviciu = vineri), VINERI 01:00
--        nu (serviciul de joi), sâmbătă 23:00 nu; doar zile, fără fereastră:
--        sâmbătă da / luni nu; fără nimic: mereu.
--        [PICĂ: capătul inclusiv (`<=`); wrap pe ziua CURENTĂ, nu de serviciu;
--         zilele ignorate]
--   CS2  FUSUL LOCALULUI (regula pe ora de perete `instant at time zone
--        restaurant_time_zone(local)`, exact ce face create_order): 13:00Z luni
--        = 08:00 la New York → deschis (07–11) pe localul din NY, ÎNCHIS pe cel
--        din București (15:00); fus INVALID (Mars/Olympus) → București.
--        [PICĂ: fusul ignorat (ora UTC sau București fix)]
--   CS3  CHECK-urile: o singură margine, from = until, zile {0}/{8}/{},
--        margini cu SECUNDE (07:00:30, 11:00:00.5) → respinse; un program valid
--        (incl. wrap 22:00–02:00 și until 00:00) → acceptat.
--        [PICĂ: oricare CHECK scos, inclusiv cel de minute întregi]
--   CS4  MENIUL PUBLIC ca `anon` REAL: categoria ÎNCHISĂ rămâne în meniu (îl
--        folosește și ospătarul) cu `available_now = false`, cea deschisă cu
--        true, cea fără program cu true; cheile categoriei = EXACT cele 7 din
--        321 + cele 4 noi; produsele categoriei închise sunt tot acolo.
--        [PICĂ: categoria filtrată din RPC (ospătarul o pierde); cheie lipsă]
--   CS5  create_order QR pe o categorie închisă → `category_unavailable`, nicio
--        comandă rămasă; CONTROL POZITIV: același local, categorie deschisă →
--        acceptată. [PICĂ: guard-ul scos (= corpul 317)]
--   CS6  PICKUP se judecă la ora RIDICĂRII: fereastră care conține ridicarea
--        (+40 min) dar nu „acum” → acceptată; fereastră care conține „acum”
--        dar nu ridicarea → refuzată. Pe un local în UTC, cu ferestrele
--        construite din INSTANTE convertite (recenzia #423): pe București, o
--        oră de perete + 30 min ≠ (instant + 30 min) peste o trecere DST.
--        [PICĂ: `now()` în loc de p_pickup_time]
--   CS7  OSPĂTARUL comandă pe categoria închisă → acceptat (personalul
--        decide). [PICĂ: guard-ul fără filtrul pe sursă]
--   CS8  Programul NU se schimbă de `anon` și nici de un ospătar (0 rânduri /
--        refuz, rândul neatins); CONTROL POZITIV: owner-ul îl schimbă.
--        [PICĂ: o politică de scriere lărgită la membri / anon]
--   CS9  SUPRAFAȚA: `get_menu_version` se schimbă când se schimbă DOAR
--        programul și când se schimbă DOAR fusul localului; helperul NU e
--        executabil de anon/authenticated; create_order are o semnătură,
--        DEFINER, `public, pg_temp`.
--        [PICĂ: hash-ul fără coloanele de program / fără fus; grant pe helper]
--   CS10 create_order judecă în fusul LOCALULUI COMENZII: pe localul din New
--        York, fereastra [acum+1h, acum+2h) (ora NY) → QR refuzat; fereastra
--        [acum-1h, acum+1h) → acceptat (control pozitiv). Ora de perete e
--        calculată o singură dată per comandă (recenzia #423), deci o comandă
--        cu DOUĂ linii programate trece/pică întreagă.
--        [PICĂ: fus fix 'Europe/Bucharest' în create_order (NY e la 7 ore)]
--
-- Mutații verificate local (replay), fiecare PICĂ suita: guard scos din
-- create_order (CS5), guard pe toate sursele (CS7), pickup judecat la now()
-- (CS6), capăt inclusiv `<=` (CS1), wrap pe ziua curentă (CS1), fus fix
-- 'Europe/Bucharest' în create_order (CS10), RPC care filtrează
-- `where available_now` (CS4), get_menu_version 318 / fără fus (CS9),
-- `grant execute` pe category_schedule_open către anon (CS9), CHECK-ul de zile
-- scos (CS3), CHECK-ul de minute întregi scos (CS3), o politică de UPDATE pe
-- `categories` lărgită la `is_member` (CS8).
-- =============================================================================

\set ON_ERROR_STOP on

begin;

-- ── Fixtură ──────────────────────────────────────────────────────────────────
-- Un owner per restaurant: `enforce_restaurant_limit` (131) dă UN local pe growth.
insert into auth.users (id, email) values
  ('33500000-0000-4000-8000-000000000001', 'cs-ro@cs335.test'),
  ('33500000-0000-4000-8000-000000000002', 'cs-ny@cs335.test'),
  ('33500000-0000-4000-8000-000000000003', 'cs-bad@cs335.test'),
  ('33500000-0000-4000-8000-000000000004', 'cs-waiter@cs335.test'),
  ('33500000-0000-4000-8000-000000000005', 'cs-utc@cs335.test')
  on conflict (id) do nothing;
insert into public.profiles (id, email)
  select id, email from auth.users where email like 'cs-%@cs335.test'
  on conflict (id) do nothing;
update public.profiles set plan = 'growth'
 where id in ('33500000-0000-4000-8000-000000000001', '33500000-0000-4000-8000-000000000002',
              '33500000-0000-4000-8000-000000000003', '33500000-0000-4000-8000-000000000005');

insert into public.restaurants (id, owner_id, name, slug, city, is_active, timezone, pickup_settings) values
  ('335b0000-0000-4000-8000-000000000001', '33500000-0000-4000-8000-000000000001', 'CS RO',  'cs335-ro',  'Cluj',     true,
   'Europe/Bucharest', '{"enabled": true, "min_lead_time_minutes": 20}'::jsonb),
  ('335b0000-0000-4000-8000-000000000002', '33500000-0000-4000-8000-000000000002', 'CS NY',  'cs335-ny',  'New York', true,
   'America/New_York', null),
  ('335b0000-0000-4000-8000-000000000003', '33500000-0000-4000-8000-000000000003', 'CS BAD', 'cs335-bad', 'Nicăieri', true,
   'Mars/Olympus', null),
  -- CS6: ridicarea pe un local în UTC — fără DST, ora de perete = instantul.
  ('335b0000-0000-4000-8000-000000000004', '33500000-0000-4000-8000-000000000005', 'CS UTC', 'cs335-utc', 'Reykjavik', true,
   'UTC', '{"enabled": true, "min_lead_time_minutes": 20}'::jsonb);

insert into public.restaurant_memberships (restaurant_id, user_id, role) values
  ('335b0000-0000-4000-8000-000000000001', '33500000-0000-4000-8000-000000000004', 'waiter');

-- O masă + token per comandă QR: rate-limit-ul QR per masă (090).
insert into public.tables (id, restaurant_id, name, slug, seats, is_active) values
  ('335c0000-0000-4000-8000-000000000001', '335b0000-0000-4000-8000-000000000001', 'Masa CS 1', 'cs335-m1', 4, true),
  ('335c0000-0000-4000-8000-000000000002', '335b0000-0000-4000-8000-000000000001', 'Masa CS 2', 'cs335-m2', 4, true),
  ('335c0000-0000-4000-8000-000000000003', '335b0000-0000-4000-8000-000000000002', 'Masa CS NY', 'cs335-ny1', 4, true);
insert into public.qr_tokens (id, restaurant_id, table_id, token, is_active) values
  ('335d0000-0000-4000-8000-000000000001', '335b0000-0000-4000-8000-000000000001', '335c0000-0000-4000-8000-000000000001', 'tok_cs335_1', true),
  ('335d0000-0000-4000-8000-000000000002', '335b0000-0000-4000-8000-000000000001', '335c0000-0000-4000-8000-000000000002', 'tok_cs335_2', true),
  ('335d0000-0000-4000-8000-000000000003', '335b0000-0000-4000-8000-000000000002', '335c0000-0000-4000-8000-000000000003', 'tok_cs335_ny', true);

-- Categoriile: „închisă” = [acum+1h, acum+2h) în ora LOCALĂ (nu conține acum,
-- nici peste miezul nopții); „deschisă” = [acum-1h, acum+1h); „liberă” = fără program.
-- Marginile sunt rotunjite la minut (`date_trunc`): CHECK-ul cere minute întregi,
-- iar rotunjirea în jos nu mută „acum” în/din nicio fereastră (diferența < 1 min).
insert into public.categories (id, restaurant_id, name, display_order, available_from, available_until) values
  ('335e0000-0000-4000-8000-000000000001', '335b0000-0000-4000-8000-000000000001', 'CS Închisă', 1,
   date_trunc('minute', (now() at time zone 'Europe/Bucharest') + interval '1 hour')::time,
   date_trunc('minute', (now() at time zone 'Europe/Bucharest') + interval '2 hours')::time),
  ('335e0000-0000-4000-8000-000000000002', '335b0000-0000-4000-8000-000000000001', 'CS Deschisă', 2,
   date_trunc('minute', (now() at time zone 'Europe/Bucharest') - interval '1 hour')::time,
   date_trunc('minute', (now() at time zone 'Europe/Bucharest') + interval '1 hour')::time),
  ('335e0000-0000-4000-8000-000000000003', '335b0000-0000-4000-8000-000000000001', 'CS Liberă', 3, null, null),
  ('335e0000-0000-4000-8000-000000000004', '335b0000-0000-4000-8000-000000000002', 'CS NY Mic dejun', 1, '07:00', '11:00'),
  ('335e0000-0000-4000-8000-000000000005', '335b0000-0000-4000-8000-000000000003', 'CS BAD Mic dejun', 1, '07:00', '11:00'),
  -- pickup (local UTC; marginile = INSTANTE convertite, rotunjite la minut —
  -- CHECK-ul de minute întregi): [acum+30m, acum+60m) conține ridicarea
  -- (+40m), nu acum
  ('335e0000-0000-4000-8000-000000000006', '335b0000-0000-4000-8000-000000000004', 'CS Pickup Later', 1,
   date_trunc('minute', (now() + interval '30 minutes') at time zone 'UTC')::time,
   date_trunc('minute', (now() + interval '60 minutes') at time zone 'UTC')::time),
  -- pickup: [acum-10m, acum+30m) conține acum, nu ridicarea (+40m)
  ('335e0000-0000-4000-8000-000000000007', '335b0000-0000-4000-8000-000000000004', 'CS Pickup Now', 2,
   date_trunc('minute', (now() - interval '10 minutes') at time zone 'UTC')::time,
   date_trunc('minute', (now() + interval '30 minutes') at time zone 'UTC')::time),
  -- CS10 (New York, ora NY): „închisă” [acum+1h, acum+2h), „deschisă” [acum-1h, acum+1h)
  ('335e0000-0000-4000-8000-000000000008', '335b0000-0000-4000-8000-000000000002', 'CS NY Închisă', 2,
   date_trunc('minute', (now() at time zone 'America/New_York') + interval '1 hour')::time,
   date_trunc('minute', (now() at time zone 'America/New_York') + interval '2 hours')::time),
  ('335e0000-0000-4000-8000-000000000009', '335b0000-0000-4000-8000-000000000002', 'CS NY Deschisă', 3,
   date_trunc('minute', (now() at time zone 'America/New_York') - interval '1 hour')::time,
   date_trunc('minute', (now() at time zone 'America/New_York') + interval '1 hour')::time);

insert into public.products (id, restaurant_id, category_id, name, price, is_active, is_draft) values
  ('335f0000-0000-4000-8000-000000000001', '335b0000-0000-4000-8000-000000000001', '335e0000-0000-4000-8000-000000000001', 'Omletă CS', 20.00, true, false),
  ('335f0000-0000-4000-8000-000000000002', '335b0000-0000-4000-8000-000000000001', '335e0000-0000-4000-8000-000000000002', 'Ciorbă CS', 15.00, true, false),
  ('335f0000-0000-4000-8000-000000000003', '335b0000-0000-4000-8000-000000000001', '335e0000-0000-4000-8000-000000000003', 'Apă CS', 5.00, true, false),
  ('335f0000-0000-4000-8000-000000000006', '335b0000-0000-4000-8000-000000000004', '335e0000-0000-4000-8000-000000000006', 'Brunch CS', 30.00, true, false),
  ('335f0000-0000-4000-8000-000000000007', '335b0000-0000-4000-8000-000000000004', '335e0000-0000-4000-8000-000000000007', 'Gustare CS', 12.00, true, false),
  ('335f0000-0000-4000-8000-000000000008', '335b0000-0000-4000-8000-000000000002', '335e0000-0000-4000-8000-000000000008', 'Pancakes CS', 25.00, true, false),
  ('335f0000-0000-4000-8000-000000000009', '335b0000-0000-4000-8000-000000000002', '335e0000-0000-4000-8000-000000000009', 'Bagel CS', 10.00, true, false),
  ('335f0000-0000-4000-8000-00000000000a', '335b0000-0000-4000-8000-000000000002', '335e0000-0000-4000-8000-000000000009', 'Coffee CS', 6.00, true, false);

-- ── CS1: regula pură ─────────────────────────────────────────────────────────
do $$
declare
  f constant time := '07:00'; u constant time := '11:00';
  r record;
begin
  for r in select * from (values
    -- (fereastră, zile, ora de perete, așteptat, etichetă)
    (f, u, null::smallint[], timestamp '2026-12-07 06:59', false, '06:59'),
    (f, u, null::smallint[], timestamp '2026-12-07 07:00', true,  '07:00'),
    (f, u, null::smallint[], timestamp '2026-12-07 10:59', true,  '10:59'),
    (f, u, null::smallint[], timestamp '2026-12-07 11:00', false, '11:00 (capăt exclusiv)'),
    (f, u, '{1}'::smallint[], timestamp '2026-12-07 08:00', true,  'luni în {1}'),
    (f, u, '{1}'::smallint[], timestamp '2026-12-06 08:00', false, 'duminică în afara {1}'),
    (time '22:00', time '02:00', '{5}'::smallint[], timestamp '2026-12-04 23:00', true,  'vineri 23:00'),
    (time '22:00', time '02:00', '{5}'::smallint[], timestamp '2026-12-05 01:00', true,  'sâmbătă 01:00 = serviciul de vineri'),
    (time '22:00', time '02:00', '{5}'::smallint[], timestamp '2026-12-04 01:00', false, 'vineri 01:00 = serviciul de joi'),
    (time '22:00', time '02:00', '{5}'::smallint[], timestamp '2026-12-05 23:00', false, 'sâmbătă 23:00'),
    (time '22:00', time '02:00', null::smallint[], timestamp '2026-12-05 03:00', false, '03:00 în afara wrap-ului'),
    (time '18:00', time '00:00', null::smallint[], timestamp '2026-12-05 23:59', true,  'până la miezul nopții'),
    (null::time, null::time, '{6,7}'::smallint[], timestamp '2026-12-05 12:00', true,  'doar zile: sâmbătă'),
    (null::time, null::time, '{6,7}'::smallint[], timestamp '2026-12-07 12:00', false, 'doar zile: luni'),
    (null::time, null::time, null::smallint[],     timestamp '2026-12-07 03:00', true,  'fără program')
  ) as t(fr, un, dy, at, expect, label)
  loop
    if public.category_schedule_open(r.fr, r.un, r.dy, r.at) is distinct from r.expect then
      raise exception 'CS1 FAIL: % → %, așteptat %', r.label,
        public.category_schedule_open(r.fr, r.un, r.dy, r.at), r.expect;
    end if;
  end loop;
  raise notice 'CS1 PASS: fereastră exclusivă, zile ISO, wrap pe ziua de serviciu';
end $$;

-- ── CS2: fusul localului ─────────────────────────────────────────────────────
-- Exact expresia din create_order 335: `instant at time zone restaurant_time_zone(local)`.
create function pg_temp.cs_open_at(p_rid uuid, p_at timestamptz) returns boolean
language sql as $$
  select public.category_schedule_open(time '07:00', time '11:00', null,
                                       p_at at time zone public.restaurant_time_zone(p_rid));
$$;

do $$
declare at_ny constant timestamptz := '2026-12-07 13:00:00+00'; -- 08:00 NY, 15:00 București
begin
  if pg_temp.cs_open_at('335b0000-0000-4000-8000-000000000002', at_ny) is distinct from true then
    raise exception 'CS2 FAIL: 08:00 la New York ar trebui să fie în 07–11';
  end if;
  -- Același instant, aceeași fereastră, local în București → 15:00, închis.
  if pg_temp.cs_open_at('335b0000-0000-4000-8000-000000000001', at_ny) is distinct from false then
    raise exception 'CS2 FAIL: 15:00 la București nu e în 07–11';
  end if;
  -- Fus invalid → București: tot 15:00, închis; la 06:00Z (08:00 București) deschis.
  if pg_temp.cs_open_at('335b0000-0000-4000-8000-000000000003', at_ny) is distinct from false
     or pg_temp.cs_open_at('335b0000-0000-4000-8000-000000000003', '2026-12-07 06:00:00+00') is distinct from true then
    raise exception 'CS2 FAIL: fusul invalid nu cade pe București';
  end if;
  raise notice 'CS2 PASS: ora și ziua în fusul localului; invalid → București';
end $$;

-- ── CS3: CHECK-urile ─────────────────────────────────────────────────────────
do $$
declare v_bad text; v_ok boolean;
begin
  foreach v_bad in array array[
    'available_from = ''07:00'', available_until = null',
    'available_from = null, available_until = ''11:00''',
    'available_from = ''07:00'', available_until = ''07:00''',
    'available_days = ''{0}''',
    'available_days = ''{8}''',
    'available_days = ''{}''',
    'available_from = ''07:00:30'', available_until = ''11:00''',
    'available_from = ''07:00'', available_until = ''11:00:00.5'''
  ] loop
    v_ok := false;
    begin
      execute format('update public.categories set %s where id = %L', v_bad,
                     '335e0000-0000-4000-8000-000000000003');
    exception when check_violation then
      v_ok := true;
    end;
    if not v_ok then
      raise exception 'CS3 FAIL: programul invalid a trecut: %', v_bad;
    end if;
  end loop;
  -- Control pozitiv: programe valide.
  update public.categories set available_from = '22:00', available_until = '02:00', available_days = '{5,6}'
   where id = '335e0000-0000-4000-8000-000000000003';
  update public.categories set available_from = '18:00', available_until = '00:00', available_days = '{1,2,3,4,5,6,7}'
   where id = '335e0000-0000-4000-8000-000000000003';
  update public.categories set available_from = null, available_until = null, available_days = null
   where id = '335e0000-0000-4000-8000-000000000003';
  raise notice 'CS3 PASS: margine singură / from=until / zile în afara 1–7 / listă goală / secunde respinse';
end $$;

-- ── CS4: meniul public ca anon REAL ──────────────────────────────────────────
create function pg_temp.cs_menu_as_anon(p_rid uuid) returns jsonb
language plpgsql as $$
declare v jsonb;
begin
  perform set_config('request.jwt.claim.role', 'anon', true);
  perform set_config('role', 'anon', true);
  execute 'select public.get_menu_for_restaurant($1)' into v using p_rid;
  perform set_config('role', 'none', true);
  return v;
end $$;

do $$
declare
  v_menu jsonb; v_cat jsonb; v_keys text;
  v_expect constant text :=
    'available_days,available_from,available_now,available_until,display_order,id,meta_text,name,products,restaurant_id,translations';
begin
  v_menu := pg_temp.cs_menu_as_anon('335b0000-0000-4000-8000-000000000001');
  reset role;
  select c into v_cat from jsonb_array_elements(v_menu) c where c->>'id' = '335e0000-0000-4000-8000-000000000001';
  if v_cat is null then
    raise exception 'CS4 FAIL: categoria închisă a dispărut din meniu (ospătarul o pierde)';
  end if;
  if (v_cat->>'available_now') is distinct from 'false' then
    raise exception 'CS4 FAIL: categoria închisă are available_now = %', v_cat->>'available_now';
  end if;
  if jsonb_array_length(v_cat->'products') is distinct from 1 then
    raise exception 'CS4 FAIL: produsele categoriei închise lipsesc';
  end if;
  if v_cat->>'available_from' is null or v_cat->>'available_until' is null then
    raise exception 'CS4 FAIL: fereastra nu e în meniu';
  end if;
  select string_agg(k, ',' order by k collate "C") into v_keys from jsonb_object_keys(v_cat) k;
  if v_keys is distinct from v_expect then
    raise exception 'CS4 FAIL: cheile categoriei = %, aștept %', v_keys, v_expect;
  end if;
  if (select c->>'available_now' from jsonb_array_elements(v_menu) c
       where c->>'id' = '335e0000-0000-4000-8000-000000000002') is distinct from 'true'
     or (select c->>'available_now' from jsonb_array_elements(v_menu) c
       where c->>'id' = '335e0000-0000-4000-8000-000000000003') is distinct from 'true' then
    raise exception 'CS4 FAIL: categoria deschisă / fără program trebuie available_now = true';
  end if;
  if (select c->'available_days' from jsonb_array_elements(v_menu) c
       where c->>'id' = '335e0000-0000-4000-8000-000000000003') is distinct from 'null'::jsonb then
    raise exception 'CS4 FAIL: fără program, available_days trebuie null';
  end if;
  raise notice 'CS4 PASS: categoria închisă rămâne (available_now=false), cheile = 321 + 4 noi';
end $$;

-- ── CS5 / CS6 / CS7: create_order ────────────────────────────────────────────
do $$
declare
  v_sess jsonb; v_sid uuid; v_res jsonb; v_hint text; v_refused boolean;
  v_n_before int; v_n_after int;
begin
  -- CS5: QR pe categoria închisă → refuz, nicio comandă.
  v_sess := public.open_table_session('tok_cs335_1');
  v_sid  := (v_sess->>'session_id')::uuid;
  select count(*) into v_n_before from public.orders where restaurant_id = '335b0000-0000-4000-8000-000000000001';
  v_refused := false; v_hint := null;
  begin
    perform public.create_order(
      '335b0000-0000-4000-8000-000000000001', 'qr',
      '335c0000-0000-4000-8000-000000000001', '335d0000-0000-4000-8000-000000000001', null,
      '[{"product_id":"335f0000-0000-4000-8000-000000000003","quantity":1},
        {"product_id":"335f0000-0000-4000-8000-000000000001","quantity":1}]'::jsonb,
      null, null, null, null, v_sid);
  exception when others then
    get stacked diagnostics v_hint := pg_exception_hint;
    v_refused := true;
  end;
  if not v_refused or v_hint is distinct from 'category_unavailable' then
    raise exception 'CS5 FAIL: QR pe categoria închisă: refuzat=%, hint=%', v_refused, v_hint;
  end if;
  select count(*) into v_n_after from public.orders where restaurant_id = '335b0000-0000-4000-8000-000000000001';
  if v_n_after is distinct from v_n_before then
    raise exception 'CS5 FAIL: refuzul a lăsat o comandă în urmă';
  end if;
  -- Control pozitiv: categoria deschisă + cea fără program trec pe QR.
  v_res := public.create_order(
    '335b0000-0000-4000-8000-000000000001', 'qr',
    '335c0000-0000-4000-8000-000000000001', '335d0000-0000-4000-8000-000000000001', null,
    '[{"product_id":"335f0000-0000-4000-8000-000000000002","quantity":1},
      {"product_id":"335f0000-0000-4000-8000-000000000003","quantity":1}]'::jsonb,
    null, null, null, null, v_sid);
  if (v_res->>'total')::numeric is distinct from 20.00 then
    raise exception 'CS5 FAIL: comanda pe categorii deschise trebuia acceptată (total %)', v_res->>'total';
  end if;
  raise notice 'CS5 PASS: QR refuzat pe categoria închisă (category_unavailable); deschisă acceptată';

  -- CS6: pickup se judecă la ora ridicării (local în UTC — fără DST).
  v_res := public.create_order(
    '335b0000-0000-4000-8000-000000000004', 'pickup', null, null, null,
    '[{"product_id":"335f0000-0000-4000-8000-000000000006","quantity":1}]'::jsonb,
    null, now() + interval '40 minutes', 'Ion CS', '0722335001', null);
  if (v_res->>'total')::numeric is distinct from 30.00 then
    raise exception 'CS6 FAIL: ridicarea în fereastră (+40m) trebuia acceptată';
  end if;
  v_refused := false; v_hint := null;
  begin
    perform public.create_order(
      '335b0000-0000-4000-8000-000000000004', 'pickup', null, null, null,
      '[{"product_id":"335f0000-0000-4000-8000-000000000007","quantity":1}]'::jsonb,
      null, now() + interval '40 minutes', 'Ana CS', '0722335002', null);
  exception when others then
    get stacked diagnostics v_hint := pg_exception_hint;
    v_refused := true;
  end;
  if not v_refused or v_hint is distinct from 'category_unavailable' then
    raise exception 'CS6 FAIL: ridicarea în afara ferestrei (deși acum e în ea): refuzat=%, hint=%', v_refused, v_hint;
  end if;
  raise notice 'CS6 PASS: pickup judecat la ora ridicării, nu la momentul comenzii';

  -- CS7: ospătarul comandă pe categoria închisă.
  perform set_config('request.jwt.claim.sub', '33500000-0000-4000-8000-000000000004', true);
  v_res := public.create_order(
    '335b0000-0000-4000-8000-000000000001', 'waiter', '335c0000-0000-4000-8000-000000000002', null, null,
    '[{"product_id":"335f0000-0000-4000-8000-000000000001","quantity":1}]'::jsonb,
    null, null, null, null, null);
  perform set_config('request.jwt.claim.sub', '', true);
  if (v_res->>'total')::numeric is distinct from 20.00 then
    raise exception 'CS7 FAIL: ospătarul trebuia să poată comanda din categoria închisă';
  end if;
  raise notice 'CS7 PASS: comanda de ospătar nu e blocată de program';
end $$;

-- ── CS10: create_order judecă în fusul localului comenzii ──────────────────
do $$
declare v_sess jsonb; v_sid uuid; v_res jsonb; v_hint text; v_refused boolean;
begin
  v_sess := public.open_table_session('tok_cs335_ny');
  v_sid  := (v_sess->>'session_id')::uuid;
  -- Închisă la ora NY (+ o linie deschisă înaintea ei: ora de perete calculată
  -- la PRIMA linie programată e refolosită, deci refuzul vine pe a doua).
  v_refused := false; v_hint := null;
  begin
    perform public.create_order(
      '335b0000-0000-4000-8000-000000000002', 'qr',
      '335c0000-0000-4000-8000-000000000003', '335d0000-0000-4000-8000-000000000003', null,
      '[{"product_id":"335f0000-0000-4000-8000-000000000009","quantity":1},
        {"product_id":"335f0000-0000-4000-8000-000000000008","quantity":1}]'::jsonb,
      null, null, null, null, v_sid);
  exception when others then
    get stacked diagnostics v_hint := pg_exception_hint;
    v_refused := true;
  end;
  if not v_refused or v_hint is distinct from 'category_unavailable' then
    raise exception 'CS10 FAIL: QR la NY pe categoria închisă (ora NY): refuzat=%, hint=%', v_refused, v_hint;
  end if;
  -- Control pozitiv: două linii din categoria deschisă la ora NY.
  v_res := public.create_order(
    '335b0000-0000-4000-8000-000000000002', 'qr',
    '335c0000-0000-4000-8000-000000000003', '335d0000-0000-4000-8000-000000000003', null,
    '[{"product_id":"335f0000-0000-4000-8000-000000000009","quantity":1},
      {"product_id":"335f0000-0000-4000-8000-00000000000a","quantity":1}]'::jsonb,
    null, null, null, null, v_sid);
  if (v_res->>'total')::numeric is distinct from 16.00 then
    raise exception 'CS10 FAIL: comanda la NY pe categoria deschisă trebuia acceptată (total %)', v_res->>'total';
  end if;
  raise notice 'CS10 PASS: create_order judecă la ora de perete a localului comenzii';
end $$;

-- ── CS8: cine poate schimba programul ────────────────────────────────────────
create function pg_temp.cs_try_update(p_role text, p_sub text) returns int
language plpgsql as $$
declare v_n int := -1;
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_sub, ''), true);
  perform set_config('request.jwt.claim.role', p_role, true);
  perform set_config('role', p_role, true);
  begin
    execute $q$update public.categories set available_from = '05:00', available_until = '06:00'
                where id = '335e0000-0000-4000-8000-000000000002'$q$;
    get diagnostics v_n = row_count;
  exception when insufficient_privilege then
    v_n := 0;
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  return v_n;
end $$;

do $$
declare v_n int; v_from time;
begin
  v_n := pg_temp.cs_try_update('anon', null);
  reset role;
  if v_n is distinct from 0 then
    raise exception 'CS8 FAIL: anon a schimbat programul (% rânduri)', v_n;
  end if;
  v_n := pg_temp.cs_try_update('authenticated', '33500000-0000-4000-8000-000000000004');
  reset role;
  if v_n is distinct from 0 then
    raise exception 'CS8 FAIL: ospătarul a schimbat programul (% rânduri)', v_n;
  end if;
  select available_from into v_from from public.categories where id = '335e0000-0000-4000-8000-000000000002';
  if v_from = time '05:00' then
    raise exception 'CS8 FAIL: programul a fost schimbat de un rol fără drept';
  end if;
  -- Control pozitiv: owner-ul îl schimbă.
  v_n := pg_temp.cs_try_update('authenticated', '33500000-0000-4000-8000-000000000001');
  reset role;
  if v_n is distinct from 1 then
    raise exception 'CS8 FAIL: owner-ul nu a putut schimba programul (% rânduri)', v_n;
  end if;
  raise notice 'CS8 PASS: anon și ospătarul nu schimbă programul; owner-ul da';
end $$;

-- ── CS9: suprafața ───────────────────────────────────────────────────────────
do $$
declare v1 text; v2 text; v_fn text; v_proc regprocedure; v_cfg text;
begin
  v1 := public.get_menu_version('335b0000-0000-4000-8000-000000000001');
  update public.categories set available_days = '{1,2,3}'
   where id = '335e0000-0000-4000-8000-000000000003';
  v2 := public.get_menu_version('335b0000-0000-4000-8000-000000000001');
  if v1 is null or v1 is not distinct from v2 then
    raise exception 'CS9 FAIL: get_menu_version nu se schimbă la o schimbare de program';
  end if;
  -- Doar fusul se schimbă → versiunea se schimbă (oaspetele reîncarcă și fusul).
  update public.restaurants set timezone = 'America/New_York'
   where id = '335b0000-0000-4000-8000-000000000001';
  v1 := public.get_menu_version('335b0000-0000-4000-8000-000000000001');
  update public.restaurants set timezone = 'Europe/Bucharest'
   where id = '335b0000-0000-4000-8000-000000000001';
  if v1 is null or v1 is not distinct from v2 then
    raise exception 'CS9 FAIL: get_menu_version nu se schimbă la o schimbare de fus';
  end if;
  v_fn := 'public.category_schedule_open(time,time,smallint[],timestamp)';
  if has_function_privilege('anon', v_fn::regprocedure, 'execute')
     or has_function_privilege('authenticated', v_fn::regprocedure, 'execute') then
    raise exception 'CS9 FAIL: % e apelabil de un rol client', v_fn;
  end if;
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'create_order') <> 1 then
    raise exception 'CS9 FAIL: create_order are mai multe semnături';
  end if;
  v_proc := 'public.create_order(uuid, text, uuid, uuid, text, jsonb, uuid, timestamptz, text, text, uuid)'::regprocedure;
  select lower(regexp_replace(coalesce(array_to_string(p.proconfig, ','), ''), '[[:space:]]+', '', 'g'))
    into v_cfg from pg_proc p where p.oid = v_proc;
  if not (select p.prosecdef from pg_proc p where p.oid = v_proc)
     or v_cfg !~ '(^|,)search_path=public,pg_temp(,|$)' then
    raise exception 'CS9 FAIL: create_order trebuie DEFINER cu public, pg_temp';
  end if;
  raise notice 'CS9 PASS: versiunea vede programul; helperii închiși; create_order neschimbat ca suprafață';
end $$;

rollback;
