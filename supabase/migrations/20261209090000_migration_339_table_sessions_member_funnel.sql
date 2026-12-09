-- =============================================================================
-- Migration 339: citirea `table_sessions` trece prin funel (`is_member`)
-- =============================================================================
-- Problema (găsită pe PR #419): politica „table_sessions: staff select" (mig
-- 084, rescrisă textual de 297 cu `(select auth.uid())`) inline-a un `exists`
-- pe `restaurant_memberships`, deci cerea o membership REALĂ și NU avea escape-ul
-- extern al funelului, `or is_platform_admin()` (mig 186). Fondatorul în
-- founder-view (RestaurantContext injectează o membership SINTETICĂ, fără rând
-- în tabel) vedea comenzile (`orders: members read` → `is_member`) dar ZERO
-- sesiuni de masă — aceeași clasă cu `order_payments: member read`, reparată în
-- mig 267 (PM8). Owner-ul nu era afectat: invariantul 096 (exact o membership
-- `owner` aliniată cu `restaurants.owner_id`, verificată la COMMIT) îi garantează
-- rândul; `is_member` îl acoperă oricum și prin `restaurants.owner_id`.
--
-- Ce face: `using (public.is_member(restaurant_id))`, `to authenticated`
-- (neschimbat). Mulțimea de cititori e identică cu cea veche + fondatorul:
-- `is_member` = owner_id ∪ orice membership ∪ `is_platform_admin()` — fără
-- partener (mig 286: partenerul NU e în funel; accesul lui e doar pe meniu/mese
-- prin politici dedicate, iar `table_sessions` NU e în acel set, clichet PO9).
-- `anon` nu primește nimic: nicio politică pe anon/PUBLIC (clasa 264 nu se
-- declanșează). Funelul e DEFINER, deci `auth.uid()` nu apare în politică
-- (AH4 nu are ce înfășura).
--
-- Audit de CLASĂ (politici din `public` care inline-ază `restaurant_memberships`
-- în loc de funel), la poziția 339 pe replay — DOAR `table_sessions` e reparată
-- aici (citire pură de staff, echivalentă cu `is_member`). Reziduu, NEatins:
--   • reservations_admin (FOR ALL, owner/manager) + reservations_waiter_read
--     (SELECT, waiter) — rămân NEATINSE (scriere / semantică de rol); citirea
--     fondatorului vine din politica DEDICATĂ de mai jos, nu din rescrierea lor.
--   • reservation_settings_admin (FOR ALL, owner/manager) — scriere; idem.
--   • restaurant_modules: modules_admin_write (FOR ALL, owner/manager/owner_id)
--     — scriere.
--   • reservations_waiter_update (UPDATE, PUBLIC, waiter) — scriere, și pe PUBLIC.
--   • audit_log_select_own_restaurant (SELECT, PUBLIC, owner/manager) — jurnal
--     FISCAL, semantică `is_admin`, nu `is_member`; pe rolul PUBLIC.
--   • order_feedback_select_own (SELECT, PUBLIC, owner/manager) — semantică
--     `is_admin`, pe rolul PUBLIC (o rescriere pe funel cere și `to
--     authenticated`, disciplina 262/264).
--
-- Decizie de fondator (PR #429): fondatorul CITEȘTE rezervările oricărui
-- restaurant, read-only — în founder-view tab-ul Rezervări era gol (lista) și
-- secțiunea de setări afișa „eroare la încărcare" (`.single()` pe zero rânduri).
-- Două politici NOI, DOAR `for select`, DOAR `to authenticated`, DOAR
-- `(select public.is_platform_admin())` (InitPlan: o evaluare per interogare;
-- MFA 235 se propagă — aal1 cu `mfa_enforced` = 0 rânduri):
--   • „reservations: platform admin read"        pe public.reservations
--   • „reservation_settings: platform admin read" pe public.reservation_settings
-- NU: scriere (nicio politică UPDATE/DELETE/INSERT nouă — fondatorul rămâne
-- refuzat de reservations_admin/_waiter_update, care cer membership REALĂ),
-- partener (286: rezervările NU sunt în setul PO9), anon. Politicile de staff
-- (admin/waiter) rămân byte-identice.
-- =============================================================================

begin;

alter policy "table_sessions: staff select" on public.table_sessions
  to authenticated
  using (public.is_member(restaurant_id));

-- Citire read-only a fondatorului pe rezervări + setările lor (decizie #429).
drop policy if exists "reservations: platform admin read" on public.reservations;
create policy "reservations: platform admin read" on public.reservations
  for select to authenticated
  using ((select public.is_platform_admin()));

drop policy if exists "reservation_settings: platform admin read" on public.reservation_settings;
create policy "reservation_settings: platform admin read" on public.reservation_settings
  for select to authenticated
  using ((select public.is_platform_admin()));

-- ── Asserții fail-closed ─────────────────────────────────────────────────────
do $$
declare
  v_qual  text;
  v_roles text;
  v_n     int;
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
    raise exception 'mig 339: politica „table_sessions: staff select" lipsește';
  end if;
  if position('is_member(' in v_qual) = 0 then
    raise exception 'mig 339: politica nu trece prin is_member (qual=%)', v_qual;
  end if;
  if position('restaurant_memberships' in v_qual) > 0 then
    raise exception 'mig 339: politica inline-ază încă restaurant_memberships (fără escape-ul fondatorului): %', v_qual;
  end if;
  if position('has_partner_access' in v_qual) > 0 then
    raise exception 'mig 339: has_partner_access NU are ce căuta pe table_sessions (mig 286)';
  end if;
  if v_roles <> '{authenticated}' then
    raise exception 'mig 339: politica trebuie să fie DOAR pe authenticated, este pe %', v_roles;
  end if;

  -- Nicio politică de citire pentru anon / PUBLIC pe table_sessions.
  select count(*) into v_n
    from pg_policy p
   where p.polrelid = 'public.table_sessions'::regclass
     and p.polcmd in ('r', '*')
     and (0 = any(p.polroles)
          or exists (select 1 from pg_roles r
                      where r.rolname = 'anon' and r.oid = any(p.polroles)));
  if v_n <> 0 then
    raise exception 'mig 339: % politici de citire pe table_sessions aplicabile lui anon/PUBLIC', v_n;
  end if;

  if not exists (select 1 from pg_class
                  where oid = 'public.table_sessions'::regclass and relrowsecurity) then
    raise exception 'mig 339: RLS nu e pornit pe table_sessions';
  end if;

  -- Politicile fondatorului: EXACT o politică per tabelă, SELECT, authenticated,
  -- qual = doar is_platform_admin(), fără partener, fără membership.
  for v_qual, v_roles, v_n in
    select pg_get_expr(p.polqual, p.polrelid),
           array(select coalesce(r.rolname, 'PUBLIC')
                   from unnest(p.polroles) x left join pg_roles r on r.oid = x
                  order by 1)::text,
           (p.polcmd = 'r')::int
      from pg_policy p
     where p.polrelid in ('public.reservations'::regclass, 'public.reservation_settings'::regclass)
       and p.polname in ('reservations: platform admin read',
                         'reservation_settings: platform admin read')
  loop
    if v_n <> 1 then
      raise exception 'mig 339: politica fondatorului pe rezervări NU e doar SELECT'; end if;
    if v_roles <> '{authenticated}' then
      raise exception 'mig 339: politica fondatorului pe rezervări e pe %, nu doar authenticated', v_roles; end if;
    if position('is_platform_admin()' in v_qual) = 0
       or position('has_partner_access' in v_qual) > 0
       or position('restaurant_memberships' in v_qual) > 0 then
      raise exception 'mig 339: politica fondatorului pe rezervări are qual neașteptat: %', v_qual; end if;
  end loop;
  select count(*) into v_n
    from pg_policy p
   where p.polrelid in ('public.reservations'::regclass, 'public.reservation_settings'::regclass)
     and position('is_platform_admin' in
                  coalesce(pg_get_expr(p.polqual, p.polrelid), '') ||
                  coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '')) > 0;
  if v_n <> 2 then
    raise exception 'mig 339: se așteptau exact 2 politici cu is_platform_admin pe rezervări (doar citirea fondatorului), sunt %', v_n;
  end if;
end $$;

commit;
