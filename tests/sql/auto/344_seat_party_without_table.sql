-- tests/sql/auto/344_seat_party_without_table.sql
-- =============================================================================
-- SR44-1…SR44-10 — clichetul PERMANENT al mig 344: un grup deja așezat FĂRĂ masă
-- (walk-in „fără masă”, 340) primește o masă prin `seat_reservation`, cu exact
-- aceleași gărzi ca o rezervare nesosită. Catalogul (o semnătură, DEFINER,
-- grant-uri) îl ține SR9 din suita 343, pe starea finală a lanțului.
-- Apelurile rulează SUB rolul REAL `authenticated`. Autonom, ROLLBACK la final.
--
--   SR44-1  drumul real: ospătarul adaugă un walk-in „fără masă” prin
--           `create_reservation_staff` (→ `seated`, fără masă), apoi îi dă T1.
--           După alocare grupul ȚINE masa: altă rezervare suprapusă pe T1 →
--           `table_unavailable`. [PICĂ: replay fără 344
--           (`reservation_not_seatable`)]
--   SR44-2  retrimiterea pe aceeași masă = `already:true`; pe ALTĂ masă →
--           `reservation_not_seatable`, rândul neatins.
--           [PICĂ: `seated` admis necondiționat]
--   SR44-3  momentul: `updated_at` (panoul „Stadiu mese” îl citește drept
--           momentul așezării) devine acum; nicio altă coloană nu se schimbă în
--           afară de masă. [PICĂ: UPDATE care atinge și ora / PII]
--   SR44-4  disponibilitatea: masă ocupată pe interval → `table_unavailable`,
--           grupul rămâne fără masă; expirată / anulată / adiacentă nu
--           blochează (control pozitiv).
--   SR44-5  masa: a altui restaurant / inactivă / NULL → `table_invalid`.
--           [PICĂ: comparația cu `is not distinct from` — NULL = „deja așezat”]
--   SR44-6  identitatea: bucătăria și fondatorul fără apartenență reală →
--           `role_insufficient`; owner străin = id inexistent
--           (`reservation_not_found`); UPDATE-ul direct al ospătarului →
--           `waiter_field_locked`. Control pozitiv: owner, manager și
--           fondatorul cu membership REAL alocă masa.
--   SR44-7  doar `seated` s-a deschis: completed / cancelled / no_show /
--           expired fără masă → `reservation_not_seatable`.
--   SR44-8  o rezervare `confirmed` cu masa DEJA pre-alocată se așază pe masa ei:
--           nu intră în conflict cu ea însăși. Cu altă rezervare pe masă rămâne
--           refuzată. [PICĂ: verificarea de suprapunere fără `r.id <> v_res.id`]
--   SR44-9  clichet STRUCTURAL, pe starea finală a lanțului: rândul e citit cu
--           `for update`, iar lacătul per restaurant se ia ÎNAINTE de verificarea
--           de suprapunere. Un test pe o singură sesiune nu poate exersa lacătele;
--           fără primul, doi ospătari care aleg simultan mese diferite primesc
--           amândoi `ok`, iar masa primului e suprascrisă tăcut (verificat cu două
--           sesiuni). [PICĂ: oricare lacăt scos sau rămas doar într-un comentariu]
--   SR44-10 intervalul grupului așezat fără masă s-a încheiat → `reservation_ended`,
--           rândul neatins: panoul și suprapunerile se opresc la `ends_at`, deci
--           masa ar fi rămas „liberă”. Control: cu intervalul în curs primește
--           masa; o rezervare NESOSITĂ peste interval se așază ca în 343.
--           [PICĂ: fără verificarea pe `ends_at`; verificarea pusă pe orice stare]
-- =============================================================================

begin;

insert into auth.users (id, email) values
  ('34400000-0000-4000-8000-0000000000a1', 'sr344-owner@sr.test'),
  ('34400000-0000-4000-8000-0000000000a2', 'sr344-waiter@sr.test'),
  ('34400000-0000-4000-8000-0000000000a3', 'sr344-kitchen@sr.test'),
  ('34400000-0000-4000-8000-0000000000a4', 'sr344-manager@sr.test'),
  ('34400000-0000-4000-8000-0000000000a5', 'sr344-other@sr.test'),
  ('34400000-0000-4000-8000-0000000000a6', 'sr344-founder@sr.test')
  on conflict (id) do nothing;
insert into public.profiles (id, email)
  select id, email from auth.users where id::text like '34400000-%'
  on conflict (id) do nothing;
-- Limita de membri (131) respinge membership-urile pe free.
update public.profiles set plan = 'enterprise'
 where id in ('34400000-0000-4000-8000-0000000000a1', '34400000-0000-4000-8000-0000000000a5');
update public.profiles set is_platform_admin = true, mfa_enforced = false
 where id = '34400000-0000-4000-8000-0000000000a6';

insert into public.restaurants (id, owner_id, name, slug, city, is_active) values
  ('34400000-0000-4000-8000-000000000001', '34400000-0000-4000-8000-0000000000a1', 'SR44 A', 'sr344-a', 'Cluj', true),
  ('34400000-0000-4000-8000-000000000002', '34400000-0000-4000-8000-0000000000a5', 'SR44 B', 'sr344-b', 'Cluj', true);
insert into public.restaurant_memberships (restaurant_id, user_id, role) values
  ('34400000-0000-4000-8000-000000000001', '34400000-0000-4000-8000-0000000000a2', 'waiter'),
  ('34400000-0000-4000-8000-000000000001', '34400000-0000-4000-8000-0000000000a3', 'kitchen'),
  ('34400000-0000-4000-8000-000000000001', '34400000-0000-4000-8000-0000000000a4', 'manager');
insert into public.restaurant_modules (restaurant_id, module_key, enabled) values
  ('34400000-0000-4000-8000-000000000001', 'reservations', true)
  on conflict (restaurant_id, module_key) do update set enabled = excluded.enabled;

insert into public.tables (id, restaurant_id, name, slug, seats, is_active) values
  ('34400000-0000-4000-8000-0000000000c1', '34400000-0000-4000-8000-000000000001', 'T1', 'sr44-t1', 4, true),
  ('34400000-0000-4000-8000-0000000000c2', '34400000-0000-4000-8000-000000000001', 'T2', 'sr44-t2', 4, true),
  ('34400000-0000-4000-8000-0000000000c3', '34400000-0000-4000-8000-000000000001', 'T3', 'sr44-t3', 4, true),
  ('34400000-0000-4000-8000-0000000000c5', '34400000-0000-4000-8000-000000000001', 'T5 inactivă', 'sr44-t5', 4, false),
  ('34400000-0000-4000-8000-0000000000c9', '34400000-0000-4000-8000-000000000002', 'B1', 'sr44-b1', 4, true);

create function pg_temp.tid(p text) returns uuid language sql
as $f$ select ('34400000-0000-4000-8000-0000000000' || p)::uuid $f$;

-- Rezervare inserată ca postgres (fixtură), modificată ultima dată acum 2 ore.
-- `source` = dashboard: rate-limit-ul 115 lovește doar `public`.
create function pg_temp.resv(p_id text, p_status text, p_table text, p_from_min int, p_to_min int)
returns uuid language plpgsql as $f$
declare v_id uuid := ('34400000-0000-4000-8000-000000000' || p_id)::uuid;
begin
  insert into public.reservations (id, restaurant_id, table_id, customer_name, customer_phone,
                                   party_size, starts_at, ends_at, status, source, updated_at)
  values (v_id, '34400000-0000-4000-8000-000000000001', pg_temp.tid(p_table),
          'Client ' || p_id, '+40722000344', 2,
          date_trunc('hour', now()) + interval '1 day' + make_interval(mins => p_from_min),
          date_trunc('hour', now()) + interval '1 day' + make_interval(mins => p_to_min),
          p_status, 'dashboard', now() - interval '2 hours');
  return v_id;
end $f$;

-- Apel SUB `authenticated` cu identitatea dată: NULL (a trecut) sau hint-ul
-- (mesajul brut dacă eroarea n-are hint). `set_config('role')` stă ÎN AFARA
-- sub-blocului cu excepție.
create function pg_temp.as_user(p_user text, p_sql text) returns text
language plpgsql as $f$
declare v_hint text; v_msg text; v_out text := null;
begin
  perform set_config('request.jwt.claim.sub', pg_temp.tid(p_user)::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql;
  exception when others then
    get stacked diagnostics v_hint = pg_exception_hint, v_msg = message_text;
    v_out := coalesce(nullif(v_hint, ''), v_msg);
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  return v_out;
end $f$;

create function pg_temp.seat(p_user text, p_res uuid, p_table uuid) returns text language sql
as $f$ select pg_temp.as_user(p_user, format('select public.seat_reservation(%L::uuid, %L::uuid)', p_res, p_table)) $f$;

create function pg_temp.st(p_id uuid) returns text language sql
as $f$ select status || '@' || coalesce(right(table_id::text, 2), '-') from public.reservations where id = p_id $f$;

-- ── SR44-1: walk-in „fără masă” → masă ──────────────────────────────────────
do $$
declare v_ret jsonb; v_id uuid; v_other uuid; v_err text;
begin
  perform set_config('request.jwt.claim.sub', pg_temp.tid('a2')::text, true);
  perform set_config('role', 'authenticated', true);
  v_ret := public.create_reservation_staff(
    p_restaurant_id => '34400000-0000-4000-8000-000000000001', p_customer_name => null,
    p_customer_phone => null, p_party_size => 3, p_source => 'walk_in');
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  v_id := (v_ret ->> 'id')::uuid;
  if pg_temp.st(v_id) is distinct from 'seated@-' then
    raise exception 'SR44-1 SETUP: walk-in-ul e %', pg_temp.st(v_id); end if;

  v_err := pg_temp.seat('a2', v_id, pg_temp.tid('c1'));
  if v_err is not null then
    raise exception 'SR44-1: grupul așezat fără masă nu poate primi o masă: %', v_err; end if;
  if pg_temp.st(v_id) is distinct from 'seated@c1' then
    raise exception 'SR44-1: rândul e %', pg_temp.st(v_id); end if;

  -- Masa e acum ținută: altă rezervare pe ACELAȘI interval e refuzată pe ea.
  insert into public.reservations (id, restaurant_id, customer_name, customer_phone, party_size,
                                   starts_at, ends_at, status, source)
    select '34400000-0000-4000-8000-000000000b99', restaurant_id, 'Altul', '+40722000345', 2,
           starts_at, ends_at, 'confirmed', 'dashboard'
      from public.reservations where id = v_id
    returning id into v_other;
  v_err := pg_temp.seat('a2', v_other, pg_temp.tid('c1'));
  if v_err is distinct from 'table_unavailable' then
    raise exception 'SR44-1: masa grupului nu e ținută, a dat %', v_err; end if;
  raise notice 'SR44-1 PASS: walk-in-ul fără masă primește o masă și o ține';
end $$;

-- ── SR44-2: retrimiterea și altă masă ───────────────────────────────────────
do $$
declare v_id uuid; v_ret jsonb; v_err text;
begin
  v_id := pg_temp.resv('b02', 'seated', null, 60, 180);
  if pg_temp.seat('a2', v_id, pg_temp.tid('c1')) is not null then
    raise exception 'SR44-2: prima alocare a picat'; end if;
  perform set_config('request.jwt.claim.sub', pg_temp.tid('a2')::text, true);
  perform set_config('role', 'authenticated', true);
  v_ret := public.seat_reservation(v_id, pg_temp.tid('c1'));
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  if (v_ret ->> 'already') is distinct from 'true' then
    raise exception 'SR44-2: retrimiterea nu e idempotentă: %', v_ret; end if;
  v_err := pg_temp.seat('a2', v_id, pg_temp.tid('c2'));
  if v_err is distinct from 'reservation_not_seatable' then
    raise exception 'SR44-2: mutarea pe altă masă trebuia refuzată, a dat %', v_err; end if;
  if pg_temp.st(v_id) is distinct from 'seated@c1' then
    raise exception 'SR44-2: rândul e %', pg_temp.st(v_id); end if;
  raise notice 'SR44-2 PASS: aceeași masă = already, altă masă = refuz';
end $$;

-- ── SR44-3: momentul și restul coloanelor ───────────────────────────────────
do $$
declare v_id uuid; v_before jsonb; v_after jsonb;
begin
  v_id := pg_temp.resv('b03', 'seated', null, 300, 400);
  select to_jsonb(r) into v_before from public.reservations r where id = v_id;
  if (v_before ->> 'updated_at')::timestamptz is not distinct from now() then
    raise exception 'SR44-3 SETUP: updated_at trebuia să fie în urmă'; end if;
  -- Ca owner: pentru ospătar, trigger-ul de coloane (143) ar masca o scriere
  -- prea largă a RPC-ului.
  if pg_temp.seat('a1', v_id, pg_temp.tid('c1')) is not null then
    raise exception 'SR44-3: alocarea a picat'; end if;
  select to_jsonb(r) into v_after from public.reservations r where id = v_id;
  if (v_after ->> 'updated_at')::timestamptz is distinct from now() then
    raise exception 'SR44-3: updated_at nu e momentul alocării: %', v_after ->> 'updated_at'; end if;
  if (v_after - array['table_id', 'updated_at']) is distinct from (v_before - array['table_id', 'updated_at']) then
    raise exception 'SR44-3: s-au schimbat și alte coloane: % → %', v_before, v_after; end if;
  raise notice 'SR44-3 PASS: doar masa și momentul se schimbă';
end $$;

-- ── SR44-4: disponibilitatea ────────────────────────────────────────────────
do $$
declare v_id uuid; v_x uuid; v_err text;
begin
  v_x  := pg_temp.resv('b04', 'confirmed', 'c1', 500, 600);
  v_x  := pg_temp.resv('b05', 'expired',   'c2', 500, 600);
  v_x  := pg_temp.resv('b06', 'cancelled', 'c2', 500, 600);
  v_x  := pg_temp.resv('b07', 'confirmed', 'c2', 650, 700);
  v_id := pg_temp.resv('b08', 'seated', null, 550, 650);
  v_err := pg_temp.seat('a2', v_id, pg_temp.tid('c1'));
  if v_err is distinct from 'table_unavailable' then
    raise exception 'SR44-4: masa ocupată trebuia refuzată, a dat %', v_err; end if;
  if pg_temp.st(v_id) is distinct from 'seated@-' then
    raise exception 'SR44-4: refuzul a schimbat rândul: %', pg_temp.st(v_id); end if;
  v_err := pg_temp.seat('a2', v_id, pg_temp.tid('c2'));
  if v_err is not null or pg_temp.st(v_id) is distinct from 'seated@c2' then
    raise exception 'SR44-4: expirată/anulată/adiacentă nu blochează: % / %', v_err, pg_temp.st(v_id); end if;
  raise notice 'SR44-4 PASS: suprapunerea activă refuzată, restul trec';
end $$;

-- ── SR44-5: masa ────────────────────────────────────────────────────────────
do $$
declare v_id uuid; v_err text; v_t uuid;
begin
  v_id := pg_temp.resv('b09', 'seated', null, 800, 900);
  foreach v_t in array array[pg_temp.tid('c9'), pg_temp.tid('c5'), null::uuid] loop
    v_err := pg_temp.seat('a2', v_id, v_t);
    if v_err is distinct from 'table_invalid' then
      raise exception 'SR44-5: masa % trebuia respinsă cu table_invalid, a dat %', v_t, v_err; end if;
  end loop;
  if pg_temp.st(v_id) is distinct from 'seated@-' then
    raise exception 'SR44-5: rândul s-a schimbat: %', pg_temp.st(v_id); end if;
  raise notice 'SR44-5 PASS: masă străină / inactivă / lipsă respinse';
end $$;

-- ── SR44-6: identitatea ─────────────────────────────────────────────────────
do $$
declare v_id uuid; v_m uuid; v_f uuid; v_err text; v_err2 text;
begin
  v_id := pg_temp.resv('b10', 'seated', null, 1000, 1100);
  v_err := pg_temp.seat('a3', v_id, pg_temp.tid('c1'));
  if v_err is distinct from 'role_insufficient' then
    raise exception 'SR44-6: bucătăria trebuia refuzată, a dat %', v_err; end if;
  v_err := pg_temp.seat('a6', v_id, pg_temp.tid('c1'));
  if v_err is distinct from 'role_insufficient' then
    raise exception 'SR44-6: fondatorul fără apartenență trebuia refuzat, a dat %', v_err; end if;
  v_err  := pg_temp.seat('a5', v_id, pg_temp.tid('c9'));
  v_err2 := pg_temp.seat('a5', gen_random_uuid(), pg_temp.tid('c9'));
  if v_err is distinct from 'reservation_not_found' or v_err2 is distinct from 'reservation_not_found' then
    raise exception 'SR44-6: străin=% inexistent=%', v_err, v_err2; end if;
  v_err := pg_temp.as_user('a2', format(
    'update public.reservations set table_id = %L::uuid where id = %L::uuid', pg_temp.tid('c1'), v_id));
  if v_err is distinct from 'waiter_field_locked' then
    raise exception 'SR44-6: UPDATE-ul direct al ospătarului trebuia respins, a dat %', v_err; end if;
  if pg_temp.st(v_id) is distinct from 'seated@-' then
    raise exception 'SR44-6: un refuz a schimbat rândul: %', pg_temp.st(v_id); end if;

  -- Control pozitiv: owner, manager, fondatorul cu membership real.
  v_m := pg_temp.resv('b11', 'seated', null, 1000, 1100);
  v_f := pg_temp.resv('b12', 'seated', null, 1000, 1100);
  v_err := pg_temp.seat('a1', v_id, pg_temp.tid('c1'));
  if v_err is not null then raise exception 'SR44-6: owner refuzat: %', v_err; end if;
  v_err := pg_temp.seat('a4', v_m, pg_temp.tid('c2'));
  if v_err is not null then raise exception 'SR44-6: manager refuzat: %', v_err; end if;
  insert into public.restaurant_memberships (restaurant_id, user_id, role)
    values ('34400000-0000-4000-8000-000000000001', pg_temp.tid('a6'), 'manager');
  v_err := pg_temp.seat('a6', v_f, pg_temp.tid('c3'));
  if v_err is not null then raise exception 'SR44-6: fondatorul membru refuzat: %', v_err; end if;
  if pg_temp.st(v_id) || pg_temp.st(v_m) || pg_temp.st(v_f)
     is distinct from 'seated@c1seated@c2seated@c3' then
    raise exception 'SR44-6: rânduri % % %', pg_temp.st(v_id), pg_temp.st(v_m), pg_temp.st(v_f); end if;
  raise notice 'SR44-6 PASS: aceleași identități ca la 343';
end $$;

-- ── SR44-7: stările terminale fără masă ─────────────────────────────────────
do $$
declare v_s text; v_i int := 20; v_id uuid; v_err text;
begin
  foreach v_s in array array['completed', 'cancelled', 'no_show', 'expired'] loop
    v_i := v_i + 1;
    v_id := pg_temp.resv('b' || v_i, v_s, null, 2000, 2100);
    v_err := pg_temp.seat('a2', v_id, pg_temp.tid('c1'));
    if v_err is distinct from 'reservation_not_seatable' then
      raise exception 'SR44-7: % fără masă trebuia refuzată, a dat %', v_s, v_err; end if;
    if pg_temp.st(v_id) is distinct from v_s || '@-' then
      raise exception 'SR44-7: rândul % s-a schimbat: %', v_s, pg_temp.st(v_id); end if;
  end loop;
  raise notice 'SR44-7 PASS: doar un grup așezat primește masă';
end $$;

-- ── SR44-8: masa pre-alocată ────────────────────────────────────────────────
do $$
declare v_id uuid; v_x uuid; v_err text;
begin
  v_id := pg_temp.resv('b30', 'confirmed', 'c1', 3000, 3100);
  v_err := pg_temp.seat('a2', v_id, pg_temp.tid('c1'));
  if v_err is not null or pg_temp.st(v_id) is distinct from 'seated@c1' then
    raise exception 'SR44-8: rezervarea nu se poate așeza pe masa ei: % / %', v_err, pg_temp.st(v_id); end if;
  -- Contrast: aceeași masă, altă rezervare suprapusă → refuz.
  v_x := pg_temp.resv('b31', 'confirmed', null, 3050, 3150);
  v_err := pg_temp.seat('a2', v_x, pg_temp.tid('c1'));
  if v_err is distinct from 'table_unavailable' then
    raise exception 'SR44-8: masa ocupată de altcineva trebuia refuzată, a dat %', v_err; end if;
  raise notice 'SR44-8 PASS: masa pre-alocată nu e în conflict cu ea însăși';
end $$;

-- ── SR44-9: lacătele ────────────────────────────────────────────────────────
do $$
declare
  -- Fără comentarii: un lacăt rămas doar în text nu blochează nimic.
  v_src text := regexp_replace(
    pg_get_functiondef('public.seat_reservation(uuid,uuid)'::regprocedure), '--[^\n]*', '', 'g');
  v_lock int; v_overlap int;
begin
  if v_src !~ 'from\s+public\.reservations\s+where\s+id\s*=\s*p_reservation_id\s+for\s+update' then
    raise exception 'SR44-9: rezervarea nu e citită cu FOR UPDATE'; end if;
  v_lock := position('pg_advisory_xact_lock(hashtext(''reservation:'' || v_res.restaurant_id::text))' in v_src);
  v_overlap := position('r.table_id = p_table_id' in v_src);
  if v_lock = 0 then
    raise exception 'SR44-9: lipsește lacătul per restaurant (cheia rezervărilor publice)'; end if;
  if v_overlap = 0 or v_lock > v_overlap then
    raise exception 'SR44-9: lacătul nu e înaintea verificării de suprapunere (% / %)', v_lock, v_overlap; end if;
  raise notice 'SR44-9 PASS: rândul și restaurantul sunt blocate înainte de verificare';
end $$;

-- ── SR44-10: intervalul încheiat ────────────────────────────────────────────
-- `resv` numără minutele de la ora fixă de MÂINE; −1440 e începutul orei curente.
do $$
declare v_over uuid; v_live uuid; v_late uuid; v_err text;
begin
  v_over := pg_temp.resv('b40', 'seated', null, -1530, -1440);
  v_err := pg_temp.seat('a2', v_over, pg_temp.tid('c2'));
  if v_err is distinct from 'reservation_ended' then
    raise exception 'SR44-10: intervalul încheiat trebuia refuzat, a dat %', v_err; end if;
  if pg_temp.st(v_over) is distinct from 'seated@-' then
    raise exception 'SR44-10: rândul refuzat s-a schimbat: %', pg_temp.st(v_over); end if;

  v_live := pg_temp.resv('b41', 'seated', null, -1500, -1320);
  v_err := pg_temp.seat('a2', v_live, pg_temp.tid('c2'));
  if v_err is not null or pg_temp.st(v_live) is distinct from 'seated@c2' then
    raise exception 'SR44-10: intervalul în curs trebuia acceptat: % / %', v_err, pg_temp.st(v_live); end if;

  v_late := pg_temp.resv('b42', 'confirmed', null, -1530, -1440);
  v_err := pg_temp.seat('a2', v_late, pg_temp.tid('c3'));
  if v_err is not null or pg_temp.st(v_late) is distinct from 'seated@c3' then
    raise exception 'SR44-10: clientul întârziat trebuia așezat ca în 343: % / %', v_err, pg_temp.st(v_late); end if;
  raise notice 'SR44-10 PASS: un interval încheiat nu mai primește masă';
end $$;

rollback;
