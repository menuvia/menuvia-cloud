-- migration_338_top_products_average_ticket.sql
-- =============================================================================
-- Lotul C6c: „Top produse” numără VÂNZĂRI, iar „Bon mediu” are O SINGURĂ
-- definiție, în bază.
--
-- ── Problema ────────────────────────────────────────────────────────────────
-- (1) „Top produse” avea trei defecte, diferite pe cele două file:
--   • Vânzări (ReportsTab) agrega în browser TOATE comenzile ne-anulate create
--     în perioadă — inclusiv cele DESCHISE (`new`…`served`), care nu sunt
--     vânzări și pot fi încă anulate. Valoarea liniei era
--     `quantity × unit_price_snapshot`: fără opțiuni/extra (o pizza de 30 lei cu
--     extra de 8 lei raporta 30) și fără reducerea de comandă (Happy Hour,
--     reducere manuală) — deci „Venituri” din top NU închidea cu venitul
--     încasat, nici cu raportul TVA (`vat_report_daily`, 272), care scalează
--     fiecare linie cu `orders.total / subtotal`.
--   • Statistici (AnalyticsTab) citea `v_product_performance` (007→…→253):
--     TOT istoricul (fila are perioadă din C6b, tabelul o ignora), tot cu
--     comenzile deschise, iar `item_total` fără factorul de reducere.
-- (2) „Bon mediu” avea DOUĂ formule care dădeau cifre diferite pe aceleași
--     date: Vânzări = venit încasat / comenzi PLĂTITE (pe `paid_at`), Statistici
--     = venit / TOATE comenzile create în perioadă (`v_daily_orders.total_orders`
--     numără și comenzile deschise) — o zi cu 4 comenzi plătite de 50 lei și 4
--     încă deschise arăta 50 lei într-o filă și 25 lei în cealaltă.
--
-- ── Definițiile (sursa unică) ────────────────────────────────────────────────
-- VÂNZARE = comandă `paid`. Pe un local FĂRĂ bani (fără `fiscal_receipt`,
-- Planurile 1/2 sau în afara României) se adaugă comenzile `closed` — acolo
-- `closed` e capătul fluxului (gate-ul 124 cere bon pentru `paid`), exact
-- convenția loyalty (226) și a deducerii de stoc (250). Pe un local CU bani
-- `closed` nu intră: din 263/264 nu se mai poate închide nefiscal, iar o
-- comandă `closed` istorică n-are bani înregistrați — venitul din top trebuie
-- să închidă cu venitul încasat.
-- MOMENTUL vânzării: `paid_at` (ziua încasării, ca 267/268/272 și ReportsTab);
-- pentru `closed` nu există marcaj de închidere pe `orders`, deci se folosește
-- `created_at` — aceeași fereastră pe care Vânzări o folosea pentru numărătorile
-- de pe Planurile 1/2.
-- VALOAREA liniei = `item_total` (preț unitar + opțiuni + extra, × cantitate —
-- mig 003/144) × `coalesce(orders.total / nullif(subtotal, 0), 1)` — factorul
-- de reducere IDENTIC cu `vat_report_daily` (272) și `oblio-generator.js`.
-- Pe orice comandă plătită conformă suma liniilor = `orders.total` = venitul ei
-- (264: încasare EXACTĂ, 291: pe cenți), deci totalul topului complet închide cu
-- venitul încasat (TP3 îl verifică).
-- BON MEDIU = venit încasat / număr de comenzi plătite, ambele din
-- `v_order_payment_methods` (267, sursa unică a banilor: registrul de plăți +
-- fallback-ul pe enum), pe ziua ROMÂNEASCĂ a încasării, interval INCLUSIV —
-- exact fereastra `get_daily_payments_by_method` (268). Venitul de aici e
-- `total_revenue` din defalcarea pe metodă pe același interval (AT3), deci
-- cardul „Bon mediu” nu poate contrazice cardurile de bani de lângă el.
--
-- ── Gate-ul banilor ─────────────────────────────────────────────────────────
-- Ambele RPC-uri sunt SECURITY INVOKER (ca 268): RLS-ul pe `orders` /
-- `order_items` / `order_payments` decide CINE citește; un ne-membru primește
-- zero rânduri. `get_average_ticket` moștenește gate-ul fiscal din
-- `v_order_payment_methods` (un local fără `fiscal_receipt` → 0 comenzi, bon
-- mediu NULL — scenariul de DOWNGRADE din PM6/DP4). `get_top_products`
-- servește și Planurile 1/2 (cantitățile sunt evidență operațională, nu bani),
-- deci gate-ul e pe COLOANĂ: `revenue` e NULL fără `fiscal_receipt` (regula de
-- aur în DATE, ca 122 pentru `report_by_*`), calculat cu
-- `restaurant_has_feature` — gate-ul pe țară din 296 inclus.
--
-- ── Suprafață ───────────────────────────────────────────────────────────────
-- EXECUTE doar `authenticated`; revoke explicit pe PUBLIC și `anon` (default
-- privileges din Supabase dau EXECUTE direct lui `anon` pe funcțiile noi —
-- `revoke ... from public` singur nu-l atinge). `search_path = public, pg_temp`.
-- `v_product_performance` RĂMÂNE (fallback-ul clientului pe o bază fără 338).
-- Clichetul permanent: tests/sql/auto/338_top_products_average_ticket.sql.
-- =============================================================================

begin;

set local lock_timeout      = '10s';
set local statement_timeout = '120s';

-- ── 1. Top produse ──────────────────────────────────────────────────────────
create or replace function public.get_top_products(
  p_restaurant_id uuid,
  p_from          timestamptz,
  p_to            timestamptz,
  p_limit         integer default 10,
  p_sort          text    default 'quantity'
)
returns table (
  product_id   uuid,
  product_name text,
  emoji        text,
  quantity     bigint,
  order_count  bigint,
  revenue      numeric
)
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
declare
  -- Banii (coloana `revenue`) doar pe planul cu bon — gate-ul pe țară inclus.
  v_money boolean := public.restaurant_has_feature(p_restaurant_id, 'fiscal_receipt');
  v_limit integer := greatest(1, least(coalesce(p_limit, 10), 100));
  v_by_revenue boolean := coalesce(p_sort, 'quantity') = 'revenue' and v_money;
begin
  return query
    with sales as (
      -- Comenzile PLĂTITE, pe momentul încasării (filtru sargabil pe paid_at:
      -- indexul `orders (restaurant_id, paid_at) where status='paid'`, mig 244).
      select o.id, o.total, o.paid_at as sold_at
        from public.orders o
       where o.restaurant_id = p_restaurant_id
         and o.status = 'paid'::order_status
         and o.paid_at >= p_from
         and o.paid_at <= p_to
      union all
      -- Comenzile ÎNCHISE — DOAR pe un local fără bani (acolo `closed` e
      -- capătul fluxului). Fără marcaj de închidere pe `orders`: created_at.
      select o.id, o.total, o.created_at
        from public.orders o
       where not v_money
         and o.restaurant_id = p_restaurant_id
         and o.status = 'closed'::order_status
         and o.created_at >= p_from
         and o.created_at <= p_to
    ),
    sub as (
      select oi.order_id, sum(oi.item_total) as subtotal
        from public.order_items oi
        join sales s on s.id = oi.order_id
       group by oi.order_id
    ),
    lines as (
      select oi.product_id                as pid,
             oi.product_name_snapshot     as pname,
             oi.quantity::bigint          as qty,
             oi.order_id                  as oid,
             s.sold_at,
             -- Factorul de reducere IDENTIC cu vat_report_daily (272).
             oi.item_total * coalesce(s.total / nullif(su.subtotal, 0), 1) as line_value
        from public.order_items oi
        join sales s on s.id = oi.order_id
        join sub su on su.order_id = oi.order_id
    ),
    agg as (
      -- Un produs șters (FK `set null`) se grupează pe NUME, nu toate
      -- produsele șterse într-un singur rând.
      select l.pid,
             (array_agg(l.pname order by l.sold_at desc, l.pname))[1] as pname,
             sum(l.qty)::bigint                                       as qty,
             count(distinct l.oid)::bigint                            as orders,
             round(sum(l.line_value), 2)                              as value
        from lines l
       group by l.pid, case when l.pid is null then l.pname end
    )
    select a.pid,
           a.pname,
           p.emoji,
           a.qty,
           a.orders,
           case when v_money then a.value end
      from agg a
      left join public.products p on p.id = a.pid
     order by case when v_by_revenue then a.value end desc nulls last,
              a.qty desc,
              a.value desc,
              a.pname asc
     limit v_limit;
end;
$$;

comment on function public.get_top_products(uuid, timestamptz, timestamptz, integer, text) is
  'mig 338: top produse pe VÂNZĂRI (paid; + closed doar fără fiscal_receipt) în [p_from, p_to] pe momentul vânzării; valoarea liniei = item_total (cu opțiuni/extra) × factorul de reducere total/subtotal (ca vat_report_daily 272); revenue NULL fără fiscal_receipt. INVOKER: RLS-ul decide cine citește.';

revoke all on function public.get_top_products(uuid, timestamptz, timestamptz, integer, text) from public, anon;
grant execute on function public.get_top_products(uuid, timestamptz, timestamptz, integer, text) to authenticated;

-- ── 2. Bon mediu ────────────────────────────────────────────────────────────
create or replace function public.get_average_ticket(
  p_restaurant_id uuid,
  p_from          date,
  p_to            date
)
returns table (
  paid_orders bigint,
  revenue     numeric,
  avg_ticket  numeric
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  -- Fereastra IDENTICĂ cu get_daily_payments_by_method (268): ziua românească a
  -- încasării, ambele capete INCLUSIVE (jumătate-deschis la `p_to + 1`),
  -- filtru sargabil pe paid_at. Un singur rând mereu (agregat fără GROUP BY).
  select count(distinct m.order_id)::bigint,
         coalesce(sum(m.amount), 0::numeric),
         case when count(distinct m.order_id) > 0
              then round(sum(m.amount) / count(distinct m.order_id), 2)
         end
    from public.v_order_payment_methods m
   where m.restaurant_id = p_restaurant_id
     and m.status = 'paid'::order_status
     and m.paid_at >= (p_from::timestamp at time zone 'Europe/Bucharest')
     and m.paid_at <  ((p_to + 1)::timestamp at time zone 'Europe/Bucharest');
$$;

comment on function public.get_average_ticket(uuid, date, date) is
  'mig 338: definiția UNICĂ a bonului mediu = venit încasat / comenzi plătite, din v_order_payment_methods (267), pe ziua românească a încasării, interval inclusiv (ca 268). INVOKER: RLS + gate fiscal moștenite.';

revoke all on function public.get_average_ticket(uuid, date, date) from public, anon;
grant execute on function public.get_average_ticket(uuid, date, date) to authenticated;

-- ═════════════════════════════════════════════════════════════════════════════
-- Asserții fail-closed (o singură evaluare, la poziția 338; clichetul VIU e
-- suita din tests/sql/auto/).
-- ═════════════════════════════════════════════════════════════════════════════
do $$
declare
  v_name text;
  v_n    int;
  v_oid  oid;
  v_sec  boolean;
  v_cfg  text;
  v_src  text;
begin
  foreach v_name in array array['get_top_products', 'get_average_ticket'] loop
    select count(*) into v_n
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = v_name;
    if v_n <> 1 then
      raise exception 'mig 338: % are % semnături (aștept exact 1 — PGRST203)', v_name, v_n; end if;

    select p.oid, p.prosecdef, array_to_string(p.proconfig, ','), p.prosrc
      into v_oid, v_sec, v_cfg, v_src
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = v_name;
    if v_sec then
      raise exception 'mig 338: % e SECURITY DEFINER — ar ocoli RLS-ul', v_name; end if;
    if v_cfg is null or position('pg_temp' in v_cfg) = 0 then
      raise exception 'mig 338: % fără pg_temp în search_path', v_name; end if;
    if has_function_privilege('anon', v_oid, 'EXECUTE') then
      raise exception 'mig 338: anon poate executa %', v_name; end if;
    if not has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'mig 338: authenticated NU poate executa %', v_name; end if;
  end loop;

  select p.prosrc into v_src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'get_top_products';
  if position('restaurant_has_feature' in v_src) = 0 then
    raise exception 'mig 338: get_top_products a pierdut gate-ul banilor'; end if;
  if position('nullif(su.subtotal, 0)' in v_src) = 0 then
    raise exception 'mig 338: get_top_products a pierdut factorul de reducere'; end if;
  if position('item_total' in v_src) = 0 or position('unit_price_snapshot' in v_src) > 0 then
    raise exception 'mig 338: get_top_products nu mai valorează linia pe item_total (opțiuni/extra)'; end if;

  select p.prosrc into v_src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'get_average_ticket';
  if position('v_order_payment_methods' in v_src) = 0 then
    raise exception 'mig 338: get_average_ticket nu mai derivă din sursa unică (și-ar pierde gate-ul fiscal)'; end if;
end $$;

commit;
