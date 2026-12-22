-- =============================================================================
-- MIGRATION 342 — Cine a anulat comanda (decizie de fondator, dec 2026)
-- =============================================================================
-- Decizia: ospătarul POATE anula comenzi, bucătăria NU, iar toată lumea vede
-- CINE a anulat.
--
-- ── Starea găsită (verificată pe lanț, nu presupusă) ────────────────────────
-- Ramura `cancel` a lui `advance_order` (ultima definiție: mig 291) admite DEJA
-- rolurile ('owner', 'manager', 'waiter') și respinge `kitchen` cu
-- `role_insufficient` — lista e aceeași din 118 încoace. Partea de rol a
-- deciziei e deci DEJA adevărată în server; ce lipsea:
--   (1) ATRIBUIREA: `orders` avea `created_by`/`served_by`/`paid_by`/
--       `discount_applied_by`, dar nimic pentru anulare. `audit_log` (044) ține
--       actorul, dar e citibil doar de owner/manager (`get_order_audit_history`,
--       080) — bucătăria, căreia îi dispare cardul de sub mâini, nu afla nimic;
--   (2) o cale de CITIRE a numelui: `profiles` e self-only (RLS 262), deci un
--       membru nu poate citi numele colegului direct.
--
-- ── Ce face ─────────────────────────────────────────────────────────────────
-- A. `orders.cancelled_by uuid references auth.users on delete set null` — ca
--    celelalte atribuiri de staff (003/055). Nullable: comenzile anulate de
--    janitorul `expire_stale_orders` (288, pg_cron, fără JWT) rămân NULL =
--    „automat". Index FK parțial (AH5, mig 297: `(col) where col is not null`).
-- B. Trigger `trg_orders_cancelled_by` (BEFORE INSERT OR UPDATE OF status,
--    cancelled_by, ROW — tgtype 23) ca AUTORITATE unică a atribuirii, nu o
--    linie în `advance_order`: există TREI scriitori vii de `cancelled` —
--    `advance_order` (și, prin el, `void_order_payments_and_cancel` 270),
--    `close_session_orders` (288, rundele neservite) și PATCH-ul direct sub
--    `orders: admin all` (permis de gate-ul 270 când registrul e gol). Un
--    `cancelled_by = v_user_id` scris doar în RPC ar lăsa celelalte două fără
--    atribuire, iar PATCH-ul ar putea scrie ORICE uuid (atribuire falsă pe un
--    coleg). Precedent: mig 272 (snapshot TVA prin trigger, nu prin recrearea
--    `create_order`). `advance_order` NU se recreează: corpul de 300 de linii
--    din 291 ar fi fost copiat VERBATIM doar ca să scrie o valoare pe care
--    trigger-ul o scrie oricum — risc fără câștig.
--    Regulile, în ordine:
--      • intrare în `cancelled` (INSERT cu status cancelled sau UPDATE din altă
--        stare): `cancelled_by := apelantul` — `auth.uid()`, DOAR dacă există
--        în `auth.users` (altfel NULL: un JWT orfan nu are voie să rupă anularea
--        pe FK). Valoarea trimisă de client e IGNORATĂ (anti-falsificare);
--      • ieșire din `cancelled` (PATCH direct al unui admin): NULL;
--      • altfel coloana e IMUABILĂ: o schimbare spre alt uuid → refuz
--        (42501, hint `cancelled_by_immutable`); golirea e permisă DOAR când
--        utilizatorul referit nu mai există — exact acțiunea RI `SET NULL` din
--        ștergerea GDPR (307), care rulează după ce rândul din `auth.users` a
--        dispărut. Un admin nu poate șterge atribuirea prin PATCH.
--    DEFINER `public, pg_temp`: apelantul `authenticated` n-are SELECT pe
--    `auth.users`; sub INVOKER existența n-ar putea fi verificată (clasa 307).
--    `auth.uid()` citește GUC-ul JWT-ului, deci rămâne al APELANTULUI.
-- C. `list_recent_cancellations(uuid, integer default 12)` — DEFINER
--    `public, pg_temp`, gate `is_member` (funelul: membrii + escape-ul
--    `is_platform_admin`, fără partener — mig 286), deci ȘI bucătăria. Întoarce
--    anulările din ultimele N ore (plafonate 1–48), maxim 50, cu numele celui
--    care a anulat (`profiles.full_name`, NIMIC altceva din profil — nici
--    email, nici telefon) și motivul. Grant DOAR `authenticated`.
-- D. Index parțial `orders (restaurant_id, cancelled_at desc) where status =
--    'cancelled'` — citirea de mai sus nu scanează tot istoricul.
--
-- Rolurile (decizia de fondator) sunt verificate PERMANENT în
-- tests/sql/auto/342_order_cancelled_by.sql: ospătar → anulează; bucătărie →
-- `role_insufficient`, comanda neatinsă; storno+anulare rămâne owner/manager.
-- =============================================================================

begin;

set local lock_timeout      = '10s';
set local statement_timeout = '120s';

-- ── A. Coloana + indexuri ───────────────────────────────────────────────────
alter table public.orders
  add column if not exists cancelled_by uuid references auth.users(id) on delete set null;

comment on column public.orders.cancelled_by is
  'mig 342: cine a anulat comanda (auth.uid() la tranziția în cancelled, scris DOAR de trg_orders_cancelled_by). NULL = anulare automată (janitor) sau cont șters.';

create index if not exists orders_cancelled_by_fkey_idx
  on public.orders (cancelled_by) where cancelled_by is not null;

create index if not exists orders_restaurant_cancelled_at_idx
  on public.orders (restaurant_id, cancelled_at desc) where status = 'cancelled';

-- ── B. Atribuirea, în DATE ──────────────────────────────────────────────────
create or replace function public.orders_set_cancelled_by()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor uuid;
begin
  -- Apelantul, doar dacă are cont (un JWT orfan → NULL, nu eroare de FK).
  select u.id into v_actor from auth.users u where u.id = auth.uid();

  if tg_op = 'INSERT' then
    new.cancelled_by := case when new.status = 'cancelled' then v_actor else null end;
    return new;
  end if;

  if new.status = 'cancelled' and old.status is distinct from 'cancelled' then
    -- Intrare în cancelled: apelantul, indiferent ce a trimis clientul.
    new.cancelled_by := v_actor;
  elsif new.status is distinct from 'cancelled' and old.status = 'cancelled' then
    -- Ieșire din cancelled (PATCH de admin): atribuirea nu mai descrie nimic.
    new.cancelled_by := null;
  elsif new.cancelled_by is distinct from old.cancelled_by then
    -- Golirea e permisă DOAR pentru un cont care nu mai există (RI SET NULL
    -- din ștergerea GDPR); orice altă schimbare e o atribuire falsă.
    if new.cancelled_by is null
       and not exists (select 1 from auth.users u where u.id = old.cancelled_by) then
      return new;
    end if;
    raise exception 'Atribuirea anulării nu se poate modifica'
      using errcode = '42501', hint = 'cancelled_by_immutable';
  end if;
  return new;
end;
$$;

revoke all on function public.orders_set_cancelled_by() from public, anon, authenticated, service_role;

drop trigger if exists trg_orders_cancelled_by on public.orders;
create trigger trg_orders_cancelled_by
  before insert or update of status, cancelled_by on public.orders
  for each row execute function public.orders_set_cancelled_by();

-- ── C. Citirea: cine a anulat, pentru tot personalul localului ─────────────
create or replace function public.list_recent_cancellations(
  p_restaurant_id uuid,
  p_hours integer default 12
)
returns table (
  order_id          uuid,
  table_name        text,
  source            text,
  total             numeric,
  cancelled_at      timestamptz,
  cancel_reason     text,
  cancelled_by      uuid,
  cancelled_by_name text
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required'
      using errcode = '42501', hint = 'auth_required';
  end if;
  if not public.is_member(p_restaurant_id) then
    raise exception 'Not authorized for this restaurant'
      using errcode = '42501', hint = 'unauthorized';
  end if;

  return query
    select o.id,
           t.name::text,
           o.source::text,
           o.total,
           o.cancelled_at,
           o.cancel_reason,
           o.cancelled_by,
           nullif(trim(p.full_name), '')::text
      from public.orders o
      left join public.tables t on t.id = o.table_id
      left join public.profiles p on p.id = o.cancelled_by
     where o.restaurant_id = p_restaurant_id
       and o.status = 'cancelled'
       and o.cancelled_at >= now() - make_interval(hours => least(greatest(coalesce(p_hours, 12), 1), 48))
     order by o.cancelled_at desc
     limit 50;
end;
$$;

revoke all on function public.list_recent_cancellations(uuid, integer) from public, anon, authenticated, service_role;
grant execute on function public.list_recent_cancellations(uuid, integer) to authenticated;

-- ── Asserții fail-closed (catalog) ──────────────────────────────────────────
do $$
declare
  v_src text;
begin
  if not exists (select 1 from pg_trigger
                  where tgrelid = 'public.orders'::regclass
                    and tgname = 'trg_orders_cancelled_by' and tgtype = 23 and tgenabled = 'O') then
    raise exception 'mig 342: trg_orders_cancelled_by lipsește sau are altă formă';
  end if;
  if has_function_privilege('anon', 'public.list_recent_cancellations(uuid, integer)', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.list_recent_cancellations(uuid, integer)', 'EXECUTE') then
    raise exception 'mig 342: grant-urile pe list_recent_cancellations sunt greșite';
  end if;
  if has_function_privilege('authenticated', 'public.orders_set_cancelled_by()', 'EXECUTE') then
    raise exception 'mig 342: funcția de trigger e apelabilă prin /rpc';
  end if;
  -- Decizia de fondator, citită din definiția VIE (291): ospătarul anulează,
  -- bucătăria nu. Ancorat pe mesajul ramurii, nu pe o listă oarecare.
  select prosrc into v_src from pg_proc
   where oid = 'public.advance_order(uuid, text, numeric, text, numeric, text)'::regprocedure;
  if position($q$if v_role not in ('owner', 'manager', 'waiter') then
        raise exception 'Role % cannot cancel orders'$q$ in v_src) = 0 then
    raise exception 'mig 342: ramura cancel a lui advance_order nu mai are lista de roluri (owner, manager, waiter)';
  end if;
  raise notice 'mig 342: cancelled_by + trigger + list_recent_cancellations OK';
end $$;

commit;
