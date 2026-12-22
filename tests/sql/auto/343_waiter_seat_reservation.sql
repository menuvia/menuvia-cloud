-- tests/sql/auto/343_waiter_seat_reservation.sql
-- =============================================================================
-- SR1–SR10 — clichetul PERMANENT al mig 343: ospătarul alege / schimbă masa la
-- „Așezat”, DOAR prin `seat_reservation`, doar pe o masă liberă a localului.
-- Toate apelurile rulează SUB rolul REAL `authenticated` (ca PostgREST), cu
-- identitatea din `request.jwt.claim.sub`. Autonom, ROLLBACK la final.
--
--   SR1  control pozitiv: ospătarul așază o rezervare FĂRĂ masă pe T1 și MUTĂ
--        o rezervare pre-alocată pe T2 la T3 → `seated` pe masa aleasă.
--        [PICĂ: replay fără 343 (funcția lipsește); trigger-ul de coloane fără
--         excepția pe marker (`waiter_field_locked`)]
--   SR2  UPDATE-ul DIRECT al ospătarului rămâne îngrădit: cu masă schimbată →
--        `waiter_field_locked`; control: doar statusul, pe masa pre-alocată,
--        trece (politica 143 neatinsă).
--        [PICĂ: lărgirea trigger-ului / politicii pentru UPDATE direct]
--   SR3  disponibilitatea: o rezervare `confirmed` care se suprapune pe masă →
--        `table_unavailable`, rândul rămâne neatins; una `expired`/`cancelled`
--        suprapusă NU blochează (predicatul 289); una adiacentă (`[)`) nu
--        blochează. [PICĂ: predicatul fără `expired`. Fără pre-verificare,
--        EXCLUDE-ul + backstop-ul dau ACELAȘI hint — pre-verificarea există ca
--        refuzul să vină înaintea scrierii, nu ca singură apărare]
--   SR4  masa: a altui restaurant / inactivă / NULL → `table_invalid`.
--   SR5  identitatea: bucătăria → `role_insufficient`; un owner străin și un
--        id inexistent → ACEEAȘI eroare `reservation_not_found`.
--        [PICĂ: `kitchen` admis; gate-ul `is_member` scos (străinul primește
--         `role_insufficient` = oracol de existență)]
--   SR6  starea: `cancelled`/`completed` → `reservation_not_seatable`; a doua
--        așezare pe aceeași masă = `already:true`; pe altă masă → refuz.
--   SR7  markerul nu scapă: după RPC e gol; un marker pe ALT id nu deblochează
--        masa unui UPDATE direct. [PICĂ: excepția fără egalitatea pe id]
--   SR8  owner și manager pot așeza prin același RPC (control pozitiv).
--   SR9  catalogul: o semnătură, DEFINER + `public, pg_temp`, EXECUTE doar
--        `authenticated` (nu PUBLIC/anon/service_role); funcția de trigger
--        nechemabilă de anon/authenticated. [PICĂ: grant către anon]
--   SR10 fondatorul în founder-view e READ-ONLY pe rezervări (decizia din 339):
--        platform admin FĂRĂ apartenență reală → `role_insufficient`, rândul
--        neatins, deși `my_role` îi dă un rol virtual de manager (verificat în
--        test). Control pozitiv: același cont cu membership real așază.
--        [PICĂ: verificarea apartenenței reale scoasă]
-- =============================================================================

begin;

insert into auth.users (id, email) values
  ('34300000-0000-4000-8000-0000000000a1', 'sr343-owner@sr.test'),
  ('34300000-0000-4000-8000-0000000000a2', 'sr343-waiter@sr.test'),
  ('34300000-0000-4000-8000-0000000000a3', 'sr343-kitchen@sr.test'),
  ('34300000-0000-4000-8000-0000000000a4', 'sr343-manager@sr.test'),
  ('34300000-0000-4000-8000-0000000000a5', 'sr343-other@sr.test')
  on conflict (id) do nothing;
insert into public.profiles (id, email) values
  ('34300000-0000-4000-8000-0000000000a1', 'sr343-owner@sr.test'),
  ('34300000-0000-4000-8000-0000000000a2', 'sr343-waiter@sr.test'),
  ('34300000-0000-4000-8000-0000000000a3', 'sr343-kitchen@sr.test'),
  ('34300000-0000-4000-8000-0000000000a4', 'sr343-manager@sr.test'),
  ('34300000-0000-4000-8000-0000000000a5', 'sr343-other@sr.test')
  on conflict (id) do nothing;
-- Limita de membri (131) respinge membership-urile pe free.
update public.profiles set plan = 'enterprise'
 where id in ('34300000-0000-4000-8000-0000000000a1', '34300000-0000-4000-8000-0000000000a5');

insert into public.restaurants (id, owner_id, name, slug, city, is_active) values
  ('34300000-0000-4000-8000-000000000001', '34300000-0000-4000-8000-0000000000a1', 'SR A', 'sr343-a', 'Cluj', true),
  ('34300000-0000-4000-8000-000000000002', '34300000-0000-4000-8000-0000000000a5', 'SR B', 'sr343-b', 'Cluj', true);
insert into public.restaurant_memberships (restaurant_id, user_id, role) values
  ('34300000-0000-4000-8000-000000000001', '34300000-0000-4000-8000-0000000000a2', 'waiter'),
  ('34300000-0000-4000-8000-000000000001', '34300000-0000-4000-8000-0000000000a3', 'kitchen'),
  ('34300000-0000-4000-8000-000000000001', '34300000-0000-4000-8000-0000000000a4', 'manager');

insert into public.tables (id, restaurant_id, name, slug, seats, is_active) values
  ('34300000-0000-4000-8000-0000000000c1', '34300000-0000-4000-8000-000000000001', 'T1', 'sr-t1', 4, true),
  ('34300000-0000-4000-8000-0000000000c2', '34300000-0000-4000-8000-000000000001', 'T2', 'sr-t2', 4, true),
  ('34300000-0000-4000-8000-0000000000c3', '34300000-0000-4000-8000-000000000001', 'T3', 'sr-t3', 4, true),
  ('34300000-0000-4000-8000-0000000000c4', '34300000-0000-4000-8000-000000000001', 'T4', 'sr-t4', 4, true),
  ('34300000-0000-4000-8000-0000000000c5', '34300000-0000-4000-8000-000000000001', 'T5 inactivă', 'sr-t5', 4, false),
  ('34300000-0000-4000-8000-0000000000c6', '34300000-0000-4000-8000-000000000001', 'T6', 'sr-t6', 4, true),
  ('34300000-0000-4000-8000-0000000000c9', '34300000-0000-4000-8000-000000000002', 'B1', 'sr-b1', 4, true);

-- Rezervările se inserează ca postgres (fixtura), cu sursa `dashboard`
-- (rate-limit-ul 115 lovește doar `public`).
create function pg_temp.sr_resv(p_id text, p_status text, p_table text, p_from_min int, p_to_min int)
returns uuid language plpgsql as $f$
declare v_id uuid := ('34300000-0000-4000-8000-0000000' || p_id)::uuid;
begin
  insert into public.reservations (id, restaurant_id, table_id, customer_name, customer_phone,
                                   party_size, starts_at, ends_at, status, source)
  values (v_id, '34300000-0000-4000-8000-000000000001',
          case when p_table is null then null else ('34300000-0000-4000-8000-0000000000' || p_table)::uuid end,
          'Client ' || p_id, '+40722000343', 2,
          date_trunc('hour', now()) + interval '1 day' + make_interval(mins => p_from_min),
          date_trunc('hour', now()) + interval '1 day' + make_interval(mins => p_to_min),
          p_status, 'dashboard');
  return v_id;
end $f$;

create function pg_temp.sr_tid(p text) returns uuid language sql
as $f$ select ('34300000-0000-4000-8000-0000000000' || p)::uuid $f$;

-- Apel SUB `authenticated` cu identitatea dată; întoarce null (a trecut) sau
-- 'hint|mesaj'. `set_config('role')` ÎN AFARA sub-blocului cu excepție.
create function pg_temp.sr_as(p_user text, p_sql text) returns text
language plpgsql as $f$
declare v_hint text; v_msg text; v_out text := null;
begin
  perform set_config('request.jwt.claim.sub', '34300000-0000-4000-8000-0000000000' || p_user, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql;
  exception when others then
    get stacked diagnostics v_hint = pg_exception_hint, v_msg = message_text;
    v_out := coalesce(v_hint, '') || '|' || v_msg;
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.role', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  return v_out;
end $f$;

create function pg_temp.sr_seat(p_user text, p_res uuid, p_table uuid) returns text
language sql as $f$
  select pg_temp.sr_as(p_user, format('select public.seat_reservation(%L::uuid, %L::uuid)', p_res, p_table))
$f$;

create function pg_temp.sr_row(p_id uuid) returns text language sql
as $f$ select status || '@' || coalesce(table_id::text, '-') from public.reservations where id = p_id $f$;

-- ── SR1: control pozitiv ─────────────────────────────────────────────────────
do $$
declare v_a uuid; v_b uuid; v_err text;
begin
  v_a := pg_temp.sr_resv('00b01', 'confirmed', null, 60, 180);
  v_b := pg_temp.sr_resv('00b02', 'pending',   'c2', 60, 180);
  v_err := pg_temp.sr_seat('a2', v_a, pg_temp.sr_tid('c1'));
  if v_err is not null then raise exception 'SR1: ospătarul nu poate așeza fără masă: %', v_err; end if;
  if pg_temp.sr_row(v_a) is distinct from 'seated@' || pg_temp.sr_tid('c1') then
    raise exception 'SR1: rândul A e %', pg_temp.sr_row(v_a); end if;
  v_err := pg_temp.sr_seat('a2', v_b, pg_temp.sr_tid('c3'));
  if v_err is not null then raise exception 'SR1: ospătarul nu poate muta masa la așezare: %', v_err; end if;
  if pg_temp.sr_row(v_b) is distinct from 'seated@' || pg_temp.sr_tid('c3') then
    raise exception 'SR1: rândul B e %', pg_temp.sr_row(v_b); end if;
  raise notice 'SR1 PASS: ospătarul așază pe masa aleasă (fără masă și mutare)';
end $$;

-- ── SR2: UPDATE-ul direct rămâne îngrădit ────────────────────────────────────
do $$
declare v_c uuid; v_d uuid; v_err text;
begin
  v_c := pg_temp.sr_resv('00b03', 'confirmed', 'c4', 300, 400);
  v_err := pg_temp.sr_as('a2', format(
    'update public.reservations set status = %L, table_id = %L::uuid where id = %L::uuid',
    'seated', pg_temp.sr_tid('c6'), v_c));
  if v_err is null or split_part(v_err, '|', 1) is distinct from 'waiter_field_locked' then
    raise exception 'SR2: UPDATE direct cu masă schimbată trebuia respins, a dat %', v_err; end if;
  if pg_temp.sr_row(v_c) is distinct from 'confirmed@' || pg_temp.sr_tid('c4') then
    raise exception 'SR2: rândul s-a schimbat: %', pg_temp.sr_row(v_c); end if;
  v_d := pg_temp.sr_resv('00b04', 'confirmed', 'c6', 300, 400);
  v_err := pg_temp.sr_as('a2', format(
    'update public.reservations set status = %L where id = %L::uuid', 'seated', v_d));
  if v_err is not null then raise exception 'SR2: controlul (doar status) a picat: %', v_err; end if;
  if pg_temp.sr_row(v_d) is distinct from 'seated@' || pg_temp.sr_tid('c6') then
    raise exception 'SR2: controlul nu a scris: %', pg_temp.sr_row(v_d); end if;
  raise notice 'SR2 PASS: UPDATE direct cu masă respins, doar-status trece';
end $$;

-- ── SR3: disponibilitatea ────────────────────────────────────────────────────
do $$
declare v_blocker uuid; v_e uuid; v_f uuid; v_g uuid; v_err text;
begin
  -- T4 ține deja 00b03 (confirmed, 300–400). 00b05 pe 350–450 se suprapune.
  v_e := pg_temp.sr_resv('00b05', 'confirmed', null, 350, 450);
  v_err := pg_temp.sr_seat('a2', v_e, pg_temp.sr_tid('c4'));
  if v_err is null or split_part(v_err, '|', 1) is distinct from 'table_unavailable' then
    raise exception 'SR3: masa ocupată trebuia refuzată, a dat %', v_err; end if;
  if pg_temp.sr_row(v_e) is distinct from 'confirmed@-' then
    raise exception 'SR3: rândul refuzat s-a schimbat: %', pg_temp.sr_row(v_e); end if;

  -- Pe T2: o rezervare expirată și una anulată, suprapuse → NU blochează.
  -- (00b02 a plecat de pe T2 în SR1.)
  v_blocker := pg_temp.sr_resv('00b06', 'expired',   'c2', 500, 600);
  v_blocker := pg_temp.sr_resv('00b07', 'cancelled', 'c2', 500, 600);
  v_f := pg_temp.sr_resv('00b08', 'confirmed', null, 520, 620);
  v_err := pg_temp.sr_seat('a2', v_f, pg_temp.sr_tid('c2'));
  if v_err is not null then
    raise exception 'SR3: expirată/anulată nu au voie să blocheze masa: %', v_err; end if;

  -- Adiacentă (`[)`): 00b09 pe T2 începe exact când se termină 00b08 (620).
  v_g := pg_temp.sr_resv('00b09', 'confirmed', null, 620, 700);
  v_err := pg_temp.sr_seat('a2', v_g, pg_temp.sr_tid('c2'));
  if v_err is not null then raise exception 'SR3: adiacenta trebuia acceptată: %', v_err; end if;
  raise notice 'SR3 PASS: suprapunerea activă refuzată, expired/cancelled/adiacentă trec';
end $$;

-- ── SR4: masa ────────────────────────────────────────────────────────────────
do $$
declare v_h uuid; v_err text; v_t uuid;
begin
  v_h := pg_temp.sr_resv('00b10', 'confirmed', null, 800, 900);
  foreach v_t in array array[pg_temp.sr_tid('c9'), pg_temp.sr_tid('c5'), null::uuid] loop
    v_err := pg_temp.sr_seat('a2', v_h, v_t);
    if v_err is null or split_part(v_err, '|', 1) is distinct from 'table_invalid' then
      raise exception 'SR4: masa % trebuia respinsă cu table_invalid, a dat %', v_t, v_err; end if;
  end loop;
  if pg_temp.sr_row(v_h) is distinct from 'confirmed@-' then
    raise exception 'SR4: rândul s-a schimbat: %', pg_temp.sr_row(v_h); end if;
  raise notice 'SR4 PASS: masă străină / inactivă / lipsă respinse';
end $$;

-- ── SR5: identitatea ─────────────────────────────────────────────────────────
do $$
declare v_h uuid := pg_temp.sr_tid('00') ; v_err text; v_err2 text;
begin
  v_h := ('34300000-0000-4000-8000-000000000b10')::uuid;
  v_err := pg_temp.sr_seat('a3', v_h, pg_temp.sr_tid('c1'));
  if v_err is null or split_part(v_err, '|', 1) is distinct from 'role_insufficient' then
    raise exception 'SR5: bucătăria trebuia refuzată, a dat %', v_err; end if;
  v_err := pg_temp.sr_seat('a5', v_h, pg_temp.sr_tid('c9'));
  v_err2 := pg_temp.sr_seat('a5', gen_random_uuid(), pg_temp.sr_tid('c9'));
  if v_err is null or split_part(v_err, '|', 1) is distinct from 'reservation_not_found' then
    raise exception 'SR5: owner străin trebuia refuzat ca not_found, a dat %', v_err; end if;
  if v_err is distinct from v_err2 then
    raise exception 'SR5: oracol de existență: străin=% vs inexistent=%', v_err, v_err2; end if;
  if pg_temp.sr_row(v_h) is distinct from 'confirmed@-' then
    raise exception 'SR5: rândul s-a schimbat: %', pg_temp.sr_row(v_h); end if;
  raise notice 'SR5 PASS: bucătărie refuzată, străin = inexistent';
end $$;

-- ── SR6: starea ──────────────────────────────────────────────────────────────
do $$
declare v_i uuid; v_j uuid; v_a uuid := ('34300000-0000-4000-8000-000000000b01')::uuid;
        v_err text; v_ret jsonb;
begin
  v_i := pg_temp.sr_resv('00b11', 'cancelled', null, 1000, 1100);
  v_j := pg_temp.sr_resv('00b12', 'completed', null, 1200, 1300);
  v_err := pg_temp.sr_seat('a2', v_i, pg_temp.sr_tid('c6'));
  if v_err is null or split_part(v_err, '|', 1) is distinct from 'reservation_not_seatable' then
    raise exception 'SR6: anulata trebuia refuzată, a dat %', v_err; end if;
  v_err := pg_temp.sr_seat('a2', v_j, pg_temp.sr_tid('c6'));
  if v_err is null or split_part(v_err, '|', 1) is distinct from 'reservation_not_seatable' then
    raise exception 'SR6: încheiata trebuia refuzată, a dat %', v_err; end if;
  -- Dublu-tap: A e seated pe T1 din SR1.
  perform set_config('request.jwt.claim.sub', '34300000-0000-4000-8000-0000000000a2', true);
  perform set_config('role', 'authenticated', true);
  v_ret := public.seat_reservation(v_a, pg_temp.sr_tid('c1'));
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  if (v_ret ->> 'already') is distinct from 'true' then
    raise exception 'SR6: a doua așezare pe aceeași masă nu e idempotentă: %', v_ret; end if;
  v_err := pg_temp.sr_seat('a2', v_a, pg_temp.sr_tid('c6'));
  if v_err is null or split_part(v_err, '|', 1) is distinct from 'reservation_not_seatable' then
    raise exception 'SR6: mutarea după așezare trebuia refuzată, a dat %', v_err; end if;
  raise notice 'SR6 PASS: stări terminale refuzate, dublu-tap idempotent';
end $$;

-- ── SR7: markerul nu scapă ───────────────────────────────────────────────────
do $$
declare v_k uuid; v_l uuid; v_err text;
begin
  v_k := pg_temp.sr_resv('00b13', 'confirmed', null, 1400, 1500);
  v_l := pg_temp.sr_resv('00b14', 'confirmed', 'c1', 1400, 1500);
  if pg_temp.sr_seat('a2', v_k, pg_temp.sr_tid('c3')) is not null then
    raise exception 'SR7: controlul de așezare a picat'; end if;
  if coalesce(current_setting('menuvia.seat_reservation', true), '') <> '' then
    raise exception 'SR7: markerul a rămas aprins după RPC'; end if;
  -- Marker pe ALT id (k): UPDATE-ul direct al lui l cu masă schimbată rămâne blocat.
  perform set_config('menuvia.seat_reservation', v_k::text, true);
  v_err := pg_temp.sr_as('a2', format(
    'update public.reservations set status = %L, table_id = %L::uuid where id = %L::uuid',
    'seated', pg_temp.sr_tid('c6'), v_l));
  perform set_config('menuvia.seat_reservation', '', true);
  if v_err is null or split_part(v_err, '|', 1) is distinct from 'waiter_field_locked' then
    raise exception 'SR7: markerul altui id a deblocat masa: %', v_err; end if;
  raise notice 'SR7 PASS: markerul e legat de id și se stinge după RPC';
end $$;

-- ── SR8: owner și manager ────────────────────────────────────────────────────
do $$
declare v_m uuid; v_n uuid; v_err text;
begin
  v_m := pg_temp.sr_resv('00b15', 'confirmed', null, 1600, 1700);
  v_n := pg_temp.sr_resv('00b16', 'pending',   null, 1800, 1900);
  v_err := pg_temp.sr_seat('a1', v_m, pg_temp.sr_tid('c4'));
  if v_err is not null then raise exception 'SR8: owner refuzat: %', v_err; end if;
  v_err := pg_temp.sr_seat('a4', v_n, pg_temp.sr_tid('c4'));
  if v_err is not null then raise exception 'SR8: manager refuzat: %', v_err; end if;
  if pg_temp.sr_row(v_m) is distinct from 'seated@' || pg_temp.sr_tid('c4')
     or pg_temp.sr_row(v_n) is distinct from 'seated@' || pg_temp.sr_tid('c4') then
    raise exception 'SR8: rânduri % / %', pg_temp.sr_row(v_m), pg_temp.sr_row(v_n); end if;
  raise notice 'SR8 PASS: owner și manager așază prin RPC';
end $$;

-- ── SR9: catalogul ───────────────────────────────────────────────────────────
do $$
begin
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'seat_reservation') <> 1 then
    raise exception 'SR9: seat_reservation nu are exact o semnătură'; end if;
  if not exists (select 1 from pg_proc where oid = 'public.seat_reservation(uuid,uuid)'::regprocedure
                  and prosecdef and proconfig @> array['search_path=public, pg_temp']) then
    raise exception 'SR9: seat_reservation nu e DEFINER cu public, pg_temp'; end if;
  if not has_function_privilege('authenticated', 'public.seat_reservation(uuid,uuid)', 'execute') then
    raise exception 'SR9: authenticated fără EXECUTE'; end if;
  if has_function_privilege('anon', 'public.seat_reservation(uuid,uuid)', 'execute')
     or has_function_privilege('service_role', 'public.seat_reservation(uuid,uuid)', 'execute')
     or exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                 where p.oid = 'public.seat_reservation(uuid,uuid)'::regprocedure
                   and a.grantee = 0 and a.privilege_type = 'EXECUTE') then
    raise exception 'SR9: EXECUTE prea larg pe seat_reservation'; end if;
  if has_function_privilege('anon', 'public.enforce_waiter_reservation_columns()', 'execute')
     or has_function_privilege('authenticated', 'public.enforce_waiter_reservation_columns()', 'execute') then
    raise exception 'SR9: funcția de trigger e chemabilă prin /rpc'; end if;
  raise notice 'SR9 PASS: catalogul seat_reservation';
end $$;

-- ── SR10: fondatorul citește, nu scrie ───────────────────────────────────────
insert into auth.users (id, email) values
  ('34300000-0000-4000-8000-0000000000a6', 'sr343-founder@sr.test') on conflict (id) do nothing;
insert into public.profiles (id, email) values
  ('34300000-0000-4000-8000-0000000000a6', 'sr343-founder@sr.test') on conflict (id) do nothing;
update public.profiles set is_platform_admin = true, mfa_enforced = false
 where id = '34300000-0000-4000-8000-0000000000a6';
do $$
declare v_p uuid; v_err text; v_before text; v_role text;
begin
  v_p := pg_temp.sr_resv('00b17', 'confirmed', 'c1', 2000, 2100);
  v_before := pg_temp.sr_row(v_p);
  perform set_config('request.jwt.claim.sub', '34300000-0000-4000-8000-0000000000a6', true);
  select public.my_role('34300000-0000-4000-8000-000000000001')::text into v_role;
  perform set_config('request.jwt.claim.sub', '', true);
  if v_role is distinct from 'manager' then
    raise exception 'SR10 SETUP: my_role al fondatorului = % (aștept rolul virtual manager)', v_role; end if;
  v_err := pg_temp.sr_seat('a6', v_p, pg_temp.sr_tid('c3'));
  if v_err is null or split_part(v_err, '|', 1) is distinct from 'role_insufficient' then
    raise exception 'SR10: fondatorul fără apartenență reală a așezat (%)', v_err; end if;
  if pg_temp.sr_row(v_p) is distinct from v_before then
    raise exception 'SR10: refuzul a schimbat rândul: %', pg_temp.sr_row(v_p); end if;
  -- Control pozitiv: cu membership real, același cont așază.
  insert into public.restaurant_memberships (restaurant_id, user_id, role)
    values ('34300000-0000-4000-8000-000000000001', '34300000-0000-4000-8000-0000000000a6', 'manager');
  v_err := pg_temp.sr_seat('a6', v_p, pg_temp.sr_tid('c3'));
  if v_err is not null or pg_temp.sr_row(v_p) is distinct from 'seated@' || pg_temp.sr_tid('c3') then
    raise exception 'SR10: managerul real refuzat: % / %', v_err, pg_temp.sr_row(v_p); end if;
  raise notice 'SR10 PASS: fondatorul e read-only; cu apartenență reală așază';
end $$;

rollback;
