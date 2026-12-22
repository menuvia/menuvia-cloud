-- tests/sql/auto/341_served_order_new_round.sql
-- =============================================================================
-- SR1–SR8 — clichetul PERMANENT al mig 341: pe o comandă SERVITĂ nu se mai
-- adaugă produse (ele pleacă într-o rundă nouă la masă); scăderea / scoaterea
-- rămân permise. Autonom, ROLLBACK la final. Comenzile se creează pe calea
-- REALĂ (create_order, sursa waiter), iar editarea se cere ca proprietar.
--
--   SR1  Planul 3 (pro): linie NOUĂ (fără sursă) pe comanda servită →
--        `served_order_new_round`, comanda neatinsă. [PICĂ fără 341: trece]
--   SR2  Planul 3: cantitate peste cea veche pe linia păstrată → refuz.
--   SR3  Planul 3: aceeași cantitate, dar un extra în plus (configurație
--        schimbată = parte nouă) → refuz.
--   SR4  Planul 3: clientul vechi (niciun source_item_id), conținut IDENTIC →
--        refuz (fail-closed: fără sursă orice linie e nouă).
--   SR5  Control POZITIV, Planul 3: scădere + scoaterea unei linii pe comanda
--        servită → acceptate, totalul scade.
--   SR6  Control POZITIV: aceeași adăugare pe o comandă `preparing` trece
--        (garda e DOAR pe `served`).
--   SR7  Growth (Planul 2): garda se aplică la fel; scăderea trece.
--   SR8  Runda nouă: create_order de ospătar pe ACEEAȘI masă cât comanda
--        servită e deschisă → comandă nouă `new`, comanda servită neatinsă.
--   SR9  Structural: o singură semnătură, garda după calculul părții noi,
--        search_path, anon fără EXECUTE.
--   SR10 SCUTIREA de sesiune: o comandă servită din SESIUNEA de masă (QR)
--        primește în continuare produse PESTE ea, deci banii rămân în nota
--        sesiunii (get_table_bill / begin_table_payment / close_session_orders
--        selectează pe session_id; runda de ospătar n-ar purta sesiunea).
--        [PICĂ pe garda fără scutire: refuz served_order_new_round]
-- =============================================================================

\set ON_ERROR_STOP on

begin;

insert into auth.users (id, email) values
  ('34100000-0000-4000-8000-000000000001', 'sr-pro@sr341.test'),
  ('34100000-0000-4000-8000-000000000002', 'sr-growth@sr341.test')
  on conflict (id) do nothing;
insert into public.profiles (id, email) values
  ('34100000-0000-4000-8000-000000000001', 'sr-pro@sr341.test'),
  ('34100000-0000-4000-8000-000000000002', 'sr-growth@sr341.test')
  on conflict (id) do nothing;
update public.profiles set plan = 'pro'    where id = '34100000-0000-4000-8000-000000000001';
update public.profiles set plan = 'growth' where id = '34100000-0000-4000-8000-000000000002';

insert into public.restaurants (id, owner_id, name, slug, city, is_active) values
  ('341b0000-0000-4000-8000-000000000001', '34100000-0000-4000-8000-000000000001', 'SR Pro', 'sr341-pro', 'Cluj', true),
  ('341b0000-0000-4000-8000-000000000002', '34100000-0000-4000-8000-000000000002', 'SR Growth', 'sr341-growth', 'Cluj', true);
insert into public.tables (id, restaurant_id, name, slug, seats, is_active) values
  ('341c0000-0000-4000-8000-000000000001', '341b0000-0000-4000-8000-000000000001', 'SR M1', 'sr341-m1', 4, true),
  ('341c0000-0000-4000-8000-000000000002', '341b0000-0000-4000-8000-000000000002', 'SR M2', 'sr341-m2', 4, true);
insert into public.products (id, restaurant_id, name, price, is_active) values
  ('341d0000-0000-4000-8000-000000000001', '341b0000-0000-4000-8000-000000000001', 'Burger SR', 25, true),
  ('341d0000-0000-4000-8000-000000000002', '341b0000-0000-4000-8000-000000000001', 'Bere SR', 10, true),
  ('341d0000-0000-4000-8000-000000000003', '341b0000-0000-4000-8000-000000000002', 'Burger SG', 25, true),
  ('341d0000-0000-4000-8000-000000000004', '341b0000-0000-4000-8000-000000000002', 'Bere SG', 10, true);
insert into public.product_extras (id, product_id, name, price, is_available) values
  ('341e0000-0000-4000-8000-000000000001', '341d0000-0000-4000-8000-000000000001', 'Bacon', 5, true);

select set_config('request.jwt.claim.role', 'authenticated', false);

-- Comanda de lucru: Burger ×2 + Bere ×1 (= 60), apoi mutată în `p_status`.
create function pg_temp.sr_order(p_pro boolean, p_status text) returns uuid
language plpgsql as $f$
declare v_res jsonb; v_oid uuid;
begin
  perform set_config('request.jwt.claim.sub',
    case when p_pro then '34100000-0000-4000-8000-000000000001' else '34100000-0000-4000-8000-000000000002' end, false);
  v_res := public.create_order(
    case when p_pro then '341b0000-0000-4000-8000-000000000001' else '341b0000-0000-4000-8000-000000000002' end::uuid,
    'waiter',
    case when p_pro then '341c0000-0000-4000-8000-000000000001' else '341c0000-0000-4000-8000-000000000002' end::uuid,
    null, null,
    jsonb_build_array(
      jsonb_build_object('product_id', case when p_pro then '341d0000-0000-4000-8000-000000000001' else '341d0000-0000-4000-8000-000000000003' end, 'quantity', 2),
      jsonb_build_object('product_id', case when p_pro then '341d0000-0000-4000-8000-000000000002' else '341d0000-0000-4000-8000-000000000004' end, 'quantity', 1)),
    null, null, null, null, null);
  v_oid := (v_res->>'id')::uuid;
  if p_status <> 'new' then
    update public.orders set status = p_status::public.order_status where id = v_oid;
  end if;
  return v_oid;
end $f$;

-- Id-ul liniei unui produs pe comandă.
create function pg_temp.sr_line(p_order uuid, p_product uuid) returns uuid
language sql as $f$
  select id from public.order_items where order_id = p_order and product_id = p_product limit 1
$f$;

-- Liniile comenzii ca text compact, ordonat.
create function pg_temp.sr_lines(p_order uuid) returns text
language sql as $f$
  select string_agg(product_name_snapshot || '×' || quantity
                    || coalesce((select string_agg('+' || (e->>'extra_name'), '' order by e->>'extra_name')
                                   from jsonb_array_elements(coalesce(extras_added, '[]')) e), ''),
                    ',' order by product_name_snapshot, quantity)
    from public.order_items where order_id = p_order
$f$;

-- Încercarea unei editări; întoarce hint-ul refuzului sau 'TRECUT'.
create function pg_temp.sr_try(p_order uuid, p_items jsonb) returns text
language plpgsql as $f$
declare v_hint text;
begin
  perform public.update_order_items(p_order, p_items, null);
  return 'TRECUT';
exception when others then
  get stacked diagnostics v_hint = pg_exception_hint;
  return coalesce(nullif(v_hint, ''), 'FĂRĂ_HINT: ' || sqlerrm);
end $f$;

-- ── SR1–SR4: Planul 3, comanda servită nu primește parte nouă ─────────────────
do $$
declare
  v_oid uuid := pg_temp.sr_order(true, 'served');
  v_b uuid; v_r uuid; v_res text; v_before text; v_total numeric;
  c_burger constant text := '341d0000-0000-4000-8000-000000000001';
  c_bere   constant text := '341d0000-0000-4000-8000-000000000002';
begin
  v_b := pg_temp.sr_line(v_oid, c_burger::uuid);
  v_r := pg_temp.sr_line(v_oid, c_bere::uuid);
  v_before := pg_temp.sr_lines(v_oid);
  if v_before is distinct from 'Bere SR×1,Burger SR×2' then
    raise exception 'SR fixtură: linii %', v_before;
  end if;

  -- SR1: o Bere în plus ca linie NOUĂ.
  v_res := pg_temp.sr_try(v_oid, jsonb_build_array(
    jsonb_build_object('product_id', c_burger, 'quantity', 2, 'source_item_id', v_b),
    jsonb_build_object('product_id', c_bere,   'quantity', 1, 'source_item_id', v_r),
    jsonb_build_object('product_id', c_bere,   'quantity', 1)));
  if v_res is distinct from 'served_order_new_round' then
    raise exception 'SR1 FAIL: linia nouă pe comanda servită: %', v_res;
  end if;

  -- SR2: aceeași linie, cantitate crescută.
  v_res := pg_temp.sr_try(v_oid, jsonb_build_array(
    jsonb_build_object('product_id', c_burger, 'quantity', 2, 'source_item_id', v_b),
    jsonb_build_object('product_id', c_bere,   'quantity', 2, 'source_item_id', v_r)));
  if v_res is distinct from 'served_order_new_round' then
    raise exception 'SR2 FAIL: cantitate crescută pe comanda servită: %', v_res;
  end if;

  -- SR3: aceeași cantitate, extra-ul Bacon adăugat pe linia de Burger.
  v_res := pg_temp.sr_try(v_oid, jsonb_build_array(
    jsonb_build_object('product_id', c_burger, 'quantity', 2, 'source_item_id', v_b,
                       'extra_ids', jsonb_build_array('341e0000-0000-4000-8000-000000000001')),
    jsonb_build_object('product_id', c_bere,   'quantity', 1, 'source_item_id', v_r)));
  if v_res is distinct from 'served_order_new_round' then
    raise exception 'SR3 FAIL: configurație schimbată pe comanda servită: %', v_res;
  end if;

  -- SR4: clientul vechi, conținut identic.
  v_res := pg_temp.sr_try(v_oid, jsonb_build_array(
    jsonb_build_object('product_id', c_burger, 'quantity', 2),
    jsonb_build_object('product_id', c_bere,   'quantity', 1)));
  if v_res is distinct from 'served_order_new_round' then
    raise exception 'SR4 FAIL: clientul vechi pe comanda servită: %', v_res;
  end if;

  select total into v_total from public.orders where id = v_oid;
  if pg_temp.sr_lines(v_oid) is distinct from v_before or v_total is distinct from 60.00 then
    raise exception 'SR1–SR4 FAIL: refuzurile au modificat comanda (%, total %)', pg_temp.sr_lines(v_oid), v_total;
  end if;
  raise notice 'SR1–SR4 PASS: comanda servită nu primește parte nouă (Planul 3)';

  -- SR5: control POZITIV — Burger 2 → 1, Bere scoasă.
  v_res := pg_temp.sr_try(v_oid, jsonb_build_array(
    jsonb_build_object('product_id', c_burger, 'quantity', 1, 'source_item_id', v_b)));
  select total into v_total from public.orders where id = v_oid;
  if v_res is distinct from 'TRECUT' or v_total is distinct from 25.00
     or pg_temp.sr_lines(v_oid) is distinct from 'Burger SR×1' then
    raise exception 'SR5 FAIL: scăderea pe comanda servită: % (total %, %)', v_res, v_total, pg_temp.sr_lines(v_oid);
  end if;
  if (select status from public.orders where id = v_oid) is distinct from 'served' then
    raise exception 'SR5 FAIL: statusul s-a schimbat';
  end if;
  raise notice 'SR5 PASS: scăderea / scoaterea rămân permise pe comanda servită';
end $$;

-- ── SR6: control POZITIV — comanda `preparing` primește produse ───────────────
do $$
declare
  v_oid uuid := pg_temp.sr_order(true, 'preparing');
  v_res text; v_total numeric;
begin
  v_res := pg_temp.sr_try(v_oid, jsonb_build_array(
    jsonb_build_object('product_id', '341d0000-0000-4000-8000-000000000001', 'quantity', 2,
                       'source_item_id', pg_temp.sr_line(v_oid, '341d0000-0000-4000-8000-000000000001')),
    jsonb_build_object('product_id', '341d0000-0000-4000-8000-000000000002', 'quantity', 1,
                       'source_item_id', pg_temp.sr_line(v_oid, '341d0000-0000-4000-8000-000000000002')),
    jsonb_build_object('product_id', '341d0000-0000-4000-8000-000000000002', 'quantity', 1)));
  select total into v_total from public.orders where id = v_oid;
  if v_res is distinct from 'TRECUT' or v_total is distinct from 70.00 then
    raise exception 'SR6 FAIL: adăugarea pe preparing: % (total %)', v_res, v_total;
  end if;
  raise notice 'SR6 PASS: garda e doar pe served';
end $$;

-- ── SR7: Growth — aceeași gardă, scăderea trece ───────────────────────────────
do $$
declare
  v_oid uuid := pg_temp.sr_order(false, 'served');
  v_b uuid; v_res text; v_total numeric;
begin
  v_b := pg_temp.sr_line(v_oid, '341d0000-0000-4000-8000-000000000003');
  v_res := pg_temp.sr_try(v_oid, jsonb_build_array(
    jsonb_build_object('product_id', '341d0000-0000-4000-8000-000000000003', 'quantity', 3, 'source_item_id', v_b)));
  if v_res is distinct from 'served_order_new_round' then
    raise exception 'SR7 FAIL: growth, adăugare pe comanda servită: %', v_res;
  end if;
  v_res := pg_temp.sr_try(v_oid, jsonb_build_array(
    jsonb_build_object('product_id', '341d0000-0000-4000-8000-000000000003', 'quantity', 1, 'source_item_id', v_b)));
  select total into v_total from public.orders where id = v_oid;
  if v_res is distinct from 'TRECUT' or v_total is distinct from 25.00 then
    raise exception 'SR7 FAIL: growth, scăderea: % (total %)', v_res, v_total;
  end if;
  raise notice 'SR7 PASS: growth — adăugarea refuzată, scăderea trece';
end $$;

-- ── SR8: runda nouă pe aceeași masă ───────────────────────────────────────────
do $$
declare
  v_served uuid := pg_temp.sr_order(true, 'served');
  v_before text := pg_temp.sr_lines(v_served);
  v_res jsonb; v_new uuid; v_row record;
begin
  v_res := public.create_order(
    '341b0000-0000-4000-8000-000000000001', 'waiter', '341c0000-0000-4000-8000-000000000001', null, null,
    '[{"product_id":"341d0000-0000-4000-8000-000000000002","quantity":1}]'::jsonb,
    null, null, null, null, null);
  v_new := (v_res->>'id')::uuid;
  select status, table_id, source, total into v_row from public.orders where id = v_new;
  if v_new is null or v_new = v_served or v_row.status <> 'new'
     or v_row.table_id is distinct from '341c0000-0000-4000-8000-000000000001'::uuid
     or v_row.source::text <> 'waiter' or v_row.total is distinct from 10.00 then
    raise exception 'SR8 FAIL: runda nouă %', row_to_json(v_row);
  end if;
  if pg_temp.sr_lines(v_served) is distinct from v_before
     or (select status from public.orders where id = v_served) <> 'served' then
    raise exception 'SR8 FAIL: comanda servită s-a schimbat';
  end if;
  raise notice 'SR8 PASS: runda nouă e o comandă separată pe aceeași masă';
end $$;

-- ── SR9: structural ───────────────────────────────────────────────────────────
do $$
declare v_src text; v_cfg text; v_g int; v_np int;
begin
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'update_order_items') <> 1 then
    raise exception 'SR9 FAIL: update_order_items are mai multe semnături';
  end if;
  select p.prosrc, array_to_string(p.proconfig, ',') into v_src, v_cfg
    from pg_proc p where p.oid = 'public.update_order_items(uuid, jsonb, numeric)'::regprocedure;
  v_g  := position('if v_order.status = ''served'' and v_order.session_id is null' in v_src);
  v_np := position('v_new_part  := v_item_qty - v_kept_part;' in v_src);
  if v_g = 0 or v_np = 0 or v_g < v_np or v_src !~ 'served_order_new_round' then
    raise exception 'SR9 FAIL: garda de rundă nouă lipsește sau e înaintea părții noi';
  end if;
  if coalesce(v_cfg, '') !~ 'search_path=public, ?pg_temp' then
    raise exception 'SR9 FAIL: search_path = %', v_cfg;
  end if;
  if has_function_privilege('anon', 'public.update_order_items(uuid, jsonb, numeric)', 'execute') then
    raise exception 'SR9 FAIL: anon poate apela update_order_items';
  end if;
  raise notice 'SR9 PASS: structura gărzii';
end $$;

-- ── SR10: comanda servită din SESIUNEA de masă e scutită ──────────────────────
do $$
declare
  v_sess uuid := '341f0000-0000-4000-8000-000000000001';
  v_oid uuid := pg_temp.sr_order(true, 'served');
  v_b uuid; v_r uuid; v_res text; v_sum numeric;
begin
  insert into public.table_sessions (id, restaurant_id, table_id, status)
    values (v_sess, '341b0000-0000-4000-8000-000000000001', '341c0000-0000-4000-8000-000000000001', 'open');
  update public.orders set session_id = v_sess where id = v_oid;
  v_b := pg_temp.sr_line(v_oid, '341d0000-0000-4000-8000-000000000001');
  v_r := pg_temp.sr_line(v_oid, '341d0000-0000-4000-8000-000000000002');
  v_res := pg_temp.sr_try(v_oid, jsonb_build_array(
    jsonb_build_object('product_id', '341d0000-0000-4000-8000-000000000001', 'quantity', 2, 'source_item_id', v_b),
    jsonb_build_object('product_id', '341d0000-0000-4000-8000-000000000002', 'quantity', 1, 'source_item_id', v_r),
    jsonb_build_object('product_id', '341d0000-0000-4000-8000-000000000002', 'quantity', 1)));
  if v_res is distinct from 'TRECUT' then
    raise exception 'SR10 FAIL: comanda servită din sesiune refuză adăugarea: %', v_res;
  end if;
  -- Banii adăugați rămân în nota SESIUNII (ce citesc plata mesei și „Închide masa”).
  select sum(total) into v_sum from public.orders where session_id = v_sess;
  if v_sum is distinct from 70.00
     or (select session_id from public.orders where id = v_oid) is distinct from v_sess then
    raise exception 'SR10 FAIL: nota sesiunii = % (aștept 70.00)', v_sum;
  end if;
  raise notice 'SR10 PASS: comanda de sesiune servită primește produse în nota mesei';
end $$;

rollback;
