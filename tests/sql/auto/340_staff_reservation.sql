-- tests/sql/auto/340_staff_reservation.sql
-- =============================================================================
-- SR40-1…SR40-14 — clichetul PERMANENT al mig 340 (lotul C2e): personalul
-- adaugă o rezervare la telefon / un walk-in prin `create_reservation_staff`,
-- cu telefon OPȚIONAL (santinela fără cifre '—'). Rulează din tests/sql/auto/
-- pe AMBELE medii; autonom, ROLLBACK la final. Toate apelurile rulează SUB
-- rolul REAL `authenticated` (ca postgres EXECUTE-ul și RLS-ul ar fi ocolite);
-- comparațiile sunt `is distinct from`.
--
--   SR40-1  catalogul: o semnătură, DEFINER + `public, pg_temp`, EXECUTE doar
--           authenticated (nu anon / PUBLIC / service_role), fiecare `raise`
--           cu hint. [PICĂ: grant PUBLIC; pg_temp pierdut; raise fără hint]
--   SR40-2  fără utilizator → 42501 `auth_required`; bucătăria, un străin
--           (owner-ul ALTUI local) → 42501 `role_insufficient`, fără rând
--           scris. CONTROL POZITIV: owner, manager, ospătar → ok.
--           [PICĂ: gate-ul de rol scos / `is_member` în loc de rol]
--   SR40-3  modulul OFF → `module_disabled`. [PICĂ: gate-ul scos]
--   SR40-4  telefon lipsă → `customer_phone` = santinela, FĂRĂ cifre, și ZERO
--           SMS în coadă; CONTROL POZITIV: aceeași rezervare cu E.164 → SMS de
--           confirmare în coadă. Un „0722…” național → `invalid_phone`.
--           [PICĂ: santinela cu cifre (SMS pe un număr inventat); validarea
--           E.164 scoasă]
--   SR40-5  (GR8-style) recidiviștii: două no-show-uri FĂRĂ telefon NU apar în
--           `get_reservation_no_show_counts`; CONTROL POZITIV: două no-show-uri
--           pe același E.164 dau exact count 2 pe cheia de 9 cifre.
--           [PICĂ: santinelă cu ≥ 9 cifre]
--   SR40-6  sursa: `public` → `invalid_source`; 5 rezervări la rând de la
--           ACELAȘI telefon trec (rate-limit-ul 115 e doar pe `public`: 3/5 min).
--           [PICĂ: sursa `public` acceptată → al 4-lea apel aruncă]
--   SR40-7  masa: suprapunere pe masă ocupată → `table_unavailable` (înaintea
--           scrierii); o rezervare `expired` / `cancelled` pe același interval
--           NU blochează (CONTROL POZITIV); masa altui local → `table_invalid`.
--           [PICĂ: predicatul fără 'expired'; scope de tenant scos]
--   SR40-8  walk-in: nume gol → 'Walk-in', status `seated`, sursa `walk_in`,
--           ora ≈ acum; telefon → `confirmed`, sursa `phone`; nume gol pe
--           telefon → `name_required`. [PICĂ: walk-in `confirmed` (SMS de
--           „confirmare” unui om aflat deja în local)]
--   SR40-9  idempotența: aceeași cheie de două ori → ACELAȘI id, `already`
--           true, un singur rând. [PICĂ: lookup-ul scos]
--   SR40-10 validări: persoane 0 / 101 → `invalid_party_size`; ora cu 2 zile
--           în urmă → `starts_out_of_range`.
--   SR40-11 politica NU s-a lărgit: ospătarul tot nu poate face INSERT direct
--           în `reservations` (42501 din RLS).
--   SR40-12 ora în trecut depinde de sursă: telefon cu 2 h în urmă →
--           `starts_out_of_range`, fără rând (altfel `confirmed` → no-show FALS
--           la tick-ul 234 pe telefonul unui om venit); CONTROL POZITIV: același
--           apel ca walk-in trece (`seated`), iar telefon cu 10 min în urmă trece.
--           [PICĂ: podeaua comună de 6 h]
--   SR40-13 retrimiterea după ce fereastra de timp a EXPIRAT: rezervare la
--           telefon creată la −10 min cu cheia K, apoi timpul „trece” (rândul
--           mutat cu 70 min în urmă — `now()` e înghețat în tranzacție) și
--           aceeași cerere cu ora rândului → ACELAȘI id, `already` true, un
--           singur rând (lookup-ul stă ÎNAINTEA ferestrei, precedentul 273).
--           CONTROL POZITIV: aceeași oră cu o cheie NOUĂ → `starts_out_of_range`,
--           fără rând — fereastra rămâne pe crearea unui rând nou.
--           [PICĂ: lookup-ul de idempotență după verificarea ferestrei]
--   SR40-14 fondatorul în founder-view e READ-ONLY pe rezervări (decizia din
--           339): platform admin FĂRĂ apartenență reală → 42501
--           `role_insufficient`, zero rânduri, deși `my_role` îi dă un rol
--           virtual de manager (anti-vacuitate, verificat în test) și VEDE
--           rezervările. CONTROL POZITIV: același cont, cu un rând real de
--           membership, adaugă rezervarea.
--           [PICĂ: verificarea apartenenței reale scoasă — fondatorul scrie]
-- Mutații dovedite pe replay: vezi mesajul de commit / descrierea PR-ului.
-- =============================================================================

begin;

-- ── Fixture ──────────────────────────────────────────────────────────────────
insert into auth.users (id, email) values
  ('34000000-0000-4000-8000-00000000a001', 'sr340-owner@sr.test'),
  ('34000000-0000-4000-8000-00000000a002', 'sr340-manager@sr.test'),
  ('34000000-0000-4000-8000-00000000a003', 'sr340-waiter@sr.test'),
  ('34000000-0000-4000-8000-00000000a004', 'sr340-kitchen@sr.test'),
  ('34000000-0000-4000-8000-00000000a005', 'sr340-owner-b@sr.test');
-- SMS doar pe planurile plătite (228); limita de membri (131) cere growth+.
update public.profiles set plan = 'growth'
 where id in ('34000000-0000-4000-8000-00000000a001', '34000000-0000-4000-8000-00000000a005');

insert into public.restaurants (id, owner_id, name, slug, city, is_active) values
  ('34000000-0000-4000-8000-00000000b001', '34000000-0000-4000-8000-00000000a001', 'SR Bistro A', 'sr340-a', 'Cluj', true),
  ('34000000-0000-4000-8000-00000000b002', '34000000-0000-4000-8000-00000000a005', 'SR Bistro B', 'sr340-b', 'Cluj', true);
insert into public.restaurant_memberships (restaurant_id, user_id, role) values
  ('34000000-0000-4000-8000-00000000b001', '34000000-0000-4000-8000-00000000a001', 'owner'),
  ('34000000-0000-4000-8000-00000000b001', '34000000-0000-4000-8000-00000000a002', 'manager'),
  ('34000000-0000-4000-8000-00000000b001', '34000000-0000-4000-8000-00000000a003', 'waiter'),
  ('34000000-0000-4000-8000-00000000b001', '34000000-0000-4000-8000-00000000a004', 'kitchen'),
  ('34000000-0000-4000-8000-00000000b002', '34000000-0000-4000-8000-00000000a005', 'owner')
on conflict (restaurant_id, user_id) do nothing;

insert into public.restaurant_modules (restaurant_id, module_key, enabled) values
  ('34000000-0000-4000-8000-00000000b001', 'reservations', true),
  ('34000000-0000-4000-8000-00000000b001', 'sms_notifications', true),
  ('34000000-0000-4000-8000-00000000b002', 'reservations', false)
on conflict (restaurant_id, module_key) do update set enabled = excluded.enabled;

insert into public.tables (id, restaurant_id, name, slug, seats, is_active) values
  ('34000000-0000-4000-8000-00000000d001', '34000000-0000-4000-8000-00000000b001', 'SR-A1', 'sr-a1', 4, true),
  ('34000000-0000-4000-8000-00000000d002', '34000000-0000-4000-8000-00000000b001', 'SR-A2', 'sr-a2', 4, true),
  ('34000000-0000-4000-8000-00000000d003', '34000000-0000-4000-8000-00000000b002', 'SR-B1', 'sr-b1', 4, true);

-- Refuzul unui apel sub `authenticated`: (sqlstate, hint) sau NULL dacă a trecut.
create function pg_temp.sr_refusal(p_sql text, p_uid text)
returns text[]
language plpgsql
as $$
declare
  v_state text;
  v_hint  text;
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_uid, ''), true);
  perform set_config('request.jwt.claims', '', true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    return array[v_state, v_hint];
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  return null;
end;
$$;

-- Rezultatul jsonb al unui apel REUȘIT sub `authenticated` (excepția se propagă).
create function pg_temp.sr_call(p_sql text, p_uid text)
returns jsonb
language plpgsql
as $$
declare v_res jsonb;
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_uid, ''), true);
  perform set_config('request.jwt.claims', '', true);
  perform set_config('role', 'authenticated', true);
  execute p_sql into v_res;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  return v_res;
end;
$$;

-- Apel scurt: restaurantul A, sursa și telefonul date, ora peste `p_days` zile.
create function pg_temp.sr_sql(p_name text, p_phone text, p_source text, p_days int,
                               p_table text default null, p_key text default null,
                               p_rid text default '34000000-0000-4000-8000-00000000b001',
                               p_party int default 2)
returns text
language sql
as $$
  select format(
    'select public.create_reservation_staff(p_restaurant_id => %L::uuid, p_customer_name => %L, '
    'p_customer_phone => %L, p_party_size => %s, p_starts_at => %s, p_source => %L, '
    'p_table_id => %L::uuid, p_idempotency_key => %L::uuid)',
    p_rid, p_name, p_phone, p_party,
    case when p_days is null then 'null' else format('date_trunc(''hour'', now()) + interval ''%s days''', p_days) end,
    p_source, p_table, p_key)
$$;

-- ── SR40-1 ───────────────────────────────────────────────────────────────────
do $$
declare
  v_oid oid := 'public.create_reservation_staff(uuid, text, text, integer, timestamptz, text, uuid, text, text, uuid)'::regprocedure;
  v_src text;
  v_raises int;
  v_hints int;
begin
  if (select count(*) from pg_proc where proname = 'create_reservation_staff'
        and pronamespace = 'public'::regnamespace) <> 1 then
    raise exception 'SR40-1 FAIL: mai multe semnături (PGRST203)';
  end if;
  if not (select prosecdef from pg_proc where oid = v_oid) then
    raise exception 'SR40-1 FAIL: nu e SECURITY DEFINER';
  end if;
  if (select proconfig from pg_proc where oid = v_oid) is distinct from array['search_path=public, pg_temp'] then
    raise exception 'SR40-1 FAIL: search_path fără pg_temp';
  end if;
  if has_function_privilege('anon', v_oid, 'execute')
     or has_function_privilege('service_role', v_oid, 'execute')
     or not has_function_privilege('authenticated', v_oid, 'execute') then
    raise exception 'SR40-1 FAIL: EXECUTE greșit (doar authenticated)';
  end if;
  if exists (select 1 from aclexplode((select proacl from pg_proc where oid = v_oid)) a where a.grantee = 0) then
    raise exception 'SR40-1 FAIL: EXECUTE pentru PUBLIC';
  end if;
  v_src := (select prosrc from pg_proc where oid = v_oid);
  v_raises := (select count(*) from regexp_matches(v_src, 'raise exception', 'g'));
  v_hints  := (select count(*) from regexp_matches(v_src, 'raise exception[^;]*hint = ''[a-z_]+''', 'g'));
  if v_raises < 10 or v_raises <> v_hints then
    raise exception 'SR40-1 FAIL: % raise-uri, dintre care % cu hint', v_raises, v_hints;
  end if;
  raise notice 'SR40-1 PASS: o semnătură, DEFINER + pg_temp, EXECUTE doar authenticated, % raise-uri toate cu hint', v_raises;
end $$;

-- ── SR40-2 ───────────────────────────────────────────────────────────────────
do $$
declare
  v text[];
  r jsonb;
  v_uid text;
begin
  v := pg_temp.sr_refusal(pg_temp.sr_sql('Ion', null, 'phone', 3), null);
  if v is distinct from array['42501', 'auth_required'] then
    raise exception 'SR40-2 FAIL: fără utilizator → %', v;
  end if;
  v := pg_temp.sr_refusal(pg_temp.sr_sql('Ion', null, 'phone', 3), '34000000-0000-4000-8000-00000000a004');
  if v is distinct from array['42501', 'role_insufficient'] then
    raise exception 'SR40-2 FAIL: bucătăria → %', v;
  end if;
  v := pg_temp.sr_refusal(pg_temp.sr_sql('Ion', null, 'phone', 3), '34000000-0000-4000-8000-00000000a005');
  if v is distinct from array['42501', 'role_insufficient'] then
    raise exception 'SR40-2 FAIL: owner-ul altui local → %', v;
  end if;
  if exists (select 1 from public.reservations where restaurant_id = '34000000-0000-4000-8000-00000000b001') then
    raise exception 'SR40-2 FAIL: un refuz a scris totuși un rând';
  end if;
  -- CONTROL POZITIV: cele trei roluri admise.
  foreach v_uid in array array['34000000-0000-4000-8000-00000000a001',
                               '34000000-0000-4000-8000-00000000a002',
                               '34000000-0000-4000-8000-00000000a003'] loop
    r := pg_temp.sr_call(pg_temp.sr_sql('Rol ' || right(v_uid, 1), null, 'phone', 3), v_uid);
    if (r ->> 'ok') is distinct from 'true' or (r ->> 'already') is distinct from 'false' then
      raise exception 'SR40-2 FAIL: rolul % refuzat / răspuns greșit: %', v_uid, r;
    end if;
  end loop;
  if (select count(*) from public.reservations
       where restaurant_id = '34000000-0000-4000-8000-00000000b001' and customer_name like 'Rol %') <> 3 then
    raise exception 'SR40-2 FAIL: nu s-au scris cele 3 rânduri ale rolurilor admise';
  end if;
  raise notice 'SR40-2 PASS: fără sesiune / bucătărie / străin refuzați; owner, manager, ospătar acceptați';
end $$;

-- ── SR40-3 ───────────────────────────────────────────────────────────────────
do $$
declare v text[];
begin
  v := pg_temp.sr_refusal(
         pg_temp.sr_sql('Ion', null, 'phone', 3, null, null, '34000000-0000-4000-8000-00000000b002'),
         '34000000-0000-4000-8000-00000000a005');
  if v is distinct from array['P0001', 'module_disabled'] then
    raise exception 'SR40-3 FAIL: modul OFF → %', v;
  end if;
  raise notice 'SR40-3 PASS: modulul OFF → module_disabled';
end $$;

-- ── SR40-4 ───────────────────────────────────────────────────────────────────
do $$
declare
  r1 jsonb;
  r2 jsonb;
  v  text[];
  v_phone text;
begin
  r1 := pg_temp.sr_call(pg_temp.sr_sql('Fara Telefon', null, 'phone', 4), '34000000-0000-4000-8000-00000000a001');
  r2 := pg_temp.sr_call(pg_temp.sr_sql('Cu Telefon', '+40722340001', 'phone', 5), '34000000-0000-4000-8000-00000000a001');
  select customer_phone into v_phone from public.reservations where id = (r1 ->> 'id')::uuid;
  if v_phone is distinct from '—' then
    raise exception 'SR40-4 FAIL: santinela = %', v_phone;
  end if;
  if v_phone ~ '[0-9]' then
    raise exception 'SR40-4 FAIL: santinela conține cifre';
  end if;
  -- Un șir gol / doar spații = la fel de „fără telefon”.
  r1 := pg_temp.sr_call(pg_temp.sr_sql('Spatii', '   ', 'phone', 4), '34000000-0000-4000-8000-00000000a001');
  if (select customer_phone from public.reservations where id = (r1 ->> 'id')::uuid) is distinct from '—' then
    raise exception 'SR40-4 FAIL: telefonul din spații nu a devenit santinela';
  end if;
  if exists (select 1 from public.sms_queue s
              join public.reservations x on s.dedup_key = 'sms_reservation_confirmed:' || x.id::text
             where x.customer_phone = '—' and x.restaurant_id = '34000000-0000-4000-8000-00000000b001') then
    raise exception 'SR40-4 FAIL: SMS pus în coadă pentru o rezervare fără telefon';
  end if;
  -- CONTROL POZITIV: cu telefon real, SMS-ul de confirmare chiar pleacă.
  if (select count(*) from public.sms_queue
       where dedup_key = 'sms_reservation_confirmed:' || (r2 ->> 'id')) <> 1 then
    raise exception 'SR40-4 FAIL: rezervarea cu telefon nu a pus SMS-ul de confirmare în coadă';
  end if;
  v := pg_temp.sr_refusal(pg_temp.sr_sql('National', '0722340002', 'phone', 5), '34000000-0000-4000-8000-00000000a001');
  if v is distinct from array['P0001', 'invalid_phone'] then
    raise exception 'SR40-4 FAIL: telefon național → %', v;
  end if;
  raise notice 'SR40-4 PASS: fără telefon → santinela fără cifre, zero SMS; E.164 → SMS; național → invalid_phone';
end $$;

-- ── SR40-5 ───────────────────────────────────────────────────────────────────
do $$
declare
  r jsonb;
  i int;
  v_n int;
  v_rows int;
begin
  for i in 1..2 loop
    r := pg_temp.sr_call(pg_temp.sr_sql('NoShow Fara ' || i, null, 'phone', 10 + i), '34000000-0000-4000-8000-00000000a001');
    update public.reservations set status = 'no_show' where id = (r ->> 'id')::uuid;
    r := pg_temp.sr_call(pg_temp.sr_sql('NoShow Cu ' || i, '+40722340099', 'phone', 20 + i), '34000000-0000-4000-8000-00000000a001');
    update public.reservations set status = 'no_show' where id = (r ->> 'id')::uuid;
  end loop;
  perform set_config('request.jwt.claim.sub', '34000000-0000-4000-8000-00000000a001', true);
  perform set_config('role', 'authenticated', true);
  select count(*), max(no_show_count) filter (where phone_key = '722340099')
    into v_rows, v_n
    from public.get_reservation_no_show_counts('34000000-0000-4000-8000-00000000b001');
  perform set_config('role', 'none', true);
  -- CONTROL POZITIV: telefonul real e numărat corect…
  if v_n is distinct from 2 then
    raise exception 'SR40-5 FAIL: recidivistul real are count %, nu 2', v_n;
  end if;
  -- …iar santinela nu produce NICIUN alt rând.
  if v_rows <> 1 then
    raise exception 'SR40-5 FAIL: % rânduri de recidivă (santinela a inventat un recidivist)', v_rows;
  end if;
  raise notice 'SR40-5 PASS: no-show-urile fără telefon nu intră în recidivă; cel real = 2';
end $$;

-- ── SR40-6 ───────────────────────────────────────────────────────────────────
do $$
declare
  v text[];
  i int;
begin
  v := pg_temp.sr_refusal(pg_temp.sr_sql('Public', '+40722340003', 'public', 6), '34000000-0000-4000-8000-00000000a001');
  if v is distinct from array['P0001', 'invalid_source'] then
    raise exception 'SR40-6 FAIL: sursa public → %', v;
  end if;
  for i in 1..5 loop
    perform pg_temp.sr_call(pg_temp.sr_sql('Rafala ' || i, '+40722340004', 'phone', 30 + i), '34000000-0000-4000-8000-00000000a003');
  end loop;
  if (select count(*) from public.reservations where customer_name like 'Rafala %') <> 5 then
    raise exception 'SR40-6 FAIL: rafala de 5 nu a intrat';
  end if;
  raise notice 'SR40-6 PASS: sursa public refuzată; 5 rezervări de personal la același telefon trec (fără rate-limit 115)';
end $$;

-- ── SR40-7 ───────────────────────────────────────────────────────────────────
do $$
declare
  v text[];
  r jsonb;
begin
  -- Masa A1 ocupată de o rezervare activă peste 50 de zile.
  r := pg_temp.sr_call(pg_temp.sr_sql('Ocupant', null, 'phone', 50, '34000000-0000-4000-8000-00000000d001'),
                       '34000000-0000-4000-8000-00000000a001');
  if (select table_id from public.reservations where id = (r ->> 'id')::uuid)
       is distinct from '34000000-0000-4000-8000-00000000d001'::uuid then
    raise exception 'SR40-7 FAIL: masa aleasă nu s-a salvat';
  end if;
  v := pg_temp.sr_refusal(pg_temp.sr_sql('Intrus', null, 'phone', 50, '34000000-0000-4000-8000-00000000d001'),
                          '34000000-0000-4000-8000-00000000a003');
  if v is distinct from array['23514', 'table_unavailable'] then
    raise exception 'SR40-7 FAIL: suprapunere → %', v;
  end if;
  if exists (select 1 from public.reservations where customer_name = 'Intrus') then
    raise exception 'SR40-7 FAIL: suprapunerea a scris un rând';
  end if;
  -- CONTROL POZITIV: rândurile `expired` / `cancelled` eliberează masa.
  update public.reservations set status = 'expired' where id = (r ->> 'id')::uuid;
  r := pg_temp.sr_call(pg_temp.sr_sql('Dupa Expirare', null, 'phone', 50, '34000000-0000-4000-8000-00000000d001'),
                       '34000000-0000-4000-8000-00000000a003');
  update public.reservations set status = 'cancelled' where id = (r ->> 'id')::uuid;
  r := pg_temp.sr_call(pg_temp.sr_sql('Dupa Anulare', null, 'phone', 50, '34000000-0000-4000-8000-00000000d001'),
                       '34000000-0000-4000-8000-00000000a003');
  if (r ->> 'ok') is distinct from 'true' then
    raise exception 'SR40-7 FAIL: masa nu a fost eliberată de expired/cancelled';
  end if;
  -- Altă masă, același interval → liberă.
  perform pg_temp.sr_call(pg_temp.sr_sql('Masa A2', null, 'phone', 50, '34000000-0000-4000-8000-00000000d002'),
                          '34000000-0000-4000-8000-00000000a003');
  v := pg_temp.sr_refusal(pg_temp.sr_sql('Strain', null, 'phone', 51, '34000000-0000-4000-8000-00000000d003'),
                          '34000000-0000-4000-8000-00000000a001');
  if v is distinct from array['P0001', 'table_invalid'] then
    raise exception 'SR40-7 FAIL: masa altui local → %', v;
  end if;
  raise notice 'SR40-7 PASS: suprapunere refuzată înainte de scriere; expired/cancelled eliberează; masa străină refuzată';
end $$;

-- ── SR40-8 ───────────────────────────────────────────────────────────────────
do $$
declare
  r jsonb;
  v text[];
  x record;
begin
  r := pg_temp.sr_call(pg_temp.sr_sql('  ', null, 'walk_in', null, '34000000-0000-4000-8000-00000000d002'),
                       '34000000-0000-4000-8000-00000000a003');
  select * into x from public.reservations where id = (r ->> 'id')::uuid;
  if x.customer_name is distinct from 'Walk-in' or x.status is distinct from 'seated'
     or x.source is distinct from 'walk_in' or (r ->> 'status') is distinct from 'seated'
     or abs(extract(epoch from (x.starts_at - now()))) > 5 then
    raise exception 'SR40-8 FAIL: walk-in = (%, %, %, %)', x.customer_name, x.status, x.source, x.starts_at;
  end if;
  select * into x from public.reservations where customer_name = 'Cu Telefon';
  if x.status is distinct from 'confirmed' or x.source is distinct from 'phone' then
    raise exception 'SR40-8 FAIL: rezervarea la telefon = (%, %)', x.status, x.source;
  end if;
  v := pg_temp.sr_refusal(pg_temp.sr_sql(' ', null, 'phone', 7), '34000000-0000-4000-8000-00000000a001');
  if v is distinct from array['P0001', 'name_required'] then
    raise exception 'SR40-8 FAIL: nume gol la telefon → %', v;
  end if;
  raise notice 'SR40-8 PASS: walk-in → Walk-in / seated / acum; telefon → confirmed; nume gol la telefon refuzat';
end $$;

-- ── SR40-9 ───────────────────────────────────────────────────────────────────
do $$
declare
  r1 jsonb;
  r2 jsonb;
begin
  r1 := pg_temp.sr_call(pg_temp.sr_sql('Idem', null, 'phone', 60, null, '34000000-0000-4000-8000-0000000000e1'),
                        '34000000-0000-4000-8000-00000000a003');
  r2 := pg_temp.sr_call(pg_temp.sr_sql('Idem Alt Nume', null, 'phone', 61, null, '34000000-0000-4000-8000-0000000000e1'),
                        '34000000-0000-4000-8000-00000000a003');
  if (r1 ->> 'id') is distinct from (r2 ->> 'id') or (r2 ->> 'already') is distinct from 'true'
     or (r1 ->> 'already') is distinct from 'false' then
    raise exception 'SR40-9 FAIL: % / %', r1, r2;
  end if;
  if (select count(*) from public.reservations
       where idempotency_key = '34000000-0000-4000-8000-0000000000e1') <> 1 then
    raise exception 'SR40-9 FAIL: retrimiterea a scris un al doilea rând';
  end if;
  raise notice 'SR40-9 PASS: aceeași cheie → același rând, already=true';
end $$;

-- ── SR40-10 ──────────────────────────────────────────────────────────────────
do $$
declare v text[];
begin
  v := pg_temp.sr_refusal(pg_temp.sr_sql('Zero', null, 'phone', 3, null, null,
                          '34000000-0000-4000-8000-00000000b001', 0), '34000000-0000-4000-8000-00000000a001');
  if v is distinct from array['P0001', 'invalid_party_size'] then
    raise exception 'SR40-10 FAIL: 0 persoane → %', v;
  end if;
  v := pg_temp.sr_refusal(pg_temp.sr_sql('Multi', null, 'phone', 3, null, null,
                          '34000000-0000-4000-8000-00000000b001', 101), '34000000-0000-4000-8000-00000000a001');
  if v is distinct from array['P0001', 'invalid_party_size'] then
    raise exception 'SR40-10 FAIL: 101 persoane → %', v;
  end if;
  v := pg_temp.sr_refusal(pg_temp.sr_sql('Trecut', null, 'phone', -2), '34000000-0000-4000-8000-00000000a001');
  if v is distinct from array['P0001', 'starts_out_of_range'] then
    raise exception 'SR40-10 FAIL: ora în trecut → %', v;
  end if;
  raise notice 'SR40-10 PASS: persoane și oră validate';
end $$;

-- ── SR40-11 ──────────────────────────────────────────────────────────────────
do $$
declare v text[];
begin
  v := pg_temp.sr_refusal(
    'insert into public.reservations (restaurant_id, customer_name, customer_phone, party_size, starts_at, ends_at, status, source)
     values (''34000000-0000-4000-8000-00000000b001'', ''Direct'', ''—'', 2, now() + interval ''70 days'',
             now() + interval ''70 days 2 hours'', ''confirmed'', ''walk_in'')',
    '34000000-0000-4000-8000-00000000a003');
  if v is null or v[1] is distinct from '42501' then
    raise exception 'SR40-11 FAIL: ospătarul a putut face INSERT direct (%)', v;
  end if;
  raise notice 'SR40-11 PASS: politicile nu s-au lărgit — ospătarul scrie doar prin RPC';
end $$;

-- ── SR40-12 ──────────────────────────────────────────────────────────────────
do $$
declare
  v text[];
  r jsonb;
  q text := 'select public.create_reservation_staff(p_restaurant_id => ''34000000-0000-4000-8000-00000000b001''::uuid, '
            'p_customer_name => %L, p_customer_phone => ''+40722555012'', p_party_size => 2, '
            'p_starts_at => now() - interval %L, p_source => %L)';
begin
  v := pg_temp.sr_refusal(format(q, 'Trecut Telefon', '2 hours', 'phone'), '34000000-0000-4000-8000-00000000a001');
  if v is distinct from array['P0001', 'starts_out_of_range'] then
    raise exception 'SR40-12 FAIL: telefon cu 2 h în urmă → %', v;
  end if;
  if exists (select 1 from public.reservations where customer_name = 'Trecut Telefon') then
    raise exception 'SR40-12 FAIL: refuzul a scris un rând';
  end if;
  r := pg_temp.sr_call(format(q, 'Trecut Walkin', '2 hours', 'walk_in'), '34000000-0000-4000-8000-00000000a001');
  if (r ->> 'status') is distinct from 'seated' then
    raise exception 'SR40-12 FAIL: walk-in cu 2 h în urmă → %', r;
  end if;
  r := pg_temp.sr_call(format(q, 'Aproape Acum', '10 minutes', 'phone'), '34000000-0000-4000-8000-00000000a001');
  if (r ->> 'status') is distinct from 'confirmed' then
    raise exception 'SR40-12 FAIL: telefon cu 10 min în urmă → %', r;
  end if;
  raise notice 'SR40-12 PASS: telefonul în trecut e plafonat la 30 min; walk-in-ul păstrează 6 h';
end $$;

-- ── SR40-13 ──────────────────────────────────────────────────────────────────
do $$
declare
  v    text[];
  r1   jsonb;
  r2   jsonb;
  v_at timestamptz;
  q    text := 'select public.create_reservation_staff(p_restaurant_id => ''34000000-0000-4000-8000-00000000b001''::uuid, '
              'p_customer_name => ''Retrimis'', p_customer_phone => null, p_party_size => 2, '
              'p_starts_at => %L::timestamptz, p_source => ''phone'', p_idempotency_key => %L::uuid)';
begin
  r1 := pg_temp.sr_call(format(q, now() - interval '10 minutes', '34000000-0000-4000-8000-0000000000e2'),
                        '34000000-0000-4000-8000-00000000a003');
  if (r1 ->> 'already') is distinct from 'false' then
    raise exception 'SR40-13 FAIL: prima cerere = %', r1;
  end if;
  -- Timpul „trece”: rândul ajunge cu 80 min în urmă, peste podeaua de 30 min.
  update public.reservations
     set starts_at = starts_at - interval '70 minutes',
         ends_at   = ends_at   - interval '70 minutes'
   where id = (r1 ->> 'id')::uuid
  returning starts_at into v_at;
  r2 := pg_temp.sr_call(format(q, v_at, '34000000-0000-4000-8000-0000000000e2'),
                        '34000000-0000-4000-8000-00000000a003');
  if (r2 ->> 'id') is distinct from (r1 ->> 'id') or (r2 ->> 'already') is distinct from 'true' then
    raise exception 'SR40-13 FAIL: retrimiterea după fereastră → %', r2;
  end if;
  if (select count(*) from public.reservations
       where idempotency_key = '34000000-0000-4000-8000-0000000000e2') <> 1 then
    raise exception 'SR40-13 FAIL: retrimiterea a scris un al doilea rând';
  end if;
  -- CONTROL POZITIV: o cheie nouă cu aceeași oră e o creare → fereastra se aplică.
  v := pg_temp.sr_refusal(format(q, v_at, '34000000-0000-4000-8000-0000000000e3'),
                          '34000000-0000-4000-8000-00000000a003');
  if v is distinct from array['P0001', 'starts_out_of_range'] then
    raise exception 'SR40-13 FAIL: cheie nouă în trecut → %', v;
  end if;
  if exists (select 1 from public.reservations
              where idempotency_key = '34000000-0000-4000-8000-0000000000e3') then
    raise exception 'SR40-13 FAIL: refuzul a scris un rând';
  end if;
  raise notice 'SR40-13 PASS: retrimiterea după fereastră → același rând; cheie nouă în trecut refuzată';
end $$;

-- ── SR40-14 ──────────────────────────────────────────────────────────────────
insert into auth.users (id, email) values
  ('34000000-0000-4000-8000-00000000a006', 'sr340-founder@sr.test');
update public.profiles set is_platform_admin = true, mfa_enforced = false
 where id = '34000000-0000-4000-8000-00000000a006';
do $$
declare
  c_founder constant text := '34000000-0000-4000-8000-00000000a006';
  c_rid     constant uuid := '34000000-0000-4000-8000-00000000b001';
  v         text[];
  r         jsonb;
  v_n       int;
  v_seen    int;
  v_role    text;
begin
  -- Anti-vacuitate: `my_role` chiar îi dă rolul virtual, iar 339 îl lasă să citească.
  perform set_config('request.jwt.claim.sub', c_founder, true);
  perform set_config('role', 'authenticated', true);
  select public.my_role(c_rid)::text into v_role;
  select count(*) into v_seen from public.reservations where restaurant_id = c_rid;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  if v_role is distinct from 'manager' or v_seen = 0 then
    raise exception 'SR40-14 SETUP: my_role = %, rezervări vizibile = %', v_role, v_seen;
  end if;
  select count(*) into v_n from public.reservations where restaurant_id = c_rid;
  v := pg_temp.sr_refusal(pg_temp.sr_sql('Fondator', null, 'phone', 5), c_founder);
  if v is distinct from array['42501', 'role_insufficient'] then
    raise exception 'SR40-14 FAIL: fondatorul fără apartenență reală a scris o rezervare (%)', v;
  end if;
  if (select count(*) from public.reservations where restaurant_id = c_rid) <> v_n then
    raise exception 'SR40-14 FAIL: refuzul a scris un rând';
  end if;
  -- CONTROL POZITIV: cu apartenență reală, același cont are rolul lui.
  insert into public.restaurant_memberships (restaurant_id, user_id, role)
    values (c_rid, c_founder::uuid, 'manager');
  r := pg_temp.sr_call(pg_temp.sr_sql('Fondator', null, 'phone', 5), c_founder);
  if (r ->> 'already') is distinct from 'false' then
    raise exception 'SR40-14 FAIL: managerul real refuzat: %', r;
  end if;
  raise notice 'SR40-14 PASS: fondatorul citește, nu scrie; cu apartenență reală scrie';
end $$;

rollback;
