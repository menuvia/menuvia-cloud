-- tests/sql/auto/338_top_products_average_ticket.sql
-- =============================================================================
-- C6C1–C6C10 — clichetul PERMANENT al mig 338 (lotul C6c): „Top produse” pe
-- VÂNZĂRI, cu opțiuni/extra și reducerea de comandă, și definiția UNICĂ a
-- bonului mediu. Rulează din tests/sql/auto/ (scripts/run-sql-auto.sh) pe
-- AMBELE medii; autonom, ROLLBACK la final. Comparațiile sunt `is distinct
-- from` (o mutație care dă NULL nu are voie să treacă).
--
--   C6C1  CANTITĂȚI: doar comenzile `paid` din fereastră (pe paid_at); o comandă
--         `served` (deschisă), una plătită în AFARA ferestrei și una `closed`
--         istorică pe un local cu bani NU intră; produsul șters (product_id
--         NULL) e grupat pe nume. [PICĂ: filtrul vechi `status <> 'cancelled'`;
--         fereastra pe created_at; `closed` admis și pe localul cu bani]
--   C6C2  VALOAREA LINIEI: item_total (cu extra) × factorul de reducere
--         total/subtotal — Pizza = 38 × 0,9 + 30 = 64,20 (nu 60, nu 68).
--         [PICĂ: `unit_price_snapshot × quantity`; factorul scos]
--   C6C3  RECONCILIERE: suma topului complet = venitul din get_average_ticket =
--         `total_revenue` din get_daily_payments_by_method pe același interval.
--         Plus REST DE ROTUNJIRE (local separat): 3 produse distincte de 1 leu
--         cu 1 leu reducere → 0,67 + 0,67 + 0,66 = 2,00 (cenții rămași merg pe
--         cheia de produs, deterministic), nu 0,67 × 3 = 2,01; control fără
--         reducere: fiecare produs exact 1,00. [PICĂ: rotunjirea per produs]
--   C6C4  BON MEDIU: comenzi plătite DISTINCTE (comanda cu split are două rânduri
--         în registru), comanda deschisă NU intră: 103,20 / 2 = 51,60.
--         [PICĂ: `count(*)` pe rândurile registrului (= 34,40); împărțirea la
--         toate comenzile create în fereastră (formula veche din Statistici)]
--   C6C5  FEREASTRA bonului mediu: zi românească, ambele capete INCLUSIVE —
--         încasarea de la 23:59:30 în ultima zi intră, cea de la 00:30 a zilei
--         următoare nu.
--   C6C6  LOCAL FĂRĂ BANI (growth): cantitățile din comenzile `closed` intră,
--         `revenue` e NULL pe fiecare rând; bonul mediu = 0 comenzi, NULL.
--         Plus DOWNGRADE pe localul cu bani: banii dispar (revenue NULL, 0
--         comenzi). [PICĂ: coloana `revenue` fără gate; `closed` ignorat pe
--         Planurile 1/2]
--   C6C7  SUB RLS (rolul REAL `authenticated`): owner-ul vede (control
--         POZITIV), un cont fără apartenență primește 0 rânduri / 0 comenzi.
--         [PICĂ: funcțiile promovate la DEFINER]
--   C6C8  SORTARE și LIMITĂ: `quantity` vs `revenue`; limita e plafonată la
--         [1, 100]; pe localul fără bani sortarea pe venit cade pe cantitate.
--   C6C9  CATALOG: o singură semnătură fiecare, INVOKER, `pg_temp`, anon fără
--         EXECUTE, authenticated cu EXECUTE; bonul mediu derivă din
--         `v_order_payment_methods`; topul valorează pe item_total cu factorul.
--   C6C10 „BON MEDIU” PER OSPĂTAR (report_by_waiter): aceeași definiție ca
--         get_average_ticket — 51,60 pe comenzile fără ospătar (nu 104,64 =
--         toate comenzile create, deschise incluse), rândul unui ospătar cu
--         încasări pe comenzi create ÎNAINTE de fereastră există (FULL JOIN),
--         media ponderată a rândurilor = get_average_ticket; growth → 0.
--         [PICĂ: formula din 122 (sum(total)/count pe comenzile create)]
-- Mutații dovedite pe replay (au picat, apoi restaurate) — vezi corpul PR-ului.
-- =============================================================================

begin;

-- ── Fixture ──────────────────────────────────────────────────────────────────
insert into auth.users (id, email) values
  ('33800000-0000-4000-8000-0000000000a1', 'c6c-owner@c6c.test'),
  ('33800000-0000-4000-8000-0000000000a2', 'c6c-growth@c6c.test'),
  ('33800000-0000-4000-8000-0000000000a3', 'c6c-stranger@c6c.test');
update public.profiles set plan = 'enterprise' where id = '33800000-0000-4000-8000-0000000000a1';
update public.profiles set plan = 'growth'     where id = '33800000-0000-4000-8000-0000000000a2';

insert into public.restaurants (id, owner_id, name, slug, city, is_active) values
  ('33800000-0000-4000-8000-000000000001', '33800000-0000-4000-8000-0000000000a1',
   'C6C Bistro', 'c6c-bistro', 'Cluj', true),
  ('33800000-0000-4000-8000-000000000002', '33800000-0000-4000-8000-0000000000a2',
   'C6C Growth', 'c6c-growth', 'Cluj', true);

insert into public.products (id, restaurant_id, name, price, is_active) values
  ('33800000-0000-4000-8000-0000000000b1', '33800000-0000-4000-8000-000000000001', 'Pizza', 30, true),
  ('33800000-0000-4000-8000-0000000000b2', '33800000-0000-4000-8000-000000000001', 'Supă', 15, true),
  ('33800000-0000-4000-8000-0000000000b3', '33800000-0000-4000-8000-000000000002', 'Clătite', 20, true);

-- Localul cu bani. Fereastra de test: 10–11 martie 2026 (ziua românească).
--   A  plătită 10 mar: Pizza ×1 cu extra (38) + Supă ×2 (30) → 68, reducere 6,80
--      → total 61,20; split în registru 30 cash + 31,20 card.
--   B  plătită 11 mar 23:59:30: Pizza ×1 (30) + „Vin pahar” ×1 (produs ȘTERS,
--      12) → 42.
--   C  `served` (DESCHISĂ), creată 10 mar: Pizza ×5 — nu e vânzare.
--   D  plătită 12 mar 00:30 (în AFARA ferestrei): Pizza ×7.
--   E  `closed` istorică, creată 10 mar (inserată pe growth: 264 respinge
--      `closed` pe planul cu bon): Supă ×4 — nu intră cât localul are bani.
insert into public.orders (id, restaurant_id, source, status, payment_method, paid_amount,
                           discount_type, discount_value, created_at, paid_at) values
  ('33800000-0000-4000-8000-0000000000d1', '33800000-0000-4000-8000-000000000001',
   'waiter', 'paid', 'other', 61.20, 'amount', 6.80, '2026-03-10 11:00:00+02', '2026-03-10 12:30:00+02'),
  ('33800000-0000-4000-8000-0000000000d2', '33800000-0000-4000-8000-000000000001',
   'waiter', 'paid', 'cash', 42, null, null, '2026-03-11 20:00:00+02', '2026-03-11 23:59:30+02'),
  ('33800000-0000-4000-8000-0000000000d3', '33800000-0000-4000-8000-000000000001',
   'waiter', 'served', null, null, null, null, '2026-03-10 13:00:00+02', null),
  ('33800000-0000-4000-8000-0000000000d4', '33800000-0000-4000-8000-000000000001',
   'waiter', 'paid', 'cash', 210, null, null, '2026-03-11 23:00:00+02', '2026-03-12 00:30:00+02');

insert into public.order_items (order_id, product_id, product_name_snapshot, quantity, unit_price_snapshot, item_total) values
  ('33800000-0000-4000-8000-0000000000d1', '33800000-0000-4000-8000-0000000000b1', 'Pizza',     1, 30, 38),
  ('33800000-0000-4000-8000-0000000000d1', '33800000-0000-4000-8000-0000000000b2', 'Supă',      2, 15, 30),
  ('33800000-0000-4000-8000-0000000000d2', '33800000-0000-4000-8000-0000000000b1', 'Pizza',     1, 30, 30),
  ('33800000-0000-4000-8000-0000000000d2', null,                                   'Vin pahar', 1, 12, 12),
  ('33800000-0000-4000-8000-0000000000d3', '33800000-0000-4000-8000-0000000000b1', 'Pizza',     5, 30, 150),
  ('33800000-0000-4000-8000-0000000000d4', '33800000-0000-4000-8000-0000000000b1', 'Pizza',     7, 30, 210);

insert into public.order_payments (order_id, amount, method) values
  ('33800000-0000-4000-8000-0000000000d1', 30.00, 'cash'),
  ('33800000-0000-4000-8000-0000000000d1', 31.20, 'card_pos');

-- E: comanda `closed` istorică (pe growth, apoi înapoi pe enterprise).
update public.profiles set plan = 'growth' where id = '33800000-0000-4000-8000-0000000000a1';
insert into public.orders (id, restaurant_id, source, status, created_at) values
  ('33800000-0000-4000-8000-0000000000d5', '33800000-0000-4000-8000-000000000001',
   'waiter', 'closed', '2026-03-10 14:00:00+02');
insert into public.order_items (order_id, product_id, product_name_snapshot, quantity, unit_price_snapshot, item_total) values
  ('33800000-0000-4000-8000-0000000000d5', '33800000-0000-4000-8000-0000000000b2', 'Supă', 4, 15, 60);
update public.profiles set plan = 'enterprise' where id = '33800000-0000-4000-8000-0000000000a1';

-- Localul fără bani: o comandă `closed` (Clătite ×3) și una `served` (×9).
insert into public.orders (id, restaurant_id, source, status, created_at) values
  ('33800000-0000-4000-8000-0000000000e1', '33800000-0000-4000-8000-000000000002',
   'waiter', 'closed', '2026-03-10 15:00:00+02'),
  ('33800000-0000-4000-8000-0000000000e2', '33800000-0000-4000-8000-000000000002',
   'waiter', 'served', '2026-03-10 16:00:00+02');
insert into public.order_items (order_id, product_id, product_name_snapshot, quantity, unit_price_snapshot, item_total) values
  ('33800000-0000-4000-8000-0000000000e1', '33800000-0000-4000-8000-0000000000b3', 'Clătite', 3, 20, 60),
  ('33800000-0000-4000-8000-0000000000e2', '33800000-0000-4000-8000-0000000000b3', 'Clătite', 9, 20, 180);

-- Precondiție (fixtura nu e vacuă): totalul A a fost scalat de trigger-ul de
-- reducere (031), iar E chiar e `closed`.
do $$
declare v_total numeric;
begin
  select total into v_total from public.orders where id = '33800000-0000-4000-8000-0000000000d1';
  if v_total is distinct from 61.20 then
    raise exception 'C6C fixture: totalul comenzii A e % (aștept 61,20 — reducerea nu s-a aplicat)', v_total; end if;
  if not exists (select 1 from public.orders where id = '33800000-0000-4000-8000-0000000000d5' and status = 'closed') then
    raise exception 'C6C fixture: comanda E nu e closed'; end if;
end $$;

-- Fereastra de test (instante): 10 mar 00:00 – 11 mar 23:59:59.999 ora României.
create temp table c6c_win as
select timestamptz '2026-03-10 00:00:00+02' as f, timestamptz '2026-03-11 23:59:59.999+02' as t;

-- ── C6C1: cantitățile ────────────────────────────────────────────────────────
do $$
declare v_q bigint; v_n int; v_o bigint;
begin
  select count(*) into v_n
    from public.get_top_products('33800000-0000-4000-8000-000000000001', (select f from c6c_win), (select t from c6c_win), 100);
  if v_n is distinct from 3 then
    raise exception 'C6C1 FAIL: % produse în top (aștept 3: Pizza, Supă, Vin pahar)', v_n; end if;

  select quantity, order_count into v_q, v_o
    from public.get_top_products('33800000-0000-4000-8000-000000000001', (select f from c6c_win), (select t from c6c_win), 100)
   where product_name = 'Pizza';
  if v_q is distinct from 2::bigint or v_o is distinct from 2::bigint then
    raise exception 'C6C1 FAIL: Pizza = % buc. în % comenzi (aștept 2 în 2 — comanda deschisă C și cea din afara ferestrei D nu sunt vânzări)', v_q, v_o; end if;

  select quantity into v_q
    from public.get_top_products('33800000-0000-4000-8000-000000000001', (select f from c6c_win), (select t from c6c_win), 100)
   where product_name = 'Supă';
  if v_q is distinct from 2::bigint then
    raise exception 'C6C1 FAIL: Supă = % buc. (aștept 2 — comanda closed istorică E nu e vânzare pe localul cu bani)', v_q; end if;

  select quantity into v_q
    from public.get_top_products('33800000-0000-4000-8000-000000000001', (select f from c6c_win), (select t from c6c_win), 100)
   where product_name = 'Vin pahar' and product_id is null;
  if v_q is distinct from 1::bigint then
    raise exception 'C6C1 FAIL: produsul șters „Vin pahar” = % (aștept 1, grupat pe nume)', v_q; end if;
  raise notice 'C6C1 OK: doar vânzările plătite din fereastră; produsul șters pe nume';
end $$;

-- ── C6C2: valoarea liniei (extra + reducere) ─────────────────────────────────
do $$
declare v_p numeric; v_s numeric; v_v numeric;
begin
  select revenue into v_p from public.get_top_products('33800000-0000-4000-8000-000000000001', (select f from c6c_win), (select t from c6c_win), 100) where product_name = 'Pizza';
  select revenue into v_s from public.get_top_products('33800000-0000-4000-8000-000000000001', (select f from c6c_win), (select t from c6c_win), 100) where product_name = 'Supă';
  select revenue into v_v from public.get_top_products('33800000-0000-4000-8000-000000000001', (select f from c6c_win), (select t from c6c_win), 100) where product_name = 'Vin pahar';
  if v_p is distinct from 64.20 then
    raise exception 'C6C2 FAIL: Pizza = % lei (aștept 64,20 = 38 × 0,9 + 30: extra inclus, reducerea aplicată)', v_p; end if;
  if v_s is distinct from 27.00 then
    raise exception 'C6C2 FAIL: Supă = % lei (aștept 27,00 = 30 × 0,9)', v_s; end if;
  if v_v is distinct from 12.00 then
    raise exception 'C6C2 FAIL: Vin pahar = % lei (aștept 12,00, comandă fără reducere)', v_v; end if;
  raise notice 'C6C2 OK: item_total × factorul de reducere';
end $$;

-- ── C6C3: reconcilierea cu banii încasați ────────────────────────────────────
do $$
declare v_top numeric; v_avg_rev numeric; v_daily numeric;
begin
  select sum(revenue) into v_top
    from public.get_top_products('33800000-0000-4000-8000-000000000001', (select f from c6c_win), (select t from c6c_win), 100);
  select revenue into v_avg_rev
    from public.get_average_ticket('33800000-0000-4000-8000-000000000001', '2026-03-10', '2026-03-11');
  select sum(total_revenue) into v_daily
    from public.get_daily_payments_by_method('33800000-0000-4000-8000-000000000001', '2026-03-10', '2026-03-11');
  if v_top is distinct from 103.20 or v_avg_rev is distinct from 103.20 or v_daily is distinct from 103.20 then
    raise exception 'C6C3 FAIL: top=% / bon mediu=% / defalcare=% (aștept 103,20 peste tot)', v_top, v_avg_rev, v_daily; end if;
  raise notice 'C6C3 OK: topul complet închide cu venitul încasat';
end $$;

-- C6C3b: restul de rotunjire. Local separat (owner propriu — 131 limitează
-- restaurantele per cont), ca restul fixturii să rămână neatins.
insert into auth.users (id, email) values
  ('33800000-0000-4000-8000-0000000000a4', 'c6c-cents@c6c.test');
update public.profiles set plan = 'enterprise' where id = '33800000-0000-4000-8000-0000000000a4';
insert into public.restaurants (id, owner_id, name, slug, city, is_active) values
  ('33800000-0000-4000-8000-000000000003', '33800000-0000-4000-8000-0000000000a4',
   'C6C Cenți', 'c6c-centi', 'Cluj', true);
insert into public.products (id, restaurant_id, name, price, is_active) values
  ('33800000-0000-4000-8000-0000000000c1', '33800000-0000-4000-8000-000000000003', 'Apă',    1, true),
  ('33800000-0000-4000-8000-0000000000c2', '33800000-0000-4000-8000-000000000003', 'Covrig', 1, true),
  ('33800000-0000-4000-8000-0000000000c3', '33800000-0000-4000-8000-000000000003', 'Mentă',  1, true);
-- F: plătită 10 mar, 3 × 1 leu, reducere 1 leu → 2,00. G: plătită 12 mar,
-- aceleași 3 produse FĂRĂ reducere → 3,00 (controlul).
insert into public.orders (id, restaurant_id, source, status, payment_method, paid_amount,
                           discount_type, discount_value, created_at, paid_at) values
  ('33800000-0000-4000-8000-0000000000f1', '33800000-0000-4000-8000-000000000003',
   'waiter', 'paid', 'cash', 2.00, 'amount', 1.00, '2026-03-10 11:00:00+02', '2026-03-10 12:00:00+02'),
  ('33800000-0000-4000-8000-0000000000f2', '33800000-0000-4000-8000-000000000003',
   'waiter', 'paid', 'cash', 3.00, null, null, '2026-03-12 11:00:00+02', '2026-03-12 12:00:00+02');
insert into public.order_items (order_id, product_id, product_name_snapshot, quantity, unit_price_snapshot, item_total) values
  ('33800000-0000-4000-8000-0000000000f1', '33800000-0000-4000-8000-0000000000c1', 'Apă',    1, 1, 1),
  ('33800000-0000-4000-8000-0000000000f1', '33800000-0000-4000-8000-0000000000c2', 'Covrig', 1, 1, 1),
  ('33800000-0000-4000-8000-0000000000f1', '33800000-0000-4000-8000-0000000000c3', 'Mentă',  1, 1, 1),
  ('33800000-0000-4000-8000-0000000000f2', '33800000-0000-4000-8000-0000000000c1', 'Apă',    1, 1, 1),
  ('33800000-0000-4000-8000-0000000000f2', '33800000-0000-4000-8000-0000000000c2', 'Covrig', 1, 1, 1),
  ('33800000-0000-4000-8000-0000000000f2', '33800000-0000-4000-8000-0000000000c3', 'Mentă',  1, 1, 1);

do $$
declare v_total numeric; v_top numeric; v_avg numeric; v_n int; v_a numeric; v_c numeric; v_m numeric;
begin
  select total into v_total from public.orders where id = '33800000-0000-4000-8000-0000000000f1';
  if v_total is distinct from 2.00 then
    raise exception 'C6C3b fixture: totalul comenzii F e % (aștept 2,00)', v_total; end if;

  -- Controlul FĂRĂ reducere (12 mar): fiecare produs exact 1,00, total 3,00.
  select count(*), sum(revenue) into v_n, v_top
    from public.get_top_products('33800000-0000-4000-8000-000000000003',
           timestamptz '2026-03-12 00:00:00+02', timestamptz '2026-03-12 23:59:59.999+02', 100);
  if v_n is distinct from 3 or v_top is distinct from 3.00 or exists (
       select 1 from public.get_top_products('33800000-0000-4000-8000-000000000003',
           timestamptz '2026-03-12 00:00:00+02', timestamptz '2026-03-12 23:59:59.999+02', 100)
        where revenue is distinct from 1.00) then
    raise exception 'C6C3b FAIL (control): % produse, total % (aștept 3 × 1,00 fără reducere)', v_n, v_top; end if;

  -- Comanda cu reducere (10 mar): restul de 2 cenți pe cheile cele mai mici.
  select sum(revenue) into v_top
    from public.get_top_products('33800000-0000-4000-8000-000000000003',
           timestamptz '2026-03-10 00:00:00+02', timestamptz '2026-03-10 23:59:59.999+02', 100);
  select revenue into v_avg
    from public.get_average_ticket('33800000-0000-4000-8000-000000000003', '2026-03-10', '2026-03-10');
  if v_top is distinct from 2.00 or v_avg is distinct from 2.00 then
    raise exception 'C6C3b FAIL: top=% / încasat=% (aștept 2,00 amândouă — rotunjirea per produs dă 2,01)', v_top, v_avg; end if;
  select max(revenue) filter (where product_name = 'Apă'),
         max(revenue) filter (where product_name = 'Covrig'),
         max(revenue) filter (where product_name = 'Mentă')
    into v_a, v_c, v_m
    from public.get_top_products('33800000-0000-4000-8000-000000000003',
           timestamptz '2026-03-10 00:00:00+02', timestamptz '2026-03-10 23:59:59.999+02', 100);
  if v_a is distinct from 0.67 or v_c is distinct from 0.67 or v_m is distinct from 0.66 then
    raise exception 'C6C3b FAIL: Apă=% Covrig=% Mentă=% (aștept 0,67/0,67/0,66 — restul pe cheia de produs)', v_a, v_c, v_m; end if;

  -- Peste ambele zile: topul complet = încasat (5,00), cu LIMIT 1 aplicat
  -- DUPĂ alocare (primul rând are 1,67, nu o valoare re-rotunjită).
  select sum(revenue) into v_top
    from public.get_top_products('33800000-0000-4000-8000-000000000003',
           timestamptz '2026-03-10 00:00:00+02', timestamptz '2026-03-12 23:59:59.999+02', 100);
  if v_top is distinct from 5.00 then
    raise exception 'C6C3b FAIL: topul pe 10–12 mar = % (aștept 5,00)', v_top; end if;
  select revenue into v_a
    from public.get_top_products('33800000-0000-4000-8000-000000000003',
           timestamptz '2026-03-10 00:00:00+02', timestamptz '2026-03-12 23:59:59.999+02', 1, 'revenue');
  if v_a is distinct from 1.67 then
    raise exception 'C6C3b FAIL: primul produs pe venit cu limit 1 = % (aștept 1,67)', v_a; end if;
  raise notice 'C6C3b OK: restul de rotunjire alocat pe cenți, topul închide cu încasatul';
end $$;

-- ── C6C4 + C6C5: bonul mediu și fereastra lui ────────────────────────────────
do $$
declare v_n bigint; v_a numeric; v_rows int;
begin
  select count(*) into v_rows
    from public.get_average_ticket('33800000-0000-4000-8000-000000000001', '2026-03-10', '2026-03-11');
  if v_rows <> 1 then
    raise exception 'C6C4 FAIL: % rânduri (aștept mereu exact 1)', v_rows; end if;
  select paid_orders, avg_ticket into v_n, v_a
    from public.get_average_ticket('33800000-0000-4000-8000-000000000001', '2026-03-10', '2026-03-11');
  if v_n is distinct from 2::bigint or v_a is distinct from 51.60 then
    raise exception 'C6C4 FAIL: % comenzi, bon mediu % (aștept 2 comenzi DISTINCTE, 51,60)', v_n, v_a; end if;
  raise notice 'C6C4 OK: 103,20 / 2 comenzi plătite = 51,60';

  -- Ultima zi singură: B (23:59:30) intră, D (00:30 a doua zi) nu.
  select paid_orders, avg_ticket into v_n, v_a
    from public.get_average_ticket('33800000-0000-4000-8000-000000000001', '2026-03-11', '2026-03-11');
  if v_n is distinct from 1::bigint or v_a is distinct from 42.00 then
    raise exception 'C6C5 FAIL: 11 mar = % comenzi, %', v_n, v_a; end if;
  select paid_orders, avg_ticket into v_n, v_a
    from public.get_average_ticket('33800000-0000-4000-8000-000000000001', '2026-03-12', '2026-03-12');
  if v_n is distinct from 1::bigint or v_a is distinct from 210.00 then
    raise exception 'C6C5 FAIL: 12 mar = % comenzi, % (încasarea de la 00:30 e pe ziua românească 12)', v_n, v_a; end if;
  -- Zi fără încasări: 0 comenzi, bon mediu NULL (nu 0, nu eroare).
  select paid_orders, avg_ticket into v_n, v_a
    from public.get_average_ticket('33800000-0000-4000-8000-000000000001', '2026-03-01', '2026-03-01');
  if v_n is distinct from 0::bigint or v_a is not null then
    raise exception 'C6C5 FAIL: zi goală = % comenzi, % (aștept 0, NULL)', v_n, v_a; end if;
  raise notice 'C6C5 OK: fereastra pe ziua românească, inclusivă; zi goală = NULL';
end $$;

-- ── C6C6: local fără bani + downgrade ────────────────────────────────────────
do $$
declare v_q bigint; v_r numeric; v_n int; v_c bigint; v_a numeric;
begin
  select quantity, revenue into v_q, v_r
    from public.get_top_products('33800000-0000-4000-8000-000000000002', (select f from c6c_win), (select t from c6c_win), 100);
  if v_q is distinct from 3::bigint then
    raise exception 'C6C6 FAIL: growth — Clătite = % buc. (aștept 3: closed intră, served nu)', v_q; end if;
  if v_r is not null then
    raise exception 'C6C6 FAIL: growth — revenue = % (banii sunt doar pe planul cu bon)', v_r; end if;
  select paid_orders, avg_ticket into v_c, v_a
    from public.get_average_ticket('33800000-0000-4000-8000-000000000002', '2026-03-10', '2026-03-11');
  if v_c is distinct from 0::bigint or v_a is not null then
    raise exception 'C6C6 FAIL: growth — bon mediu % pe % comenzi', v_a, v_c; end if;

  -- DOWNGRADE pe localul cu bani: venitul dispare, `closed`-ul istoric (E) intră.
  update public.profiles set plan = 'growth' where id = '33800000-0000-4000-8000-0000000000a1';
  select count(*) into v_n
    from public.get_top_products('33800000-0000-4000-8000-000000000001', (select f from c6c_win), (select t from c6c_win), 100)
   where revenue is not null;
  if v_n <> 0 then
    raise exception 'C6C6 FAIL: după downgrade % rânduri cu bani', v_n; end if;
  select quantity into v_q
    from public.get_top_products('33800000-0000-4000-8000-000000000001', (select f from c6c_win), (select t from c6c_win), 100)
   where product_name = 'Supă';
  if v_q is distinct from 6::bigint then
    raise exception 'C6C6 FAIL: după downgrade Supă = % (aștept 6 = 2 plătite + 4 din closed)', v_q; end if;
  select paid_orders into v_c
    from public.get_average_ticket('33800000-0000-4000-8000-000000000001', '2026-03-10', '2026-03-11');
  if v_c is distinct from 0::bigint then
    raise exception 'C6C6 FAIL: după downgrade bonul mediu vede % comenzi (gate-ul fiscal moștenit e mort)', v_c; end if;
  update public.profiles set plan = 'enterprise' where id = '33800000-0000-4000-8000-0000000000a1';
  raise notice 'C6C6 OK: Planurile 1/2 au cantități fără bani; downgrade-ul ascunde banii';
end $$;

-- ── C6C7: sub RLS ────────────────────────────────────────────────────────────
create function pg_temp.c6c_as(p_uid text, p_sql text) returns bigint
language plpgsql as $$
declare v bigint;
begin
  perform set_config('request.jwt.claim.sub', p_uid, true);
  perform set_config('role', 'authenticated', true);
  execute p_sql into v;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  return v;
end $$;

do $$
declare v_owner bigint; v_stranger bigint; v_ao bigint; v_as bigint;
  q_top text := $q$select count(*) from public.get_top_products('33800000-0000-4000-8000-000000000001', '2026-03-10 00:00:00+02', '2026-03-11 23:59:59.999+02', 100)$q$;
  q_avg text := $q$select paid_orders from public.get_average_ticket('33800000-0000-4000-8000-000000000001', '2026-03-10', '2026-03-11')$q$;
begin
  v_owner    := pg_temp.c6c_as('33800000-0000-4000-8000-0000000000a1', q_top);
  v_stranger := pg_temp.c6c_as('33800000-0000-4000-8000-0000000000a3', q_top);
  v_ao       := pg_temp.c6c_as('33800000-0000-4000-8000-0000000000a1', q_avg);
  v_as       := pg_temp.c6c_as('33800000-0000-4000-8000-0000000000a3', q_avg);
  if v_owner is distinct from 3::bigint or v_ao is distinct from 2::bigint then
    raise exception 'C6C7 FAIL: control pozitiv — owner-ul vede % produse / % comenzi (aștept 3 / 2)', v_owner, v_ao; end if;
  if v_stranger is distinct from 0::bigint or v_as is distinct from 0::bigint then
    raise exception 'C6C7 FAIL: un cont fără apartenență vede % produse / % comenzi', v_stranger, v_as; end if;
  raise notice 'C6C7 OK: RLS-ul decide (owner da, străin nu)';
end $$;

-- ── C6C8: sortare și limită ──────────────────────────────────────────────────
do $$
declare v_first text; v_n int;
begin
  -- Pe cantitate: Pizza 2 / Supă 2 → departajare pe valoare (64,20 > 27).
  select product_name into v_first
    from public.get_top_products('33800000-0000-4000-8000-000000000001', (select f from c6c_win), (select t from c6c_win), 1, 'quantity');
  if v_first is distinct from 'Pizza' then
    raise exception 'C6C8 FAIL: primul pe cantitate = %', v_first; end if;
  -- Pe venit: Vin pahar (12) e ultimul, nu primul.
  select string_agg(product_name, ',') into v_first
    from public.get_top_products('33800000-0000-4000-8000-000000000001', (select f from c6c_win), (select t from c6c_win), 100, 'revenue');
  if v_first is distinct from 'Pizza,Supă,Vin pahar' then
    raise exception 'C6C8 FAIL: ordinea pe venit = %', v_first; end if;
  select count(*) into v_n
    from public.get_top_products('33800000-0000-4000-8000-000000000001', (select f from c6c_win), (select t from c6c_win), 0);
  if v_n <> 1 then raise exception 'C6C8 FAIL: limita 0 nu e plafonată la 1 (% rânduri)', v_n; end if;
  select count(*) into v_n
    from public.get_top_products('33800000-0000-4000-8000-000000000001', (select f from c6c_win), (select t from c6c_win), null);
  if v_n <> 3 then raise exception 'C6C8 FAIL: limita NULL = % rânduri (implicit 10)', v_n; end if;
  -- Pe localul fără bani sortarea pe venit nu aruncă și cade pe cantitate.
  select count(*) into v_n
    from public.get_top_products('33800000-0000-4000-8000-000000000002', (select f from c6c_win), (select t from c6c_win), 10, 'revenue');
  if v_n <> 1 then raise exception 'C6C8 FAIL: growth + sortare pe venit = % rânduri', v_n; end if;
  raise notice 'C6C8 OK: sortare, departajare, limită plafonată';
end $$;

-- ── C6C9: catalogul ──────────────────────────────────────────────────────────
do $$
declare v_name text; v_n int; v_oid oid; v_sec boolean; v_cfg text; v_src text;
begin
  foreach v_name in array array['get_top_products', 'get_average_ticket'] loop
    select count(*) into v_n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = v_name;
    if v_n <> 1 then raise exception 'C6C9 FAIL: % are % semnături', v_name, v_n; end if;
    select p.oid, p.prosecdef, array_to_string(p.proconfig, ','), p.prosrc
      into v_oid, v_sec, v_cfg, v_src
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = v_name;
    -- INVOKER: suita rulează ca postgres (ocolește RLS), deci doar C6C7 și
    -- catalogul văd o promovare la DEFINER.
    if v_sec then raise exception 'C6C9 FAIL: % e SECURITY DEFINER', v_name; end if;
    if v_cfg is null or position('pg_temp' in v_cfg) = 0 then
      raise exception 'C6C9 FAIL: % fără pg_temp', v_name; end if;
    if has_function_privilege('anon', v_oid, 'EXECUTE') then
      raise exception 'C6C9 FAIL: anon poate executa %', v_name; end if;
    if not has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'C6C9 FAIL: authenticated nu poate executa %', v_name; end if;
  end loop;

  select p.prosrc into v_src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'get_average_ticket';
  if position('v_order_payment_methods' in v_src) = 0 then
    raise exception 'C6C9 FAIL: bonul mediu nu mai derivă din sursa unică'; end if;
  if position('count(distinct m.order_id)' in v_src) = 0 then
    raise exception 'C6C9 FAIL: bonul mediu nu mai numără comenzi DISTINCTE'; end if;

  select p.prosrc into v_src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'get_top_products';
  if position('restaurant_has_feature' in v_src) = 0 then
    raise exception 'C6C9 FAIL: topul a pierdut gate-ul banilor'; end if;
  if position('nullif(su.subtotal, 0)' in v_src) = 0 then
    raise exception 'C6C9 FAIL: topul a pierdut factorul de reducere'; end if;
  raise notice 'C6C9 OK: catalogul ține';
end $$;

-- ── C6C10: „Bon mediu” per ospătar = definiția unică ─────────────────────────
-- F: comandă creată ÎNAINTE de fereastră (9 mar), încasată în ea (10 mar 10:00),
-- servită de owner → rând propriu cu order_count 0 și bon mediu 20,00.
insert into public.orders (id, restaurant_id, source, status, payment_method, paid_amount,
                           served_by, created_at, paid_at) values
  ('33800000-0000-4000-8000-0000000000d6', '33800000-0000-4000-8000-000000000001',
   'waiter', 'paid', 'cash', 20, '33800000-0000-4000-8000-0000000000a1',
   '2026-03-09 12:00:00+02', '2026-03-10 10:00:00+02');
insert into public.order_items (order_id, product_id, product_name_snapshot, quantity, unit_price_snapshot, item_total) values
  ('33800000-0000-4000-8000-0000000000d6', '33800000-0000-4000-8000-0000000000b2', 'Supă', 1, 20, 20);

do $$
declare v_qr numeric; v_qr_n bigint; v_w numeric; v_w_n bigint; v_w_rows int;
        v_weighted numeric; v_avg numeric; v_g numeric; v_g_n bigint;
begin
  perform set_config('request.jwt.claim.sub', '33800000-0000-4000-8000-0000000000a1', true);

  -- Comenzile fără ospătar: A + B plătite în fereastră (C deschisă, D și E nu
  -- sunt încasări în fereastră) → 103,20 / 2.
  select avg_ticket, order_count into v_qr, v_qr_n
    from public.report_by_waiter('33800000-0000-4000-8000-000000000001', (select f from c6c_win), (select t from c6c_win))
   where waiter_id is null;
  if v_qr_n is distinct from 5::bigint then
    raise exception 'C6C10 FAIL: order_count pe comenzile fără ospătar = % (aștept 5, neschimbat față de 122)', v_qr_n; end if;
  if v_qr is distinct from 51.60 then
    raise exception 'C6C10 FAIL: bon mediu fără ospătar = % (aștept 51,60 = 103,20 / 2 plătite, ca get_average_ticket)', v_qr; end if;

  -- Ospătarul cu încasare pe comandă creată înainte de fereastră.
  select count(*) into v_w_rows
    from public.report_by_waiter('33800000-0000-4000-8000-000000000001', (select f from c6c_win), (select t from c6c_win))
   where waiter_id = '33800000-0000-4000-8000-0000000000a1';
  if v_w_rows <> 1 then
    raise exception 'C6C10 FAIL: ospătarul cu încasări în fereastră are % rânduri (aștept 1 — banii lui nu dispar)', v_w_rows; end if;
  select avg_ticket, order_count into v_w, v_w_n
    from public.report_by_waiter('33800000-0000-4000-8000-000000000001', (select f from c6c_win), (select t from c6c_win))
   where waiter_id = '33800000-0000-4000-8000-0000000000a1';
  if v_w is distinct from 20.00 or v_w_n is distinct from 0::bigint then
    raise exception 'C6C10 FAIL: ospătarul = bon mediu % / % comenzi create (aștept 20,00 / 0)', v_w, v_w_n; end if;

  -- Reconcilierea: media ponderată a rândurilor = cardul (get_average_ticket).
  select round((51.60 * 2 + 20.00) / 3, 2) into v_weighted;
  select avg_ticket into v_avg
    from public.get_average_ticket('33800000-0000-4000-8000-000000000001', '2026-03-10', '2026-03-11');
  if v_avg is distinct from v_weighted then
    raise exception 'C6C10 FAIL: cardul = %, media ponderată a ospătarilor = %', v_avg, v_weighted; end if;

  -- Localul fără bani: structura rămâne, bonul mediu = 0 (gate, ca 122).
  perform set_config('request.jwt.claim.sub', '33800000-0000-4000-8000-0000000000a2', true);
  select avg_ticket, order_count into v_g, v_g_n
    from public.report_by_waiter('33800000-0000-4000-8000-000000000002', (select f from c6c_win), (select t from c6c_win));
  if v_g_n is distinct from 2::bigint or v_g is distinct from 0::numeric then
    raise exception 'C6C10 FAIL: growth = % comenzi, bon mediu % (aștept 2 / 0)', v_g_n, v_g; end if;
  perform set_config('request.jwt.claim.sub', '', true);
  raise notice 'C6C10 OK: bonul mediu per ospătar folosește definiția unică';
end $$;

rollback;
