-- tests/sql/auto/333_kitchen_change_tickets.sql
-- =============================================================================
-- KC0–KC21 — clichetul PERMANENT al mig 333 (lotul C3c): tichetul de
-- MODIFICARE (la `update_order_items`) și tichetul ANULAT (la intrarea comenzii
-- în `cancelled`) la imprimanta bucătăriei. Tichete NEfiscale. Rulează din
-- tests/sql/auto/ (scripts/run-sql-auto.sh) pe AMBELE medii; autonom, ROLLBACK.
--
-- Fixtura: R1 (growth, ro, București) cu imprimantă de bucătărie, produse cu
-- extra și grupă de opțiuni (ca EO 320); comenzile se creează pe calea REALĂ
-- (create_order), tichetul original pe calea REALĂ (trigger-ul 227 forțat cu
-- `set constraints all immediate`, apoi claim + confirm prin RPC-urile bridge).
-- R3 (growth, New York) servește doar etichetelor din KC8.
--
--   KC0  catalogul: builder STABLE DEFINER `public, pg_temp`, o semnătură, fără
--        EXECUTE pentru anon/authenticated/service_role/PUBLIC, proprietarul lui
--        restaurant_time_zone; funcția de trigger DEFINER fără nicio cale de
--        client (RP13) și fără „now() -” (nu e janitor, JL1); trigger-ul AFTER
--        UPDATE OF status (tgtype 17, doar coloana status, WHEN); update_order_items
--        o semnătură, anon NU / authenticated DA.
--        [PICĂ: grant către authenticated pe builder; trigger-ul fără `of status`]
--   KC1  editarea unei comenzi tipărite → EXACT un tichet nou, cu payload-ul
--        ÎNGHEȚAT: antet „*** MODIFICARE ***”, linia sursei identică cu a
--        tichetului original, ora schimbării, DOAR `+2x Cola`, `+1x Burger >> fara
--        sare`, `-1x Burger` (pizza și burgerul cu bacon, neschimbate, lipsesc),
--        nota comenzii la final.
--        [PICĂ: blocul de enqueue scos din update_order_items (0 tichete); toată
--         comanda tipărită în loc de diferență; ordinea +/− inversată]
--   KC2  editare fără diferență pentru bucătărie — aceleași linii, cu produsul
--        REDENUMIT între timp (linia păstrată ia numele de azi, 320) → niciun
--        tichet. [PICĂ: cheia pe nume în loc de product_id → „-vechi +nou”;
--         builder-ul care nu întoarce NULL pe diferență goală]
--   KC3  gate-urile: imprimanta oprită / comanda fără tichet ne-anulat / plan
--        retrogradat → niciun tichet, iar editarea TRECE (totalul se schimbă).
--        [PICĂ: condiția de imprimantă sau de tichet ne-anulat scoasă. Planul e
--         păzit de DOUĂ ori — gate-ul din RPC și `trg_kitchen_tickets_plan_gate`
--         (227, în DATE, a cărui excepție o înghite catch-all-ul) — deci doar
--         scoaterea AMBELOR pică; verificat prin mutație]
--   KC4  catch-all: un builder care aruncă NU avortează editarea (în
--        subtranzacție, builder-ul înlocuit temporar).
--        [PICĂ: blocul fără `exception when others`]
--   KC5  anulare de către om dintr-o comandă tipărită (new) → EXACT un tichet
--        nou, payload ÎNGHEȚAT: „*** ANULAT ***”, toate liniile cu `-`, fără nota
--        comenzii. [PICĂ: trigger-ul scos; nota pe ANULAT; semnul `+`]
--   KC6  anulare cu tichetul original încă `pending` (bridge offline) → el
--        devine `cancelled` (ORDER_CANCELLED), nu apare în coada bridge-ului,
--        niciun ANULAT. [PICĂ: pasul (1) scos — tichetul comenzii anulate pleacă
--         la imprimantă mai târziu]
--   KC7  niciun ANULAT pe: janitorul 288 (`expire_stale_orders`, fără JWT), pe o
--        anulare din `ready` fără muncă nouă după ce bucătăria a terminat (doar o
--        RETIPĂRIRE după ready — (b); o MODIFICARE tipărită ÎNAINTE de ready —
--        (f)), pe o MODIFICARE de după servire rămasă netipărită (g), pe o
--        comandă fără tichet ajuns la bridge (c). ANULAT pe: originalul în
--        `error` (d), pe o comandă SERVITĂ (din sesiunea mesei — altfel 341
--        refuză adăugarea) la care s-a adăugat ulterior un produs, cu tichetul de MODIFICARE tipărit (e — recenzia C3c: altfel
--        bucătăria gătea tiramisu-ul unei comenzi anulate) și pe o MODIFICARE
--        tipărită între ready și servire (h).
--        [PICĂ: gate-ul pe `auth.uid()` scos → (a); gate-ul pe old.status scos
--         → (b); gate-ul vechi, doar new/confirmed/preparing → (e); retipărirea
--         numărată drept muncă nouă (`not kt.is_reprint` scos) → (b); ancora pe
--         `created_at` în loc de ready_at/served_at → (f); filtrul de status pe
--         tichetul de după terminare scos → (g); ancora pe servire (`greatest`
--         în loc de `least`) → (h)]
--   KC8  7 limbi × 5 surse: antetele MODIFICARE/ANULAT din tabela de mai jos,
--        linia sursei = cea a tichetului nou (329) în fiecare limbă, ora
--        SCHIMBĂRII (now(), nu a comenzii) pe fusul localului (New York),
--        ASCII, nota doar pe MODIFICARE.
--        [PICĂ: o etichetă de sursă divergentă de 329; antet ne-ASCII; fusul
--         Bucureștiului în loc de restaurant_time_zone; ora comenzii]
--   KC9  semantica diferenței (builder-ul direct): ordinea opțiunilor nu
--        contează; extra-ul vechi (`id`/`name`) = cel nou (`extra_id`/
--        `extra_name`); nota schimbată → `-` vechi + `+` nou; forma obiect
--        (v_old_lines) = forma array; linia fără produs pe nume; caractere de
--        control → spațiu; kind invalid / change fără instantaneu → excepție.
--        [PICĂ: cheia care ține cont de ordinea opțiunilor; doar forma array]
--   KC10 sub rolul REAL `authenticated`: editarea și anularea produc tichetele
--        (căile DEFINER), owner-ul le citește prin RLS; builder-ul NU e apelabil
--        direct de authenticated / anon (42501 „for function” — altfel orice
--        cont ar citi liniile comenzilor oricui).
--        [PICĂ: grant către authenticated pe builder]
--   KC11 tichetul ANULAT și cel de MODIFICARE NU ating coada fiscală
--        (pending_receipts) și intră în coada bridge-ului în ordinea creării.
--        [PICĂ: coada fără ordine; NULL-safe — o coadă GOALĂ pentru comandă
--         (v_q NULL) pică, nu trece tăcut]
--   KC12–KC16 + KC7 (i) (recenzia CodeRabbit pe #401):
--   KC12 claim-ul păstrează ordinea pe comandă: MODIFICAREA nu se revendică cât
--        originalul e `pending` sau `sent` (două bridge-uri), apoi se revendică.
--        [PICĂ: bridge_claim_ticket 227 (claim-ul MODIFICĂRII reușește primul)]
--   KC13 două editări succesive → `queue_seq` STRICT crescător (originalul <
--        prima < a doua: secvența atribuită la INSERT, sub lacătul comenzii),
--        coada în ordinea editărilor. `created_at` NU mai e contractul (ceasul
--        poate sta pe loc sau regresa — KC18), deci nu se mai asertează.
--        [PICĂ: `queue_seq` cu default care nu urmează inserarea (ex. o valoare
--         fixă / derivată din `created_at` — două tichete egale sau inversate)]
--   KC14 builder-ul ANULAT aruncă → anularea trece, MODIFICAREA netipărită
--        rămâne `cancelled` (ORDER_CANCELLED) și claim-ul ei e refuzat.
--        [PICĂ: pasul (1) în același bloc cu ANULAT — derulat de excepție]
--   KC15 retry pe o comandă anulată: tichetul de lucru → `order_cancelled`
--        (rămâne neatins); ANULAT (`is_cancellation`) → se retrimite; control:
--        retry pe o comandă vie trece.
--        [PICĂ: kitchen_ticket_retry 227 (re-pune munca în coadă)]
--   KC16 ANULAT = ce a PRIMIT bucătăria (`kitchen_lines` al ultimului tichet
--        ajuns la bridge): Burger tipărit + editare Burger→Cola netipărită →
--        ANULAT spune Burger, nu Cola; editarea tipărită → ANULAT spune Cola.
--        [PICĂ: ANULAT construit din comanda de acum („-1x Cola”)]
--   KC7 (i) MODIFICARE pusă în coadă ÎNAINTE de ready (bridge offline) și
--        tipărită DUPĂ → ANULAT. [PICĂ: ancora pe `created_at` în loc de
--        `claimed_at`]
--   KC17 (recenzia pe e2da1dad) un original `sent` AGĂȚAT (confirm pierdut,
--        revendicat acum 30 min) NU mai ține MODIFICAREA în spatele lui până la
--        janitorul orar: claim-ul ei trece; control: același original revendicat
--        acum 30 s (tipărire în curs) → refuz `earlier_ticket_open`.
--        [PICĂ: gate pe `e.status in ('pending','sent')` fără plafonul de
--        prospețime pe `claimed_at`]
--   KC18–KC20 (a doua rundă a recenziei CodeRabbit pe #401):
--   KC18 ordinea cozii = `queue_seq` (secvență la INSERT), nu `created_at`:
--        două MODIFICĂRI cu `created_at` EGAL, apoi INVERSAT (ceas dat înapoi)
--        → coada bridge-ului le dă tot în ordinea editărilor, iar claim-ul celei
--        de-a doua e refuzat cât prima e pending; control: după tipărirea
--        primei, a doua se revendică. [PICĂ: coada 247 pe `created_at`
--        (ordinea inversată); gate-ul de claim pe `(created_at, id)` (a doua
--        revendicată înaintea primei)]
--   KC19 ANULAT GENERIC când ultimul tichet ajuns la bridge n-are instantaneu
--        (rând dinainte de 333): Burger tipărit cu `kitchen_lines` NULL +
--        editare Burger→Cola netipărită + anulare → ANULAT fără Cola și fără
--        NICIO linie de produs, doar „TOATA COMANDA ANULATA - OPRITI TOT”;
--        control: același scenariu cu instantaneu → liniile Burger (KC16 a).
--        [PICĂ: builder-ul care cade pe comanda de acum („-1x Cola EO”)]
--   KC20 un tichet anterior în `error` (imprimanta de neatins — bucătăria nu l-a
--        primit) ține MODIFICAREA: claim refuzat `earlier_ticket_error`, iar
--        coada n-o mai livrează (nu înfometează celelalte comenzi — controlul
--        pe altă comandă trece); se deblochează după retry + tipărire, după
--        `kitchen_ticket_cancel` de admin, după o RETIPĂRIRE ajunsă la bridge;
--        scutiri: `BRIDGE_TIMEOUT`, retipărirea ținută, ANULAT pe comanda
--        anulată. [PICĂ: `error` scos din gate — MODIFICAREA revendicată peste
--        un original netipărit] (e) error → MODIFICARE → Retipărește: retipărirea
--        se revendică peste MODIFICAREA ținută, care se închide `cancelled`
--        SUPERSEDED_BY_REPRINT DOAR la confirmarea REUȘITĂ a retipăririi (cât e
--        `sent`, MODIFICAREA rămâne pending+ținută; nimic tipărit de două ori);
--        editarea de după pleacă. [PICĂ: gate-ul de claim pe orice `pending`
--        mai vechi — comanda blocată pentru totdeauna]
--        (g) retipărirea revendicată care PICĂ (`error`) lasă MODIFICAREA
--        `pending` și ținută; retry + tipărire a originalului → MODIFICAREA se
--        tipărește. [PICĂ: SUPERSEDED_BY_REPRINT la CLAIM-ul retipăririi]
--        (f) scutirea tichetului ÎN EROARE: o RETIPĂRIRE în error (bucătăria are
--        originalul tipărit) și un ANULAT în error nu țin munca de după ele;
--        control pozitiv pe ACELAȘI rând cu marcajul scos → `earlier_ticket_error`.
--        [PICĂ: `and not e.is_reprint and not e.is_cancellation` scos din
--         kitchen_ticket_held_by_error — MODIFICAREA refuzată]
--        (h) cât o RETIPĂRIRE mai nouă e `pending` / `sent` proaspăt, tichetele
--        de lucru mai vechi (originalul retrimis, MODIFICAREA) nu se revendică
--        (`reprint_in_flight`) și nu intră în lot; succesul ei le închide
--        SUPERSEDED_BY_REPRINT, eșecul le eliberează; retipărirea agățată (>2 min)
--        nu ține; retipărirea `pending` peste un original `pending` pleacă
--        prima. [PICĂ: fără kitchen_ticket_held_by_reprint la claim — diferența
--        tipărită de două ori; fără scutirea din gate — blocaj reciproc]
--   KC21 (a șasea rundă a recenziei CodeRabbit pe #401) `kitchen_ticket_reprint`
--        ia lacătul comenzii (`for update`, ca update_order_items) DUPĂ gate-ul
--        de membru și ÎNAINTEA builder-ului — structural, pe `prosrc`, fiindcă
--        cursa cere două sesiuni (verificată manual, antetul §3e din migrație);
--        plus, într-o sesiune: după o editare comisă (+Cola), retipărirea are
--        Cola în payload ȘI în `kitchen_lines`, queue_seq > MODIFICAREA, iar
--        confirmarea ei o închide SUPERSEDED_BY_REPRINT (acoperită de conținut);
--        control pozitiv: originalul NU conține Cola (verificarea discriminează).
--        [PICĂ: lacătul scos din kitchen_ticket_reprint / mutat după INSERT
--         (structural); retipărirea care nu regenerează payload-ul]
-- =============================================================================

begin;

-- ── Fixtura ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email) values
  ('33300000-0000-4000-8000-000000000001', 'kc-owner-1@kc333.test'),
  ('33300000-0000-4000-8000-000000000003', 'kc-owner-3@kc333.test')
  on conflict (id) do nothing;
insert into public.profiles (id, email) values
  ('33300000-0000-4000-8000-000000000001', 'kc-owner-1@kc333.test'),
  ('33300000-0000-4000-8000-000000000003', 'kc-owner-3@kc333.test')
  on conflict (id) do nothing;
update public.profiles set plan = 'growth'
 where id in ('33300000-0000-4000-8000-000000000001', '33300000-0000-4000-8000-000000000003');

insert into public.restaurants (id, owner_id, name, slug, city, is_active, language, timezone, country) values
  ('333b0000-0000-4000-8000-000000000001', '33300000-0000-4000-8000-000000000001',
   'KC Bistro', 'kc333-bistro', 'Cluj', true, 'ro', 'Europe/Bucharest', 'RO'),
  ('333b0000-0000-4000-8000-000000000003', '33300000-0000-4000-8000-000000000003',
   'KC Diner', 'kc333-diner', 'NYC', true, 'en', 'America/New_York', 'US');
insert into public.tables (id, restaurant_id, name, slug, seats, is_active) values
  ('333c0000-0000-4000-8000-000000000001', '333b0000-0000-4000-8000-000000000001', 'KC M1', 'kc333-m1', 4, true),
  ('333c0000-0000-4000-8000-000000000003', '333b0000-0000-4000-8000-000000000003', 'T3', 'kc333-t3', 4, true);
insert into public.products (id, restaurant_id, name, price, is_active) values
  ('333d0000-0000-4000-8000-000000000001', '333b0000-0000-4000-8000-000000000001', 'Burger EO', 25, true),
  ('333d0000-0000-4000-8000-000000000002', '333b0000-0000-4000-8000-000000000001', 'Cola EO', 8, true),
  ('333d0000-0000-4000-8000-000000000003', '333b0000-0000-4000-8000-000000000001', 'Pizza EO', 30, true);
insert into public.product_extras (id, product_id, name, price, is_available) values
  ('333e0000-0000-4000-8000-000000000001', '333d0000-0000-4000-8000-000000000001', 'Bacon', 5, true);
insert into public.modifier_groups (id, restaurant_id, name, selection_type, is_required, min_select) values
  ('333a0000-0000-4000-8000-000000000001', '333b0000-0000-4000-8000-000000000001', 'Blat', 'single', true, 1);
insert into public.modifier_options (id, modifier_group_id, name, price_delta, is_available) values
  ('333f0000-0000-4000-8000-000000000001', '333a0000-0000-4000-8000-000000000001', 'Pufos', 2, true),
  ('333f0000-0000-4000-8000-000000000002', '333a0000-0000-4000-8000-000000000001', 'Subtire', 0, true);
insert into public.product_modifier_groups (product_id, modifier_group_id, display_order) values
  ('333d0000-0000-4000-8000-000000000003', '333a0000-0000-4000-8000-000000000001', 0);
insert into public.bridge_devices (id, restaurant_id, name, device_secret, prints_kitchen_receipts) values
  ('33390000-0000-4000-8000-000000000001', '333b0000-0000-4000-8000-000000000001',
   'Bucatarie KC', 'kc333_secret_1', true);

select set_config('request.jwt.claim.sub', '33300000-0000-4000-8000-000000000001', false);
select set_config('request.jwt.claim.role', 'authenticated', false);

-- Comanda de lucru (calea reală) + tichetul original pus în coadă la COMMIT-ul
-- simulat. `set constraints all deferred` imediat după: altfel următorul
-- INSERT de comandă ar declanșa trigger-ii amânați pe o comandă fără linii.
create function pg_temp.kc_order(p_notes text default null) returns uuid
language plpgsql as $f$
declare v_res jsonb;
begin
  v_res := public.create_order(
    '333b0000-0000-4000-8000-000000000001', 'waiter', '333c0000-0000-4000-8000-000000000001', null, p_notes,
    '[{"product_id":"333d0000-0000-4000-8000-000000000001","quantity":2},
      {"product_id":"333d0000-0000-4000-8000-000000000001","quantity":1,"extra_ids":["333e0000-0000-4000-8000-000000000001"]},
      {"product_id":"333d0000-0000-4000-8000-000000000003","quantity":1,"option_ids":["333f0000-0000-4000-8000-000000000001"]}]'::jsonb,
    null, null, null, null, null);
  set constraints all immediate;
  set constraints all deferred;
  return (v_res->>'id')::uuid;
end $f$;

-- Tipărirea originalului, pe calea bridge-ului (claim → confirm success).
create function pg_temp.kc_print(p_order uuid) returns void
language plpgsql as $f$
declare v_id uuid;
begin
  for v_id in select id from public.kitchen_tickets where order_id = p_order and status = 'pending' loop
    if (public.bridge_claim_ticket('kc333_secret_1', v_id) ->> 'claimed')::boolean is not true then
      raise exception 'KC SETUP: claim respins pe tichetul %', v_id;
    end if;
    perform public.bridge_confirm_ticket('kc333_secret_1', v_id, true);
  end loop;
end $f$;

-- Leagă comanda de sesiunea deschisă a mesei (creată la nevoie). Din mig 341 o
-- comandă SERVITĂ primește produse DOAR dacă e în sesiunea de masă (QR); fără
-- sesiune, adăugarea e refuzată (`served_order_new_round`) și niciun tichet de
-- MODIFICARE nu mai pornește de pe ea.
create function pg_temp.kc_session(p_order uuid) returns void
language plpgsql as $f$
declare v_o public.orders%rowtype; v_s uuid;
begin
  select * into v_o from public.orders where id = p_order;
  select id into v_s from public.table_sessions
   where table_id = v_o.table_id and status = 'open' limit 1;
  if v_s is null then
    insert into public.table_sessions (restaurant_id, table_id, status)
      values (v_o.restaurant_id, v_o.table_id, 'open') returning id into v_s;
  end if;
  update public.orders set session_id = v_s where id = p_order;
end $f$;

create function pg_temp.kc_count(p_order uuid) returns int
language sql as $f$ select count(*)::int from public.kitchen_tickets where order_id = p_order $f$;

-- `now()` e înghețat pe toată tranzacția suitei, deci comanda, tichetul
-- original, ready_at și served_at ar avea același moment. KC7 are nevoie de
-- ordinea REALĂ: comanda și originalul (creat ȘI revendicat) acum 30 min, gata
-- acum 20, servită acum 10 (doar momentele deja setate se mută) — tot ce se
-- scrie după e „acum”.
create function pg_temp.kc_backdate(p_order uuid) returns void
language sql as $f$
  update public.kitchen_tickets
     set created_at = now() - interval '30 minutes',
         claimed_at = case when claimed_at is not null then now() - interval '30 minutes' end
   where order_id = p_order;
  update public.orders
     set created_at = now() - interval '30 minutes',
         ready_at   = case when ready_at  is not null then now() - interval '20 minutes' end,
         served_at  = case when served_at is not null then now() - interval '10 minutes' end
   where id = p_order;
$f$;

-- Mută tichetul de MODIFICARE al comenzii (creare ȘI revendicare) în trecut.
create function pg_temp.kc_move_change(p_order uuid, p_created interval, p_claimed interval) returns void
language sql as $f$
  update public.kitchen_tickets
     set created_at = now() - p_created,
         claimed_at = case when claimed_at is not null then now() - p_claimed end
   where order_id = p_order and payload like '*** MODIFICARE ***%';
$f$;

-- Liniile comenzii ca payload pentru update_order_items: fiecare linie existentă
-- cu `source_item_id` și extra-urile EI (clientul O3b), cantitatea neschimbată.
create function pg_temp.kc_keep(p_order uuid) returns jsonb
language sql as $f$
  select coalesce(jsonb_agg(jsonb_build_object(
           'product_id', product_id, 'quantity', quantity, 'source_item_id', id,
           'option_ids', coalesce((select jsonb_agg(m->>'option_id') from jsonb_array_elements(selected_modifiers) m), '[]'::jsonb),
           'extra_ids',  coalesce((select jsonb_agg(e->>'extra_id') from jsonb_array_elements(extras_added) e), '[]'::jsonb),
           'notes', notes) order by id), '[]'::jsonb)
    from public.order_items where order_id = p_order
$f$;

-- Antetul de timp așteptat pe R1 (ora SCHIMBĂRII, pe fusul localului).
create function pg_temp.kc_stamp(p_order uuid, p_rid uuid) returns text
language sql stable as $f$
  select '#' || upper(right(p_order::text, 6)) || ' · '
         || to_char(now() at time zone public.restaurant_time_zone(p_rid), 'HH24:MI DD.MM')
$f$;

-- Antetele noi, ÎNGHEȚATE (aceeași tabelă ca în mig 333 — o schimbare de
-- etichetă se face în AMBELE, deliberat). Sursa/masa/nota NU sunt aici: KC8 le
-- compară cu tichetul nou din 329, în fiecare limbă.
create temp table kc_labels (lang text primary key, change text, cancel text, stop text) on commit drop;
insert into kc_labels values
  ('ro', '*** MODIFICARE ***',    '*** ANULAT ***',     'TOATA COMANDA ANULATA - OPRITI TOT'),
  ('en', '*** MODIFIED ***',      '*** CANCELLED ***',  'WHOLE ORDER CANCELLED - STOP ALL ITEMS'),
  ('de', '*** AENDERUNG ***',     '*** STORNIERT ***',  'GESAMTE BESTELLUNG STORNIERT - ALLES STOPPEN'),
  ('fr', '*** MODIFICATION ***',  '*** ANNULEE ***',    'COMMANDE ENTIERE ANNULEE - TOUT ARRETER'),
  ('it', '*** MODIFICA ***',      '*** ANNULLATA ***',  'ORDINE INTERO ANNULLATO - FERMARE TUTTO'),
  ('hu', '*** MODOSITAS ***',     '*** TOROLVE ***',    'A TELJES RENDELES TOROLVE - MINDENT LEALLITANI'),
  ('es', '*** MODIFICACION ***',  '*** ANULADA ***',    'PEDIDO COMPLETO ANULADO - DETENER TODO');

-- ── KC0: catalogul ──────────────────────────────────────────────────────────
do $$
declare
  c_bld constant regprocedure := 'public.build_kitchen_ticket_change_payload(uuid, jsonb, text)'::regprocedure;
  c_trg constant regprocedure := 'public.enqueue_kitchen_cancel_ticket()'::regprocedure;
  c_uoi constant regprocedure := 'public.update_order_items(uuid, jsonb, numeric)'::regprocedure;
  c_lns constant regprocedure := 'public.kitchen_ticket_lines_snapshot()'::regprocedure;
  v_fn regprocedure; v_role text; v_n int;
begin
  select count(*) into v_n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('build_kitchen_ticket_change_payload', 'update_order_items');
  if v_n <> 2 then
    raise exception 'KC0 FAIL: % semnături pentru builder + update_order_items (aștept 2)', v_n;
  end if;
  if not (select prosecdef and provolatile = 's' from pg_proc where oid = c_bld) then
    raise exception 'KC0 FAIL: builder-ul nu mai e STABLE SECURITY DEFINER';
  end if;
  if not (select prosecdef from pg_proc where oid = c_trg) then
    raise exception 'KC0 FAIL: funcția de trigger nu mai e SECURITY DEFINER';
  end if;
  foreach v_fn in array array[c_bld, c_trg, c_uoi, c_lns] loop
    if not exists (select 1 from pg_proc p, unnest(p.proconfig) c(e)
                    where p.oid = v_fn
                      and lower(regexp_replace(c.e, '[[:space:]]+', '', 'g')) = 'search_path=public,pg_temp') then
      raise exception 'KC0 FAIL: % fără search_path = public, pg_temp', v_fn;
    end if;
  end loop;
  foreach v_fn in array array[c_bld, c_trg, c_lns] loop
    foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
      if has_function_privilege(v_role, v_fn, 'execute') then
        raise exception 'KC0 FAIL: % apelabil de %', v_fn, v_role;
      end if;
    end loop;
    if exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                where p.oid = v_fn and a.grantee = 0) then
      raise exception 'KC0 FAIL: % executabil de PUBLIC', v_fn;
    end if;
  end loop;
  if (select proowner from pg_proc where oid = c_bld)
     is distinct from (select proowner from pg_proc where oid = 'public.restaurant_time_zone(uuid)'::regprocedure) then
    raise exception 'KC0 FAIL: builder-ul are alt proprietar decât restaurant_time_zone (42501 tăcut)';
  end if;
  -- JL1 descoperă funcțiile cu DML + „now() -” și zero argumente ne-scalare;
  -- funcția de trigger nu e un janitor și nu are voie să intre în registru.
  if (select prosrc from pg_proc where oid = c_trg) ~* 'now\(\)[[:space:]]*-' then
    raise exception 'KC0 FAIL: funcția de trigger conține „now() -” (ar fi descoperită de JL1 ca janitor)';
  end if;
  if not exists (
    select 1 from pg_trigger t
     where t.tgname = 'trg_kitchen_ticket_on_cancel' and t.tgrelid = 'public.orders'::regclass
       and t.tgfoid = c_trg and t.tgtype = 17 and t.tgenabled = 'O' and not t.tgdeferrable
       and t.tgqual is not null
       and t.tgattr::text = (select attnum::text from pg_attribute
                              where attrelid = 'public.orders'::regclass and attname = 'status')
  ) then
    raise exception 'KC0 FAIL: trg_kitchen_ticket_on_cancel lipsește sau nu e AFTER UPDATE OF status ROW cu WHEN';
  end if;
  if has_function_privilege('anon', c_uoi, 'execute') or not has_function_privilege('authenticated', c_uoi, 'execute') then
    raise exception 'KC0 FAIL: ACL-ul lui update_order_items (anon NU, authenticated DA)';
  end if;
  if not exists (select 1 from pg_trigger t
                  where t.tgname = 'trg_kitchen_tickets_lines' and t.tgrelid = 'public.kitchen_tickets'::regclass
                    and t.tgfoid = c_lns and t.tgtype = 7 and t.tgenabled = 'O') then
    raise exception 'KC0 FAIL: trg_kitchen_tickets_lines lipsește sau nu e BEFORE INSERT ROW';
  end if;
  raise notice 'KC0 PASS: suprafața (builder, trigger, update_order_items) e cea așteptată';
end $$;

-- ── KC1: tichetul de MODIFICARE, payload înghețat ───────────────────────────
do $$
declare
  v_oid uuid := pg_temp.kc_order('Alergie nuci');
  v_plain uuid; v_bacon uuid; v_pizza uuid;
  v_orig text; v_tk record; v_n int; v_total numeric;
begin
  if pg_temp.kc_count(v_oid) <> 1 then
    raise exception 'KC1 SETUP: tichetul original lipsește (%)', pg_temp.kc_count(v_oid);
  end if;
  perform pg_temp.kc_print(v_oid);
  select payload into v_orig from public.kitchen_tickets where order_id = v_oid;

  select id into v_plain from public.order_items
   where order_id = v_oid and product_id = '333d0000-0000-4000-8000-000000000001' and extras_added = '[]'::jsonb;
  select id into v_bacon from public.order_items
   where order_id = v_oid and product_id = '333d0000-0000-4000-8000-000000000001' and extras_added <> '[]'::jsonb;
  select id into v_pizza from public.order_items
   where order_id = v_oid and product_id = '333d0000-0000-4000-8000-000000000003';

  -- Burger simplu 2 → 1, Burger+Bacon și Pizza neschimbate, Cola ×2 nouă,
  -- un Burger NOU cu nota „fara sare”.
  perform public.update_order_items(v_oid, jsonb_build_array(
    jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000001', 'quantity', 1, 'source_item_id', v_plain),
    jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000001', 'quantity', 1, 'source_item_id', v_bacon,
                       'extra_ids', jsonb_build_array('333e0000-0000-4000-8000-000000000001')),
    jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000003', 'quantity', 1, 'source_item_id', v_pizza,
                       'option_ids', jsonb_build_array('333f0000-0000-4000-8000-000000000001')),
    jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 2),
    jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000001', 'quantity', 1, 'notes', 'fara sare')), null);

  select total into v_total from public.orders where id = v_oid;
  if v_total is distinct from 128.00 then
    raise exception 'KC1 SETUP: editarea a dat totalul % (aștept 25+30+32+16+25 = 128)', v_total;
  end if;
  select count(*) into v_n from public.kitchen_tickets where order_id = v_oid and status = 'pending';
  if v_n <> 1 or pg_temp.kc_count(v_oid) <> 2 then
    raise exception 'KC1 FAIL: % tichete pending / % în total (aștept 1 nou + originalul)', v_n, pg_temp.kc_count(v_oid);
  end if;
  select * into v_tk from public.kitchen_tickets where order_id = v_oid and status = 'pending';
  if v_tk.is_reprint then
    raise exception 'KC1 FAIL: tichetul de modificare e marcat is_reprint';
  end if;
  if v_tk.payload is distinct from
       '*** MODIFICARE ***' || e'\n'
    || split_part(v_orig, e'\n', 2) || e'\n'
    || pg_temp.kc_stamp(v_oid, '333b0000-0000-4000-8000-000000000001') || e'\n'
    || '------------------------------' || e'\n'
    || '+1x Burger EO' || e'\n' || '   >> fara sare' || e'\n'
    || '+2x Cola EO' || e'\n'
    || '-1x Burger EO' || e'\n'
    || '------------------------------' || e'\n'
    || 'NOTE: Alergie nuci' then
    raise exception 'KC1 FAIL: payload-ul de modificare diferă de forma înghețată:%', e'\n' || v_tk.payload;
  end if;
  if split_part(v_orig, e'\n', 2) is distinct from 'OSPATAR · MASA: KC M1' then
    raise exception 'KC1 FAIL (premisă): linia sursei pe tichetul original e %', split_part(v_orig, e'\n', 2);
  end if;
  raise notice 'KC1 PASS: un tichet de MODIFICARE, doar +/- (pizza și bacon-ul neschimbate lipsesc)';
end $$;

-- ── KC2: fără diferență pentru bucătărie (produs redenumit) → niciun tichet ──
do $$
declare v_oid uuid := pg_temp.kc_order(); v_before int;
begin
  perform pg_temp.kc_print(v_oid);
  v_before := pg_temp.kc_count(v_oid);
  update public.products set name = 'Burger Clasic' where id = '333d0000-0000-4000-8000-000000000001';
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid), null);
  -- Premisa: linia păstrată chiar a luat numele de azi (320) — altfel testul
  -- n-ar exersa cheia pe produs.
  if not exists (select 1 from public.order_items where order_id = v_oid and product_name_snapshot = 'Burger Clasic') then
    raise exception 'KC2 SETUP: linia păstrată nu a luat numele nou (premisa testului a dispărut)';
  end if;
  if pg_temp.kc_count(v_oid) <> v_before then
    raise exception 'KC2 FAIL: o editare fără diferență a pus % tichet(e) în coadă: %',
      pg_temp.kc_count(v_oid) - v_before,
      (select string_agg(payload, e'\n====\n') from public.kitchen_tickets where order_id = v_oid and status = 'pending');
  end if;
  update public.products set name = 'Burger EO' where id = '333d0000-0000-4000-8000-000000000001';
  raise notice 'KC2 PASS: editare fără diferență (produs redenumit) → niciun tichet';
end $$;

-- ── KC3: gate-urile; editarea trece în toate trei ───────────────────────────
do $$
declare v_oid uuid; v_items jsonb; v_before int; v_case text; v_total numeric;
begin
  foreach v_case in array array['printer_off', 'ticket_cancelled', 'downgrade'] loop
    v_oid := pg_temp.kc_order();
    perform pg_temp.kc_print(v_oid);
    if v_case = 'printer_off' then
      update public.bridge_devices set prints_kitchen_receipts = false
       where id = '33390000-0000-4000-8000-000000000001';
    elsif v_case = 'ticket_cancelled' then
      update public.kitchen_tickets set status = 'cancelled' where order_id = v_oid;
    else
      update public.profiles set plan = 'starter' where id = '33300000-0000-4000-8000-000000000001';
    end if;
    v_before := pg_temp.kc_count(v_oid);
    v_items := pg_temp.kc_keep(v_oid)
            || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1));
    perform public.update_order_items(v_oid, v_items, null);
    select total into v_total from public.orders where id = v_oid;
    if v_total is distinct from 120.00 then
      raise exception 'KC3 FAIL (%): editarea nu a trecut (total %, aștept 112 + 8)', v_case, v_total;
    end if;
    if pg_temp.kc_count(v_oid) <> v_before then
      raise exception 'KC3 FAIL (%): tichet de modificare pus în coadă peste gate', v_case;
    end if;
    update public.bridge_devices set prints_kitchen_receipts = true where id = '33390000-0000-4000-8000-000000000001';
    update public.profiles set plan = 'growth' where id = '33300000-0000-4000-8000-000000000001';
  end loop;
  -- Control pozitiv: aceeași editare, cu toate condițiile îndeplinite → tichet.
  v_oid := pg_temp.kc_order();
  perform pg_temp.kc_print(v_oid);
  v_before := pg_temp.kc_count(v_oid);
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
  if pg_temp.kc_count(v_oid) <> v_before + 1 then
    raise exception 'KC3 FAIL (control): fără gate închis tichetul de modificare lipsește';
  end if;
  raise notice 'KC3 PASS: imprimanta oprită / tichet anulat / plan retrogradat → niciun tichet, editarea trece';
end $$;

-- ── KC4: un builder care aruncă nu avortează editarea ───────────────────────
do $$
declare v_oid uuid := pg_temp.kc_order(); v_before int; v_total numeric;
begin
  perform pg_temp.kc_print(v_oid);
  v_before := pg_temp.kc_count(v_oid);
  begin
    execute $ddl$
      create or replace function public.build_kitchen_ticket_change_payload(
        p_order_id uuid, p_old_lines jsonb, p_kind text) returns text
      language plpgsql stable security definer set search_path = public, pg_temp
      as $b$ begin raise exception 'kc4 boom'; end $b$
    $ddl$;
    perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
      || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
    select total into v_total from public.orders where id = v_oid;
    if v_total is distinct from 120.00 then
      raise exception 'KC4 FAIL: editarea nu a trecut cu builder-ul stricat (total %)', v_total;
    end if;
    if pg_temp.kc_count(v_oid) <> v_before then
      raise exception 'KC4 FAIL: tichet pus în coadă deși builder-ul a aruncat';
    end if;
    raise exception 'kc4_rollback';
  exception when others then
    if sqlerrm <> 'kc4_rollback' then raise; end if;
  end;
  -- Builder-ul real e înapoi (subtranzacția derulată).
  if position('kc4 boom' in (select prosrc from pg_proc
       where oid = 'public.build_kitchen_ticket_change_payload(uuid, jsonb, text)'::regprocedure)) > 0 then
    raise exception 'KC4 SETUP: builder-ul de test a rămas instalat';
  end if;
  raise notice 'KC4 PASS: un builder care aruncă → editarea trece, niciun tichet';
end $$;

-- ── KC5: anulare de către om → tichetul ANULAT, payload înghețat ────────────
do $$
declare v_oid uuid := pg_temp.kc_order('Alergie nuci'); v_orig text; v_tk record; v_n int;
begin
  perform pg_temp.kc_print(v_oid);
  select payload into v_orig from public.kitchen_tickets where order_id = v_oid;
  perform public.advance_order(v_oid, 'cancel', null, null, null, 'Clientul a plecat');
  if (select status from public.orders where id = v_oid) is distinct from 'cancelled' then
    raise exception 'KC5 SETUP: comanda nu e anulată';
  end if;
  select count(*) into v_n from public.kitchen_tickets where order_id = v_oid and status = 'pending';
  if v_n <> 1 or pg_temp.kc_count(v_oid) <> 2 then
    raise exception 'KC5 FAIL: % tichete ANULAT pending / % în total (aștept 1 + originalul)', v_n, pg_temp.kc_count(v_oid);
  end if;
  select * into v_tk from public.kitchen_tickets where order_id = v_oid and status = 'pending';
  if v_tk.payload is distinct from
       '*** ANULAT ***' || e'\n'
    || split_part(v_orig, e'\n', 2) || e'\n'
    || pg_temp.kc_stamp(v_oid, '333b0000-0000-4000-8000-000000000001') || e'\n'
    || '------------------------------' || e'\n'
    || '-1x Burger EO' || e'\n' || '   + Bacon' || e'\n'
    || '-1x Pizza EO' || e'\n' || '   + Pufos' || e'\n'
    || '-2x Burger EO' || e'\n'
    || '------------------------------' then
    raise exception 'KC5 FAIL: payload-ul ANULAT diferă de forma înghețată:%', e'\n' || v_tk.payload;
  end if;
  -- Originalul tipărit rămâne neatins (success), doar s-a adăugat ANULAT.
  if not exists (select 1 from public.kitchen_tickets where order_id = v_oid and status = 'success') then
    raise exception 'KC5 FAIL: tichetul original tipărit a fost atins';
  end if;
  raise notice 'KC5 PASS: anulare de către om → un tichet ANULAT, toate liniile cu -';
end $$;

-- ── KC6: originalul încă netipărit → anulat, nu mai pleacă, niciun ANULAT ───
do $$
declare v_oid uuid := pg_temp.kc_order(); v_tk record;
begin
  if (select count(*) from public.kitchen_tickets where order_id = v_oid and status = 'pending') <> 1 then
    raise exception 'KC6 SETUP: originalul trebuie să fie pending';
  end if;
  perform public.advance_order(v_oid, 'cancel', null, null, null, 'Dublura QR');
  if pg_temp.kc_count(v_oid) <> 1 then
    raise exception 'KC6 FAIL: % tichete (aștept doar originalul, fără ANULAT)', pg_temp.kc_count(v_oid);
  end if;
  select * into v_tk from public.kitchen_tickets where order_id = v_oid;
  if v_tk.status is distinct from 'cancelled' or v_tk.error_code is distinct from 'ORDER_CANCELLED'
     or v_tk.completed_at is null then
    raise exception 'KC6 FAIL: originalul netipărit a rămas % (%), ar ieși la imprimantă după anulare',
      v_tk.status, v_tk.error_code;
  end if;
  if exists (select 1 from jsonb_array_elements(public.bridge_get_pending_tickets('kc333_secret_1', 20)) x
              where (x ->> 'order_id')::uuid = v_oid) then
    raise exception 'KC6 FAIL: coada bridge-ului încă livrează un tichet al comenzii anulate';
  end if;
  -- Un claim întârziat (bridge-ul citise lista înainte) nu mai reușește.
  if (public.bridge_claim_ticket('kc333_secret_1', v_tk.id) ->> 'claimed')::boolean is not false then
    raise exception 'KC6 FAIL: claim-ul întârziat pe tichetul anulat a reușit';
  end if;
  raise notice 'KC6 PASS: tichetul netipărit al comenzii anulate e anulat și nu mai poate fi revendicat';
end $$;

-- ── KC7: când iese (și când NU iese) ANULAT ─────────────────────────────────
do $$
declare v_oid uuid; v_res jsonb; v_old_sub text; v_n int;
begin
  -- (a) janitorul 288: comandă `new` veche de 13 h, tichet tipărit, fără JWT.
  v_oid := pg_temp.kc_order();
  perform pg_temp.kc_print(v_oid);
  update public.orders set created_at = now() - interval '13 hours' where id = v_oid;
  v_old_sub := current_setting('request.jwt.claim.sub', true);
  perform set_config('request.jwt.claim.sub', '', true);
  v_res := public.expire_stale_orders(12);
  perform set_config('request.jwt.claim.sub', v_old_sub, true);
  if (select status from public.orders where id = v_oid) is distinct from 'cancelled' then
    raise exception 'KC7 SETUP: janitorul nu a anulat comanda veche (%)', v_res;
  end if;
  if pg_temp.kc_count(v_oid) <> 1 then
    raise exception 'KC7 FAIL (a): janitorul a pus un ANULAT în coadă (% tichete)', pg_temp.kc_count(v_oid);
  end if;

  -- (b) anulare din `ready` (bucătăria a terminat), pe calea reală; după ready
  --     s-a cerut doar o RETIPĂRIRE (aceeași comandă, nu muncă nouă), tipărită
  --     → niciun ANULAT.
  v_oid := pg_temp.kc_order();
  perform pg_temp.kc_print(v_oid);
  perform public.advance_order(v_oid, 'start_preparing');
  perform public.advance_order(v_oid, 'mark_ready');
  perform pg_temp.kc_backdate(v_oid);
  if (public.kitchen_ticket_reprint(v_oid) ->> 'ok')::boolean is not true then
    raise exception 'KC7 SETUP (b): retipărirea a fost refuzată';
  end if;
  perform pg_temp.kc_print(v_oid);
  if (select count(*) from public.kitchen_tickets where order_id = v_oid and is_reprint and status = 'success') <> 1 then
    raise exception 'KC7 SETUP (b): retipărirea de după ready nu a ajuns la imprimantă';
  end if;
  perform public.advance_order(v_oid, 'cancel', null, null, null, 'Clientul a plecat');
  if (select status from public.orders where id = v_oid) is distinct from 'cancelled' then
    raise exception 'KC7 SETUP: comanda ready nu s-a anulat';
  end if;
  if pg_temp.kc_count(v_oid) <> 2 then
    raise exception 'KC7 FAIL (b): ANULAT pe o comandă anulată din ready, fără muncă nouă după ready (% tichete)',
      pg_temp.kc_count(v_oid);
  end if;

  -- (c) niciun tichet ajuns la bridge (originalul anulat de admin) → niciun ANULAT.
  v_oid := pg_temp.kc_order();
  update public.kitchen_tickets set status = 'cancelled' where order_id = v_oid;
  perform public.advance_order(v_oid, 'cancel', null, null, null, 'Test');
  if pg_temp.kc_count(v_oid) <> 1 then
    raise exception 'KC7 FAIL (c): ANULAT fără niciun tichet ajuns la bridge';
  end if;

  -- (d) control pozitiv: tichetul original în `error` (BRIDGE_TIMEOUT, posibil
  --     tipărit) → ANULAT.
  v_oid := pg_temp.kc_order();
  update public.kitchen_tickets set status = 'error', error_code = 'BRIDGE_TIMEOUT', claimed_at = now()
   where order_id = v_oid;
  perform public.advance_order(v_oid, 'cancel', null, null, null, 'Test');
  if pg_temp.kc_count(v_oid) <> 2
     or not exists (select 1 from public.kitchen_tickets where order_id = v_oid and status = 'pending'
                     and payload like '*** ANULAT ***%') then
    raise exception 'KC7 FAIL (d): tichetul în error (posibil tipărit) nu a primit ANULAT';
  end if;

  -- (e) recenzia C3c: masa SERVITĂ mai cere un desert. Pe o comandă din
  --     sesiunea mesei update_order_items îl acceptă (341, SR10), deci „+1x
  --     Cola” iese la bucătărie DUPĂ ce ea a terminat comanda; anularea
  --     (clienții au plecat) TREBUIE să tipărească ANULAT, altfel bucătăria îl
  --     pregătește pentru o comandă anulată.
  v_oid := pg_temp.kc_order();
  perform pg_temp.kc_session(v_oid);
  perform pg_temp.kc_print(v_oid);
  perform public.advance_order(v_oid, 'start_preparing');
  perform public.advance_order(v_oid, 'mark_ready');
  perform public.advance_order(v_oid, 'mark_served');
  perform pg_temp.kc_backdate(v_oid);
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
  if (select status from public.orders where id = v_oid) is distinct from 'served'
     or not exists (select 1 from public.kitchen_tickets where order_id = v_oid and status = 'pending'
                     and payload like '*** MODIFICARE ***%' and payload like '%+1x Cola EO%') then
    raise exception 'KC7 SETUP (e): tichetul de MODIFICARE pe comanda servită lipsește';
  end if;
  perform pg_temp.kc_print(v_oid);
  perform public.advance_order(v_oid, 'cancel', null, null, null, 'Clientii au plecat');
  select count(*) into v_n from public.kitchen_tickets
   where order_id = v_oid and status = 'pending' and not is_reprint
     and payload like '*** ANULAT ***%' and payload like '%-1x Cola EO%';
  if v_n <> 1 or pg_temp.kc_count(v_oid) <> 3 then
    raise exception 'KC7 FAIL (e): comandă servită + MODIFICARE tipărită, apoi anulată → % ANULAT / % tichete (aștept 1 / 3)',
      v_n, pg_temp.kc_count(v_oid);
  end if;

  -- (f) MODIFICARE tipărită cât comanda era încă `preparing` (acum 15 min),
  --     apoi bucătăria a terminat (ready acum 5 min) → anularea din ready NU
  --     tipărește ANULAT: diferența era deja gătită. Ancora e momentul
  --     terminării, nu crearea comenzii.
  v_oid := pg_temp.kc_order();
  perform pg_temp.kc_print(v_oid);
  perform public.advance_order(v_oid, 'start_preparing');
  perform pg_temp.kc_backdate(v_oid);
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
  perform pg_temp.kc_print(v_oid);
  perform pg_temp.kc_move_change(v_oid, interval '15 minutes', interval '15 minutes');
  perform public.advance_order(v_oid, 'mark_ready');
  update public.orders set ready_at = now() - interval '5 minutes' where id = v_oid;
  if (select count(*) from public.kitchen_tickets where order_id = v_oid and status = 'success') <> 2 then
    raise exception 'KC7 SETUP (f): originalul + MODIFICAREA trebuie să fie tipărite';
  end if;
  perform public.advance_order(v_oid, 'cancel', null, null, null, 'Clientul a plecat');
  if pg_temp.kc_count(v_oid) <> 2 then
    raise exception 'KC7 FAIL (f): ANULAT din ready deși MODIFICAREA era de dinainte de ready (% tichete)',
      pg_temp.kc_count(v_oid);
  end if;

  -- (g) MODIFICARE de după servire încă `pending` (bridge offline) → la
  --     anulare devine `cancelled` și nu mai pleacă; bucătăria n-a văzut-o
  --     niciodată, deci niciun ANULAT. (Comandă din sesiune, ca la (e).)
  v_oid := pg_temp.kc_order();
  perform pg_temp.kc_session(v_oid);
  perform pg_temp.kc_print(v_oid);
  perform public.advance_order(v_oid, 'start_preparing');
  perform public.advance_order(v_oid, 'mark_ready');
  perform public.advance_order(v_oid, 'mark_served');
  perform pg_temp.kc_backdate(v_oid);
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
  perform public.advance_order(v_oid, 'cancel', null, null, null, 'Clientii au plecat');
  if pg_temp.kc_count(v_oid) <> 2
     or not exists (select 1 from public.kitchen_tickets where order_id = v_oid and status = 'cancelled'
                     and error_code = 'ORDER_CANCELLED' and payload like '*** MODIFICARE ***%') then
    raise exception 'KC7 FAIL (g): MODIFICAREA netipărită a comenzii servite: % tichete (aștept originalul + ea, anulată, fără ANULAT)',
      pg_temp.kc_count(v_oid);
  end if;

  -- (h) MODIFICARE tipărită între ready (acum 20 min) și servire (acum 10 min):
  --     ospătarul a servit originalul, desertul e încă pe foc → ANULAT. Ancora
  --     e PRIMUL moment de terminare (`least`), nu servirea.
  v_oid := pg_temp.kc_order();
  perform pg_temp.kc_print(v_oid);
  perform public.advance_order(v_oid, 'start_preparing');
  perform public.advance_order(v_oid, 'mark_ready');
  perform pg_temp.kc_backdate(v_oid);
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
  perform pg_temp.kc_print(v_oid);
  perform pg_temp.kc_move_change(v_oid, interval '15 minutes', interval '15 minutes');
  perform public.advance_order(v_oid, 'mark_served');
  update public.orders set served_at = now() - interval '10 minutes' where id = v_oid;
  perform public.advance_order(v_oid, 'cancel', null, null, null, 'Clientii au plecat');
  select count(*) into v_n from public.kitchen_tickets
   where order_id = v_oid and status = 'pending' and payload like '*** ANULAT ***%';
  if v_n <> 1 or pg_temp.kc_count(v_oid) <> 3 then
    raise exception 'KC7 FAIL (h): MODIFICARE între ready și servire, apoi anulare → % ANULAT / % tichete (aștept 1 / 3)',
      v_n, pg_temp.kc_count(v_oid);
  end if;

  -- (i) recenzia CodeRabbit pe #401: MODIFICARE pusă în coadă cât comanda era
  --     `preparing` (acum 15 min), cu bridge-ul offline; bucătăria a terminat
  --     (ready acum 5 min), apoi bridge-ul a revenit și a tipărit-o (acum) →
  --     bucătăria a primit-o DUPĂ ce terminase, deci anularea tipărește ANULAT.
  v_oid := pg_temp.kc_order();
  perform pg_temp.kc_print(v_oid);
  perform public.advance_order(v_oid, 'start_preparing');
  perform pg_temp.kc_backdate(v_oid);
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
  perform pg_temp.kc_move_change(v_oid, interval '15 minutes', interval '15 minutes');
  perform public.advance_order(v_oid, 'mark_ready');
  update public.orders set ready_at = now() - interval '5 minutes' where id = v_oid;
  perform pg_temp.kc_print(v_oid);
  if (select count(*) from public.kitchen_tickets where order_id = v_oid and status = 'success'
        and payload like '*** MODIFICARE ***%' and claimed_at = now()
        and created_at = now() - interval '15 minutes') <> 1 then
    raise exception 'KC7 SETUP (i): MODIFICAREA trebuie creată înainte de ready și revendicată după';
  end if;
  perform public.advance_order(v_oid, 'cancel', null, null, null, 'Clientul a plecat');
  select count(*) into v_n from public.kitchen_tickets
   where order_id = v_oid and status = 'pending' and payload like '*** ANULAT ***%';
  if v_n <> 1 or pg_temp.kc_count(v_oid) <> 3 then
    raise exception 'KC7 FAIL (i): MODIFICARE creată înainte de ready, tipărită după, apoi anulare → % ANULAT / % tichete (aștept 1 / 3)',
      v_n, pg_temp.kc_count(v_oid);
  end if;
  raise notice 'KC7 PASS: janitor / ready fără muncă nouă / MODIFICARE netipărită / fără tichet la bridge → niciun ANULAT; error / MODIFICARE tipărită după ready → ANULAT';
end $$;

-- ── KC8: 7 limbi × 5 surse (R3, New York) ───────────────────────────────────
insert into public.orders (id, restaurant_id, source, status, total, table_id, notes,
                           customer_name, customer_phone, pickup_time)
select format('33310000-0000-4000-8000-00000000000%s', k)::uuid, '333b0000-0000-4000-8000-000000000003',
       (case k when 1 then 'waiter' when 2 then 'waiter' when 3 then 'qr' when 4 then 'qr' else 'pickup' end)::public.order_source,
       'new', 30,
       case when k in (1, 3) then '333c0000-0000-4000-8000-000000000003'::uuid end,
       case when k in (1, 5) then 'Alergie nuci' end,
       case when k = 5 then 'KC Client' end,
       case when k = 5 then '0722000333' end,
       case when k = 5 then now() + interval '1 hour' end
  from generate_series(1, 5) k;
-- Comenzile au o oră FIXĂ în trecut: ora de pe tichetul de modificare trebuie
-- să fie a schimbării (now()), deci diferită de a tichetului nou.
update public.orders set created_at = timestamptz '2026-07-15 22:30:00+00'
 where id in (select format('33310000-0000-4000-8000-00000000000%s', k)::uuid from generate_series(1, 5) k);
insert into public.order_items (order_id, product_name_snapshot, quantity, unit_price_snapshot, item_total)
select format('33310000-0000-4000-8000-00000000000%s', k)::uuid, 'Burger', 2, 15, 30
  from generate_series(1, 5) k;
set constraints all immediate;
set constraints all deferred;
do $$
declare
  o record; v_new text; v_chg text; v_can text; v_gen text; v_n int := 0;
  c_old constant jsonb := '[{"product_id":null,"product_name_snapshot":"Burger","quantity":1}]';
  c_seen constant jsonb := '[{"product_id":null,"product_name_snapshot":"Burger","quantity":2}]';
begin
  for o in select l.*, k,
                  format('33310000-0000-4000-8000-00000000000%s', k)::uuid as oid
             from kc_labels l cross join generate_series(1, 5) k
            order by l.lang, k loop
    update public.restaurants set language = o.lang where id = '333b0000-0000-4000-8000-000000000003';
    v_new := public.build_kitchen_ticket_payload(o.oid);
    v_chg := public.build_kitchen_ticket_change_payload(o.oid, c_old, 'change');
    v_can := public.build_kitchen_ticket_change_payload(o.oid, c_seen, 'cancel');
    v_gen := public.build_kitchen_ticket_change_payload(o.oid, null, 'cancel');
    -- ANULAT fără instantaneu (KC19): același antet/sursă/oră, o SINGURĂ linie
    -- de corp — ordinul de oprire în limba localului —, nicio linie de produs.
    if v_gen is null
       or split_part(v_gen, e'\n', 1) is distinct from o.cancel
       or split_part(v_gen, e'\n', 2) is distinct from split_part(v_new, e'\n', 2)
       or split_part(v_gen, e'\n', 5) is distinct from o.stop
       or v_gen like '%Burger%'
       or array_length(string_to_array(v_gen, e'\n'), 1) <> 6
       or replace(v_gen, ' · ', ' ') !~ '^[ -~\n]*$' then
      raise exception 'KC8 FAIL: ANULAT generic în limba % (k=%):%', o.lang, o.k, e'\n' || coalesce(v_gen, '<NULL>');
    end if;
    if split_part(v_chg, e'\n', 1) is distinct from o.change
       or split_part(v_can, e'\n', 1) is distinct from o.cancel then
      raise exception 'KC8 FAIL: antetele în limba % sunt [%] / [%]', o.lang,
        split_part(v_chg, e'\n', 1), split_part(v_can, e'\n', 1);
    end if;
    if split_part(v_chg, e'\n', 2) is distinct from split_part(v_new, e'\n', 2)
       or split_part(v_can, e'\n', 2) is distinct from split_part(v_new, e'\n', 2) then
      raise exception 'KC8 FAIL: linia sursei în limba % (k=%) diferă de tichetul nou 329: [%] vs [%]',
        o.lang, o.k, split_part(v_chg, e'\n', 2), split_part(v_new, e'\n', 2);
    end if;
    if split_part(v_chg, e'\n', 3) is distinct from
         '#' || upper(right(o.oid::text, 6)) || ' · ' || to_char(now() at time zone 'America/New_York', 'HH24:MI DD.MM')
       or split_part(v_can, e'\n', 3) is distinct from split_part(v_chg, e'\n', 3) then
      raise exception 'KC8 FAIL: ora nu e a schimbării pe fusul localului (New York): %', split_part(v_chg, e'\n', 3);
    end if;
    if split_part(v_new, e'\n', 3) not like '% · 18:30 15.07'
       or split_part(v_chg, e'\n', 3) = split_part(v_new, e'\n', 3) then
      raise exception 'KC8 FAIL (anti-vacuitate): tichetul nou / de modificare au ora [%] / [%]',
        split_part(v_new, e'\n', 3), split_part(v_chg, e'\n', 3);
    end if;
    if split_part(v_chg, e'\n', 5) is distinct from '+1x Burger'
       or split_part(v_can, e'\n', 5) is distinct from '-2x Burger' then
      raise exception 'KC8 FAIL: liniile [%] / [%]', split_part(v_chg, e'\n', 5), split_part(v_can, e'\n', 5);
    end if;
    -- Nota comenzii: pe MODIFICARE e ultima linie a tichetului nou; pe ANULAT lipsește.
    if o.k in (1, 5) then
      if split_part(v_chg, e'\n', 7) is distinct from split_part(v_new, e'\n', array_length(string_to_array(v_new, e'\n'), 1))
         or split_part(v_chg, e'\n', 7) not like '% Alergie nuci' then
        raise exception 'KC8 FAIL: nota pe MODIFICARE în limba %: %', o.lang, v_chg;
      end if;
    end if;
    if v_can like '%Alergie nuci%' or array_length(string_to_array(v_can, e'\n'), 1) <> 6 then
      raise exception 'KC8 FAIL: ANULAT cu notă sau linii în plus în limba %: %', o.lang, v_can;
    end if;
    if replace(v_chg || v_can, ' · ', ' ') !~ '^[ -~\n]*$' then
      raise exception 'KC8 FAIL: caractere ne-ASCII în limba %: % / %', o.lang, v_chg, v_can;
    end if;
    v_n := v_n + 1;
  end loop;
  if v_n <> 35 then
    raise exception 'KC8 FAIL (anti-vacuitate): % combinații în loc de 35', v_n;
  end if;
  raise notice 'KC8 PASS: 7 limbi × 5 surse — antete, sursa = 329, ora New York, ASCII';
end $$;

-- ── KC9: semantica diferenței, pe builder ───────────────────────────────────
insert into public.orders (id, restaurant_id, source, status, total, table_id)
values ('33310000-0000-4000-8000-000000000009', '333b0000-0000-4000-8000-000000000001',
        'waiter', 'new', 60, '333c0000-0000-4000-8000-000000000001');
insert into public.order_items (order_id, product_id, product_name_snapshot, quantity, unit_price_snapshot,
                                item_total, notes, selected_modifiers, extras_added) values
  ('33310000-0000-4000-8000-000000000009', '333d0000-0000-4000-8000-000000000001', 'Burger EO', 2, 25, 50, null,
   '[{"option_id":"333f0000-0000-4000-8000-000000000001","option_name":"Pufos"},
     {"option_id":"333f0000-0000-4000-8000-000000000002","option_name":"Subtire"}]',
   '[{"extra_id":"333e0000-0000-4000-8000-000000000001","extra_name":"Bacon","price":5}]'),
  ('33310000-0000-4000-8000-000000000009', null, 'Apa' || chr(9) || 'plata', 1, 10, 10, 'rece' || chr(10) || 'fara gheata', '[]', '[]');
set constraints all immediate;
set constraints all deferred;
do $$
declare
  c_o constant uuid := '33310000-0000-4000-8000-000000000009';
  v_same jsonb; v text; v_raised boolean;
begin
  -- Aceeași configurație, opțiunile în ordine INVERSĂ, extra-ul în forma veche.
  v_same := jsonb_build_array(
    jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000001', 'product_name_snapshot', 'Burger EO',
      'quantity', 2,
      'selected_modifiers', '[{"option_id":"333f0000-0000-4000-8000-000000000002","option_name":"Subtire"},
                              {"option_id":"333f0000-0000-4000-8000-000000000001","option_name":"Pufos"}]'::jsonb,
      'extras_added', '[{"id":"333e0000-0000-4000-8000-000000000001","name":"Bacon"}]'::jsonb),
    jsonb_build_object('product_id', null, 'product_name_snapshot', 'Apa' || chr(9) || 'plata', 'quantity', 1,
      'notes', 'rece' || chr(10) || 'fara gheata'));
  v := public.build_kitchen_ticket_change_payload(c_o, v_same, 'change');
  if v is not null then
    raise exception 'KC9 FAIL: aceeași configurație (opțiuni inversate / extra în forma veche / linie fără produs) a dat:%', e'\n' || v;
  end if;
  -- Forma obiect (ca v_old_lines din update_order_items) = forma array.
  v := public.build_kitchen_ticket_change_payload(c_o,
         jsonb_build_object('a', v_same -> 0, 'b', v_same -> 1), 'change');
  if v is not null then
    raise exception 'KC9 FAIL: forma obiect a instantaneului nu e echivalentă cu forma array:%', e'\n' || v;
  end if;
  -- Nota liniei schimbată → - vechea + noua; caracterele de control → spațiu.
  v := public.build_kitchen_ticket_change_payload(c_o, jsonb_build_array(v_same -> 0,
         (v_same -> 1) || jsonb_build_object('notes', 'cald')), 'change');
  if split_part(v, e'\n', 5) is distinct from '+1x Apa plata'
     or split_part(v, e'\n', 6) is distinct from '   >> rece fara gheata'
     or split_part(v, e'\n', 7) is distinct from '-1x Apa plata'
     or split_part(v, e'\n', 8) is distinct from '   >> cald'
     or position(chr(9) in v) > 0 then
    raise exception 'KC9 FAIL: nota schimbată / caracterele de control:%', e'\n' || v;
  end if;
  -- Cantitate: 2 → 3 pe aceeași configurație = +1, cu opțiunile și extra-ul liniei.
  v := public.build_kitchen_ticket_change_payload(c_o, jsonb_build_array(
         (v_same -> 0) || jsonb_build_object('quantity', 3), v_same -> 1), 'change');
  if v is null or v not like e'%\n------------------------------\n-1x Burger EO\n   + Subtire\n   + Pufos\n   + Bacon\n------------------------------' then
    raise exception 'KC9 FAIL: 3 → 2 pe aceeași configurație nu e „-1x” cu opțiunile liniei vechi:%', e'\n' || v;
  end if;
  -- Contractul: kind invalid / change fără instantaneu → excepție.
  foreach v in array array['nimic', 'change'] loop
    v_raised := false;
    begin
      perform public.build_kitchen_ticket_change_payload(c_o, null, v);
    exception when others then
      v_raised := true;
    end;
    if not v_raised then
      raise exception 'KC9 FAIL: kind=% cu instantaneu NULL nu a aruncat', v;
    end if;
  end loop;
  -- cancel: instantaneul dat = liniile de pe ANULAT (aici chiar liniile de
  -- acum, în forma trg_kitchen_tickets_lines); fără instantaneu → GENERIC, NU
  -- comanda de acum (KC19 — poate conține o editare neajunsă la bucătărie).
  v := public.build_kitchen_ticket_change_payload(c_o, (
         select jsonb_agg(jsonb_build_object('product_id', product_id, 'product_name_snapshot', product_name_snapshot,
                  'quantity', quantity, 'selected_modifiers', selected_modifiers, 'extras_added', extras_added,
                  'notes', notes))
           from public.order_items where order_id = c_o), 'cancel');
  if v is null or v not like '%-2x Burger EO%' or v not like '%-1x Apa plata%' then
    raise exception 'KC9 FAIL: cancel cu instantaneul = comanda de acum nu listează liniile:%', e'\n' || coalesce(v, '<NULL>');
  end if;
  v := public.build_kitchen_ticket_change_payload(c_o, null, 'cancel');
  if v is null or v like '%Burger%' or v like '%Apa%'
     or split_part(v, e'\n', 5) is distinct from 'TOATA COMANDA ANULATA - OPRITI TOT' then
    raise exception 'KC9 FAIL: cancel fără instantaneu nu e ANULAT-ul generic:%', e'\n' || coalesce(v, '<NULL>');
  end if;
  -- ... și instantaneul chiar decide: doar Apa → doar „-1x Apa plata”.
  v := public.build_kitchen_ticket_change_payload(c_o, jsonb_build_array(v_same -> 1), 'cancel');
  if v is null or split_part(v, e'\n', 5) is distinct from '-1x Apa plata' or v like '%Burger%' then
    raise exception 'KC9 FAIL: cancel nu folosește instantaneul dat:%', e'\n' || coalesce(v, '<NULL>');
  end if;
  raise notice 'KC9 PASS: cheia pe produs + id-uri sortate + notă; forma obiect = array; contractul de kind';
end $$;

-- ── KC10: sub rolul REAL authenticated ──────────────────────────────────────
do $$
declare
  v_oid uuid; v_cnl uuid; v_seen int; v_state text; v_msg text;
begin
  v_oid := pg_temp.kc_order();
  perform pg_temp.kc_print(v_oid);
  v_cnl := pg_temp.kc_order();
  perform pg_temp.kc_print(v_cnl);

  perform set_config('role', 'authenticated', true);
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
  perform public.advance_order(v_cnl, 'cancel', null, null, null, 'Lipsa ingredient');
  -- Owner-ul vede tichetele noi prin RLS (`kitchen_tickets member read`).
  select count(*) into v_seen from public.kitchen_tickets
   where order_id in (v_oid, v_cnl) and status = 'pending';
  -- Builder-ul NU e o cale de citire pentru client.
  begin
    perform public.build_kitchen_ticket_change_payload(v_oid, null, 'cancel');
    v_state := 'ok';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  perform set_config('role', 'none', true);

  if v_seen <> 2 then
    raise exception 'KC10 FAIL: sub authenticated, owner-ul vede % tichete noi (aștept MODIFICARE + ANULAT)', v_seen;
  end if;
  if not exists (select 1 from public.kitchen_tickets where order_id = v_oid and status = 'pending'
                  and payload like '*** MODIFICARE ***%' and payload like '%+1x Cola EO%')
     or not exists (select 1 from public.kitchen_tickets where order_id = v_cnl and status = 'pending'
                     and payload like '*** ANULAT ***%') then
    raise exception 'KC10 FAIL: căile DEFINER nu au produs tichetele sub authenticated';
  end if;
  if v_state is distinct from '42501' or v_msg not like '%for function%' then
    raise exception 'KC10 FAIL: authenticated poate apela builder-ul direct (state %, %)', v_state, v_msg;
  end if;

  perform set_config('role', 'anon', true);
  begin
    perform public.build_kitchen_ticket_change_payload(v_oid, null, 'cancel');
    v_state := 'ok';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  perform set_config('role', 'none', true);
  if v_state is distinct from '42501' or v_msg not like '%for function%' then
    raise exception 'KC10 FAIL: anon poate apela builder-ul direct (state %, %)', v_state, v_msg;
  end if;
  raise notice 'KC10 PASS: sub authenticated — tichetele se produc prin DEFINER, builder-ul închis clientului';
end $$;

-- ── KC11: coada fiscală neatinsă; coada bridge-ului în ordinea creării ──────
do $$
declare v_oid uuid := pg_temp.kc_order(); v_fiscal int; v_q jsonb;
begin
  -- Originalul încă pending (bridge offline), apoi o editare: ambele așteaptă,
  -- originalul (vechi) primul, apoi diferența.
  update public.kitchen_tickets set created_at = now() - interval '1 minute' where order_id = v_oid;
  select count(*) into v_fiscal from public.pending_receipts;
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
  if (select count(*) from public.pending_receipts) <> v_fiscal then
    raise exception 'KC11 FAIL: tichetul de modificare a atins pending_receipts';
  end if;
  select jsonb_agg(x ->> 'payload' order by ord) into v_q
    from jsonb_array_elements(public.bridge_get_pending_tickets('kc333_secret_1', 20)) with ordinality t(x, ord)
   where (x ->> 'order_id')::uuid = v_oid;
  if jsonb_array_length(v_q) is distinct from 2
     or (v_q ->> 0) not like '*** COMANDA NOUA ***%'
     or (v_q ->> 1) not like '*** MODIFICARE ***%' then
    raise exception 'KC11 FAIL: coada bridge-ului pentru comandă: %', v_q;
  end if;
  raise notice 'KC11 PASS: coada fiscală neatinsă; originalul se tipărește înaintea diferenței';
end $$;

-- ── KC12: claim-ul păstrează ordinea pe comandă (două bridge-uri) ──────────
do $$
declare v_oid uuid := pg_temp.kc_order(); v_orig uuid; v_chg uuid; v_r jsonb;
begin
  select id into v_orig from public.kitchen_tickets where order_id = v_oid;
  -- Originalul încă pending (bridge-ul A nu l-a luat încă), apoi o editare.
  update public.kitchen_tickets set created_at = now() - interval '1 minute' where id = v_orig;
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
  select id into v_chg from public.kitchen_tickets where order_id = v_oid and id <> v_orig;
  if v_chg is null then
    raise exception 'KC12 SETUP: tichetul de modificare lipsește';
  end if;
  -- (1) bridge-ul B încearcă MODIFICAREA cât originalul e pending → refuz.
  v_r := public.bridge_claim_ticket('kc333_secret_1', v_chg);
  if (v_r ->> 'claimed')::boolean is distinct from false or v_r ->> 'reason' is distinct from 'earlier_ticket_open' then
    raise exception 'KC12 FAIL: MODIFICAREA revendicată cât originalul e pending: %', v_r;
  end if;
  -- (2) A revendică originalul (sent, așteaptă imprimanta) → B tot refuzat.
  if (public.bridge_claim_ticket('kc333_secret_1', v_orig) ->> 'claimed')::boolean is not true then
    raise exception 'KC12 SETUP: claim-ul originalului a fost respins';
  end if;
  if (public.bridge_claim_ticket('kc333_secret_1', v_chg) ->> 'claimed')::boolean is not false then
    raise exception 'KC12 FAIL: MODIFICAREA revendicată cât originalul e în tipărire (sent)';
  end if;
  if (select status from public.kitchen_tickets where id = v_chg) is distinct from 'pending' then
    raise exception 'KC12 FAIL: refuzul a atins rândul MODIFICĂRII';
  end if;
  -- (3) originalul tipărit → MODIFICAREA se revendică (control pozitiv).
  perform public.bridge_confirm_ticket('kc333_secret_1', v_orig, true);
  if (public.bridge_claim_ticket('kc333_secret_1', v_chg) ->> 'claimed')::boolean is not true then
    raise exception 'KC12 FAIL: după tipărirea originalului MODIFICAREA tot nu se revendică';
  end if;
  raise notice 'KC12 PASS: MODIFICAREA nu se revendică înaintea originalului (pending / sent), apoi da';
end $$;

-- ── KC13: două editări succesive → ordinea din coadă = ordinea editărilor ──
do $$
declare v_oid uuid := pg_temp.kc_order(); v_t1 uuid; v_t2 uuid; v_q jsonb; v_orig_seq bigint;
begin
  perform pg_temp.kc_print(v_oid);
  select queue_seq into v_orig_seq from public.kitchen_tickets where order_id = v_oid;
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
  select id into v_t1 from public.kitchen_tickets where order_id = v_oid and status = 'pending';
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000003', 'quantity', 1,
                                            'option_ids', jsonb_build_array('333f0000-0000-4000-8000-000000000002'))), null);
  select id into v_t2 from public.kitchen_tickets where order_id = v_oid and status = 'pending' and id <> v_t1;
  if v_t1 is null or v_t2 is null then
    raise exception 'KC13 SETUP: cele două tichete de modificare lipsesc (%, %)', v_t1, v_t2;
  end if;
  -- Ordinea cozii e `queue_seq` (§0c), nu `created_at`: originalul < prima
  -- editare < a doua. (`created_at` poate fi egal sau inversat — KC18.)
  if not ((select queue_seq from public.kitchen_tickets where id = v_t1) > v_orig_seq
          and (select queue_seq from public.kitchen_tickets where id = v_t2)
            > (select queue_seq from public.kitchen_tickets where id = v_t1)) then
    raise exception 'KC13 FAIL: queue_seq nu urmează ordinea editărilor (orig %, t1 %, t2 %)', v_orig_seq,
      (select queue_seq from public.kitchen_tickets where id = v_t1),
      (select queue_seq from public.kitchen_tickets where id = v_t2);
  end if;
  select jsonb_agg(x ->> 'id' order by ord) into v_q
    from jsonb_array_elements(public.bridge_get_pending_tickets('kc333_secret_1', 20)) with ordinality t(x, ord)
   where (x ->> 'order_id')::uuid = v_oid;
  if v_q is distinct from jsonb_build_array(v_t1::text, v_t2::text) then
    raise exception 'KC13 FAIL: coada bridge-ului % (aștept [%, %])', v_q, v_t1, v_t2;
  end if;
  raise notice 'KC13 PASS: tichetele de modificare în ordinea editărilor (queue_seq sub lacăt)';
end $$;

-- ── KC14: builder-ul ANULAT aruncă → MODIFICAREA netipărită rămâne anulată ──
do $$
declare v_oid uuid := pg_temp.kc_order(); v_chg uuid; v_tk record; v_claim jsonb;
begin
  perform pg_temp.kc_print(v_oid);
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
  select id into v_chg from public.kitchen_tickets where order_id = v_oid and status = 'pending';
  if v_chg is null then
    raise exception 'KC14 SETUP: MODIFICAREA pending lipsește';
  end if;
  begin
    execute $ddl$
      create or replace function public.build_kitchen_ticket_change_payload(
        p_order_id uuid, p_old_lines jsonb, p_kind text) returns text
      language plpgsql stable security definer set search_path = public, pg_temp
      as $b$ begin raise exception 'kc14 boom'; end $b$
    $ddl$;
    perform public.advance_order(v_oid, 'cancel', null, null, null, 'Clientul a plecat');
    if (select status from public.orders where id = v_oid) is distinct from 'cancelled' then
      raise exception 'KC14 FAIL: anularea nu a trecut cu builder-ul stricat';
    end if;
    select * into v_tk from public.kitchen_tickets where id = v_chg;
    v_claim := public.bridge_claim_ticket('kc333_secret_1', v_chg);
    if v_tk.status is distinct from 'cancelled' or v_tk.error_code is distinct from 'ORDER_CANCELLED'
       or (v_claim ->> 'claimed')::boolean is not false then
      raise exception 'KC14 FAIL: MODIFICAREA netipărită a rămas % (%), claim %', v_tk.status, v_tk.error_code, v_claim;
    end if;
    if pg_temp.kc_count(v_oid) <> 2 then
      raise exception 'KC14 FAIL: % tichete (aștept originalul + MODIFICAREA, fără ANULAT)', pg_temp.kc_count(v_oid);
    end if;
    raise exception 'kc14_rollback';
  exception when others then
    if sqlerrm <> 'kc14_rollback' then raise; end if;
  end;
  if position('kc14 boom' in (select prosrc from pg_proc
       where oid = 'public.build_kitchen_ticket_change_payload(uuid, jsonb, text)'::regprocedure)) > 0 then
    raise exception 'KC14 SETUP: builder-ul de test a rămas instalat';
  end if;
  raise notice 'KC14 PASS: builder-ul ANULAT aruncă → anularea trece, MODIFICAREA netipărită rămâne anulată';
end $$;

-- ── KC15: retry pe o comandă anulată — doar ANULAT se mai retrimite ─────────
do $$
declare v_oid uuid := pg_temp.kc_order(); v_live uuid := pg_temp.kc_order();
        v_orig uuid; v_chg uuid; v_anl uuid; v_r jsonb;
begin
  perform pg_temp.kc_print(v_oid);
  select id into v_orig from public.kitchen_tickets where order_id = v_oid;
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
  select id into v_chg from public.kitchen_tickets where order_id = v_oid and status = 'pending';
  -- Originalul a dat BRIDGE_TIMEOUT (posibil tipărit), MODIFICAREA încă netipărită.
  update public.kitchen_tickets set status = 'error', error_code = 'BRIDGE_TIMEOUT' where id = v_orig;
  perform public.advance_order(v_oid, 'cancel', null, null, null, 'Clientul a plecat');
  select id into v_anl from public.kitchen_tickets where order_id = v_oid and is_cancellation;
  if v_anl is null or (select status from public.kitchen_tickets where id = v_chg) is distinct from 'cancelled'
     or (select count(*) from public.kitchen_tickets where order_id = v_oid and is_cancellation) <> 1
     or (select kitchen_lines from public.kitchen_tickets where id = v_anl) is distinct from '[]'::jsonb then
    raise exception 'KC15 SETUP: ANULAT (is_cancellation, kitchen_lines []) / MODIFICAREA anulată lipsesc';
  end if;
  -- Munca comenzii anulate NU se mai pune în coadă: nici `error`, nici ORDER_CANCELLED.
  foreach v_r in array array[public.kitchen_ticket_retry(v_orig), public.kitchen_ticket_retry(v_chg)] loop
    if v_r is distinct from jsonb_build_object('ok', false, 'reason', 'order_cancelled') then
      raise exception 'KC15 FAIL: retry pe munca unei comenzi anulate a dat %', v_r;
    end if;
  end loop;
  if (select status from public.kitchen_tickets where id = v_orig) is distinct from 'error'
     or (select status from public.kitchen_tickets where id = v_chg) is distinct from 'cancelled' then
    raise exception 'KC15 FAIL: refuzul a atins tichetele';
  end if;
  -- ANULAT eșuat se retrimite (control pozitiv pe comanda anulată).
  update public.kitchen_tickets set status = 'error', error_code = 'PRINTER_OFFLINE' where id = v_anl;
  v_r := public.kitchen_ticket_retry(v_anl);
  if v_r is distinct from jsonb_build_object('ok', true)
     or (select status from public.kitchen_tickets where id = v_anl) is distinct from 'pending' then
    raise exception 'KC15 FAIL: ANULAT eșuat nu se retrimite (%)', v_r;
  end if;
  -- Control: pe o comandă vie, retry-ul trece ca înainte.
  update public.kitchen_tickets set status = 'error', error_code = 'PRINTER_OFFLINE' where order_id = v_live;
  v_r := public.kitchen_ticket_retry((select id from public.kitchen_tickets where order_id = v_live));
  if v_r is distinct from jsonb_build_object('ok', true) then
    raise exception 'KC15 FAIL (control): retry pe o comandă vie a dat %', v_r;
  end if;
  raise notice 'KC15 PASS: pe o comandă anulată doar ANULAT se mai retrimite';
end $$;

-- ── KC16: ANULAT = ce a PRIMIT bucătăria, nu comanda de acum ───────────────
do $$
declare v_oid uuid; v_anl text; v_lines jsonb;
  c_cola constant jsonb := '[{"product_id":"333d0000-0000-4000-8000-000000000002","quantity":1}]';
begin
  -- (a) originalul tipărit (Burger ×2, Burger+Bacon, Pizza), apoi editarea
  --     „totul → o Cola” rămasă netipărită (bridge offline), apoi anularea.
  v_oid := pg_temp.kc_order();
  perform pg_temp.kc_print(v_oid);
  select kitchen_lines into v_lines from public.kitchen_tickets where order_id = v_oid;
  if jsonb_typeof(v_lines) is distinct from 'array' or jsonb_array_length(v_lines) <> 3 then
    raise exception 'KC16 SETUP: originalul fără kitchen_lines (trg_kitchen_tickets_lines): %', v_lines;
  end if;
  perform public.update_order_items(v_oid, c_cola, null);
  perform public.advance_order(v_oid, 'cancel', null, null, null, 'Clientul a plecat');
  select payload into v_anl from public.kitchen_tickets where order_id = v_oid and is_cancellation;
  if v_anl is null
     or v_anl like '%Cola%'
     or v_anl not like e'%\n-1x Burger EO\n   + Bacon\n-1x Pizza EO\n   + Pufos\n-2x Burger EO\n------------------------------' then
    raise exception 'KC16 FAIL (a): ANULAT după o editare netipărită nu e ce a primit bucătăria:%', e'\n' || coalesce(v_anl, '<NULL>');
  end if;
  -- (b) aceeași editare, dar TIPĂRITĂ → bucătăria are Cola → ANULAT spune Cola.
  v_oid := pg_temp.kc_order();
  perform pg_temp.kc_print(v_oid);
  perform public.update_order_items(v_oid, c_cola, null);
  perform pg_temp.kc_print(v_oid);
  perform public.advance_order(v_oid, 'cancel', null, null, null, 'Clientul a plecat');
  select payload into v_anl from public.kitchen_tickets where order_id = v_oid and is_cancellation;
  if v_anl is null or v_anl like '%Burger%'
     or v_anl not like e'%\n-1x Cola EO\n------------------------------' then
    raise exception 'KC16 FAIL (b): ANULAT după o editare tipărită:%', e'\n' || coalesce(v_anl, '<NULL>');
  end if;
  raise notice 'KC16 PASS: ANULAT = liniile ultimului tichet ajuns la bridge';
end $$;

-- ── KC17: un `sent` agățat nu ține munca nouă a comenzii ─────────────────────
do $$
declare v_oid uuid := pg_temp.kc_order(); v_orig uuid; v_chg uuid; v_r jsonb;
begin
  select id into v_orig from public.kitchen_tickets where order_id = v_oid;
  update public.kitchen_tickets set created_at = now() - interval '40 minutes' where id = v_orig;
  -- Originalul revendicat de bridge, confirmarea pierdută → rămâne `sent`.
  if (public.bridge_claim_ticket('kc333_secret_1', v_orig) ->> 'claimed')::boolean is not true then
    raise exception 'KC17 SETUP: claim-ul originalului a fost respins';
  end if;
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
  select id into v_chg from public.kitchen_tickets where order_id = v_oid and id <> v_orig;
  if v_chg is null then
    raise exception 'KC17 SETUP: tichetul de modificare lipsește';
  end if;
  -- (1) control: tipărire în curs (revendicat acum 30 s) → MODIFICAREA așteaptă.
  update public.kitchen_tickets set claimed_at = now() - interval '30 seconds' where id = v_orig;
  v_r := public.bridge_claim_ticket('kc333_secret_1', v_chg);
  if (v_r ->> 'claimed')::boolean is distinct from false or v_r ->> 'reason' is distinct from 'earlier_ticket_open' then
    raise exception 'KC17 FAIL (control): MODIFICAREA revendicată cât originalul se tipărește: %', v_r;
  end if;
  -- (2) originalul agățat (revendicat acum 30 min, încă `sent`) → MODIFICAREA pleacă.
  update public.kitchen_tickets set claimed_at = now() - interval '30 minutes' where id = v_orig;
  if (select status from public.kitchen_tickets where id = v_orig) is distinct from 'sent' then
    raise exception 'KC17 SETUP: originalul nu mai e `sent`';
  end if;
  v_r := public.bridge_claim_ticket('kc333_secret_1', v_chg);
  if (v_r ->> 'claimed')::boolean is not true then
    raise exception 'KC17 FAIL: MODIFICAREA ținută în spatele unui `sent` agățat: %', v_r;
  end if;
  raise notice 'KC17 PASS: un `sent` agățat nu mai blochează tichetele noi ale comenzii';
end $$;

-- ── KC18: ordinea cozii = queue_seq, nu created_at (ceas egal / dat înapoi) ──
do $$
declare v_oid uuid := pg_temp.kc_order(); v_t1 uuid; v_t2 uuid; v_q jsonb; v_r jsonb;
begin
  -- Catalogul: secvență, NOT NULL, unică, fără nextval pentru clienți.
  if not exists (select 1 from pg_attribute where attrelid = 'public.kitchen_tickets'::regclass
                  and attname = 'queue_seq' and attnotnull and atttypid = 'int8'::regtype)
     or exists (select 1 from public.kitchen_tickets where queue_seq is null)
     or has_sequence_privilege('authenticated', 'public.kitchen_tickets_queue_seq', 'usage')
     or has_sequence_privilege('anon', 'public.kitchen_tickets_queue_seq', 'usage') then
    raise exception 'KC18 FAIL: kitchen_tickets.queue_seq (not null / fără client)';
  end if;
  -- Coada (plafon 20) fără restul suitei: doar tichetele acestei comenzi.
  update public.kitchen_tickets set status = 'cancelled' where status = 'pending' and order_id <> v_oid;
  perform pg_temp.kc_print(v_oid);
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
  select id into v_t1 from public.kitchen_tickets where order_id = v_oid and status = 'pending';
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000003', 'quantity', 1,
                                            'option_ids', jsonb_build_array('333f0000-0000-4000-8000-000000000002'))), null);
  select id into v_t2 from public.kitchen_tickets where order_id = v_oid and status = 'pending' and id <> v_t1;
  if v_t1 is null or v_t2 is null
     or (select queue_seq from public.kitchen_tickets where id = v_t1)
        >= (select queue_seq from public.kitchen_tickets where id = v_t2) then
    raise exception 'KC18 SETUP: cele două MODIFICĂRI lipsesc / queue_seq nu urmează editările';
  end if;
  -- (a) created_at EGAL (două apeluri clock_timestamp() pot coincide). Id-urile
  --     sunt aleatoare, deci departajarea pe id ar fi o monedă: forțăm cazul
  --     în care id-ul celei de-a doua e mai mic, ca s-o vadă orice ordine pe
  --     (created_at, id).
  update public.kitchen_tickets set created_at = now() - interval '5 minutes' where id in (v_t1, v_t2);
  if v_t2 > v_t1 then
    update public.kitchen_tickets set id = '33320000-0000-4000-8000-000000000001' where id = v_t2;
    v_t2 := '33320000-0000-4000-8000-000000000001';
    update public.kitchen_tickets set id = '33320000-0000-4000-8000-000000000002' where id = v_t1;
    v_t1 := '33320000-0000-4000-8000-000000000002';
  end if;
  select jsonb_agg(x ->> 'id' order by ord) into v_q
    from jsonb_array_elements(public.bridge_get_pending_tickets('kc333_secret_1', 20)) with ordinality t(x, ord)
   where (x ->> 'order_id')::uuid = v_oid;
  if v_q is distinct from jsonb_build_array(v_t1::text, v_t2::text) then
    raise exception 'KC18 FAIL (a): created_at egal — coada % (aștept [%, %])', v_q, v_t1, v_t2;
  end if;
  v_r := public.bridge_claim_ticket('kc333_secret_1', v_t2);
  if (v_r ->> 'claimed')::boolean is distinct from false or v_r ->> 'reason' is distinct from 'earlier_ticket_open' then
    raise exception 'KC18 FAIL (a): a doua MODIFICARE revendicată înaintea primei (created_at egal): %', v_r;
  end if;
  -- (b) created_at INVERSAT (ceasul dat înapoi între cele două editări).
  update public.kitchen_tickets set created_at = now() - interval '10 minutes' where id = v_t2;
  select jsonb_agg(x ->> 'id' order by ord) into v_q
    from jsonb_array_elements(public.bridge_get_pending_tickets('kc333_secret_1', 20)) with ordinality t(x, ord)
   where (x ->> 'order_id')::uuid = v_oid;
  if v_q is distinct from jsonb_build_array(v_t1::text, v_t2::text) then
    raise exception 'KC18 FAIL (b): created_at inversat — coada % (aștept [%, %])', v_q, v_t1, v_t2;
  end if;
  -- ... și lotul plafonat (p_limit = 1) ia tot prima editare: selecția, nu doar
  -- ordinea răspunsului, merge pe queue_seq.
  if public.bridge_get_pending_tickets('kc333_secret_1', 1) -> 0 ->> 'id' is distinct from v_t1::text then
    raise exception 'KC18 FAIL (b): lotul de 1 = % (aștept %)',
      public.bridge_get_pending_tickets('kc333_secret_1', 1) -> 0 ->> 'id', v_t1;
  end if;
  v_r := public.bridge_claim_ticket('kc333_secret_1', v_t2);
  if (v_r ->> 'claimed')::boolean is distinct from false or v_r ->> 'reason' is distinct from 'earlier_ticket_open' then
    raise exception 'KC18 FAIL (b): a doua MODIFICARE revendicată înaintea primei (created_at inversat): %', v_r;
  end if;
  -- (c) control: prima tipărită → a doua se revendică.
  if (public.bridge_claim_ticket('kc333_secret_1', v_t1) ->> 'claimed')::boolean is not true then
    raise exception 'KC18 SETUP: claim-ul primei MODIFICĂRI a fost respins';
  end if;
  perform public.bridge_confirm_ticket('kc333_secret_1', v_t1, true);
  if (public.bridge_claim_ticket('kc333_secret_1', v_t2) ->> 'claimed')::boolean is not true then
    raise exception 'KC18 FAIL (c): după tipărirea primei, a doua MODIFICARE tot nu se revendică';
  end if;
  raise notice 'KC18 PASS: coada și claim-ul urmează queue_seq (created_at egal / inversat)';
end $$;

-- ── KC19: ANULAT generic când ultimul tichet ajuns n-are instantaneu ────────
do $$
declare v_oid uuid; v_anl text;
  c_cola constant jsonb := '[{"product_id":"333d0000-0000-4000-8000-000000000002","quantity":1}]';
begin
  v_oid := pg_temp.kc_order();
  perform pg_temp.kc_print(v_oid);
  -- Originalul tipărit ÎNAINTE de 333: fără kitchen_lines.
  update public.kitchen_tickets set kitchen_lines = null where order_id = v_oid;
  perform public.update_order_items(v_oid, c_cola, null);
  if not exists (select 1 from public.kitchen_tickets where order_id = v_oid and status = 'pending'
                  and payload like '%+1x Cola EO%') then
    raise exception 'KC19 SETUP: MODIFICAREA Burger → Cola lipsește';
  end if;
  perform public.advance_order(v_oid, 'cancel', null, null, null, 'Clientul a plecat');
  select payload into v_anl from public.kitchen_tickets where order_id = v_oid and is_cancellation;
  if v_anl is null
     or v_anl like '%Cola%'
     or v_anl like '%Burger%'
     or v_anl ~ e'\n[-+][0-9]+x '
     or v_anl not like e'*** ANULAT ***\n%\n------------------------------\nTOATA COMANDA ANULATA - OPRITI TOT\n------------------------------' then
    raise exception 'KC19 FAIL: ANULAT fără instantaneu nu e generic:%', e'\n' || coalesce(v_anl, '<NULL>');
  end if;
  raise notice 'KC19 PASS: fără instantaneu → ANULAT generic (control cu instantaneu: KC16 a)';
end $$;

-- ── KC20: un tichet anterior în `error` ține MODIFICAREA ────────────────────
do $$
declare v_oid uuid; v_other uuid; v_orig uuid; v_chg uuid; v_rp uuid; v_r jsonb; v_q jsonb;
begin
  -- Coada (plafon 20) fără restul suitei.
  update public.kitchen_tickets set status = 'cancelled' where status = 'pending';
  -- (a) originalul în error (imprimanta de neatins) + o MODIFICARE.
  v_oid := pg_temp.kc_order();
  select id into v_orig from public.kitchen_tickets where order_id = v_oid;
  perform public.bridge_claim_ticket('kc333_secret_1', v_orig);
  perform public.bridge_confirm_ticket('kc333_secret_1', v_orig, false, 'PRINTER_UNREACHABLE', 'ECONNREFUSED');
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
  select id into v_chg from public.kitchen_tickets where order_id = v_oid and status = 'pending';
  if v_chg is null then
    raise exception 'KC20 SETUP: MODIFICAREA lipsește';
  end if;
  v_r := public.bridge_claim_ticket('kc333_secret_1', v_chg);
  if (v_r ->> 'claimed')::boolean is distinct from false or v_r ->> 'reason' is distinct from 'earlier_ticket_error' then
    raise exception 'KC20 FAIL (a): MODIFICAREA revendicată peste un original în error: %', v_r;
  end if;
  -- ... și coada n-o livrează, dar livrează alte comenzi (fără înfometare).
  v_other := pg_temp.kc_order();
  select jsonb_agg((x ->> 'order_id')) into v_q
    from jsonb_array_elements(public.bridge_get_pending_tickets('kc333_secret_1', 20)) x
   where (x ->> 'order_id')::uuid in (v_oid, v_other);
  if v_q is distinct from jsonb_build_array(v_other::text) then
    raise exception 'KC20 FAIL (a): coada pentru [ținută, alta] = % (aștept doar cealaltă comandă)', v_q;
  end if;
  -- Retry → originalul pending: MODIFICAREA tot ține (acum pe `open`).
  if public.kitchen_ticket_retry(v_orig) is distinct from jsonb_build_object('ok', true) then
    raise exception 'KC20 SETUP: retry-ul originalului a fost refuzat';
  end if;
  v_r := public.bridge_claim_ticket('kc333_secret_1', v_chg);
  if (v_r ->> 'claimed')::boolean is distinct from false or v_r ->> 'reason' is distinct from 'earlier_ticket_open' then
    raise exception 'KC20 FAIL (a): MODIFICAREA revendicată cât originalul retrimis e pending: %', v_r;
  end if;
  -- ... tipărit → MODIFICAREA se revendică (control pozitiv).
  if (public.bridge_claim_ticket('kc333_secret_1', v_orig) ->> 'claimed')::boolean is not true then
    raise exception 'KC20 SETUP: claim-ul originalului retrimis a fost respins';
  end if;
  perform public.bridge_confirm_ticket('kc333_secret_1', v_orig, true);
  if (public.bridge_claim_ticket('kc333_secret_1', v_chg) ->> 'claimed')::boolean is not true then
    raise exception 'KC20 FAIL (a): după retry + tipărire, MODIFICAREA tot nu pleacă';
  end if;

  -- (b) originalul în error, anulat de admin → MODIFICAREA pleacă.
  v_oid := pg_temp.kc_order();
  select id into v_orig from public.kitchen_tickets where order_id = v_oid;
  perform public.bridge_claim_ticket('kc333_secret_1', v_orig);
  perform public.bridge_confirm_ticket('kc333_secret_1', v_orig, false, 'PRINTER_UNREACHABLE', 'ECONNREFUSED');
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
  select id into v_chg from public.kitchen_tickets where order_id = v_oid and status = 'pending';
  if public.kitchen_ticket_cancel(v_orig) is distinct from jsonb_build_object('ok', true) then
    raise exception 'KC20 SETUP: kitchen_ticket_cancel a fost refuzat';
  end if;
  if (public.bridge_claim_ticket('kc333_secret_1', v_chg) ->> 'claimed')::boolean is not true then
    raise exception 'KC20 FAIL (b): după anularea originalului de admin, MODIFICAREA tot ține';
  end if;

  -- (c) scutiri: BRIDGE_TIMEOUT (posibil tipărit) nu ține; o RETIPĂRIRE nu e
  --     ținută și, ajunsă la bridge, deblochează munca de după ea.
  v_oid := pg_temp.kc_order();
  select id into v_orig from public.kitchen_tickets where order_id = v_oid;
  perform public.bridge_claim_ticket('kc333_secret_1', v_orig);
  update public.kitchen_tickets set status = 'error', error_code = 'BRIDGE_TIMEOUT', completed_at = now()
   where id = v_orig;
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
  select id into v_chg from public.kitchen_tickets where order_id = v_oid and status = 'pending';
  if (public.bridge_claim_ticket('kc333_secret_1', v_chg) ->> 'claimed')::boolean is not true then
    raise exception 'KC20 FAIL (c): un original BRIDGE_TIMEOUT (posibil tipărit) ține MODIFICAREA';
  end if;
  v_oid := pg_temp.kc_order();
  select id into v_orig from public.kitchen_tickets where order_id = v_oid;
  perform public.bridge_claim_ticket('kc333_secret_1', v_orig);
  perform public.bridge_confirm_ticket('kc333_secret_1', v_orig, false, 'PRINTER_UNREACHABLE', 'ECONNREFUSED');
  v_rp := (public.kitchen_ticket_reprint(v_oid) ->> 'ticket_id')::uuid;
  if (public.bridge_claim_ticket('kc333_secret_1', v_rp) ->> 'claimed')::boolean is not true then
    raise exception 'KC20 FAIL (c): RETIPĂRIREA (remediul) ținută de originalul în error';
  end if;
  perform public.bridge_confirm_ticket('kc333_secret_1', v_rp, true);
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
  select id into v_chg from public.kitchen_tickets where order_id = v_oid and status = 'pending';
  if (public.bridge_claim_ticket('kc333_secret_1', v_chg) ->> 'claimed')::boolean is not true then
    raise exception 'KC20 FAIL (c): MODIFICAREA de după o RETIPĂRIRE tipărită tot e ținută de eroarea veche';
  end if;

  -- (e) error → MODIFICARE → Retipărește (ordinea INVERSĂ față de (c)): ruta
  --     de salvare documentată nu are voie să blocheze comanda. Retipărirea
  --     (de după MODIFICAREA ținută) se revendică — MODIFICAREA ținută de
  --     eroare nu o mai ține pe `pending` —, MODIFICAREA acoperită de ea se
  --     închide `cancelled` SUPERSEDED_BY_REPRINT, iar o editare ULTERIOARĂ
  --     pleacă. Control pozitiv: înainte de retipărire MODIFICAREA e refuzată
  --     `earlier_ticket_error`. [PICĂ: gate-ul de claim pe orice `pending` mai
  --     vechi — retipărirea refuzată `earlier_ticket_open` pentru totdeauna;
  --     fără închiderea diferențelor acoperite — MODIFICAREA rămâne `pending`]
  v_oid := pg_temp.kc_order();
  select id into v_orig from public.kitchen_tickets where order_id = v_oid;
  perform public.bridge_claim_ticket('kc333_secret_1', v_orig);
  perform public.bridge_confirm_ticket('kc333_secret_1', v_orig, false, 'PRINTER_UNREACHABLE', 'ECONNREFUSED');
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
  select id into v_chg from public.kitchen_tickets where order_id = v_oid and status = 'pending';
  if v_chg is null then
    raise exception 'KC20 SETUP (e): MODIFICAREA lipsește';
  end if;
  v_r := public.bridge_claim_ticket('kc333_secret_1', v_chg);
  if (v_r ->> 'claimed')::boolean is distinct from false or v_r ->> 'reason' is distinct from 'earlier_ticket_error' then
    raise exception 'KC20 FAIL (e) control: MODIFICAREA nu e ținută de originalul în error: %', v_r;
  end if;
  v_rp := (public.kitchen_ticket_reprint(v_oid) ->> 'ticket_id')::uuid;
  -- Retipărirea e în lotul bridge-ului, MODIFICAREA ținută nu.
  select jsonb_agg(x ->> 'id') into v_q
    from jsonb_array_elements(public.bridge_get_pending_tickets('kc333_secret_1', 20)) x
   where (x ->> 'order_id')::uuid = v_oid;
  if v_q is distinct from jsonb_build_array(v_rp::text) then
    raise exception 'KC20 FAIL (e): lotul comenzii = % (aștept doar retipărirea %)', v_q, v_rp;
  end if;
  v_r := public.bridge_claim_ticket('kc333_secret_1', v_rp);
  if (v_r ->> 'claimed')::boolean is not true then
    raise exception 'KC20 FAIL (e): RETIPĂRIREA de după o MODIFICARE ținută e refuzată (comanda blocată): %', v_r;
  end if;
  -- Cât retipărirea e `sent`, MODIFICAREA rămâne `pending` și ținută (nu se
  -- tipărește între timp — fără dublură a diferenței).
  v_r := public.bridge_claim_ticket('kc333_secret_1', v_chg);
  if (select status from public.kitchen_tickets where id = v_chg) is distinct from 'pending'
     or (v_r ->> 'claimed')::boolean is distinct from false then
    raise exception 'KC20 FAIL (e): MODIFICAREA nu mai e pending+ținută cât retipărirea e în tipărire: % / %',
      (select status from public.kitchen_tickets where id = v_chg), v_r;
  end if;
  perform public.bridge_confirm_ticket('kc333_secret_1', v_rp, true);
  if not exists (select 1 from public.kitchen_tickets where id = v_chg
                  and status = 'cancelled' and error_code = 'SUPERSEDED_BY_REPRINT') then
    raise exception 'KC20 FAIL (e): MODIFICAREA acoperită de retipărirea TIPĂRITĂ nu e închisă: %',
      (select status || '/' || coalesce(error_code, '') from public.kitchen_tickets where id = v_chg);
  end if;
  if (select status from public.kitchen_tickets where id = v_orig) is distinct from 'error' then
    raise exception 'KC20 FAIL (e): retipărirea a atins originalul în error (rămâne pentru verificarea staff-ului)';
  end if;
  -- Nimic tipărit de două ori: pe comandă, `success` = doar retipărirea.
  if (select count(*) from public.kitchen_tickets where order_id = v_oid and status = 'success') <> 1 then
    raise exception 'KC20 FAIL (e): tichete tipărite pe comandă = % (aștept doar retipărirea)',
      (select count(*) from public.kitchen_tickets where order_id = v_oid and status = 'success');
  end if;
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
  select id into v_chg from public.kitchen_tickets where order_id = v_oid and status = 'pending';
  if v_chg is null
     or (public.bridge_claim_ticket('kc333_secret_1', v_chg) ->> 'claimed')::boolean is not true then
    raise exception 'KC20 FAIL (e): editarea de după retipărire nu pleacă';
  end if;

  -- (d) comanda anulată: ANULAT nu e ținut de originalul în error.
  v_oid := pg_temp.kc_order();
  select id into v_orig from public.kitchen_tickets where order_id = v_oid;
  perform public.bridge_claim_ticket('kc333_secret_1', v_orig);
  perform public.bridge_confirm_ticket('kc333_secret_1', v_orig, false, 'PRINTER_UNREACHABLE', 'ECONNREFUSED');
  perform public.advance_order(v_oid, 'cancel', null, null, null, 'Clientul a plecat');
  select id into v_chg from public.kitchen_tickets where order_id = v_oid and is_cancellation;
  if v_chg is null
     or (public.bridge_claim_ticket('kc333_secret_1', v_chg) ->> 'claimed')::boolean is not true then
    raise exception 'KC20 FAIL (d): ANULAT ținut de originalul în error al comenzii anulate';
  end if;
  -- (f) scutirea tichetului ÎN EROARE (nu a celui ținut): o RETIPĂRIRE în
  --     error nu ține munca de după ea — bucătăria are originalul tipărit.
  --     Control pozitiv pe ACELAȘI rând: cu marcajul de retipărire scos, rândul
  --     devine un tichet de lucru în error și ține MODIFICAREA.
  v_oid := pg_temp.kc_order();
  perform pg_temp.kc_print(v_oid);
  v_rp := (public.kitchen_ticket_reprint(v_oid) ->> 'ticket_id')::uuid;
  if (public.bridge_claim_ticket('kc333_secret_1', v_rp) ->> 'claimed')::boolean is not true then
    raise exception 'KC20 SETUP (f): claim-ul retipăririi a fost respins';
  end if;
  perform public.bridge_confirm_ticket('kc333_secret_1', v_rp, false, 'PRINTER_UNREACHABLE', 'ECONNREFUSED');
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
  select id into v_chg from public.kitchen_tickets where order_id = v_oid and status = 'pending';
  if v_chg is null or (select status from public.kitchen_tickets where id = v_rp) is distinct from 'error' then
    raise exception 'KC20 SETUP (f): MODIFICAREA lipsește / retipărirea nu e în error';
  end if;
  update public.kitchen_tickets set is_reprint = false where id = v_rp;
  v_r := public.bridge_claim_ticket('kc333_secret_1', v_chg);
  if (v_r ->> 'claimed')::boolean is distinct from false or v_r ->> 'reason' is distinct from 'earlier_ticket_error' then
    raise exception 'KC20 FAIL (f) control: un tichet de LUCRU în error nu ține MODIFICAREA: %', v_r;
  end if;
  update public.kitchen_tickets set is_reprint = true where id = v_rp;
  v_r := public.bridge_claim_ticket('kc333_secret_1', v_chg);
  if (v_r ->> 'claimed')::boolean is not true then
    raise exception 'KC20 FAIL (f): o RETIPĂRIRE în error ține MODIFICAREA: %', v_r;
  end if;
  --     ... și un ANULAT în error nu ține. Pe calea reală nu poate urma muncă
  --     după ANULAT (comanda anulată e terminală, retry-ul nu schimbă
  --     queue_seq), deci rândul e SIMULAT: o MODIFICARE tipărită, trecută în
  --     error și marcată `is_cancellation` — izolează exact predicatul scutirii
  --     (apărare în adâncime pentru un scriitor viitor). Același control pozitiv.
  v_oid := pg_temp.kc_order();
  perform pg_temp.kc_print(v_oid);
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
  select id into v_rp from public.kitchen_tickets where order_id = v_oid and status = 'pending';
  if (public.bridge_claim_ticket('kc333_secret_1', v_rp) ->> 'claimed')::boolean is not true then
    raise exception 'KC20 SETUP (f): claim-ul primei MODIFICĂRI a fost respins';
  end if;
  perform public.bridge_confirm_ticket('kc333_secret_1', v_rp, false, 'PRINTER_UNREACHABLE', 'ECONNREFUSED');
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000003', 'quantity', 1,
                                            'option_ids', jsonb_build_array('333f0000-0000-4000-8000-000000000002'))), null);
  select id into v_chg from public.kitchen_tickets where order_id = v_oid and status = 'pending';
  if v_chg is null then
    raise exception 'KC20 SETUP (f): a doua MODIFICARE lipsește';
  end if;
  v_r := public.bridge_claim_ticket('kc333_secret_1', v_chg);
  if (v_r ->> 'claimed')::boolean is distinct from false or v_r ->> 'reason' is distinct from 'earlier_ticket_error' then
    raise exception 'KC20 FAIL (f) control: MODIFICAREA în error nu ține tichetul de după: %', v_r;
  end if;
  update public.kitchen_tickets set is_cancellation = true where id = v_rp;
  v_r := public.bridge_claim_ticket('kc333_secret_1', v_chg);
  if (v_r ->> 'claimed')::boolean is not true then
    raise exception 'KC20 FAIL (f): un ANULAT în error ține munca de după el: %', v_r;
  end if;
  -- (g) retipărirea revendicată care PICĂ nu închide diferența: error →
  --     MODIFICARE → Retipărește → claim → confirm `error` → MODIFICAREA tot
  --     `pending` (ținută de originalul în error); apoi retry + tipărire a
  --     ORIGINALULUI → MODIFICAREA se revendică și se tipărește (diferența nu
  --     se pierde). Control pozitiv: (e), aceeași cale cu confirmare `success`.
  --     [PICĂ: închiderea SUPERSEDED_BY_REPRINT la CLAIM-ul retipăririi —
  --     MODIFICAREA `cancelled` înainte de tipărire, pierdută la retry]
  v_oid := pg_temp.kc_order();
  select id into v_orig from public.kitchen_tickets where order_id = v_oid;
  perform public.bridge_claim_ticket('kc333_secret_1', v_orig);
  perform public.bridge_confirm_ticket('kc333_secret_1', v_orig, false, 'PRINTER_UNREACHABLE', 'ECONNREFUSED');
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
  select id into v_chg from public.kitchen_tickets where order_id = v_oid and status = 'pending';
  if v_chg is null then
    raise exception 'KC20 SETUP (g): MODIFICAREA lipsește';
  end if;
  v_rp := (public.kitchen_ticket_reprint(v_oid) ->> 'ticket_id')::uuid;
  if (public.bridge_claim_ticket('kc333_secret_1', v_rp) ->> 'claimed')::boolean is not true then
    raise exception 'KC20 SETUP (g): claim-ul retipăririi a fost respins';
  end if;
  perform public.bridge_confirm_ticket('kc333_secret_1', v_rp, false, 'PRINTER_UNREACHABLE', 'ECONNREFUSED');
  if (select status from public.kitchen_tickets where id = v_chg) is distinct from 'pending' then
    raise exception 'KC20 FAIL (g): retipărirea PICATĂ a închis MODIFICAREA: %',
      (select status || '/' || coalesce(error_code, '') from public.kitchen_tickets where id = v_chg);
  end if;
  v_r := public.bridge_claim_ticket('kc333_secret_1', v_chg);
  if (v_r ->> 'claimed')::boolean is distinct from false or v_r ->> 'reason' is distinct from 'earlier_ticket_error' then
    raise exception 'KC20 FAIL (g): MODIFICAREA nu mai e ținută de originalul în error: %', v_r;
  end if;
  if public.kitchen_ticket_retry(v_orig) is distinct from jsonb_build_object('ok', true) then
    raise exception 'KC20 SETUP (g): retry-ul originalului a fost refuzat';
  end if;
  if (public.bridge_claim_ticket('kc333_secret_1', v_orig) ->> 'claimed')::boolean is not true then
    raise exception 'KC20 SETUP (g): claim-ul originalului retrimis a fost respins';
  end if;
  perform public.bridge_confirm_ticket('kc333_secret_1', v_orig, true);
  if (public.bridge_claim_ticket('kc333_secret_1', v_chg) ->> 'claimed')::boolean is not true then
    raise exception 'KC20 FAIL (g): după retry + tipărirea originalului, MODIFICAREA nu se revendică';
  end if;
  perform public.bridge_confirm_ticket('kc333_secret_1', v_chg, true);
  if (select status from public.kitchen_tickets where id = v_chg) is distinct from 'success' then
    raise exception 'KC20 FAIL (g): MODIFICAREA nu s-a tipărit';
  end if;
  -- (h) intercalarea din a cincea rundă a recenziei: original în error,
  --     MODIFICARE ținută, retipărire `sent`; adminul retrimite ORIGINALUL și
  --     alt bridge încearcă să-l tipărească. Cât retipărirea e în zbor, nici
  --     originalul retrimis, nici MODIFICAREA nu se revendică
  --     (`reprint_in_flight`) și nu intră în lot; retipărirea REUȘITĂ le închide
  --     pe amândouă SUPERSEDED_BY_REPRINT (MODIFICAREA nerevendicată niciodată,
  --     un singur `success`); retipărirea PICATĂ le eliberează (originalul,
  --     apoi MODIFICAREA). Control pozitiv: o retipărire `sent` AGĂȚATĂ (>2 min)
  --     nu ține; o retipărire `pending` peste un original `pending` se
  --     revendică prima (fără blocaj reciproc). [PICĂ: fără
  --     kitchen_ticket_held_by_reprint la claim — originalul retrimis se
  --     tipărește și MODIFICAREA devine revendicabilă peste retipărirea în zbor
  --     (diferența tipărită de două ori); fără scutirea `e` din gate —
  --     retipărirea peste un original `pending` refuzată pentru totdeauna;
  --     fără plafonul de 2 minute — retipărirea agățată ține munca]
  update public.kitchen_tickets set status = 'cancelled' where status = 'pending';
  -- (h1) retipărirea reușește.
  v_oid := pg_temp.kc_order();
  select id into v_orig from public.kitchen_tickets where order_id = v_oid;
  perform public.bridge_claim_ticket('kc333_secret_1', v_orig);
  perform public.bridge_confirm_ticket('kc333_secret_1', v_orig, false, 'PRINTER_UNREACHABLE', 'ECONNREFUSED');
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
  select id into v_chg from public.kitchen_tickets where order_id = v_oid and status = 'pending';
  if v_chg is null then
    raise exception 'KC20 SETUP (h1): MODIFICAREA lipsește';
  end if;
  v_rp := (public.kitchen_ticket_reprint(v_oid) ->> 'ticket_id')::uuid;
  if (public.bridge_claim_ticket('kc333_secret_1', v_rp) ->> 'claimed')::boolean is not true then
    raise exception 'KC20 SETUP (h1): claim-ul retipăririi a fost respins';
  end if;
  if public.kitchen_ticket_retry(v_orig) is distinct from jsonb_build_object('ok', true) then
    raise exception 'KC20 SETUP (h1): retry-ul originalului a fost refuzat';
  end if;
  -- Alt bridge: claim pe originalul retrimis (și, dacă trece, tipărirea lui).
  v_q := public.bridge_claim_ticket('kc333_secret_1', v_orig);
  if (v_q ->> 'claimed')::boolean then
    perform public.bridge_confirm_ticket('kc333_secret_1', v_orig, true);
  end if;
  v_r := public.bridge_claim_ticket('kc333_secret_1', v_chg);
  if (v_r ->> 'claimed')::boolean is distinct from false
     or (select status from public.kitchen_tickets where id = v_chg) is distinct from 'pending' then
    raise exception 'KC20 FAIL (h1): MODIFICAREA revendicată cât retipărirea e în zbor (diferența de două ori): %', v_r;
  end if;
  if v_r ->> 'reason' is distinct from 'reprint_in_flight' then
    raise exception 'KC20 FAIL (h1): motivul refuzului MODIFICĂRII = % (aștept reprint_in_flight)', v_r;
  end if;
  if (v_q ->> 'claimed')::boolean is distinct from false or v_q ->> 'reason' is distinct from 'reprint_in_flight' then
    raise exception 'KC20 FAIL (h1): originalul retrimis revendicat peste retipărirea în zbor: %', v_q;
  end if;
  if exists (select 1 from jsonb_array_elements(public.bridge_get_pending_tickets('kc333_secret_1', 20)) x
              where (x ->> 'order_id')::uuid = v_oid) then
    raise exception 'KC20 FAIL (h1): lotul bridge-ului livrează tichete ținute de retipărirea în zbor';
  end if;
  perform public.bridge_confirm_ticket('kc333_secret_1', v_rp, true);
  if (select count(*) from public.kitchen_tickets
       where id in (v_orig, v_chg) and status = 'cancelled' and error_code = 'SUPERSEDED_BY_REPRINT'
         and claimed_at is null) <> 2 then
    raise exception 'KC20 FAIL (h1): după retipărirea reușită originalul retrimis + MODIFICAREA = % / % (aștept SUPERSEDED_BY_REPRINT, nerevendicate)',
      (select status || '/' || coalesce(error_code, '') from public.kitchen_tickets where id = v_orig),
      (select status || '/' || coalesce(error_code, '') from public.kitchen_tickets where id = v_chg);
  end if;
  if (select count(*) from public.kitchen_tickets where order_id = v_oid and status = 'success') <> 1 then
    raise exception 'KC20 FAIL (h1): tichete tipărite pe comandă = % (aștept doar retipărirea)',
      (select count(*) from public.kitchen_tickets where order_id = v_oid and status = 'success');
  end if;
  -- (h2) retipărirea pică → recuperarea: originalul retrimis, apoi MODIFICAREA.
  v_oid := pg_temp.kc_order();
  select id into v_orig from public.kitchen_tickets where order_id = v_oid;
  perform public.bridge_claim_ticket('kc333_secret_1', v_orig);
  perform public.bridge_confirm_ticket('kc333_secret_1', v_orig, false, 'PRINTER_UNREACHABLE', 'ECONNREFUSED');
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
  select id into v_chg from public.kitchen_tickets where order_id = v_oid and status = 'pending';
  v_rp := (public.kitchen_ticket_reprint(v_oid) ->> 'ticket_id')::uuid;
  if v_chg is null
     or (public.bridge_claim_ticket('kc333_secret_1', v_rp) ->> 'claimed')::boolean is not true
     or public.kitchen_ticket_retry(v_orig) is distinct from jsonb_build_object('ok', true) then
    raise exception 'KC20 SETUP (h2): MODIFICARE / claim-ul retipăririi / retry-ul originalului';
  end if;
  v_r := public.bridge_claim_ticket('kc333_secret_1', v_orig);
  if (v_r ->> 'claimed')::boolean is distinct from false or v_r ->> 'reason' is distinct from 'reprint_in_flight' then
    raise exception 'KC20 FAIL (h2): originalul retrimis revendicat peste retipărirea în zbor: %', v_r;
  end if;
  perform public.bridge_confirm_ticket('kc333_secret_1', v_rp, false, 'PRINTER_UNREACHABLE', 'ECONNREFUSED');
  if (select status from public.kitchen_tickets where id = v_chg) is distinct from 'pending' then
    raise exception 'KC20 FAIL (h2): retipărirea PICATĂ a închis MODIFICAREA';
  end if;
  if (public.bridge_claim_ticket('kc333_secret_1', v_orig) ->> 'claimed')::boolean is not true then
    raise exception 'KC20 FAIL (h2): după retipărirea picată, originalul retrimis nu se revendică';
  end if;
  perform public.bridge_confirm_ticket('kc333_secret_1', v_orig, true);
  if (public.bridge_claim_ticket('kc333_secret_1', v_chg) ->> 'claimed')::boolean is not true then
    raise exception 'KC20 FAIL (h2): după retipărirea picată + originalul tipărit, MODIFICAREA nu se revendică';
  end if;
  -- (h3) control: o retipărire `sent` AGĂȚATĂ (>2 min) nu mai ține munca.
  v_oid := pg_temp.kc_order();
  select id into v_orig from public.kitchen_tickets where order_id = v_oid;
  perform public.bridge_claim_ticket('kc333_secret_1', v_orig);
  perform public.bridge_confirm_ticket('kc333_secret_1', v_orig, false, 'PRINTER_UNREACHABLE', 'ECONNREFUSED');
  v_rp := (public.kitchen_ticket_reprint(v_oid) ->> 'ticket_id')::uuid;
  if (public.bridge_claim_ticket('kc333_secret_1', v_rp) ->> 'claimed')::boolean is not true
     or public.kitchen_ticket_retry(v_orig) is distinct from jsonb_build_object('ok', true) then
    raise exception 'KC20 SETUP (h3): claim-ul retipăririi / retry-ul originalului';
  end if;
  update public.kitchen_tickets set claimed_at = now() - interval '3 minutes' where id = v_rp;
  v_r := public.bridge_claim_ticket('kc333_secret_1', v_orig);
  if (v_r ->> 'claimed')::boolean is not true then
    raise exception 'KC20 FAIL (h3): o retipărire `sent` agățată (>2 min) ține originalul retrimis: %', v_r;
  end if;
  -- (h4) retipărire `pending` peste un original `pending` (bridge offline):
  --      lotul = doar retipărirea, ea se revendică prima, originalul o așteaptă
  --      și, la succesul ei, e închis — nimic tipărit de două ori.
  v_oid := pg_temp.kc_order();
  select id into v_orig from public.kitchen_tickets where order_id = v_oid;
  v_rp := (public.kitchen_ticket_reprint(v_oid) ->> 'ticket_id')::uuid;
  select jsonb_agg(x ->> 'id') into v_q
    from jsonb_array_elements(public.bridge_get_pending_tickets('kc333_secret_1', 20)) x
   where (x ->> 'order_id')::uuid = v_oid;
  if v_q is distinct from jsonb_build_array(v_rp::text) then
    raise exception 'KC20 FAIL (h4): lotul comenzii = % (aștept doar retipărirea %)', v_q, v_rp;
  end if;
  v_r := public.bridge_claim_ticket('kc333_secret_1', v_orig);
  if (v_r ->> 'claimed')::boolean is distinct from false or v_r ->> 'reason' is distinct from 'reprint_in_flight' then
    raise exception 'KC20 FAIL (h4): originalul revendicat peste retipărirea în așteptare: %', v_r;
  end if;
  v_r := public.bridge_claim_ticket('kc333_secret_1', v_rp);
  if (v_r ->> 'claimed')::boolean is not true then
    raise exception 'KC20 FAIL (h4): retipărirea peste un original pending e refuzată (blocaj reciproc): %', v_r;
  end if;
  perform public.bridge_confirm_ticket('kc333_secret_1', v_rp, true);
  if not exists (select 1 from public.kitchen_tickets where id = v_orig
                  and status = 'cancelled' and error_code = 'SUPERSEDED_BY_REPRINT') then
    raise exception 'KC20 FAIL (h4): originalul netipărit acoperit de retipărire = %',
      (select status || '/' || coalesce(error_code, '') from public.kitchen_tickets where id = v_orig);
  end if;
  raise notice 'KC20 PASS: un tichet anterior în error ține munca nouă; retry / cancel / retipărire / BRIDGE_TIMEOUT / ANULAT / retipărire-sau-ANULAT în error; retipărirea picată nu pierde diferența; retipărirea în zbor ține munca mai veche (fără dublură, cu recuperare)';
end $$;

-- ── KC21: retipărirea se serializează după editare (lacătul comenzii) ───────
do $$
declare
  c_rpr constant regprocedure := 'public.kitchen_ticket_reprint(uuid)'::regprocedure;
  c_lck constant text := 'perform 1 from public.orders where id = p_order_id for update';
  c_bld constant text := 'build_kitchen_ticket_payload(p_order_id, true)';
  v_src text; v_oid uuid; v_orig uuid; v_chg uuid; v_rp uuid;
  v_rp_row record; v_chg_seq bigint;
begin
  -- (a) structural: lacătul există, după gate-ul de membru, înaintea builder-ului.
  select prosrc into v_src from pg_proc where oid = c_rpr;
  if position(c_lck in v_src) = 0 then
    raise exception 'KC21 FAIL (a): kitchen_ticket_reprint nu ia lacătul comenzii (for update)';
  end if;
  if position(c_bld in v_src) = 0 or position(c_lck in v_src) > position(c_bld in v_src) then
    raise exception 'KC21 FAIL (a): lacătul comenzii nu precede builder-ul retipăririi';
  end if;
  if position('is_member(v_rid)' in v_src) = 0 or position('is_member(v_rid)' in v_src) > position(c_lck in v_src) then
    raise exception 'KC21 FAIL (a): lacătul e luat înaintea gate-ului de membru (un ne-membru ar ține comanda)';
  end if;
  if has_function_privilege('anon', c_rpr, 'execute') or not has_function_privilege('authenticated', c_rpr, 'execute') then
    raise exception 'KC21 FAIL (a): ACL-ul lui kitchen_ticket_reprint (anon NU, authenticated DA)';
  end if;

  -- (b) o sesiune: editarea comisă e în retipărire.
  update public.kitchen_tickets set status = 'cancelled' where status = 'pending';
  v_oid := pg_temp.kc_order();
  select id into v_orig from public.kitchen_tickets where order_id = v_oid;
  perform pg_temp.kc_print(v_oid);
  if position('Cola EO' in (select payload from public.kitchen_tickets where id = v_orig)) > 0 then
    raise exception 'KC21 SETUP: originalul conține deja Cola (verificarea n-ar discrimina)';
  end if;
  perform public.update_order_items(v_oid, pg_temp.kc_keep(v_oid)
    || jsonb_build_array(jsonb_build_object('product_id', '333d0000-0000-4000-8000-000000000002', 'quantity', 1)), null);
  select id, queue_seq into v_chg, v_chg_seq from public.kitchen_tickets
   where order_id = v_oid and status = 'pending' and not is_reprint;
  if v_chg is null then
    raise exception 'KC21 SETUP: MODIFICAREA lipsește';
  end if;
  v_rp := (public.kitchen_ticket_reprint(v_oid) ->> 'ticket_id')::uuid;
  select payload, kitchen_lines, queue_seq into v_rp_row from public.kitchen_tickets where id = v_rp;
  if position('Cola EO' in v_rp_row.payload) = 0 then
    raise exception 'KC21 FAIL (b): payload-ul retipăririi fără editarea comisă: %', v_rp_row.payload;
  end if;
  if not exists (select 1 from jsonb_array_elements(v_rp_row.kitchen_lines) l
                  where l ->> 'product_id' = '333d0000-0000-4000-8000-000000000002') then
    raise exception 'KC21 FAIL (b): kitchen_lines al retipăririi fără editarea comisă: %', v_rp_row.kitchen_lines;
  end if;
  if v_rp_row.queue_seq <= v_chg_seq then
    raise exception 'KC21 FAIL (b): retipărirea (%) nu vine după MODIFICARE (%)', v_rp_row.queue_seq, v_chg_seq;
  end if;
  -- Retipărirea tipărită acoperă MODIFICAREA (pe care o CONȚINE) → închisă.
  if (public.bridge_claim_ticket('kc333_secret_1', v_rp) ->> 'claimed')::boolean is not true then
    raise exception 'KC21 SETUP: claim-ul retipăririi a fost respins';
  end if;
  perform public.bridge_confirm_ticket('kc333_secret_1', v_rp, true);
  if not exists (select 1 from public.kitchen_tickets where id = v_chg
                  and status = 'cancelled' and error_code = 'SUPERSEDED_BY_REPRINT') then
    raise exception 'KC21 FAIL (b): MODIFICAREA acoperită de retipărire = %',
      (select status || '/' || coalesce(error_code, '') from public.kitchen_tickets where id = v_chg);
  end if;
  raise notice 'KC21 PASS: retipărirea ia lacătul comenzii înaintea payload-ului; editarea comisă e în retipărire, care o acoperă';
end $$;

rollback;
