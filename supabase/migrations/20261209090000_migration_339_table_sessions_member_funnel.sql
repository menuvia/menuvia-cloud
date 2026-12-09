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
--     (SELECT, waiter) — fondatorul NU citește rezervările în founder-view;
--     reparația atinge o politică de SCRIERE (FOR ALL) → decizie separată.
--   • reservation_settings_admin (FOR ALL, owner/manager) — scriere.
--   • restaurant_modules: modules_admin_write (FOR ALL, owner/manager/owner_id)
--     — scriere.
--   • reservations_waiter_update (UPDATE, PUBLIC, waiter) — scriere, și pe PUBLIC.
--   • audit_log_select_own_restaurant (SELECT, PUBLIC, owner/manager) — jurnal
--     FISCAL, semantică `is_admin`, nu `is_member`; pe rolul PUBLIC.
--   • order_feedback_select_own (SELECT, PUBLIC, owner/manager) — semantică
--     `is_admin`, pe rolul PUBLIC (o rescriere pe funel cere și `to
--     authenticated`, disciplina 262/264).
-- =============================================================================

begin;

alter policy "table_sessions: staff select" on public.table_sessions
  to authenticated
  using (public.is_member(restaurant_id));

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
end $$;

commit;
