-- =============================================================================
-- Migration 341: o comandă SERVITĂ nu mai primește produse — ele pleacă într-o
-- RUNDĂ NOUĂ la masă (lotul C3d, decizie de fondator, dec 2026)
-- =============================================================================
-- `update_order_items` (…→192→313→320) acceptă orice comandă ne-terminală, deci
-- și una `served`. Ospătarul care adăuga o bere la o masă deja servită o scria
-- PESTE comanda servită: bucătăria/barul n-o vedea (tichetul pleacă la crearea
-- comenzii, KDS-ul arată doar new/confirmed/preparing), iar comanda servită,
-- gata de încasare pe Planul 3, își schimba conținutul sub nota deja arătată
-- oaspetelui.
--
-- Decizia: produsele ADĂUGATE pe o comandă servită devin o comandă NOUĂ pe
-- aceeași masă (sursa `waiter`, prin `create_order` — fluxul existent „+ Adaugă
-- la masă”), trimisă la bucătărie ca rundă nouă. Comanda servită rămâne
-- neatinsă la adăugare.
--
-- Gate-ul în DATE (nu doar în UI): pe `served`, fiecare linie trimisă trebuie
-- să fie o linie PĂSTRATĂ — `source_item_id` valid, ACEEAȘI configurație
-- (opțiuni + extra-uri) și cantitatea ≤ cea veche. Orice parte NOUĂ
-- (`v_new_part > 0` în contractul 320: linie fără sursă, configurație
-- schimbată, unități peste cantitatea veche) → hint `served_order_new_round`.
-- Scăderea / scoaterea unei linii RĂMÂNE permisă (corecție înainte de plată:
-- un produs servit greșit); plățile parțiale blochează oricum editarea.
-- Clientul vechi (fără niciun `source_item_id`) nu mai poate edita o comandă
-- servită deloc — fail-closed (fără sursă orice linie e „nouă”).
--
-- SCUTIRE: comenzile din SESIUNEA de masă (`session_id is not null`, QR) NU
-- intră sub gardă (recenzie pe C3d). Runda de ospătar trece prin `create_order`,
-- care scrie `session_id` DOAR pe sursa `qr` (317), deci ar ieși din sesiune:
-- `get_table_bill`/`begin_table_payment`/`begin_split_payment` (229/292) și
-- `close_session_orders` selectează pe `session_id` — oaspetele ar plăti nota
-- mesei FĂRĂ runda nouă, `trg_maybe_close_session` (084) ar închide sesiunea,
-- iar runda ar rămâne pe masă neîncasată și fără bon. Până când runda de
-- ospătar poate purta sesiunea (recrearea lui `create_order` 317 cu
-- `p_session_id` validat: același restaurant, aceeași masă, sesiune deschisă),
-- pe o comandă de sesiune rămâne calea veche (adăugare peste ea — banii rămân în
-- notă; bucătăria n-o vede, ca înainte de 341). Clientul oglindește scutirea.
--
-- ORDINE DE APLICARE față de PR #401 (mig 333, tichetele de MODIFICARE):
-- 333 recreează `update_order_items` din corpul 320 VERBATIM (nu din definiția
-- vie) și are timestamp-ul ÎNAINTEA lui 341. În replay (CI) ordinea e 333 → 341
-- și garda supraviețuiește (ancora apare o dată și în corpul 333); pe PRODUCȚIE
-- migrațiile se aplică în ordinea merge-ului, deci 333 aplicată DUPĂ 341 ar
-- șterge garda TĂCUT. Regula: 333 se aplică ÎNAINTEA lui 341; dacă 341 e deja
-- aplicată, 333 trebuie să păstreze garda (rescriere din definiția vie sau
-- asserție fail-closed pe `served_order_new_round`) — altfel 341 se re-aplică
-- după ea. Tichetul de MODIFICARE din 333 rămâne relevant pe comenzile ne-servite
-- și pe cele servite din sesiune (scutirea de mai sus).
--
-- Pe TOATE planurile, nu doar pe Planul 3: verificat că nu rupe planurile
-- inferioare — starter nu are comenzi, iar pe growth runda nouă trece prin
-- același `create_order` de ospătar (enforce_ordering_enabled) și se închide
-- separat (close_order / Închide masa). Bucătăria e aceeași problemă pe orice
-- plan cu comenzi.
--
-- Rescriere MECANICĂ a definiției VII (`pg_get_functiondef` + O SINGURĂ
-- inserare, cu numărul de apariții ale ancorei verificat fail-closed — tiparul
-- mig 289): toate invariantele lanțului 079…320 (lock-uri, 40001, roluri, stări
-- terminale, plăți parțiale, grupe, extra-uri, Happy Hour prin
-- `public_happy_hour_now` (324), audit, linia-sursă) rămân byte-identice.
-- Aceeași semnătură → `create or replace`, ACL-ul și `proconfig` se păstrează.
-- =============================================================================

begin;

set local lock_timeout      = '10s';
set local statement_timeout = '120s';

do $$
declare
  v_def    text;
  v_anchor text := E'    v_unit_price    := v_product.price;\n';
  v_guard  text := E'    -- mig 341: pe o comandă SERVITĂ nu există parte nouă — produsele\n'
                || E'    -- adăugate pleacă într-o rundă nouă (create_order, sursa waiter).\n'
                || E'    -- Comenzile din SESIUNEA de masă (QR) sunt scutite: runda de ospătar\n'
                || E'    -- n-ar purta session_id, deci ar ieși din nota mesei.\n'
                || E'    if v_order.status = ''served'' and v_order.session_id is null\n'
                || E'       and v_new_part > 0 then\n'
                || E'      raise exception ''update_order_items: comanda e servită — produsele noi se trimit ca rundă nouă la masă''\n'
                || E'        using errcode = ''P0001'', hint = ''served_order_new_round'';\n'
                || E'    end if;\n\n';
  v_n      int;
begin
  v_def := pg_get_functiondef('public.update_order_items(uuid, jsonb, numeric)'::regprocedure);
  v_n := (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor);
  if v_n <> 1 then
    raise exception 'mig 341: ancora update_order_items apare de % ori (aștept 1)', v_n;
  end if;
  if position('served_order_new_round' in v_def) > 0 then
    raise exception 'mig 341: update_order_items are deja garda de rundă nouă';
  end if;
  execute replace(v_def, v_anchor, v_guard || v_anchor);
end $$;

-- ── Asserții fail-closed ─────────────────────────────────────────────────────
do $$
declare v_src text; v_cfg text; v_g int; v_np int;
begin
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'update_order_items') <> 1 then
    raise exception 'mig 341: update_order_items trebuie să aibă O singură semnătură';
  end if;
  select p.prosrc, array_to_string(p.proconfig, ',') into v_src, v_cfg
    from pg_proc p where p.oid = 'public.update_order_items(uuid, jsonb, numeric)'::regprocedure;
  if v_src !~ 'served_order_new_round' then
    raise exception 'mig 341: garda de rundă nouă lipsește';
  end if;
  -- Garda stă DUPĂ calculul părții noi și ÎNAINTEA validării/inserării ei.
  v_g  := position('if v_order.status = ''served'' and v_order.session_id is null' in v_src);
  v_np := position('v_new_part  := v_item_qty - v_kept_part;' in v_src);
  if v_g = 0 or v_np = 0 or v_g < v_np
     or v_g > position('v_unit_price    := v_product.price;' in v_src) then
    raise exception 'mig 341: garda de rundă nouă e în locul greșit';
  end if;
  if v_src !~ 'source_item_id' or v_src !~ 'v_same_config' or v_src !~ 'not v_strict'
     or v_src !~ 'for update' or v_src !~ '40001' or v_src !~ 'missing_required_group'
     or v_src !~ 'too_many_in_group' or v_src !~ 'duplicate_options' or v_src !~ 'skip_item_audit'
     or v_src !~ '_refresh_order_totals' or v_src !~ 'public_happy_hour_now'
     or v_src !~ 'partial payments' or v_src !~ 'terminal state' then
    raise exception 'mig 341: update_order_items a pierdut un invariant al lanțului 079…320';
  end if;
  if coalesce(v_cfg, '') !~ 'search_path=public, ?pg_temp' then
    raise exception 'mig 341: search_path = %', v_cfg;
  end if;
  if has_function_privilege('anon', 'public.update_order_items(uuid, jsonb, numeric)', 'execute') then
    raise exception 'mig 341: anon poate apela update_order_items';
  end if;
end $$;

commit;
