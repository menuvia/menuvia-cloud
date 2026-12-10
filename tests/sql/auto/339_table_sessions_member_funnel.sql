-- tests/sql/auto/339_table_sessions_member_funnel.sql
-- =============================================================================
-- TS1–TS7 — clichetul PERMANENT al mig 339: citirea `table_sessions` trece
-- prin funel (`is_member`), deci fondatorul fără membership (founder-view) vede
-- sesiunile de masă ca pe comenzi. Clasa e cea din mig 267 / PM8: o politică
-- care inline-ază `restaurant_memberships` pierde escape-ul
-- `is_platform_admin()` (186). Rulează pe AMBELE medii (sql-verify + E2E),
-- autonom, ROLLBACK la final.
--
-- TS2–TS6 rulează SUB rolul REAL `authenticated` / `anon`: ca `postgres` RLS-ul
-- e ocolit și testul ar fi orb exact la clasa reparată.
--
--   TS1 catalog: politica e pe authenticated, trece prin is_member, NU inline-ază
--       restaurant_memberships, NU pomenește has_partner_access; nicio politică
--       de citire pentru anon/PUBLIC; RLS pornit.
--       [PICĂ: politica 297 (exists inline); politică pe PUBLIC]
--   TS2 owner R1 vede cele 2 sesiuni ale lui R1 și 0 din R2 (control pozitiv +
--       izolare). [PICĂ: politică `using (true)` → vede și R2]
--   TS3 ospătar R1 (membership non-owner) vede cele 2 sesiuni ale lui R1.
--   TS4 owner R2, străin de R1: 0 sesiuni din R1, dar 1 din R2 (control pozitiv
--       — „0" nu are voie să vină dintr-o eroare de drepturi).
--   TS5 fondator FĂRĂ membership: vede cele 2 sesiuni ale lui R1 (și pe ale lui
--       R2); cu `mfa_enforced` pe sesiune aal1 vede 0, pe aal2 vede 2 (MFA mig
--       235 se propagă prin escape, ca PM8/TP24).
--       [PICĂ: politica 297 → fondatorul vede 0 — bug-ul reprodus]
--   TS6 anon: 0 rânduri sau 42501 (pe Postgres gol anon n-are SELECT pe tabelă;
--       pe stack-ul Supabase îl are din default privileges, iar RLS dă 0).
--   TS7 CLICHET DE CLASĂ: mulțimea politicilor din `public` care inline-ază
--       `restaurant_memberships` e EXACT reziduul consemnat în mig 339 (fiecare
--       cu motiv). O politică NOUĂ cu acest tipar face CI roșu: trece prin
--       funel (is_member/is_admin/my_role) sau intră în registru CU motiv.
--
-- Decizie de fondator (#429): fondatorul CITEȘTE rezervările, read-only.
--   TS8  fondator FĂRĂ membership vede rezervările ȘI setările lui R1 și R2;
--        MFA impus: aal1 → 0, aal2 → tot (235 se propagă prin politică).
--        [PICĂ: fără politicile „platform admin read" → 0/0, iar setările
--        lipsă dau „eroare la încărcare" în founder-view]
--   TS9  izolare: owner R2 vede 0 rezervări/setări din R1 (control pozitiv:
--        ale lui R2 le vede), un cont fără nicio membership vede 0 peste tot.
--        [PICĂ: politică `using (true)` în loc de is_platform_admin()]
--   TS10 anon: 0 rânduri sau 42501, judecat SEPARAT pe fiecare tabelă.
--   TS10b/TS10c control: o tabelă citibilă de anon e semnalată chiar când
--        cealaltă dă 42501. [PICĂ: un singur bloc de excepție pentru ambele]
--   TS11 fondatorul NU scrie: UPDATE/DELETE ating 0 rânduri, INSERT e respins
--        de RLS; rândurile rămân intacte (verificat ca postgres).
--        [PICĂ: politica fondatorului `for all` în loc de `for select`]
--   TS12 catalog: EXACT cele 2 politici ale fondatorului, `for select`, `to
--        authenticated`, fără partener/membership; nicio altă politică de pe
--        rezervări nu pomenește is_platform_admin; politicile de staff au
--        aceleași comenzi ca înainte.
-- =============================================================================

begin;

-- ── Fixtură ──────────────────────────────────────────────────────────────────
--   O1 owner R1 (pro)   W1 ospătar R1   O2 owner R2 (pro)   F fondator (fără membership)
insert into auth.users (id, email) values
  ('33900000-0000-4000-8000-0000000000a1', 'ts-o1@ts339.test'),
  ('33900000-0000-4000-8000-0000000000a2', 'ts-w1@ts339.test'),
  ('33900000-0000-4000-8000-0000000000a3', 'ts-o2@ts339.test'),
  ('33900000-0000-4000-8000-0000000000a4', 'ts-f@ts339.test')
  on conflict (id) do nothing;
insert into public.profiles (id, email)
  select id, email from auth.users where email like 'ts-%@ts339.test'
  on conflict (id) do nothing;
update public.profiles set plan = 'pro'
 where id in ('33900000-0000-4000-8000-0000000000a1', '33900000-0000-4000-8000-0000000000a3');
update public.profiles set is_platform_admin = true, mfa_enforced = false
 where id = '33900000-0000-4000-8000-0000000000a4';

insert into public.restaurants (id, owner_id, name, slug, city, is_active) values
  ('339b0000-0000-4000-8000-000000000001', '33900000-0000-4000-8000-0000000000a1',
   'TS R1', 'ts339-r1', 'Cluj', true),
  ('339b0000-0000-4000-8000-000000000002', '33900000-0000-4000-8000-0000000000a3',
   'TS R2', 'ts339-r2', 'Cluj', true);
insert into public.restaurant_memberships (restaurant_id, user_id, role) values
  ('339b0000-0000-4000-8000-000000000001', '33900000-0000-4000-8000-0000000000a2', 'waiter');

insert into public.tables (id, restaurant_id, name, slug, is_active) values
  ('339c0000-0000-4000-8000-000000000001', '339b0000-0000-4000-8000-000000000001', 'M1', 'ts339-m1', true),
  ('339c0000-0000-4000-8000-000000000002', '339b0000-0000-4000-8000-000000000001', 'M2', 'ts339-m2', true),
  ('339c0000-0000-4000-8000-000000000003', '339b0000-0000-4000-8000-000000000002', 'M3', 'ts339-m3', true);
insert into public.table_sessions (restaurant_id, table_id, status) values
  ('339b0000-0000-4000-8000-000000000001', '339c0000-0000-4000-8000-000000000001', 'open'),
  ('339b0000-0000-4000-8000-000000000001', '339c0000-0000-4000-8000-000000000002', 'closed'),
  ('339b0000-0000-4000-8000-000000000002', '339c0000-0000-4000-8000-000000000003', 'open');

-- Rezervări + setări (setările vin din trigger-ul de la INSERT-ul restaurantului;
-- le completăm defensiv). source='dashboard' ca să nu lovim plafonul anti-abuz 115.
insert into public.reservation_settings (restaurant_id)
  select r.id from public.restaurants r
   where r.id in ('339b0000-0000-4000-8000-000000000001', '339b0000-0000-4000-8000-000000000002')
  on conflict (restaurant_id) do nothing;
insert into public.reservations
  (id, restaurant_id, customer_name, customer_phone, party_size, starts_at, ends_at, status, source) values
  ('339d0000-0000-4000-8000-000000000001', '339b0000-0000-4000-8000-000000000001', 'TS Ana', '0711339001', 2,
   now() + interval '2 days', now() + interval '2 days 2 hours', 'pending', 'dashboard'),
  ('339d0000-0000-4000-8000-000000000002', '339b0000-0000-4000-8000-000000000001', 'TS Dan', '0711339002', 4,
   now() + interval '3 days', now() + interval '3 days 2 hours', 'confirmed', 'dashboard'),
  ('339d0000-0000-4000-8000-000000000003', '339b0000-0000-4000-8000-000000000002', 'TS Ion', '0711339003', 2,
   now() + interval '2 days', now() + interval '2 days 2 hours', 'pending', 'dashboard');
insert into auth.users (id, email) values
  ('33900000-0000-4000-8000-0000000000a5', 'ts-x@ts339.test') on conflict (id) do nothing;
insert into public.profiles (id, email) values
  ('33900000-0000-4000-8000-0000000000a5', 'ts-x@ts339.test') on conflict (id) do nothing;

-- Numără rezervările (rv*) și setările (st*) vizibile pe R1 / R2 SUB rolul dat.
-- Fiecare tabelă are blocul de excepție PROPRIU (rv_err / st_err; recenzie
-- CodeRabbit pe #429): cu un singur bloc, un 42501 pe `reservations` sărea
-- interogarea pe `reservation_settings`, iar TS10 trecea fără s-o fi citit.
-- `err` = primul refuz, pentru asserțiile care cer „niciun refuz".
create function pg_temp.ts339_resv(p_uid text, p_role text, p_claims text,
                                   out rv1 int, out rv2 int, out st1 int, out st2 int,
                                   out err text, out rv_err text, out st_err text)
language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_uid, ''), true);
  perform set_config('request.jwt.claims', coalesce(p_claims, ''), true);
  perform set_config('role', p_role, true);
  begin
    select count(*) filter (where restaurant_id = '339b0000-0000-4000-8000-000000000001'),
           count(*) filter (where restaurant_id = '339b0000-0000-4000-8000-000000000002')
      into rv1, rv2
      from public.reservations
     where restaurant_id in ('339b0000-0000-4000-8000-000000000001',
                             '339b0000-0000-4000-8000-000000000002');
  exception when insufficient_privilege then
    rv_err := sqlstate;
  end;
  begin
    select count(*) filter (where restaurant_id = '339b0000-0000-4000-8000-000000000001'),
           count(*) filter (where restaurant_id = '339b0000-0000-4000-8000-000000000002')
      into st1, st2
      from public.reservation_settings
     where restaurant_id in ('339b0000-0000-4000-8000-000000000001',
                             '339b0000-0000-4000-8000-000000000002');
  exception when insufficient_privilege then
    st_err := sqlstate;
  end;
  err := coalesce(rv_err, st_err);
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
end $$;

-- Refuz pe O tabelă: 42501 SAU zero rânduri pe ambele restaurante. Folosit de
-- TS10 și de controalele TS10b/TS10c, ca predicatul dovedit să fie ACELAȘI.
create function pg_temp.ts339_denied(p_err text, p_n1 int, p_n2 int) returns boolean
language sql immutable as $$
  select p_err is not distinct from '42501'
      or (p_err is null and coalesce(p_n1, -1) = 0 and coalesce(p_n2, -1) = 0)
$$;

-- Rulează o instrucțiune de SCRIERE sub rolul dat; întoarce rândurile atinse sau
-- SQLSTATE-ul refuzului (42501 = RLS/privilegiu).
create function pg_temp.ts339_write(p_uid text, p_sql text, out n int, out err text)
language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', p_uid, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql;
    get diagnostics n = row_count;
  exception when insufficient_privilege then
    err := sqlstate;
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
end $$;

-- Numără sesiunile vizibile pe R1 / R2 pentru o identitate, SUB rolul dat.
create function pg_temp.ts339_seen(p_uid text, p_role text, p_claims text,
                                   out r1 int, out r2 int, out err text)
language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_uid, ''), true);
  perform set_config('request.jwt.claims', coalesce(p_claims, ''), true);
  perform set_config('role', p_role, true);
  begin
    select count(*) filter (where restaurant_id = '339b0000-0000-4000-8000-000000000001'),
           count(*) filter (where restaurant_id = '339b0000-0000-4000-8000-000000000002')
      into r1, r2
      from public.table_sessions
     where restaurant_id in ('339b0000-0000-4000-8000-000000000001',
                             '339b0000-0000-4000-8000-000000000002');
  exception when insufficient_privilege then
    err := sqlstate;
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
end $$;

-- ═══════ TS1: catalog ═══════
do $$
declare v_qual text; v_roles text; v_n int;
begin
  select pg_get_expr(p.polqual, p.polrelid),
         array(select coalesce(r.rolname, 'PUBLIC')
                 from unnest(p.polroles) x left join pg_roles r on r.oid = x
                order by 1)::text
    into v_qual, v_roles
    from pg_policy p
   where p.polrelid = 'public.table_sessions'::regclass
     and p.polname  = 'table_sessions: staff select';
  if v_qual is null then
    raise exception 'TS1 FAIL: politica „table_sessions: staff select" lipsește'; end if;
  if position('is_member(' in v_qual) = 0 or position('restaurant_memberships' in v_qual) > 0 then
    raise exception 'TS1 FAIL: politica nu trece prin funel (fără escape-ul fondatorului): %', v_qual; end if;
  if position('has_partner_access' in v_qual) > 0 then
    raise exception 'TS1 FAIL: has_partner_access pe table_sessions (mig 286 îl interzice)'; end if;
  if v_roles <> '{authenticated}' then
    raise exception 'TS1 FAIL: politica e pe %, nu doar pe authenticated', v_roles; end if;
  select count(*) into v_n
    from pg_policy p
   where p.polrelid = 'public.table_sessions'::regclass
     and p.polcmd in ('r', '*')
     and (0 = any(p.polroles)
          or exists (select 1 from pg_roles r where r.rolname = 'anon' and r.oid = any(p.polroles)));
  if v_n <> 0 then
    raise exception 'TS1 FAIL: % politici de citire pe table_sessions pentru anon/PUBLIC', v_n; end if;
  if not (select relrowsecurity from pg_class where oid = 'public.table_sessions'::regclass) then
    raise exception 'TS1 FAIL: RLS oprit pe table_sessions'; end if;
  raise notice 'TS1 PASS';
end $$;

-- ═══════ TS2–TS4: membri și străini ═══════
do $$
declare s record;
begin
  s := pg_temp.ts339_seen('33900000-0000-4000-8000-0000000000a1', 'authenticated', null);
  if s.err is not null or s.r1 <> 2 or s.r2 <> 0 then
    raise exception 'TS2 FAIL: owner R1 vede R1=% R2=% (err=%) — așteptat 2/0', s.r1, s.r2, s.err; end if;
  raise notice 'TS2 PASS';

  s := pg_temp.ts339_seen('33900000-0000-4000-8000-0000000000a2', 'authenticated', null);
  if s.err is not null or s.r1 <> 2 or s.r2 <> 0 then
    raise exception 'TS3 FAIL: ospătar R1 vede R1=% R2=% (err=%) — așteptat 2/0', s.r1, s.r2, s.err; end if;
  raise notice 'TS3 PASS';

  s := pg_temp.ts339_seen('33900000-0000-4000-8000-0000000000a3', 'authenticated', null);
  if s.err is not null or s.r1 <> 0 or s.r2 <> 1 then
    raise exception 'TS4 FAIL: owner R2 (străin de R1) vede R1=% R2=% (err=%) — așteptat 0/1', s.r1, s.r2, s.err; end if;
  raise notice 'TS4 PASS';
end $$;

-- ═══════ TS5: fondatorul fără membership ═══════
do $$
declare s record;
begin
  s := pg_temp.ts339_seen('33900000-0000-4000-8000-0000000000a4', 'authenticated', null);
  if s.err is not null or s.r1 <> 2 or s.r2 <> 1 then
    raise exception 'TS5 FAIL: fondatorul (platform admin, fără membership) vede R1=% R2=% (err=%) — așteptat 2/1; politica a pierdut escape-ul is_platform_admin (clasa PM8)',
      s.r1, s.r2, s.err; end if;

  -- MFA impus (mig 235): aal1 → nimic, aal2 → tot.
  update public.profiles set mfa_enforced = true where id = '33900000-0000-4000-8000-0000000000a4';
  s := pg_temp.ts339_seen('33900000-0000-4000-8000-0000000000a4', 'authenticated', '{"aal":"aal1"}');
  if s.err is not null or s.r1 <> 0 then
    raise exception 'TS5 FAIL: fondatorul cu MFA impus pe sesiune aal1 vede R1=% (err=%) — așteptat 0', s.r1, s.err; end if;
  s := pg_temp.ts339_seen('33900000-0000-4000-8000-0000000000a4', 'authenticated', '{"aal":"aal2"}');
  if s.err is not null or s.r1 <> 2 then
    raise exception 'TS5 FAIL: fondatorul cu MFA impus pe sesiune aal2 vede R1=% (err=%) — așteptat 2', s.r1, s.err; end if;
  update public.profiles set mfa_enforced = false where id = '33900000-0000-4000-8000-0000000000a4';
  raise notice 'TS5 PASS';
end $$;

-- ═══════ TS6: anon ═══════
do $$
declare s record;
begin
  s := pg_temp.ts339_seen(null, 'anon', null);
  if s.err is distinct from '42501' and (coalesce(s.r1, -1) <> 0 or coalesce(s.r2, -1) <> 0) then
    raise exception 'TS6 FAIL: anon vede R1=% R2=% (err=%)', s.r1, s.r2, s.err; end if;
  raise notice 'TS6 PASS (anon: %)', coalesce('SQLSTATE ' || s.err, '0 rânduri');
end $$;

-- ═══════ TS7: clichet de clasă — politici care ocolesc funelul ═══════
do $$
declare v_actual text[]; v_expected text[] := array[
  -- jurnal FISCAL, semantică is_admin, rol PUBLIC — mig 339 reziduu
  'audit_log|audit_log_select_own_restaurant',
  -- semantică is_admin pe rolul PUBLIC — mig 339 reziduu
  'order_feedback|order_feedback_select_own',
  -- FOR ALL (scriere), owner/manager; citirea fondatorului vine din
  -- „reservation_settings: platform admin read" (decizie #429)
  'reservation_settings|reservation_settings_admin',
  -- FOR ALL (scriere), owner/manager; citirea fondatorului vine din politica
  -- DEDICATĂ „reservations: platform admin read" (decizie #429), nu de aici
  'reservations|reservations_admin',
  -- doar rolul waiter (nu is_member) — mig 339 reziduu
  'reservations|reservations_waiter_read',
  -- UPDATE (scriere), PUBLIC — mig 339 reziduu
  'reservations|reservations_waiter_update',
  -- FOR ALL (scriere) — mig 339 reziduu
  'restaurant_modules|modules_admin_write'
];
begin
  select coalesce(array_agg(c.relname || '|' || p.polname
                            order by (c.relname || '|' || p.polname) collate "C"), '{}')
    into v_actual
    from pg_policy p
    join pg_class c on c.oid = p.polrelid
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relname <> 'restaurant_memberships'
     and (coalesce(pg_get_expr(p.polqual, p.polrelid), '') ||
          coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '')) ~ 'restaurant_memberships';
  select array_agg(x order by x collate "C") into v_expected from unnest(v_expected) x;
  if v_actual is distinct from v_expected then
    raise exception 'TS7 FAIL: politicile care inline-ază restaurant_memberships (fără escape-ul fondatorului) s-au schimbat. Actual: % / Registru: % — treci politica prin is_member/is_admin/my_role sau adaug-o în registru CU motiv',
      v_actual, v_expected;
  end if;
  raise notice 'TS7 PASS: % politici în reziduul consemnat', array_length(v_actual, 1);
end $$;

-- ═══════ TS8: fondatorul citește rezervările și setările (decizie #429) ═══════
do $$
declare s record;
begin
  -- Control pozitiv pe fixtură (altfel „0" ar putea veni dintr-o fixtură goală).
  if (select count(*) from public.reservations
       where restaurant_id = '339b0000-0000-4000-8000-000000000001') <> 2
     or (select count(*) from public.reservation_settings
          where restaurant_id in ('339b0000-0000-4000-8000-000000000001',
                                  '339b0000-0000-4000-8000-000000000002')) <> 2 then
    raise exception 'TS8 FAIL: fixtura de rezervări/setări nu e cea așteptată'; end if;

  s := pg_temp.ts339_resv('33900000-0000-4000-8000-0000000000a1', 'authenticated', null);
  if s.err is not null or s.rv1 <> 2 or s.rv2 <> 0 or s.st1 <> 1 or s.st2 <> 0 then
    raise exception 'TS8 FAIL: owner R1 vede rezervări %/% setări %/% (err=%) — așteptat 2/0 1/0',
      s.rv1, s.rv2, s.st1, s.st2, s.err; end if;

  s := pg_temp.ts339_resv('33900000-0000-4000-8000-0000000000a4', 'authenticated', null);
  if s.err is not null or s.rv1 <> 2 or s.rv2 <> 1 or s.st1 <> 1 or s.st2 <> 1 then
    raise exception 'TS8 FAIL: fondatorul (fără membership) vede rezervări %/% setări %/% (err=%) — așteptat 2/1 1/1; lipsește citirea read-only a fondatorului (decizie #429)',
      s.rv1, s.rv2, s.st1, s.st2, s.err; end if;

  update public.profiles set mfa_enforced = true where id = '33900000-0000-4000-8000-0000000000a4';
  s := pg_temp.ts339_resv('33900000-0000-4000-8000-0000000000a4', 'authenticated', '{"aal":"aal1"}');
  if s.err is not null or s.rv1 <> 0 or s.rv2 <> 0 or s.st1 <> 0 or s.st2 <> 0 then
    raise exception 'TS8 FAIL: fondatorul cu MFA impus pe aal1 vede rezervări %/% setări %/% — așteptat 0',
      s.rv1, s.rv2, s.st1, s.st2; end if;
  s := pg_temp.ts339_resv('33900000-0000-4000-8000-0000000000a4', 'authenticated', '{"aal":"aal2"}');
  if s.err is not null or s.rv1 <> 2 or s.rv2 <> 1 or s.st1 <> 1 or s.st2 <> 1 then
    raise exception 'TS8 FAIL: fondatorul cu MFA impus pe aal2 vede rezervări %/% setări %/% — așteptat 2/1 1/1',
      s.rv1, s.rv2, s.st1, s.st2; end if;
  update public.profiles set mfa_enforced = false where id = '33900000-0000-4000-8000-0000000000a4';
  raise notice 'TS8 PASS';
end $$;

-- ═══════ TS9: izolare — străin și cont fără membership ═══════
do $$
declare s record;
begin
  s := pg_temp.ts339_resv('33900000-0000-4000-8000-0000000000a3', 'authenticated', null);
  if s.err is not null or s.rv1 <> 0 or s.st1 <> 0 or s.rv2 <> 1 or s.st2 <> 1 then
    raise exception 'TS9 FAIL: owner R2 vede rezervări R1=% R2=% setări R1=% R2=% (err=%) — așteptat 0/1 0/1',
      s.rv1, s.rv2, s.st1, s.st2, s.err; end if;
  s := pg_temp.ts339_resv('33900000-0000-4000-8000-0000000000a5', 'authenticated', null);
  if s.err is not null or s.rv1 <> 0 or s.rv2 <> 0 or s.st1 <> 0 or s.st2 <> 0 then
    raise exception 'TS9 FAIL: cont fără membership/fondator vede rezervări %/% setări %/% (err=%) — așteptat 0',
      s.rv1, s.rv2, s.st1, s.st2, s.err; end if;
  raise notice 'TS9 PASS';
end $$;

-- ═══════ TS10: anon ═══════
do $$
declare s record;
begin
  s := pg_temp.ts339_resv(null, 'anon', null);
  -- Fiecare tabelă e judecată SEPARAT: un 42501 pe rezervări nu mai acoperă
  -- setările. Setările au politică anon gate-uită pe modul (222); modulul e OFF
  -- implicit în fixtură, deci anon trebuie să vadă 0 și acolo.
  if not pg_temp.ts339_denied(s.rv_err, s.rv1, s.rv2) then
    raise exception 'TS10 FAIL: anon vede rezervări %/% (err=%)', s.rv1, s.rv2, s.rv_err; end if;
  if not pg_temp.ts339_denied(s.st_err, s.st1, s.st2) then
    raise exception 'TS10 FAIL: anon vede setări %/% (err=%)', s.st1, s.st2, s.st_err; end if;
  raise notice 'TS10 PASS (anon: rezervări %, setări %)',
    coalesce('SQLSTATE ' || s.rv_err, '0 rânduri'), coalesce('SQLSTATE ' || s.st_err, '0 rânduri');
end $$;

-- ═══════ TS10b/TS10c: controale — fiecare bloc pică SINGUR ═══════
-- Mutație simulată într-o subtranzacție derulată înapoi: o tabelă devine
-- citibilă de anon, cealaltă îi refuză SELECT-ul (42501). Exact scenariul în
-- care varianta cu un singur bloc de excepție tăcea: refuzul pe prima tabelă
-- sărea citirea celei de-a doua. Predicatul TS10 trebuie să semnaleze tabela
-- citibilă, oricare ar fi ea.
do $$
declare s record;
begin
  begin
    -- TS10b: rezervări refuzate (42501), setări citibile de anon.
    revoke select on public.reservations from public, anon;
    grant select on public.reservation_settings to anon;
    create policy ts339_mut_settings_anon on public.reservation_settings
      for select to anon using (true);
    s := pg_temp.ts339_resv(null, 'anon', null);
    if s.rv_err is distinct from '42501' then
      raise exception 'TS10b FAIL: fixtura mutației nu refuză rezervările (err=%)', s.rv_err; end if;
    if pg_temp.ts339_denied(s.st_err, s.st1, s.st2) then
      raise exception 'TS10b FAIL: setări citibile de anon (%/%) NU sunt semnalate — 42501 pe rezervări a mascat setările',
        s.st1, s.st2; end if;
    -- Control POZITIV (recenzie CodeRabbit): setările chiar au fost citite —
    -- altfel o citire OMISĂ (NULL/NULL) trecea și ea de ts339_denied=false.
    if s.st_err is not null or coalesce(s.st1, 0) + coalesce(s.st2, 0) < 1 then
      raise exception 'TS10b FAIL: setările nu au fost citite efectiv (err=%, %/%)', s.st_err, s.st1, s.st2; end if;
    raise exception 'ts339_rollback';
  exception when raise_exception then
    if sqlerrm <> 'ts339_rollback' then raise; end if;
  end;
  begin
    -- TS10c: setări refuzate (42501), rezervări citibile de anon.
    revoke select on public.reservation_settings from public, anon;
    grant select on public.reservations to anon;
    create policy ts339_mut_resv_anon on public.reservations
      for select to anon using (true);
    s := pg_temp.ts339_resv(null, 'anon', null);
    if s.st_err is distinct from '42501' then
      raise exception 'TS10c FAIL: fixtura mutației nu refuză setările (err=%)', s.st_err; end if;
    if pg_temp.ts339_denied(s.rv_err, s.rv1, s.rv2) then
      raise exception 'TS10c FAIL: rezervări citibile de anon (%/%) NU sunt semnalate', s.rv1, s.rv2; end if;
    if s.rv_err is not null or coalesce(s.rv1, 0) + coalesce(s.rv2, 0) < 1 then
      raise exception 'TS10c FAIL: rezervările nu au fost citite efectiv (err=%, %/%)', s.rv_err, s.rv1, s.rv2; end if;
    raise exception 'ts339_rollback';
  exception when raise_exception then
    if sqlerrm <> 'ts339_rollback' then raise; end if;
  end;
  raise notice 'TS10b/TS10c PASS (fiecare tabelă citibilă de anon e semnalată independent)';
end $$;

-- ═══════ TS11: fondatorul NU scrie ═══════
do $$
declare w record; v_f text := '33900000-0000-4000-8000-0000000000a4';
begin
  -- Control pozitiv: owner-ul R1 CHIAR poate scrie (altfel „0 rânduri" ar putea
  -- veni dintr-un harness care nu scrie niciodată nimic).
  w := pg_temp.ts339_write('33900000-0000-4000-8000-0000000000a1',
    $q$update public.reservations set special_requests = 'ts339-owner'
        where id = '339d0000-0000-4000-8000-000000000001'$q$);
  if w.err is not null or w.n <> 1 then
    raise exception 'TS11 FAIL: controlul pozitiv — owner-ul R1 n-a putut actualiza (n=%, err=%)', w.n, w.err; end if;

  w := pg_temp.ts339_write(v_f,
    $q$update public.reservations set status = 'cancelled', customer_name = 'ts339-founder'
        where restaurant_id in ('339b0000-0000-4000-8000-000000000001','339b0000-0000-4000-8000-000000000002')$q$);
  if w.err is null and w.n <> 0 then
    raise exception 'TS11 FAIL: fondatorul a ACTUALIZAT % rezervări (read-only încălcat)', w.n; end if;
  w := pg_temp.ts339_write(v_f,
    $q$delete from public.reservations
        where restaurant_id in ('339b0000-0000-4000-8000-000000000001','339b0000-0000-4000-8000-000000000002')$q$);
  if w.err is null and w.n <> 0 then
    raise exception 'TS11 FAIL: fondatorul a ȘTERS % rezervări (read-only încălcat)', w.n; end if;
  w := pg_temp.ts339_write(v_f,
    $q$update public.reservation_settings set auto_confirm = not auto_confirm
        where restaurant_id in ('339b0000-0000-4000-8000-000000000001','339b0000-0000-4000-8000-000000000002')$q$);
  if w.err is null and w.n <> 0 then
    raise exception 'TS11 FAIL: fondatorul a ACTUALIZAT % setări de rezervare (read-only încălcat)', w.n; end if;
  w := pg_temp.ts339_write(v_f,
    $q$delete from public.reservation_settings
        where restaurant_id in ('339b0000-0000-4000-8000-000000000001','339b0000-0000-4000-8000-000000000002')$q$);
  if w.err is null and w.n <> 0 then
    raise exception 'TS11 FAIL: fondatorul a ȘTERS % setări de rezervare (read-only încălcat)', w.n; end if;
  w := pg_temp.ts339_write(v_f,
    $q$insert into public.reservations
         (restaurant_id, customer_name, customer_phone, party_size, starts_at, ends_at, status, source)
       values ('339b0000-0000-4000-8000-000000000001', 'ts339-founder-ins', '0711339009', 2,
               now() + interval '5 days', now() + interval '5 days 2 hours', 'pending', 'dashboard')$q$);
  if w.err is distinct from '42501' then
    raise exception 'TS11 FAIL: INSERT-ul fondatorului pe rezervări n-a fost respins de RLS (n=%, err=%)', w.n, w.err; end if;

  -- Starea reală, ca postgres: nimic schimbat de fondator.
  if (select count(*) from public.reservations
       where restaurant_id in ('339b0000-0000-4000-8000-000000000001','339b0000-0000-4000-8000-000000000002')) <> 3
     or exists (select 1 from public.reservations
                 where (customer_name in ('ts339-founder', 'ts339-founder-ins') or status = 'cancelled')
                   and restaurant_id in ('339b0000-0000-4000-8000-000000000001','339b0000-0000-4000-8000-000000000002'))
     or (select count(*) from public.reservation_settings
          where restaurant_id in ('339b0000-0000-4000-8000-000000000001','339b0000-0000-4000-8000-000000000002')) <> 2 then
    raise exception 'TS11 FAIL: rezervările/setările au fost modificate de fondator'; end if;
  raise notice 'TS11 PASS';
end $$;

-- ═══════ TS12: catalog — citirea fondatorului e DOAR citire ═══════
do $$
declare v_actual text[]; v_staff text[];
begin
  select coalesce(array_agg(c.relname || '|' || p.polname || '|' || p.polcmd::text || '|' ||
                            array(select coalesce(r.rolname, 'PUBLIC')
                                    from unnest(p.polroles) x left join pg_roles r on r.oid = x
                                   order by 1)::text
                            order by (c.relname || '|' || p.polname) collate "C"), '{}')
    into v_actual
    from pg_policy p join pg_class c on c.oid = p.polrelid
   where p.polrelid in ('public.reservations'::regclass, 'public.reservation_settings'::regclass)
     and (coalesce(pg_get_expr(p.polqual, p.polrelid), '') ||
          coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '')) ~ 'is_platform_admin';
  if v_actual is distinct from array[
       'reservation_settings|reservation_settings: platform admin read|r|{authenticated}',
       'reservations|reservations: platform admin read|r|{authenticated}'] then
    raise exception 'TS12 FAIL: politicile cu is_platform_admin pe rezervări nu sunt EXACT cele 2 citiri ale fondatorului: %', v_actual; end if;
  if exists (select 1 from pg_policy p
              where p.polrelid in ('public.reservations'::regclass, 'public.reservation_settings'::regclass)
                and p.polname like '%platform admin read'
                and (p.polwithcheck is not null
                     or pg_get_expr(p.polqual, p.polrelid) ~ '(has_partner_access|restaurant_memberships|is_member|is_admin\()')) then
    raise exception 'TS12 FAIL: politica fondatorului pe rezervări are WITH CHECK sau alt predicat decât is_platform_admin()'; end if;

  -- Politicile de staff rămân cu aceleași comenzi (scriere a lor, nu a fondatorului).
  select array_agg(c.relname || '|' || p.polname || '|' || p.polcmd::text
                   order by (c.relname || '|' || p.polname) collate "C")
    into v_staff
    from pg_policy p join pg_class c on c.oid = p.polrelid
   where p.polname in ('reservations_admin', 'reservations_waiter_read',
                       'reservations_waiter_update', 'reservation_settings_admin');
  if v_staff is distinct from array[
       'reservation_settings|reservation_settings_admin|*',
       'reservations|reservations_admin|*',
       'reservations|reservations_waiter_read|r',
       'reservations|reservations_waiter_update|w'] then
    raise exception 'TS12 FAIL: politicile de staff pe rezervări s-au schimbat: %', v_staff; end if;
  raise notice 'TS12 PASS';
end $$;

rollback;
