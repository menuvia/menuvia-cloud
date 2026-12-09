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
  -- FOR ALL (scriere), owner/manager — mig 339 reziduu
  'reservation_settings|reservation_settings_admin',
  -- FOR ALL (scriere); fondatorul nu citește rezervările — mig 339 reziduu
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

rollback;
