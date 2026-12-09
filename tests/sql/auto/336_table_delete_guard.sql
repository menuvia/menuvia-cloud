-- tests/sql/auto/336_table_delete_guard.sql
-- =============================================================================
-- TD1–TD8 — clichetul PERMANENT al mig 336 (lotul C5c): ștergerea unei mese
-- FOLOSITE e refuzată în DATE (hint `table_in_use`, DETAIL = codurile), iar
-- istoricul nu blochează. Autonom, ROLLBACK la final. Ștergerile rulează SUB
-- rolul REAL `authenticated` (ca postgres RLS-ul ar fi ocolit și TD6 ar fi
-- vacuu); comparațiile sunt `is distinct from`.
--
--   TD1  fiecare blocant, pe masa LUI: comandă deschisă (new/served),
--        sesiune QR deschisă, rezervare viitoare (pending/confirmed/seated),
--        plată online processing/succeeded, created/failed CU intent, created
--        FĂRĂ intent dar mai nouă de 15 min (begin→attach) → P0001,
--        hint `table_in_use`, DETAIL = EXACT codul, masa și dependenții intacți.
--        [PICĂ: oricare `if exists` scos din funcție (= replay fără 336:
--        ștergerea trece și cascada ia sesiunea/plata)]
--   TD2  mai mulți blocanți → DETAIL îi listează pe toți, în ordinea fixă.
--   TD3  ISTORICUL nu blochează (control pozitiv): comenzi closed/cancelled,
--        rezervare trecută, rezervare viitoare ANULATĂ, sesiune închisă fără
--        plăți / cu plată `canceled` / cu created+failed FĂRĂ intent mai vechi
--        de 15 min (plată online abandonată) → ștergerea trece, comenzile și
--        rezervările rămân cu `table_id` NULL (comportamentul de azi).
--        [PICĂ: filtrul de status scos de pe comenzi/rezervări; `canceled`
--        adăugat în lista de plăți blocante; `ends_at > now()` scos;
--        created/failed blocante necondiționat (= codul de la b9a357b)]
--   TD4  dezactivarea merge pe o masă blocată (owner), închide sesiunea
--        deschisă (084), iar ștergerea rămâne refuzată (comanda e tot
--        deschisă). [PICĂ: un gate pus din greșeală și pe UPDATE]
--   TD5  partenerul CU acces acordat e refuzat la fel (DEFINER vede comenzile
--        pe care RLS i le ascunde); partenerul FĂRĂ consimțământ: 0 rânduri,
--        FĂRĂ eroare (fără oracol), masa rămâne.
--        [PICĂ: funcția promovată la INVOKER — partenerul șterge masa]
--   TD6  erasure-ul de tenant (DELETE pe restaurants) trece peste o masă
--        blocată. [PICĂ: scutirea `not exists restaurants` scoasă]
--   TD7  catalogul: trigger BEFORE DELETE ROW (tgtype 11) activ, DEFINER +
--        `public, pg_temp`, ZERO EXECUTE pentru anon/authenticated/service_role.
--        [PICĂ: grant pentru un rol client; pg_temp pierdut; AFTER în loc de
--        BEFORE]
--   TD8  STRUCTURAL: funcția blochează (`for share`) TOATE rândurile
--        dependente — rezervări, comenzi, sesiuni, plăți online — ÎNAINTEA
--        primei verificări `if exists`, ca o schimbare concurentă doar de
--        status (rezervare cancelled→confirmed) să fie așteptată, nu ratată
--        (recenzia CodeRabbit pe #422). Concurența reală nu se poate testa
--        in-process (o singură sesiune); controlul pozitiv e TD1–TD3, care
--        rulează pe aceeași funcție cu lacătele în ea.
--        [PICĂ: oricare `perform … for share` scos, sau mutat după prima
--        verificare]
-- Mutații dovedite pe replay (au picat toate, apoi restaurate): trigger-ul
-- scos (TD1), ramura `open_session` scoasă (TD1), `canceled` adăugat la plăți
-- (TD3), filtrul de status scos de pe comenzi (TD3), `ends_at > now()` scos
-- de pe rezervări (TD3), funcția SECURITY INVOKER (TD5), scutirea de erasure
-- scoasă (TD6), grant EXECUTE pentru authenticated (TD7); recenzia pe
-- b9a357b: predicatul vechi `status in (created,processing,failed,succeeded)`
-- (TD3 — plata abandonată fără intent bloca pe veci), condiția de intent
-- scoasă (TD1, failed CU intent mai vechi de 15 min), fereastra de 15 min
-- scoasă (TD1, created fără intent proaspăt).
-- =============================================================================

begin;

-- ── Fixture ──────────────────────────────────────────────────────────────────
-- Owner A (growth: comenzile `closed` sunt permise, mig 264) cu R1; partenerul
-- P1 cu acces ACORDAT pe A, partenerul P2 FĂRĂ consimțământ (tot pe A).
insert into auth.users (id, email) values
  ('33600000-0000-4000-8000-000000000001', 'td-owner@td336.test'),
  ('33600000-0000-4000-8000-000000000002', 'td-partner@td336.test'),
  ('33600000-0000-4000-8000-000000000003', 'td-partner2@td336.test'),
  ('33600000-0000-4000-8000-000000000004', 'td-owner-e@td336.test')
  on conflict (id) do nothing;
insert into public.profiles (id, email)
  select id, email from auth.users where email like 'td-%@td336.test'
  on conflict (id) do nothing;
update public.profiles set plan = 'growth'
 where id in ('33600000-0000-4000-8000-000000000001', '33600000-0000-4000-8000-000000000004');

insert into public.restaurants (id, owner_id, name, slug, city, is_active) values
  ('336b0000-0000-4000-8000-000000000001', '33600000-0000-4000-8000-000000000001', 'TD Bistro', 'td336-bistro', 'Cluj', true),
  ('336b0000-0000-4000-8000-000000000002', '33600000-0000-4000-8000-000000000004', 'TD Erase', 'td336-erase', 'Cluj', true);

insert into public.affiliates (id, profile_id, referral_code) values
  ('336a0000-0000-4000-8000-000000000001', '33600000-0000-4000-8000-000000000002', 'tdpartner336'),
  ('336a0000-0000-4000-8000-000000000002', '33600000-0000-4000-8000-000000000003', 'tdpartner336b');
insert into public.affiliate_attributions (id, affiliate_id, referred_profile_id, status, source, owner_consented_at) values
  ('336a0000-0000-4000-8000-0000000000a1', '336a0000-0000-4000-8000-000000000001',
   '33600000-0000-4000-8000-000000000001', 'active', 'link', now());

-- Mese: c1..c9 = câte un blocant; c10 = mai mulți; c11 = doar istoric;
-- c12 = dezactivare; c13/c14 = parteneri; e1 = erasure.
insert into public.tables (id, restaurant_id, name, slug, seats, is_active)
select ('336c0000-0000-4000-8000-0000000000' || lpad(n::text, 2, '0'))::uuid,
       '336b0000-0000-4000-8000-000000000001', 'TD M' || n, 'td336-m' || n, 4, true
  from generate_series(1, 14) n;
insert into public.tables (id, restaurant_id, name, slug, seats, is_active) values
  ('336c0000-0000-4000-8000-0000000000e1', '336b0000-0000-4000-8000-000000000002', 'TD E1', 'td336-e1', 4, true);

-- c1/c2: comenzi deschise (new / served).
insert into public.orders (id, restaurant_id, source, status, table_id) values
  ('336d0000-0000-4000-8000-000000000001', '336b0000-0000-4000-8000-000000000001', 'waiter', 'new',    '336c0000-0000-4000-8000-000000000001'),
  ('336d0000-0000-4000-8000-000000000002', '336b0000-0000-4000-8000-000000000001', 'waiter', 'served', '336c0000-0000-4000-8000-000000000002');

-- c3: sesiune QR deschisă (fără comenzi).
insert into public.table_sessions (id, restaurant_id, table_id, status) values
  ('336e0000-0000-4000-8000-000000000003', '336b0000-0000-4000-8000-000000000001', '336c0000-0000-4000-8000-000000000003', 'open');

-- c4/c5/c6: rezervări viitoare pending / confirmed / seated (în curs).
insert into public.reservations (id, restaurant_id, table_id, customer_name, customer_phone, party_size, starts_at, ends_at, status, source) values
  ('336f0000-0000-4000-8000-000000000004', '336b0000-0000-4000-8000-000000000001', '336c0000-0000-4000-8000-000000000004', 'TD A', '0722000001', 2, now() + interval '1 day', now() + interval '1 day 2 hours', 'pending', 'dashboard'),
  ('336f0000-0000-4000-8000-000000000005', '336b0000-0000-4000-8000-000000000001', '336c0000-0000-4000-8000-000000000005', 'TD B', '0722000002', 2, now() + interval '2 days', now() + interval '2 days 2 hours', 'confirmed', 'dashboard'),
  ('336f0000-0000-4000-8000-000000000006', '336b0000-0000-4000-8000-000000000001', '336c0000-0000-4000-8000-000000000006', 'TD C', '0722000003', 2, now() - interval '30 minutes', now() + interval '90 minutes', 'seated', 'dashboard');

-- c7/c8/c9 (+c10): plăți online pe sesiuni ÎNCHISE — statusul plății e
-- singurul blocant (sesiunea închisă nu blochează, comenzile n-au masă).
insert into public.table_sessions (id, restaurant_id, table_id, status, closed_at) values
  ('336e0000-0000-4000-8000-000000000007', '336b0000-0000-4000-8000-000000000001', '336c0000-0000-4000-8000-000000000007', 'closed', now()),
  ('336e0000-0000-4000-8000-000000000008', '336b0000-0000-4000-8000-000000000001', '336c0000-0000-4000-8000-000000000008', 'closed', now()),
  ('336e0000-0000-4000-8000-000000000009', '336b0000-0000-4000-8000-000000000001', '336c0000-0000-4000-8000-000000000009', 'closed', now());

-- Plăți: rândurile se re-pun pe status în TD1 (created/processing/failed/succeeded).
-- `failed` e mai vechi de 15 min (mai jos): blochează DOAR prin intentul atașat.
insert into public.table_payments (id, restaurant_id, session_id, order_ids, amount, stripe_payment_intent_id, status) values
  ('33690000-0000-4000-8000-000000000007', '336b0000-0000-4000-8000-000000000001', '336e0000-0000-4000-8000-000000000007', '{}', 10, 'pi_td336_7', 'processing'),
  ('33690000-0000-4000-8000-000000000008', '336b0000-0000-4000-8000-000000000001', '336e0000-0000-4000-8000-000000000008', '{}', 10, 'pi_td336_8', 'failed'),
  ('33690000-0000-4000-8000-000000000009', '336b0000-0000-4000-8000-000000000001', '336e0000-0000-4000-8000-000000000009', '{}', 10, 'pi_td336_9', 'succeeded');
update public.table_payments set created_at = now() - interval '1 hour'
 where id = '33690000-0000-4000-8000-000000000008';

-- c10: comandă deschisă + sesiune deschisă + rezervare viitoare + plată created.
insert into public.table_sessions (id, restaurant_id, table_id, status) values
  ('336e0000-0000-4000-8000-000000000010', '336b0000-0000-4000-8000-000000000001', '336c0000-0000-4000-8000-000000000010', 'open');
insert into public.orders (id, restaurant_id, source, status, table_id) values
  ('336d0000-0000-4000-8000-000000000010', '336b0000-0000-4000-8000-000000000001', 'waiter', 'preparing', '336c0000-0000-4000-8000-000000000010');
insert into public.reservations (id, restaurant_id, table_id, customer_name, customer_phone, party_size, starts_at, ends_at, status, source) values
  ('336f0000-0000-4000-8000-000000000010', '336b0000-0000-4000-8000-000000000001', '336c0000-0000-4000-8000-000000000010', 'TD D', '0722000004', 2, now() + interval '3 days', now() + interval '3 days 2 hours', 'confirmed', 'dashboard');
insert into public.table_payments (id, restaurant_id, session_id, order_ids, amount, stripe_payment_intent_id, status) values
  ('33690000-0000-4000-8000-000000000010', '336b0000-0000-4000-8000-000000000001', '336e0000-0000-4000-8000-000000000010', '{}', 10, 'pi_td336_10', 'created');

-- c11: DOAR istoric.
insert into public.orders (id, restaurant_id, source, status, table_id) values
  ('336d0000-0000-4000-8000-000000000111', '336b0000-0000-4000-8000-000000000001', 'waiter', 'closed',    '336c0000-0000-4000-8000-000000000011'),
  ('336d0000-0000-4000-8000-000000000112', '336b0000-0000-4000-8000-000000000001', 'waiter', 'cancelled', '336c0000-0000-4000-8000-000000000011');
insert into public.reservations (id, restaurant_id, table_id, customer_name, customer_phone, party_size, starts_at, ends_at, status, source) values
  ('336f0000-0000-4000-8000-000000000111', '336b0000-0000-4000-8000-000000000001', '336c0000-0000-4000-8000-000000000011', 'TD E', '0722000005', 2, now() - interval '3 days', now() - interval '3 days' + interval '2 hours', 'confirmed', 'dashboard'),
  ('336f0000-0000-4000-8000-000000000112', '336b0000-0000-4000-8000-000000000001', '336c0000-0000-4000-8000-000000000011', 'TD F', '0722000006', 2, now() + interval '4 days', now() + interval '4 days 2 hours', 'cancelled', 'dashboard');
insert into public.table_sessions (id, restaurant_id, table_id, status, closed_at) values
  ('336e0000-0000-4000-8000-000000000111', '336b0000-0000-4000-8000-000000000001', '336c0000-0000-4000-8000-000000000011', 'closed', now()),
  ('336e0000-0000-4000-8000-000000000112', '336b0000-0000-4000-8000-000000000001', '336c0000-0000-4000-8000-000000000011', 'expired', now());
insert into public.table_payments (id, restaurant_id, session_id, order_ids, amount, stripe_payment_intent_id, status) values
  ('33690000-0000-4000-8000-000000000111', '336b0000-0000-4000-8000-000000000001', '336e0000-0000-4000-8000-000000000112', '{}', 10, 'pi_td336_111', 'canceled');
-- „Plătește online” abandonat: created/failed FĂRĂ intent, mai vechi de 15 min.
insert into public.table_payments (id, restaurant_id, session_id, order_ids, amount, stripe_payment_intent_id, status, created_at) values
  ('33690000-0000-4000-8000-000000000112', '336b0000-0000-4000-8000-000000000001', '336e0000-0000-4000-8000-000000000111', '{}', 10, null, 'created', now() - interval '1 hour'),
  ('33690000-0000-4000-8000-000000000113', '336b0000-0000-4000-8000-000000000001', '336e0000-0000-4000-8000-000000000112', '{}', 10, null, 'failed',  now() - interval '1 hour');

-- c12: comandă deschisă + sesiune deschisă (dezactivare).
insert into public.table_sessions (id, restaurant_id, table_id, status) values
  ('336e0000-0000-4000-8000-000000000012', '336b0000-0000-4000-8000-000000000001', '336c0000-0000-4000-8000-000000000012', 'open');
insert into public.orders (id, restaurant_id, source, status, table_id) values
  ('336d0000-0000-4000-8000-000000000012', '336b0000-0000-4000-8000-000000000001', 'waiter', 'confirmed', '336c0000-0000-4000-8000-000000000012');

-- c13/c14: comandă deschisă (parteneri).
insert into public.orders (id, restaurant_id, source, status, table_id) values
  ('336d0000-0000-4000-8000-000000000013', '336b0000-0000-4000-8000-000000000001', 'waiter', 'new', '336c0000-0000-4000-8000-000000000013'),
  ('336d0000-0000-4000-8000-000000000014', '336b0000-0000-4000-8000-000000000001', 'waiter', 'new', '336c0000-0000-4000-8000-000000000014');

-- e1: masă blocată pe restaurantul care se șterge.
insert into public.orders (id, restaurant_id, source, status, table_id) values
  ('336d0000-0000-4000-8000-0000000000e1', '336b0000-0000-4000-8000-000000000002', 'waiter', 'new', '336c0000-0000-4000-8000-0000000000e1');

-- Șterge masa SUB `authenticated` cu identitatea dată; întoarce
-- 'rows=N' sau 'SQLSTATE|hint|detail'. `set_config('role')` stă ÎN AFARA
-- sub-blocului cu excepție (în interior s-ar derula înapoi cu subtranzacția).
create function pg_temp.td_delete(p_sub uuid, p_table uuid) returns text
language plpgsql as $f$
declare v_state text; v_hint text; v_detail text; v_n int; v_out text;
begin
  perform set_config('request.jwt.claim.sub', p_sub::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('role', 'authenticated', true);
  begin
    execute 'delete from public.tables where id = $1' using p_table;
    get diagnostics v_n = row_count;
    v_out := 'rows=' || v_n;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint, v_detail = pg_exception_detail;
    v_out := v_state || '|' || coalesce(v_hint, '') || '|' || coalesce(v_detail, '');
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.role', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  return v_out;
end $f$;

-- ── TD1: fiecare blocant ─────────────────────────────────────────────────────
do $$
declare
  c record;
  v text;
  v_owner constant uuid := '33600000-0000-4000-8000-000000000001';
begin
  for c in select * from (values
      ('336c0000-0000-4000-8000-000000000001'::uuid, 'open_orders',     'comandă new'),
      ('336c0000-0000-4000-8000-000000000002'::uuid, 'open_orders',     'comandă served'),
      ('336c0000-0000-4000-8000-000000000003'::uuid, 'open_session',    'sesiune deschisă'),
      ('336c0000-0000-4000-8000-000000000004'::uuid, 'reservations',    'rezervare pending'),
      ('336c0000-0000-4000-8000-000000000005'::uuid, 'reservations',    'rezervare confirmed'),
      ('336c0000-0000-4000-8000-000000000006'::uuid, 'reservations',    'rezervare seated în curs'),
      ('336c0000-0000-4000-8000-000000000007'::uuid, 'online_payments', 'plată processing'),
      ('336c0000-0000-4000-8000-000000000008'::uuid, 'online_payments', 'plată failed'),
      ('336c0000-0000-4000-8000-000000000009'::uuid, 'online_payments', 'plată succeeded')
    ) as t(tbl, code, what)
  loop
    v := pg_temp.td_delete(v_owner, c.tbl);
    if v is distinct from ('P0001|table_in_use|' || c.code) then
      raise exception 'TD1 FAIL (%): ștergerea a dat % (trebuia P0001|table_in_use|%)', c.what, v, c.code;
    end if;
    if not exists (select 1 from public.tables where id = c.tbl) then
      raise exception 'TD1 FAIL (%): masa a dispărut', c.what;
    end if;
  end loop;

  -- plată `created` (cazul lipsă din buclă): pe c7, fără să schimbăm restul.
  -- Mai vechi de 15 min, dar CU intent: intentul e confirmabil, deci blochează.
  update public.table_payments set status = 'created', created_at = now() - interval '1 hour'
   where id = '33690000-0000-4000-8000-000000000007';
  v := pg_temp.td_delete(v_owner, '336c0000-0000-4000-8000-000000000007');
  if v is distinct from 'P0001|table_in_use|online_payments' then
    raise exception 'TD1 FAIL (plată created): %', v;
  end if;

  -- plată `created` FĂRĂ intent, dar proaspătă (fereastra begin→attach, 15 min).
  update public.table_payments set stripe_payment_intent_id = null, created_at = now()
   where id = '33690000-0000-4000-8000-000000000007';
  v := pg_temp.td_delete(v_owner, '336c0000-0000-4000-8000-000000000007');
  if v is distinct from 'P0001|table_in_use|online_payments' then
    raise exception 'TD1 FAIL (plată created fără intent, proaspătă): %', v;
  end if;

  -- Dependenții intacți (cascada NU a rulat).
  if (select count(*) from public.table_sessions where id in (
        '336e0000-0000-4000-8000-000000000003', '336e0000-0000-4000-8000-000000000007',
        '336e0000-0000-4000-8000-000000000008', '336e0000-0000-4000-8000-000000000009')) <> 4
     or (select count(*) from public.table_payments where id in (
        '33690000-0000-4000-8000-000000000007', '33690000-0000-4000-8000-000000000008',
        '33690000-0000-4000-8000-000000000009')) <> 3
     or (select table_id from public.orders where id = '336d0000-0000-4000-8000-000000000001')
          is distinct from '336c0000-0000-4000-8000-000000000001'::uuid
     or (select table_id from public.reservations where id = '336f0000-0000-4000-8000-000000000005')
          is distinct from '336c0000-0000-4000-8000-000000000005'::uuid then
    raise exception 'TD1 FAIL: dependenții unei mese refuzate au fost atinși';
  end if;
  raise notice 'TD1 OK: fiecare blocant refuză ștergerea cu hint table_in_use și codul lui';
end $$;

-- ── TD2: mai mulți blocanți ──────────────────────────────────────────────────
do $$
declare v text;
begin
  v := pg_temp.td_delete('33600000-0000-4000-8000-000000000001', '336c0000-0000-4000-8000-000000000010');
  if v is distinct from 'P0001|table_in_use|open_orders,open_session,reservations,online_payments' then
    raise exception 'TD2 FAIL: %', v;
  end if;
  raise notice 'TD2 OK: DETAIL listează toți blocanții';
end $$;

-- ── TD3: istoricul NU blochează ──────────────────────────────────────────────
do $$
declare v text;
begin
  v := pg_temp.td_delete('33600000-0000-4000-8000-000000000001', '336c0000-0000-4000-8000-000000000011');
  if v is distinct from 'rows=1' then
    raise exception 'TD3 FAIL: masa cu doar istoric a dat % (trebuia rows=1)', v;
  end if;
  if (select count(*) from public.orders
       where id in ('336d0000-0000-4000-8000-000000000111', '336d0000-0000-4000-8000-000000000112')
         and table_id is null) <> 2 then
    raise exception 'TD3 FAIL: comenzile istorice nu au rămas (cu table_id NULL)';
  end if;
  if (select count(*) from public.reservations
       where id in ('336f0000-0000-4000-8000-000000000111', '336f0000-0000-4000-8000-000000000112')
         and table_id is null) <> 2 then
    raise exception 'TD3 FAIL: rezervările istorice nu au rămas (cu table_id NULL)';
  end if;
  raise notice 'TD3 OK: comenzi închise/anulate, rezervări trecute/anulate, sesiuni închise nu blochează';
end $$;

-- ── TD4: dezactivarea merge, ștergerea rămâne refuzată ───────────────────────
do $$
declare v text; v_n int;
begin
  perform set_config('request.jwt.claim.sub', '33600000-0000-4000-8000-000000000001', true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('role', 'authenticated', true);
  update public.tables set is_active = false where id = '336c0000-0000-4000-8000-000000000012';
  get diagnostics v_n = row_count;
  perform set_config('role', 'none', true);
  if v_n <> 1 then
    raise exception 'TD4 FAIL: dezactivarea a atins % rânduri', v_n;
  end if;
  if (select status from public.table_sessions where id = '336e0000-0000-4000-8000-000000000012') is distinct from 'closed' then
    raise exception 'TD4 FAIL: dezactivarea nu a închis sesiunea deschisă (084)';
  end if;
  v := pg_temp.td_delete('33600000-0000-4000-8000-000000000001', '336c0000-0000-4000-8000-000000000012');
  if v is distinct from 'P0001|table_in_use|open_orders' then
    raise exception 'TD4 FAIL: după dezactivare ștergerea a dat %', v;
  end if;
  raise notice 'TD4 OK: dezactivarea trece și închide sesiunea; comanda deschisă tot blochează ștergerea';
end $$;

-- ── TD5: partenerii ──────────────────────────────────────────────────────────
do $$
declare v text;
begin
  v := pg_temp.td_delete('33600000-0000-4000-8000-000000000002', '336c0000-0000-4000-8000-000000000013');
  if v is distinct from 'P0001|table_in_use|open_orders' then
    raise exception 'TD5 FAIL: partenerul cu acces a dat % (trebuia refuz table_in_use)', v;
  end if;
  v := pg_temp.td_delete('33600000-0000-4000-8000-000000000003', '336c0000-0000-4000-8000-000000000014');
  if v is distinct from 'rows=0' then
    raise exception 'TD5 FAIL: partenerul fără consimțământ a dat % (trebuia rows=0, fără oracol)', v;
  end if;
  if (select count(*) from public.tables where id in (
        '336c0000-0000-4000-8000-000000000013', '336c0000-0000-4000-8000-000000000014')) <> 2 then
    raise exception 'TD5 FAIL: o masă a partenerilor a dispărut';
  end if;
  -- Control pozitiv: partenerul cu acces POATE șterge o masă nefolosită.
  insert into public.tables (id, restaurant_id, name, slug, seats, is_active) values
    ('336c0000-0000-4000-8000-0000000000f1', '336b0000-0000-4000-8000-000000000001', 'TD liberă', 'td336-free', 2, true);
  v := pg_temp.td_delete('33600000-0000-4000-8000-000000000002', '336c0000-0000-4000-8000-0000000000f1');
  if v is distinct from 'rows=1' then
    raise exception 'TD5 FAIL: partenerul cu acces nu poate șterge o masă liberă: %', v;
  end if;
  raise notice 'TD5 OK: partenerul cu acces e refuzat pe masa folosită, cel fără consimțământ nu vede nimic';
end $$;

-- ── TD6: erasure-ul de tenant nu e blocat ────────────────────────────────────
do $$
begin
  delete from public.restaurants where id = '336b0000-0000-4000-8000-000000000002';
  if exists (select 1 from public.tables where id = '336c0000-0000-4000-8000-0000000000e1') then
    raise exception 'TD6 FAIL: masa restaurantului șters a rămas';
  end if;
  raise notice 'TD6 OK: ștergerea restaurantului trece peste o masă folosită';
end $$;

-- ── TD7: catalogul ───────────────────────────────────────────────────────────
do $$
declare v_tgtype int; v_def boolean; v_cfg text[]; r text;
begin
  select tgtype into v_tgtype from pg_trigger
   where tgrelid = 'public.tables'::regclass and tgname = 'trg_tables_block_delete_in_use' and tgenabled = 'O';
  if v_tgtype is distinct from 11 then
    raise exception 'TD7 FAIL: tgtype % (trebuia 11 = BEFORE DELETE ROW, activ)', v_tgtype;
  end if;
  select prosecdef, proconfig into v_def, v_cfg
    from pg_proc where oid = 'public.tables_block_delete_in_use()'::regprocedure;
  if v_def is distinct from true or not ('search_path=public, pg_temp' = any (coalesce(v_cfg, '{}'))) then
    raise exception 'TD7 FAIL: funcția trebuie DEFINER cu search_path = public, pg_temp (prosecdef %, proconfig %)', v_def, v_cfg;
  end if;
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if has_function_privilege(r, 'public.tables_block_delete_in_use()', 'EXECUTE') then
      raise exception 'TD7 FAIL: % are EXECUTE pe funcția de trigger', r;
    end if;
  end loop;
  raise notice 'TD7 OK: trigger BEFORE DELETE ROW, DEFINER + pg_temp, fără EXECUTE pentru roluri client';
end $$;

-- ── TD8: lacătele de serializare, înaintea deciziei ─────────────────────────
do $$
declare v_src text; v_first int; v_lock text;
begin
  select prosrc into v_src from pg_proc
   where oid = 'public.tables_block_delete_in_use()'::regprocedure;
  v_first := position('if exists (' in v_src);
  if v_first = 0 then
    raise exception 'TD8 FAIL: ancora `if exists (` lipsește din corp';
  end if;
  foreach v_lock in array array[
    'from public.reservations rv where rv.table_id = old.id for share;',
    'from public.orders o where o.table_id = old.id for share;',
    'from public.table_sessions s where s.table_id = old.id for share;',
    'for share of tp;'
  ] loop
    if position(v_lock in v_src) = 0 then
      raise exception 'TD8 FAIL: lacătul `%` lipsește din funcție', v_lock;
    end if;
    if position(v_lock in v_src) > v_first then
      raise exception 'TD8 FAIL: lacătul `%` stă DUPĂ prima verificare', v_lock;
    end if;
  end loop;
  raise notice 'TD8 OK: dependenții sunt blocați for share înaintea verificărilor';
end $$;

rollback;
