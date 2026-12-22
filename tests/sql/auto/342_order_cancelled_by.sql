-- tests/sql/auto/342_order_cancelled_by.sql
-- =============================================================================
-- Mig 342 — cine a anulat comanda (decizie de fondator: ospătarul anulează,
-- bucătăria NU, toată lumea vede CINE).
--
--   CB1  ospătarul anulează o comandă `new` prin advance_order (sub rolul REAL
--        `authenticated`) → cancelled, cancelled_by = ospătarul.
--   CB2  bucătăria → role_insufficient; comanda NEATINSĂ (status, cancelled_by).
--   CB3  invariantele lanțului rămân pentru ospătar: served fără motiv →
--        cancel_reason_required ÎNAINTE de registru; served cu motiv peste o
--        parțială → cancel_over_payments; registrul intact.
--   CB4  storno+anulare (`void_order_payments_and_cancel`) rămâne owner/manager:
--        ospătarul → role_insufficient cu registrul INTACT; managerul → cancelled,
--        cancelled_by = managerul (atribuirea vine și pe calea compusă).
--   CB5  PATCH direct (`orders: admin all`, sub `authenticated`): uuid-ul trimis
--        de client e IGNORAT (atribuirea = apelantul); schimbarea ulterioară →
--        cancelled_by_immutable; golirea pe un cont VIU → refuzată; ieșirea din
--        cancelled → NULL.
--   CB6  INSERT: status ne-anulat → cancelled_by forțat NULL; anulat → apelantul;
--        fără JWT (janitor) → NULL.
--   CB7  list_recent_cancellations: bucătăria (membru) vede numele ospătarului
--        și motivul; anulările vechi / altui restaurant nu apar; un străin →
--        42501 `unauthorized`; anon fără EXECUTE.
--   CB8  ștergerea GDPR a ospătarului: RI SET NULL trece prin trigger
--        (cancelled_by → NULL, comanda rămâne).
--   CB9  catalog: tgtype 23, UPDATE OF exact (cancelled_by, status), DEFINER +
--        pg_temp, funcția de trigger neapelabilă; index FK parțial.
-- =============================================================================

begin;

insert into auth.users (id, email) values
  ('34200000-0000-4000-8000-000000000001', 'cb-owner@cb342.test'),
  ('34200000-0000-4000-8000-000000000002', 'cb-manager@cb342.test'),
  ('34200000-0000-4000-8000-000000000003', 'cb-waiter@cb342.test'),
  ('34200000-0000-4000-8000-000000000004', 'cb-kitchen@cb342.test'),
  ('34200000-0000-4000-8000-000000000005', 'cb-strain@cb342.test');
update public.profiles set plan = 'pro'
 where id in ('34200000-0000-4000-8000-000000000001', '34200000-0000-4000-8000-000000000005');
update public.profiles set full_name = 'Ion Ospătar' where id = '34200000-0000-4000-8000-000000000003';
update public.profiles set full_name = 'Maria Manager' where id = '34200000-0000-4000-8000-000000000002';

insert into public.restaurants (id, owner_id, name, slug, city, is_active) values
  ('34210000-0000-4000-8000-000000000001', '34200000-0000-4000-8000-000000000001', 'CB 342', 'cb-342', 'Cluj', true),
  ('34210000-0000-4000-8000-000000000002', '34200000-0000-4000-8000-000000000005', 'CB 342 B', 'cb-342-b', 'Iasi', true);
insert into public.restaurant_memberships (restaurant_id, user_id, role) values
  ('34210000-0000-4000-8000-000000000001', '34200000-0000-4000-8000-000000000002', 'manager'),
  ('34210000-0000-4000-8000-000000000001', '34200000-0000-4000-8000-000000000003', 'waiter'),
  ('34210000-0000-4000-8000-000000000001', '34200000-0000-4000-8000-000000000004', 'kitchen');

insert into public.orders (id, restaurant_id, source, status, total) values
  ('342f0000-0000-4000-8000-000000000001', '34210000-0000-4000-8000-000000000001', 'waiter', 'new',       50),
  ('342f0000-0000-4000-8000-000000000002', '34210000-0000-4000-8000-000000000001', 'waiter', 'preparing', 60),
  ('342f0000-0000-4000-8000-000000000003', '34210000-0000-4000-8000-000000000001', 'waiter', 'served',    100),
  ('342f0000-0000-4000-8000-000000000004', '34210000-0000-4000-8000-000000000001', 'waiter', 'preparing', 80),
  ('342f0000-0000-4000-8000-000000000005', '34210000-0000-4000-8000-000000000001', 'waiter', 'new',       30),
  ('342f0000-0000-4000-8000-000000000006', '34210000-0000-4000-8000-000000000002', 'waiter', 'new',       20);

-- ── CB1: ospătarul anulează, atribuirea e a lui ─────────────────────────────
do $$
declare v_st text; v_by uuid;
begin
  perform set_config('request.jwt.claim.sub', '34200000-0000-4000-8000-000000000003', true);
  perform set_config('role', 'authenticated', true);
  perform public.advance_order('342f0000-0000-4000-8000-000000000001', 'cancel', null, null, null, 'clientul a plecat');
  perform set_config('role', 'none', true);
  select status, cancelled_by into v_st, v_by from public.orders where id = '342f0000-0000-4000-8000-000000000001';
  if v_st <> 'cancelled' then raise exception 'CB1 FAIL: ospătarul n-a putut anula (status=%)', v_st; end if;
  if v_by is distinct from '34200000-0000-4000-8000-000000000003'::uuid then
    raise exception 'CB1 FAIL: cancelled_by=% (așteptat ospătarul)', v_by; end if;
  raise notice 'CB1 OK: ospătarul anulează, cancelled_by = ospătarul';
end $$;

-- ── CB2: bucătăria nu anulează ──────────────────────────────────────────────
do $$
declare v_hint text; v_st text; v_by uuid;
begin
  perform set_config('request.jwt.claim.sub', '34200000-0000-4000-8000-000000000004', true);
  begin
    perform public.advance_order('342f0000-0000-4000-8000-000000000002', 'cancel', null, null, null, 'nu mai avem');
  exception when others then
    get stacked diagnostics v_hint = pg_exception_hint;
  end;
  if v_hint is distinct from 'role_insufficient' then
    raise exception 'CB2 FAIL: bucătăria a anulat sau alt refuz (hint=%)', v_hint; end if;
  select status, cancelled_by into v_st, v_by from public.orders where id = '342f0000-0000-4000-8000-000000000002';
  if v_st <> 'preparing' or v_by is not null then
    raise exception 'CB2 FAIL: comanda atinsă (status=%, by=%)', v_st, v_by; end if;
  raise notice 'CB2 OK: bucătăria → role_insufficient, comanda neatinsă';
end $$;

-- ── CB3: invariantele lanțului rămân și pentru ospătar ──────────────────────
do $$
declare v_o uuid := '342f0000-0000-4000-8000-000000000003'; v_hint text; v_st text; v_n int; v_sum numeric;
begin
  -- Parțiala o pune owner-ul (Plan 3; gate-ul fiscal din add_partial_payment).
  perform set_config('request.jwt.claim.sub', '34200000-0000-4000-8000-000000000001', true);
  perform public.add_partial_payment(v_o, 40, 'cash');
  perform set_config('request.jwt.claim.sub', '34200000-0000-4000-8000-000000000003', true);
  v_hint := null;
  begin
    perform public.advance_order(v_o, 'cancel', null, null, null, null);
  exception when others then get stacked diagnostics v_hint = pg_exception_hint; end;
  if v_hint is distinct from 'cancel_reason_required' then
    raise exception 'CB3 FAIL: served fără motiv → hint=% (așteptat cancel_reason_required)', v_hint; end if;
  v_hint := null;
  begin
    perform public.advance_order(v_o, 'cancel', null, null, null, 'greșeală');
  exception when others then get stacked diagnostics v_hint = pg_exception_hint; end;
  if v_hint is distinct from 'cancel_over_payments' then
    raise exception 'CB3 FAIL: anularea peste 40 lei încasați → hint=%', v_hint; end if;
  select status into v_st from public.orders where id = v_o;
  select count(*), coalesce(sum(amount), 0) into v_n, v_sum from public.order_payments where order_id = v_o;
  if v_st <> 'served' or v_n <> 1 or v_sum <> 40 then
    raise exception 'CB3 FAIL: comanda/registrul atinse (status=%, n=%, sum=%)', v_st, v_n, v_sum; end if;
  raise notice 'CB3 OK: cancel_reason_required + cancel_over_payments rămân pentru ospătar';
end $$;

-- ── CB4: storno+anulare = doar owner/manager; atribuirea pe calea compusă ───
do $$
declare v_o uuid := '342f0000-0000-4000-8000-000000000003'; v_hint text; v_n int; v_st text; v_by uuid;
begin
  perform set_config('request.jwt.claim.sub', '34200000-0000-4000-8000-000000000003', true);
  v_hint := null;
  begin
    perform public.void_order_payments_and_cancel(v_o, 'returnat clientului');
  exception when others then get stacked diagnostics v_hint = pg_exception_hint; end;
  if v_hint is distinct from 'role_insufficient' then
    raise exception 'CB4 FAIL: ospătarul a stornat (hint=%)', v_hint; end if;
  select count(*) into v_n from public.order_payments where order_id = v_o;
  if v_n <> 1 then raise exception 'CB4 FAIL: registrul atins după refuz (n=%)', v_n; end if;

  perform set_config('request.jwt.claim.sub', '34200000-0000-4000-8000-000000000002', true);
  perform public.void_order_payments_and_cancel(v_o, 'returnat clientului');
  select status, cancelled_by into v_st, v_by from public.orders where id = v_o;
  if v_st <> 'cancelled' or v_by is distinct from '34200000-0000-4000-8000-000000000002'::uuid then
    raise exception 'CB4 FAIL: status=%, cancelled_by=% (așteptat managerul)', v_st, v_by; end if;
  raise notice 'CB4 OK: storno doar admin; cancelled_by = managerul';
end $$;

-- ── CB5: PATCH direct — anti-falsificare + imuabilitate ─────────────────────
do $$
declare v_o uuid := '342f0000-0000-4000-8000-000000000004'; v_by uuid; v_hint text; v_state text;
begin
  perform set_config('request.jwt.claim.sub', '34200000-0000-4000-8000-000000000001', true);
  perform set_config('role', 'authenticated', true);
  -- Owner-ul încearcă să pună anularea în contul ospătarului.
  update public.orders set status = 'cancelled', cancelled_at = now(),
         cancelled_by = '34200000-0000-4000-8000-000000000003'
   where id = v_o;
  perform set_config('role', 'none', true);
  select cancelled_by into v_by from public.orders where id = v_o;
  if v_by is distinct from '34200000-0000-4000-8000-000000000001'::uuid then
    raise exception 'CB5 FAIL: uuid-ul clientului a fost acceptat (cancelled_by=%)', v_by; end if;

  -- Rescrierea ulterioară → refuz.
  perform set_config('role', 'authenticated', true);
  v_hint := null;
  begin
    update public.orders set cancelled_by = '34200000-0000-4000-8000-000000000003' where id = v_o;
  exception when others then get stacked diagnostics v_hint = pg_exception_hint, v_state = returned_sqlstate; end;
  if v_hint is distinct from 'cancelled_by_immutable' or v_state is distinct from '42501' then
    raise exception 'CB5 FAIL: rescrierea atribuirii nu a fost refuzată (hint=%, state=%)', v_hint, v_state; end if;
  -- Golirea pe un cont VIU → refuz (doar RI SET NULL o poate face).
  v_hint := null;
  begin
    update public.orders set cancelled_by = null where id = v_o;
  exception when others then get stacked diagnostics v_hint = pg_exception_hint; end;
  if v_hint is distinct from 'cancelled_by_immutable' then
    raise exception 'CB5 FAIL: golirea atribuirii unui cont viu a trecut (hint=%)', v_hint; end if;
  -- Control pozitiv: alte câmpuri se editează liber pe comanda anulată.
  update public.orders set notes = 'notă după anulare' where id = v_o;
  -- Ieșirea din cancelled → atribuirea dispare.
  update public.orders set status = 'new', cancelled_at = null where id = v_o;
  perform set_config('role', 'none', true);
  select cancelled_by into v_by from public.orders where id = v_o;
  if v_by is not null then
    raise exception 'CB5 FAIL: ieșirea din cancelled a păstrat cancelled_by=%', v_by; end if;
  raise notice 'CB5 OK: uuid-ul clientului ignorat, rescriere/golire refuzate, ieșirea golește';
end $$;

-- ── CB6: INSERT ─────────────────────────────────────────────────────────────
do $$
declare v_by uuid;
begin
  perform set_config('request.jwt.claim.sub', '34200000-0000-4000-8000-000000000001', true);
  insert into public.orders (id, restaurant_id, source, status, total, cancelled_by) values
    ('342f0000-0000-4000-8000-000000000011', '34210000-0000-4000-8000-000000000001', 'waiter', 'new', 10,
     '34200000-0000-4000-8000-000000000003');
  select cancelled_by into v_by from public.orders where id = '342f0000-0000-4000-8000-000000000011';
  if v_by is not null then raise exception 'CB6 FAIL: comandă ne-anulată cu cancelled_by=%', v_by; end if;

  insert into public.orders (id, restaurant_id, source, status, total, cancelled_at, cancelled_by) values
    ('342f0000-0000-4000-8000-000000000012', '34210000-0000-4000-8000-000000000001', 'waiter', 'cancelled', 10, now(),
     '34200000-0000-4000-8000-000000000003');
  select cancelled_by into v_by from public.orders where id = '342f0000-0000-4000-8000-000000000012';
  if v_by is distinct from '34200000-0000-4000-8000-000000000001'::uuid then
    raise exception 'CB6 FAIL: INSERT anulat → cancelled_by=% (așteptat apelantul)', v_by; end if;

  -- Fără JWT (janitor pe pg_cron): anulare AUTOMATĂ → NULL.
  perform set_config('request.jwt.claim.sub', '', true);
  update public.orders set status = 'cancelled', cancelled_at = now(), cancel_reason = 'Expirată automat'
   where id = '342f0000-0000-4000-8000-000000000005';
  select cancelled_by into v_by from public.orders where id = '342f0000-0000-4000-8000-000000000005';
  if v_by is not null then raise exception 'CB6 FAIL: anularea fără JWT a primit cancelled_by=%', v_by; end if;
  raise notice 'CB6 OK: INSERT forțat, anularea automată rămâne NULL';
end $$;

-- ── CB7: citirea — bucătăria vede cine a anulat ─────────────────────────────
-- O anulare VECHE (în afara ferestrei) și una a altui restaurant.
update public.orders set cancelled_at = now() - interval '3 days'
 where id = '342f0000-0000-4000-8000-000000000012';
select set_config('request.jwt.claim.sub', '34200000-0000-4000-8000-000000000005', true);
update public.orders set status = 'cancelled', cancelled_at = now()
 where id = '342f0000-0000-4000-8000-000000000006';

do $$
declare v_n int; v_name text; v_reason text; v_hint text; v_state text; v_ids uuid[];
begin
  perform set_config('request.jwt.claim.sub', '34200000-0000-4000-8000-000000000004', true);
  perform set_config('role', 'authenticated', true);
  select count(*), array_agg(order_id) into v_n, v_ids
    from public.list_recent_cancellations('34210000-0000-4000-8000-000000000001');
  select cancelled_by_name, cancel_reason into v_name, v_reason
    from public.list_recent_cancellations('34210000-0000-4000-8000-000000000001')
   where order_id = '342f0000-0000-4000-8000-000000000001';
  perform set_config('role', 'none', true);
  -- 001 (ospătar), 003 (manager, storno), 005 (automat) — nu 012 (vechi), nu 006 (alt local).
  if v_n <> 3 or '342f0000-0000-4000-8000-000000000012'::uuid = any (v_ids)
     or '342f0000-0000-4000-8000-000000000006'::uuid = any (v_ids) then
    raise exception 'CB7 FAIL: setul vizibil bucătăriei e greșit (n=%, ids=%)', v_n, v_ids; end if;
  if v_name is distinct from 'Ion Ospătar' or v_reason is distinct from 'clientul a plecat' then
    raise exception 'CB7 FAIL: bucătăria nu vede cine/de ce (name=%, reason=%)', v_name, v_reason; end if;

  -- Un străin (owner-ul ALTUI local) → refuz.
  perform set_config('request.jwt.claim.sub', '34200000-0000-4000-8000-000000000005', true);
  perform set_config('role', 'authenticated', true);
  v_hint := null;
  begin
    perform * from public.list_recent_cancellations('34210000-0000-4000-8000-000000000001');
  exception when others then get stacked diagnostics v_hint = pg_exception_hint, v_state = returned_sqlstate; end;
  perform set_config('role', 'none', true);
  if v_hint is distinct from 'unauthorized' or v_state is distinct from '42501' then
    raise exception 'CB7 FAIL: un străin a citit anulările (hint=%, state=%)', v_hint, v_state; end if;

  if has_function_privilege('anon', 'public.list_recent_cancellations(uuid, integer)', 'EXECUTE') then
    raise exception 'CB7 FAIL: anon poate apela list_recent_cancellations'; end if;
  raise notice 'CB7 OK: bucătăria vede numele + motivul; străinul și anon refuzați';
end $$;

-- ── CB8: ștergerea GDPR a ospătarului — RI SET NULL trece prin trigger ──────
do $$
declare v_by uuid; v_st text;
begin
  perform set_config('request.jwt.claim.sub', '', true);
  delete from auth.users where id = '34200000-0000-4000-8000-000000000003';
  select status, cancelled_by into v_st, v_by from public.orders where id = '342f0000-0000-4000-8000-000000000001';
  if v_st <> 'cancelled' or v_by is not null then
    raise exception 'CB8 FAIL: după ștergerea contului status=%, cancelled_by=%', v_st, v_by; end if;
  raise notice 'CB8 OK: contul șters → cancelled_by NULL, comanda rămâne anulată';
end $$;

-- ── CB9: catalog ────────────────────────────────────────────────────────────
do $$
declare v_attrs text[]; r record;
begin
  select array_agg(a.attname::text order by a.attname collate "C") into v_attrs
    from pg_trigger t
    join pg_attribute a on a.attrelid = t.tgrelid and a.attnum = any (t.tgattr::int2[])
   where t.tgrelid = 'public.orders'::regclass and t.tgname = 'trg_orders_cancelled_by';
  if not exists (select 1 from pg_trigger where tgrelid = 'public.orders'::regclass
                  and tgname = 'trg_orders_cancelled_by' and tgtype = 23 and tgenabled = 'O')
     or v_attrs is distinct from array['cancelled_by', 'status'] then
    raise exception 'CB9 FAIL: trigger-ul lipsește / altă formă (coloane %)', v_attrs; end if;
  if not exists (select 1 from pg_proc where oid = 'public.orders_set_cancelled_by()'::regprocedure
                  and prosecdef and proconfig @> array['search_path=public, pg_temp'])
     or not exists (select 1 from pg_proc where oid = 'public.list_recent_cancellations(uuid, integer)'::regprocedure
                  and prosecdef and proconfig @> array['search_path=public, pg_temp']) then
    raise exception 'CB9 FAIL: funcțiile nu sunt DEFINER cu public, pg_temp'; end if;
  for r in select unnest(array['anon', 'authenticated', 'service_role']) as rol loop
    if has_function_privilege(r.rol, 'public.orders_set_cancelled_by()', 'EXECUTE') then
      raise exception 'CB9 FAIL: % poate executa funcția de trigger prin /rpc', r.rol; end if;
  end loop;
  if not exists (select 1 from pg_indexes where schemaname = 'public' and tablename = 'orders'
                  and indexname = 'orders_cancelled_by_fkey_idx') then
    raise exception 'CB9 FAIL: lipsește indexul FK orders_cancelled_by_fkey_idx'; end if;
  raise notice 'CB9 OK: trigger 23 pe (cancelled_by, status), DEFINER + pg_temp, neapelabil, index FK';
end $$;

rollback;
