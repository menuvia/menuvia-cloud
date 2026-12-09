-- =============================================================================
-- Migration 335: categoria cu program (lotul C4b)
-- =============================================================================
-- Un local vrea „Mic dejun” doar 07:00–11:00 (eventual doar L–V). Până acum
-- singura cale era să scoți produsele din meniu de mână dimineața și să le
-- pui la loc — sau să scrii „Servit până la 11:00” în textul italic și să speri
-- că oaspetele citește. Nimic nu oprea o comandă de mic dejun la 21:00.
--
-- ── Model ───────────────────────────────────────────────────────────────────
--   categories.available_from / available_until  time    (NULL = toată ziua)
--   categories.available_days                    smallint[] ISO 1=luni … 7=duminică
--                                                          (NULL = toate zilele)
-- Fereastra e JUMĂTATE-DESCHISĂ [de la, până la): „07:00–11:00” înseamnă că la
-- 11:00 fix nu se mai comandă. `until < from` = peste miezul nopții (22:00–02:00),
-- iar pe porțiunea [00:00, until) contează ziua de SERVICIU = ziua PRECEDENTĂ
-- (precedentul rezervărilor, mig 201/241): „Vin 22:00–02:00, doar vineri” e
-- disponibil sâmbătă la 01:00, nu și vineri la 01:00. Ora și ziua se citesc în
-- fusul RESTAURANTULUI (`restaurant_time_zone`, 324 — invalid → București).
--
-- ── Cine e blocat ───────────────────────────────────────────────────────────
-- DOAR canalele oaspetelui: `create_order` (lanț 145→191→317→**335**, copie
-- VERBATIM 317 + un guard) refuză pe `qr` și `pickup` un produs a cărui
-- categorie e închisă, cu hint `category_unavailable`. Pe pickup contează ora
-- RIDICĂRII (atunci se pregătește). Ora de perete a comenzii se calculează o
-- singură dată per comandă, la prima linie cu program. Ospătarul/comanda manuală (`waiter`) și
-- editarea de personal (`update_order_items`, NEATINSĂ) trec: personalul decide
-- (micul dejun întârziat al unui client fidel). Trigger-ul 130/320 pe
-- `order_items` NU e locul gate-ului: `update_order_items` re-inserează TOATE
-- liniile, deci un mic dejun comandat la 10:55 și editat la 11:05 ar fi fost
-- respins — exact comanda pe care personalul are voie s-o păstreze.
--
-- ── Meniul public ───────────────────────────────────────────────────────────
-- `get_menu_for_restaurant` (212→246→253→321→**335**) NU scoate categoria:
-- același RPC hrănește ospătarul (EditOrderSheet/WaiterEntry, staffMenuCache).
-- Primește APPEND pe fiecare categorie: `available_from`, `available_until`,
-- `available_days`, `available_now`; oaspetele o ascunde în client cu ACEEAȘI
-- regulă (lib/categorySchedule.ts), reevaluată la fiecare minut, iar fallback-ul
-- pe straturi (`fetchMenuLayered`) citește coloanele și aplică aceeași regulă.
-- `resolve_qr_menu`/`get_menu_by_slug` (245) sunt compuneri PURE → moștenesc.
-- `get_menu_version` (313→318→**335**) include programul în hash-ul categoriei
-- ȘI fusul localului: o schimbare de program sau de fus reîmprospătează meniul
-- oaspeților la revenirea în tab (iar clientul reîncarcă și fusul).
-- Marginile ferestrei sunt minute ÎNTREGI (CHECK): clientul compară pe minute.
--
-- ── Suprafață ───────────────────────────────────────────────────────────────
-- Coloanele moștenesc politicile `categories` (scriere: admin SAU partener cu
-- consimțământ — mig 286, editorul Categorii e în PARTNER_TAB_IDS; citire anon
-- pe restaurant activ — 153). Nicio coloană nu e column-gated. Helperul
-- `category_schedule_open` e INVOKER și închis pentru TOATE rolurile client +
-- service_role (îl cheamă doar funcțiile DEFINER — tiparul `restaurant_time_zone`),
-- deci allowlist-ul AH1 nu crește. Teste: tests/sql/auto/335_category_schedule.sql
-- (CS1–CS10).
-- =============================================================================

begin;

set local lock_timeout      = '10s';
set local statement_timeout = '120s';

-- ── §1. Coloanele + CHECK-urile ─────────────────────────────────────────────
alter table public.categories
  add column if not exists available_from  time,
  add column if not exists available_until time,
  add column if not exists available_days  smallint[];

alter table public.categories drop constraint if exists categories_schedule_window;
alter table public.categories add constraint categories_schedule_window check (
  (available_from is null) = (available_until is null)
  and (available_from is null
       or (available_from <> available_until
           and available_from < time '24:00'
           -- Minute ÎNTREGI (recenzia #423): editorul scrie „HH:MM”, iar
           -- clientul (isCategoryOpenAt) compară pe minute. Cu secunde, o
           -- fereastră 07:00:30–07:00:45 ar fi „toată ziua” la oaspete și
           -- refuzată de server la comandă; o editare doar de zile ar rotunji
           -- tăcut marginile salvate.
           and extract(second from available_from) = 0
           and extract(second from available_until) = 0))
);

alter table public.categories drop constraint if exists categories_schedule_days;
alter table public.categories add constraint categories_schedule_days check (
  available_days is null
  or (array_ndims(available_days) = 1
      and cardinality(available_days) between 1 and 7
      and available_days <@ array[1, 2, 3, 4, 5, 6, 7]::smallint[])
);

comment on column public.categories.available_from is
  'mig 335: începutul ferestrei în care oaspetele vede/comandă categoria (ora locală a restaurantului). NULL împreună cu available_until = toată ziua.';
comment on column public.categories.available_until is
  'mig 335: sfârșitul EXCLUSIV al ferestrei; < available_from = peste miezul nopții (ziua de serviciu = ziua precedentă).';
comment on column public.categories.available_days is
  'mig 335: zilele ISO (1=luni … 7=duminică) în care categoria e disponibilă; NULL = toate zilele.';

-- ── §2. Regula, PURĂ: fereastra + zilele la o oră de perete dată ────────────
create or replace function public.category_schedule_open(
  p_from  time,
  p_until time,
  p_days  smallint[],
  p_local timestamp
)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
    -- fără fereastră: doar zilele (NULL = mereu)
    when p_from is null or p_until is null then
      p_days is null or extract(isodow from p_local)::smallint = any(p_days)
    -- fereastră în aceeași zi: [from, until)
    when p_from < p_until then
      p_local::time >= p_from and p_local::time < p_until
      and (p_days is null or extract(isodow from p_local)::smallint = any(p_days))
    -- peste miezul nopții, porțiunea de seară: ziua curentă
    when p_local::time >= p_from then
      p_days is null or extract(isodow from p_local)::smallint = any(p_days)
    -- peste miezul nopții, porțiunea [00:00, until): ziua de SERVICIU (precedenta)
    when p_local::time < p_until then
      p_days is null
      or extract(isodow from p_local - interval '1 day')::smallint = any(p_days)
    else false
  end;
$$;

comment on function public.category_schedule_open(time, time, smallint[], timestamp) is
  'mig 335: regula programului de categorie la o oră de perete dată (pură). Oglinda isCategoryOpenAt din src/lib/categorySchedule.ts.';

revoke all on function public.category_schedule_open(time, time, smallint[], timestamp)
  from public, anon, authenticated, service_role;

-- ── §3. (fără helper per categorie) ────────────────────────────────────────
-- create_order citește programul în aceeași interogare cu produsul și calculează
-- ora de perete a comenzii O SINGURĂ DATĂ (recenzia #423) — un helper
-- „categoria X la instantul T” ar fi rezolvat fusul la FIECARE linie.

-- ── §4. create_order: copie VERBATIM 317 + guard-ul pe canalele oaspetelui ──
create or replace function public.create_order(
  p_restaurant_id   uuid,
  p_source          text,
  p_table_id        uuid,
  p_qr_token_id     uuid,
  p_notes           text,
  p_items           jsonb,
  p_idempotency_key uuid      default null,
  p_pickup_time     timestamptz default null,
  p_customer_name   text      default null,
  p_customer_phone  text      default null,
  p_session_id      uuid      default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order_id       uuid;
  v_existing_id    uuid;
  v_existing_total numeric;
  v_existing_status text;
  v_existing_created timestamptz;
  v_short_id       text;
  v_total          numeric := 0;
  v_item           jsonb;
  v_product        record;
  v_extras_total   numeric;
  v_extras_json    jsonb;
  v_extras_count   int;
  v_options_total  numeric;
  v_options_json   jsonb;
  v_options_count_expected int;
  v_options_count_found    int;
  v_unit_price     numeric;
  v_item_qty       smallint;
  v_item_total     numeric;
  v_item_notes     text;
  v_upsell_source  text;
  v_item_count     int;
  v_qr_token       record;
  v_effective_table_id uuid;
  v_pickup_settings jsonb;
  v_pickup_enabled  boolean;
  v_min_lead_min    int;
  v_user_id         uuid;
  v_created_by      uuid;
  v_clean_notes     text;
  v_session         record;
  v_group_name      text;
  v_group_min       int;
  -- mig 335: ora de perete a comenzii în fusul localului (calculată leneș).
  v_order_local     timestamp;
begin
  -- ─── IDEMPOTENCY ─────────────────────────────────────────────
  if p_idempotency_key is not null then
    select id, total, status, created_at
      into v_existing_id, v_existing_total, v_existing_status, v_existing_created
      from public.orders
     where restaurant_id = p_restaurant_id
       and idempotency_key = p_idempotency_key
     limit 1;

    if v_existing_id is not null then
      return jsonb_build_object(
        'id',         v_existing_id,
        'short_id',   upper(right(v_existing_id::text, 6)),
        'status',     v_existing_status,
        'total',      v_existing_total,
        'created_at', v_existing_created
      );
    end if;
  end if;

  -- ─── SOURCE VALIDATION ───────────────────────────────────────
  if p_source not in ('qr', 'waiter', 'pickup') then
    raise exception 'Invalid source: %', p_source
      using errcode = 'P0001', hint = 'invalid_source';
  end if;

  -- ─── ITEMS BASIC VALIDATION ──────────────────────────────────
  if p_items is null or jsonb_array_length(p_items) = 0 then
    raise exception 'Order must have at least one item'
      using errcode = 'P0001', hint = 'no_items';
  end if;

  v_item_count := jsonb_array_length(p_items);
  if v_item_count > 30 then
    raise exception 'Order has too many lines: % (max 30)', v_item_count
      using errcode = 'P0001', hint = 'too_many_items';
  end if;

  -- ─── SOURCE-SPECIFIC VALIDATIONS ─────────────────────────────
  if p_source = 'qr' then
    if p_qr_token_id is null then
      raise exception 'QR orders require p_qr_token_id'
        using errcode = 'P0001', hint = 'missing_qr_token';
    end if;

    select * into v_qr_token
    from public.qr_tokens
    where id = p_qr_token_id
      and restaurant_id = p_restaurant_id
      and is_active = true
      and (expires_at is null or expires_at > now());

    if not found then
      raise exception 'QR token invalid sau expirat'
        using errcode = 'P0001', hint = 'invalid_qr_token';
    end if;

    v_effective_table_id := v_qr_token.table_id;

    -- ── GUARD SESIUNE (Spec §4.3 — Plan 2 STRICT, mig 088) ───
    if p_session_id is null then
      raise exception 'Sesiunea mesei lipsește. Scanează din nou QR-ul ca să începi o comandă.'
        using errcode = 'P0001', hint = 'session_required';
    end if;

    select * into v_session
    from public.table_sessions
    where id = p_session_id
      and table_id = v_qr_token.table_id
      and status = 'open';

    if not found then
      raise exception 'Masa a fost închisă sau sesiunea a expirat. Scanează din nou QR-ul ca să începi o comandă nouă.'
        using errcode = 'P0001', hint = 'session_closed';
    end if;

    update public.table_sessions
      set last_activity_at = now()
    where id = p_session_id;

  elsif p_source = 'waiter' then
    v_user_id := auth.uid();
    if v_user_id is null then
      raise exception 'Waiter orders require authentication'
        using errcode = 'P0001', hint = 'auth_required';
    end if;

    if not exists (
      select 1 from public.restaurant_memberships
      where restaurant_id = p_restaurant_id
        and user_id = v_user_id
        and role in ('owner', 'manager', 'waiter')
    ) then
      raise exception 'Nu ești autorizat să creezi comenzi pentru acest restaurant'
        using errcode = 'P0001', hint = 'unauthorized';
    end if;

    v_created_by := v_user_id;
    v_effective_table_id := p_table_id;

  elsif p_source = 'pickup' then
    if p_customer_name is null or length(trim(p_customer_name)) = 0 then
      raise exception 'Pickup orders require customer name'
        using errcode = 'P0001', hint = 'missing_customer_name';
    end if;

    if not public.is_valid_phone(p_customer_phone) then
      raise exception 'Pickup orders require valid customer_phone (7-15 digits)'
        using errcode = 'P0001', hint = 'invalid_customer_phone';
    end if;

    select pickup_settings into v_pickup_settings
    from public.restaurants
    where id = p_restaurant_id;

    v_pickup_enabled := coalesce((v_pickup_settings ->> 'enabled')::boolean, false);
    if not v_pickup_enabled then
      raise exception 'Comenzile pickup sunt dezactivate pentru acest restaurant.'
        using errcode = 'P0001', hint = 'pickup_disabled';
    end if;

    if p_pickup_time is null then
      raise exception 'Pickup orders require pickup_time'
        using errcode = 'P0001', hint = 'missing_pickup_time';
    end if;

    v_min_lead_min := coalesce((v_pickup_settings ->> 'min_lead_time_minutes')::int, 20);

    if p_pickup_time < now() + make_interval(mins => v_min_lead_min) then
      raise exception 'Pickup time too soon. Minimum lead time: % minutes', v_min_lead_min
        using errcode = 'P0001', hint = 'pickup_time_too_soon';
    end if;

    if p_pickup_time > now() + interval '24 hours' then
      raise exception 'Pickup time too far in future (max 24h)'
        using errcode = 'P0001', hint = 'pickup_time_too_far';
    end if;

    perform public.check_pickup_order_rate_limit(p_restaurant_id, p_customer_phone);

    v_effective_table_id := null;
  end if;

  -- ─── NOTES SANITIZATION ──────────────────────────────────────
  v_clean_notes := nullif(trim(coalesce(p_notes, '')), '');
  if v_clean_notes is not null and length(v_clean_notes) > 500 then
    raise exception 'Notes too long (max 500 chars)'
      using errcode = 'P0001', hint = 'notes_too_long';
  end if;

  -- ─── ITEMS PROCESSING ────────────────────────────────────────
  v_order_id := gen_random_uuid();

  -- ─── INSERT ORDER ─────────────────────────────────────────────
  begin
    insert into public.orders (
      id,
      restaurant_id, table_id, qr_token_id, source, status,
      total, notes, idempotency_key,
      pickup_time, customer_name, customer_phone,
      created_by, session_id
    ) values (
      v_order_id,
      p_restaurant_id, v_effective_table_id,
      case when p_source = 'qr' then p_qr_token_id else null end,
      p_source::public.order_source, 'new',
      0, v_clean_notes, p_idempotency_key,
      p_pickup_time, p_customer_name, p_customer_phone,
      v_created_by,
      case when p_source = 'qr' then p_session_id else null end
    );
  exception
    when unique_violation then
      select id, total, status, created_at
        into v_existing_id, v_existing_total, v_existing_status, v_existing_created
        from public.orders
       where restaurant_id = p_restaurant_id
         and idempotency_key = p_idempotency_key
       limit 1;

      if v_existing_id is null then
        raise;
      end if;

      return jsonb_build_object(
        'id',         v_existing_id,
        'short_id',   upper(right(v_existing_id::text, 6)),
        'status',     v_existing_status,
        'total',      v_existing_total,
        'created_at', v_existing_created
      );
  end;

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    v_item_qty := coalesce((v_item->>'quantity')::smallint, 1);
    if v_item_qty < 1 or v_item_qty > 20 then
      raise exception 'Invalid quantity: % (must be 1-20)', v_item_qty
        using errcode = 'P0001', hint = 'invalid_quantity';
    end if;

    -- mig 335: programul categoriei vine în ACEEAȘI citire (left join), ca
    -- liniile fără program să nu mai atingă nimic.
    select p.id, p.price, p.is_active, p.restaurant_id, p.name, p.category_id,
           c.available_from as cat_from, c.available_until as cat_until,
           c.available_days as cat_days
    into v_product
    from public.products p
    left join public.categories c on c.id = p.category_id
    where p.id = (v_item->>'product_id')::uuid;

    if not found then
      raise exception 'Product not found: %', v_item->>'product_id'
        using errcode = 'P0001', hint = 'product_not_found';
    end if;
    if v_product.restaurant_id != p_restaurant_id then
      raise exception 'Product % does not belong to this restaurant', v_product.id
        using errcode = 'P0001', hint = 'product_wrong_restaurant';
    end if;
    if not v_product.is_active then
      raise exception 'Product "%" is not available', v_product.name
        using errcode = 'P0001', hint = 'product_inactive';
    end if;

    -- mig 335 (lotul C4b): categoria cu program („Mic dejun” 07:00–11:00) nu se
    -- comandă de oaspete în afara ferestrei. DOAR canalele oaspetelui (qr,
    -- pickup) — comanda de ospătar/manuală trece: personalul decide. Pe pickup
    -- contează ora RIDICĂRII (atunci se pregătește), pe QR momentul comenzii.
    -- Ora de perete a comenzii se calculează O SINGURĂ DATĂ, la prima linie cu
    -- program (recenzia #423): fusul localului poate cere o scanare a
    -- catalogului de fusuri (safe_time_zone, 324), deci nu per linie. Liniile
    -- fără program și comenzile de ospătar nu-l ating deloc.
    if p_source in ('qr', 'pickup')
       and (v_product.cat_from is not null or v_product.cat_days is not null) then
      if v_order_local is null then
        v_order_local :=
          (case when p_source = 'pickup' then coalesce(p_pickup_time, now()) else now() end)
          at time zone public.restaurant_time_zone(p_restaurant_id);
      end if;
      if not public.category_schedule_open(
               v_product.cat_from, v_product.cat_until, v_product.cat_days, v_order_local) then
        raise exception 'Produsul "%" nu se servește la această oră', v_product.name
          using errcode = 'P0001', hint = 'category_unavailable';
      end if;
    end if;

    v_unit_price := v_product.price;

    -- Modifier options validation
    v_options_total := 0;
    v_options_json  := '[]'::jsonb;
    if v_item ? 'option_ids' and jsonb_array_length(v_item->'option_ids') > 0 then
      v_options_count_expected := jsonb_array_length(v_item->'option_ids');

      -- ── FIX #1 (mig 145, anti-furt): respinge option_ids DUPLICATE pe inputul brut.
      -- Fără asta, o opțiune repetată face join valid de N ori la același rând →
      -- sum(price_delta) numărat de N ori; cu price_delta negativ → total scăzut artificial.
      -- Verificăm ÎNAINTE de join, pe valorile brute.
      if v_options_count_expected <> (
           select count(distinct t.v)
           from jsonb_array_elements_text(v_item->'option_ids') as t(v)
         ) then
        raise exception 'Opțiuni modificatoare duplicate pentru produsul "%"', v_product.name
          using errcode = 'P0001', hint = 'duplicate_options';
      end if;

      select
        count(*),
        coalesce(sum(mo.price_delta), 0),
        coalesce(jsonb_agg(jsonb_build_object(
          'group_id',    mg.id,
          'group_name',  mg.name,
          'option_id',   mo.id,
          'option_name', mo.name,
          'price_delta', mo.price_delta
        )), '[]'::jsonb)
      into v_options_count_found, v_options_total, v_options_json
      from jsonb_array_elements_text(v_item->'option_ids') opt_id
      join public.modifier_options mo on mo.id = opt_id::uuid
      join public.modifier_groups mg  on mg.id = mo.modifier_group_id
      join public.product_modifier_groups pmg on pmg.modifier_group_id = mg.id
      where pmg.product_id = v_product.id
        and mo.is_available = true
        and mg.restaurant_id = p_restaurant_id;

      if v_options_count_found != v_options_count_expected then
        raise exception 'Invalid or unavailable modifier options for product "%"', v_product.name
          using errcode = 'P0001', hint = 'invalid_options';
      end if;

      -- ── FIX #9 (mig 145, integritate selecție): plafon pe grup. count per modifier_group
      -- nu poate depăși max_select; selection_type='single' impune ≤1. NULL max_select =
      -- nelimitat (trebuie să TREACĂ).
      if exists (
        select 1
        from jsonb_array_elements_text(v_item->'option_ids') opt_id
        join public.modifier_options mo on mo.id = opt_id::uuid
        join public.modifier_groups mg  on mg.id = mo.modifier_group_id
        join public.product_modifier_groups pmg on pmg.modifier_group_id = mg.id
        where pmg.product_id = v_product.id
          and mo.is_available = true
          and mg.restaurant_id = p_restaurant_id
        group by mg.id, mg.selection_type, mg.max_select
        having count(*) > coalesce(
                 case when mg.selection_type = 'single' then 1 else mg.max_select end,
                 2147483647)
      ) then
        raise exception 'Prea multe opțiuni selectate într-un grup pentru produsul "%"', v_product.name
          using errcode = 'P0001', hint = 'too_many_in_group';
      end if;
    end if;

    -- ── FIX (mig 191): MINIM pe grup — server-side. Verificăm TOATE grupurile
    -- produsului (un grup fără nicio selecție nu apare în join-ul pe option_ids
    -- de mai sus, deci validarea existentă nu-l vede). Regula (paritate cu
    -- clientul — modifierGroupMin din src/lib/qr.ts):
    --   • minim efectiv = greatest(min_select, 1 dacă is_required), plafonat la 1
    --     pe selection_type='single' (fix #9 impune oricum ≤1 acolo);
    --   • se numără doar opțiunile selectate ȘI disponibile din grup;
    --   • duplicatele au fost deja respinse (fix #1), deci count(*) e corect;
    --   • max_select e deja gate-uit de fix #9 (mig 145) mai sus — neatins.
    select mg.name,
           least(
             greatest(mg.min_select, case when mg.is_required then 1 else 0 end),
             case when mg.selection_type = 'single' then 1 else 32767 end
           )::int
      into v_group_name, v_group_min
      from public.product_modifier_groups pmg
      join public.modifier_groups mg on mg.id = pmg.modifier_group_id
      left join lateral (
        select count(*) as cnt
          from jsonb_array_elements_text(coalesce(v_item->'option_ids', '[]'::jsonb)) opt_id
          join public.modifier_options mo on mo.id = opt_id::uuid
         where mo.modifier_group_id = mg.id
           and mo.is_available = true
      ) sel on true
     where pmg.product_id = v_product.id
       and mg.restaurant_id = p_restaurant_id
       and (mg.is_required or mg.min_select > 0)
       and sel.cnt < least(
             greatest(mg.min_select, case when mg.is_required then 1 else 0 end),
             case when mg.selection_type = 'single' then 1 else 32767 end
           )
     order by pmg.display_order, mg.name
     limit 1;

    if v_group_name is not null then
      raise exception 'Grupul "%" pentru produsul "%" cere cel puțin % %',
        v_group_name, v_product.name, v_group_min,
        case when v_group_min = 1 then 'opțiune selectată' else 'opțiuni selectate' end
        using errcode = 'P0001', hint = 'missing_required_group';
    end if;

    -- Extras validation
    v_extras_total := 0;
    v_extras_json  := '[]'::jsonb;
    if v_item ? 'extra_ids' and jsonb_array_length(v_item->'extra_ids') > 0 then
      -- dedup extra_ids pe input brut (anti dublă-numărare, paritate cu update_order_items
      -- și cu dedup-ul de option_ids de mai sus). Un extra repetat ar însuma prețul de N ori.
      if jsonb_array_length(v_item->'extra_ids') <> (
           select count(distinct t.v)
           from jsonb_array_elements_text(v_item->'extra_ids') as t(v)
         ) then
        raise exception 'Extra-uri duplicate pentru produsul "%"', v_product.name
          using errcode = 'P0001', hint = 'duplicate_extras';
      end if;

      -- ── FIX #3 (mig 145): tenancy via pe.product_id = v_product.id (produsul deja
      -- validat să aparțină restaurantului). product_extras NU are coloana restaurant_id
      -- → predicatul vechi rupea orice comandă cu extras.
      select
        count(*),
        coalesce(sum(pe.price), 0),
        coalesce(jsonb_agg(jsonb_build_object(
          'extra_id',   pe.id,
          'extra_name', pe.name,
          'price',      pe.price
        )), '[]'::jsonb)
      into v_extras_count, v_extras_total, v_extras_json
      from jsonb_array_elements_text(v_item->'extra_ids') eid
      join public.product_extras pe on pe.id = eid::uuid
      where pe.product_id = v_product.id
        and pe.is_available = true;

      -- mig 317 (lotul O2b, audit OPT-3): un extra indisponibil / al altui
      -- produs / inexistent era SĂRIT tăcut — oaspetele vedea în coș un preț,
      -- plătea mai puțin și primea produsul fără extra. Acum se respinge, ca
      -- opțiunile (invalid_options) și ca update_order_items (313:998-1000).
      -- Inversează decizia „extras tolerant" din mig 145:11-12.
      if v_extras_count <> jsonb_array_length(v_item->'extra_ids') then
        raise exception 'Extra indisponibil pentru produsul "%"', v_product.name
          using errcode = 'P0001', hint = 'invalid_extras';
      end if;
    end if;

    v_item_notes := nullif(trim(coalesce(v_item->>'notes', '')), '');
    if v_item_notes is not null and length(v_item_notes) > 300 then
      raise exception 'Item notes too long (max 300 chars)'
        using errcode = 'P0001', hint = 'item_notes_too_long';
    end if;

    v_item_total := (v_unit_price + v_options_total + v_extras_total) * v_item_qty;
    v_total      := v_total + v_item_total;

    insert into public.order_items (
      order_id, product_id, product_name_snapshot, unit_price_snapshot,
      quantity, item_total, selected_modifiers, extras_added, notes
    ) values (
      v_order_id, v_product.id, v_product.name, v_unit_price,
      v_item_qty, v_item_total, v_options_json, v_extras_json, v_item_notes
    );
  end loop;

  update public.orders set total = v_total where id = v_order_id;

  v_short_id := upper(right(v_order_id::text, 6));

  return jsonb_build_object(
    'id',         v_order_id,
    'short_id',   v_short_id,
    'status',     'new',
    'total',      v_total,
    'created_at', now()
  );
end;
$$;

revoke all on function public.create_order(uuid, text, uuid, uuid, text, jsonb, uuid, timestamptz, text, text, uuid) from public;
grant execute on function public.create_order(uuid, text, uuid, uuid, text, jsonb, uuid, timestamptz, text, text, uuid) to anon, authenticated;

-- ── §5. get_menu_for_restaurant: corpul VIU din 321 + APPEND pe categorie ───
create or replace function public.get_menu_for_restaurant(p_restaurant_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $function$
with pub_products as (
  select p.*
    from public.products p
   where p.restaurant_id = p_restaurant_id
     and p.is_active = true
     and p.is_draft = false
),
group_options as (
  -- mig 246: opțiunile unui grup, agregate O dată per grup.
  select mo.modifier_group_id,
         jsonb_agg(jsonb_build_object(
                  'id', mo.id,
                  'modifier_group_id', mo.modifier_group_id,
                  'name', mo.name,
                  'price_delta', mo.price_delta,
                  'is_available', mo.is_available,
                  'display_order', mo.display_order,
                  'translations', coalesce(mo.translations, '{}'::jsonb))
                order by mo.display_order) as opts
    from public.modifier_options mo
    join public.modifier_groups mg2 on mg2.id = mo.modifier_group_id
   where mg2.restaurant_id = p_restaurant_id
     and mo.is_available = true
   group by mo.modifier_group_id
),
prod_groups_json as (
  -- mig 253: grupurile agregate O dată per PRODUS (înainte: CTE ne-agregat
  -- re-scanat per produs = O(N²) pe meniuri mari).
  select pmg.product_id,
         jsonb_agg(jsonb_build_object(
           'id', mg.id,
           'restaurant_id', mg.restaurant_id,
           'name', mg.name,
           'selection_type', mg.selection_type,
           'is_required', mg.is_required,
           'min_select', mg.min_select,
           'max_select', mg.max_select,
           'display_order', mg.display_order,
           'translations', coalesce(mg.translations, '{}'::jsonb),
           'modifier_options', coalesce(go.opts, '[]'::jsonb)
         ) order by pmg.display_order) as groups
    from public.product_modifier_groups pmg
    join public.modifier_groups mg on mg.id = pmg.modifier_group_id
    left join group_options go on go.modifier_group_id = mg.id
   where pmg.product_id in (select id from pub_products)
   group by pmg.product_id
),
prod_extras as (
  select e.product_id,
         jsonb_agg(jsonb_build_object(
                  'id', e.id, 'name', e.name, 'price', e.price,
                  'emoji', e.emoji, 'display_order', e.display_order,
                  'is_available', e.is_available,
                  'translations', coalesce(e.translations, '{}'::jsonb))
                order by e.display_order) as extras
    from public.product_extras e
   where e.is_available = true
     and e.product_id in (select id from pub_products)
   group by e.product_id
),
prod_pairings as (
  select pr.product_id,
         jsonb_agg(jsonb_build_object(
                  'id', pr.id, 'paired_product_id', pr.paired_product_id,
                  'display_order', pr.display_order)
                order by pr.display_order) as pairings
    from public.product_pairings pr
   where pr.product_id in (select id from pub_products)
     -- Gate pe produsul PERECHE (paritate RLS mig 023) — mig 246, păstrat.
     and exists (
       select 1 from public.products pp
        where pp.id = pr.paired_product_id
          and pp.is_active = true
          and pp.is_draft = false
          and pp.is_sold_out = false)
   group by pr.product_id
),
prod_json as (
  select p.category_id,
         p.display_order,
         p.name,
         jsonb_build_object(
           'id', p.id,
           'restaurant_id', p.restaurant_id,
           'category_id', p.category_id,
           'name', p.name,
           'description', p.description,
           'price', p.price,
           'image_url', p.image_url,
           'is_sold_out', p.is_sold_out,
           'is_draft', p.is_draft,
           'is_daily_special', p.is_daily_special,
           'display_order', p.display_order,
           'allergens', coalesce(to_jsonb(p.allergens), '[]'::jsonb),
           'dietary_tags', coalesce(to_jsonb(p.dietary_tags), '[]'::jsonb),
           'prep_time_minutes', p.prep_time_minutes,
           'portion_size', p.portion_size,
           'vat_group', p.vat_group,
           'calories', p.calories,
           'protein_g', p.protein_g,
           'carbs_g', p.carbs_g,
           'fat_g', p.fat_g,
           'ai_generated_fields', coalesce(to_jsonb(p.ai_generated_fields), '[]'::jsonb),
           'translations', coalesce(p.translations, '{}'::jsonb),
           'modifier_groups', coalesce(pgj.groups, '[]'::jsonb),
           'extras', coalesce(pe.extras, '[]'::jsonb),
           'pairings', coalesce(pp2.pairings, '[]'::jsonb)
         ) as prod
    from pub_products p
    left join prod_groups_json pgj on pgj.product_id = p.id
    left join prod_extras pe on pe.product_id = p.id
    left join prod_pairings pp2 on pp2.product_id = p.id
),
cat_products as (
  select pj.category_id,
         jsonb_agg(pj.prod order by pj.display_order, pj.name) as products
    from prod_json pj
   group by pj.category_id
),
loc as (
  -- mig 335: ora de perete a LOCALULUI, calculată O dată per apel (fusul
  -- restaurantului, invalid → București), pentru `available_now`.
  select now() at time zone public.restaurant_time_zone(p_restaurant_id) as t
)
select case
  when not public.is_restaurant_active(p_restaurant_id) then '[]'::jsonb
  else coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', c.id,
             'name', c.name,
             'display_order', c.display_order,
             'restaurant_id', c.restaurant_id,
             'meta_text', c.meta_text,
             'translations', coalesce(c.translations, '{}'::jsonb),
             'products', coalesce(cp.products, '[]'::jsonb),
             -- mig 335 (APPEND): programul categoriei + starea de ACUM. Categoria
             -- NU se scoate: același RPC hrănește și ospătarul (EditOrderSheet,
             -- WaiterEntry), care poate comanda în afara ferestrei. Oaspetele o
             -- ascunde în client (lib/categorySchedule.ts); create_order refuză
             -- oricum comanda (`category_unavailable`).
             'available_from', c.available_from,
             'available_until', c.available_until,
             'available_days', to_jsonb(c.available_days),
             'available_now', public.category_schedule_open(
                c.available_from, c.available_until, c.available_days, loc.t))
           order by c.display_order, c.name)
      from public.categories c
      cross join loc
      left join cat_products cp on cp.category_id = c.id
     where c.restaurant_id = p_restaurant_id
  ), '[]'::jsonb)
end;
$function$;

revoke all on function public.get_menu_for_restaurant(uuid) from public;
grant execute on function public.get_menu_for_restaurant(uuid) to anon, authenticated;

-- ── §6. get_menu_version: corpul VIU din 318 + programul în hash ────────────
create or replace function public.get_menu_version(p_restaurant_id uuid)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when p_restaurant_id is null or not public.is_restaurant_active(p_restaurant_id) then null
    else md5(
      coalesce((
        select string_agg(
                 p.id::text || ':' || coalesce(p.is_sold_out, false)::text
                 || ':' || coalesce(p.is_active, false)::text
                 || ':' || coalesce(p.is_draft, false)::text
                 || ':' || coalesce(extract(epoch from p.updated_at)::text, ''),
                 ',' order by p.id)
          from public.products p
         where p.restaurant_id = p_restaurant_id), '')
      || '|' ||
      coalesce((
        select string_agg(
                 c.id::text || ':' || coalesce(c.display_order, 0)::text || ':'
                 || md5(coalesce(c.name, '') || '~' || coalesce(c.meta_text, '')
                        || '~' || coalesce(c.translations::text, '')
                        -- mig 335: programul categoriei schimbă meniul oaspetelui.
                        || '~' || coalesce(c.available_from::text, '')
                        || '~' || coalesce(c.available_until::text, '')
                        || '~' || coalesce(c.available_days::text, '')),
                 ',' order by c.id)
          from public.categories c
         where c.restaurant_id = p_restaurant_id), '')
      -- Lotul O4a: tot ce mai poartă meniul oaspetelui.
      || '|g:' ||
      coalesce((
        select md5(string_agg(to_jsonb(mg)::text, ',' order by mg.id))
          from public.modifier_groups mg
         where mg.restaurant_id = p_restaurant_id), '')
      || '|o:' ||
      coalesce((
        select md5(string_agg(to_jsonb(mo)::text, ',' order by mo.id))
          from public.modifier_options mo
          join public.modifier_groups mg on mg.id = mo.modifier_group_id
         where mg.restaurant_id = p_restaurant_id), '')
      || '|pg:' ||
      coalesce((
        select md5(string_agg(to_jsonb(pmg)::text, ','
                              order by pmg.product_id, pmg.modifier_group_id))
          from public.product_modifier_groups pmg
          join public.products p on p.id = pmg.product_id
         where p.restaurant_id = p_restaurant_id), '')
      || '|e:' ||
      coalesce((
        select md5(string_agg(to_jsonb(pe)::text, ',' order by pe.id))
          from public.product_extras pe
          join public.products p on p.id = pe.product_id
         where p.restaurant_id = p_restaurant_id), '')
      || '|pp:' ||
      coalesce((
        select md5(string_agg(to_jsonb(pp)::text, ',' order by pp.id))
          from public.product_pairings pp
          join public.products p on p.id = pp.product_id
         where p.restaurant_id = p_restaurant_id), '')
      -- mig 335 (recenzia #423): fusul localului decide ce categorii vede
      -- oaspetele; o schimbare de fus trebuie să-i reîmprospăteze meniul.
      || '|tz:' ||
      coalesce((select r.timezone from public.restaurants r where r.id = p_restaurant_id), '')
    )
  end;
$$;

revoke all on function public.get_menu_version(uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_menu_version(uuid) to anon, authenticated;

comment on function public.get_menu_version(uuid) is
  'Versiunea meniului public (mig 313, lărgită în 318 și 335): hash care se schimbă la orice epuizare/deblocare și la orice editare de produse, categorii (inclusiv programul lor), grupuri de opțiuni, opțiuni, legături produs-grup, extra-uri sau asocieri. NULL = restaurant inactiv/inexistent.';

-- ── Asserții fail-closed ─────────────────────────────────────────────────────
do $$
declare
  v_src  text;
  v_cfg  text;
  v_fn   text;
begin
  -- create_order: O semnătură, DEFINER, pg_temp, guard prezent, invariantele
  -- 145/191/317 păstrate, apelabil de anon + authenticated.
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'create_order') <> 1 then
    raise exception 'mig 335: create_order trebuie să aibă EXACT 1 overload';
  end if;
  select pg_get_functiondef(p.oid) into v_src
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'create_order';
  foreach v_fn in array array['category_unavailable', 'category_schedule_open', 'v_order_local',
                              'missing_required_group', 'duplicate_options', 'too_many_in_group',
                              'duplicate_extras', 'invalid_extras', 'session_required',
                              'check_pickup_order_rate_limit', 'pickup_time_too_soon'] loop
    if position(v_fn in v_src) = 0 then
      raise exception 'mig 335: create_order a pierdut „%”', v_fn;
    end if;
  end loop;
  if v_src !~* 'search_path.*pg_temp' or v_src !~* 'security definer' then
    raise exception 'mig 335: create_order trebuie DEFINER cu pg_temp';
  end if;
  if not has_function_privilege('anon',
       'public.create_order(uuid,text,uuid,uuid,text,jsonb,uuid,timestamptz,text,text,uuid)', 'execute') then
    raise exception 'mig 335: anon nu mai poate executa create_order';
  end if;

  -- Meniul public: filtrele anon din 253/321 + cheile noi; DEFINER + anon.
  select prosrc into v_src from pg_proc where oid = 'public.get_menu_for_restaurant(uuid)'::regprocedure;
  if v_src !~ 'mo.is_available = true' or v_src !~ 'e.is_available = true'
     or v_src !~ 'p.is_draft = false' or v_src !~ 'is_restaurant_active'
     or v_src !~ 'pp.is_sold_out = false' or v_src !~ 'mo.translations' then
    raise exception 'mig 335: get_menu_for_restaurant a pierdut un filtru/cheie din 321';
  end if;
  if position('available_now' in v_src) = 0 then
    raise exception 'mig 335: meniul nu poartă available_now';
  end if;
  if not (select prosecdef from pg_proc where oid = 'public.get_menu_for_restaurant(uuid)'::regprocedure)
     or not has_function_privilege('anon', 'public.get_menu_for_restaurant(uuid)', 'execute') then
    raise exception 'mig 335: meniul public trebuie DEFINER și apelabil de anon';
  end if;

  -- Versiunea: programul în hash, restul din 318.
  select p.prosrc, array_to_string(p.proconfig, ',') into v_src, v_cfg
    from pg_proc p where p.oid = 'public.get_menu_version(uuid)'::regprocedure;
  if v_src !~ 'available_days' or v_src !~ 'product_pairings' or v_src !~ 'modifier_options'
     or v_src !~ 'r.timezone' then
    raise exception 'mig 335: get_menu_version nu acoperă programul sau a pierdut o tabelă din 318';
  end if;
  if coalesce(v_cfg, '') !~ 'search_path=public, ?pg_temp' then
    raise exception 'mig 335: get_menu_version search_path = %', v_cfg;
  end if;

  -- Helperii: niciun rol client nu-i poate apela direct.
  v_fn := 'public.category_schedule_open(time,time,smallint[],timestamp)';
  if has_function_privilege('anon', v_fn::regprocedure, 'execute')
     or has_function_privilege('authenticated', v_fn::regprocedure, 'execute') then
    raise exception 'mig 335: % e apelabil de un rol client', v_fn;
  end if;

  raise notice 'mig 335: programul categoriilor (coloane, regulă, create_order, meniu, versiune) OK';
end $$;

commit;
