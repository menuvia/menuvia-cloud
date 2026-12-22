-- ═══════════════════════════════════════════════════════════════════
-- Migration 333: tichet de MODIFICARE și de ANULARE la imprimanta
-- bucătăriei (lotul C3c, Partea III audit nov 2026, C3 Bucătărie)
-- ─────────────────────────────────────────────────────────────────────
-- PROBLEMA: tichetul de bucătărie (227) se pune în coadă DOAR la INSERT-ul
-- comenzii (`trg_enqueue_kitchen_ticket`, after insert, un tichet per
-- comandă). Pe hârtie nu iese NIMIC când:
--   (a) ospătarul EDITEAZĂ comanda (`update_order_items` — adaugă un desert pe
--       o masă servită, scoate o porție, schimbă o opțiune): singura cale era
--       „Retipărește la bucătărie”, care tipărește TOATĂ comanda cu antetul
--       REPRINT, deci bucătarul nu știe ce e nou și poate găti dublu;
--   (b) comanda e ANULATĂ cât bucătăria încă o gătește: tichetul tipărit rămâne
--       pe șină, nimic nu-i spune bucătarului să se oprească — iar un tichet
--       încă NEtipărit (bridge offline) ieșea mai târziu pentru o comandă
--       deja anulată.
-- CLAUDE.md consemna (a) ca rezidual „NEadresat, fără lot” (O3a/O3b, L8c).
--
-- REMEDIUL (tichete NEfiscale — nu ating `pending_receipts`, gate-ul fiscal
-- 133 sau lanțul Plan 3; hârtie, nu bani):
--   §1 `build_kitchen_ticket_change_payload(order_id, old_lines, kind)` —
--      builder nou, pornit din `build_kitchen_ticket_payload` (227→316→329):
--      aceeași linie de sursă (PICKUP / OSPATAR · MASA: / MASA:), aceleași
--      etichete în cele 7 limbi ale lui 329, ASCII, ora pe fusul localului
--      (`restaurant_time_zone`, 324 — o dată, în variabilă) — dar ora e
--      MOMENTUL schimbării (now()), nu al comenzii, iar corpul are DOAR liniile
--      schimbate: `+Nx` (de gătit în plus) apoi `-Nx` (nu mai trebuie).
--        kind = 'change' → antet „*** MODIFICARE ***” (7 limbi), diferența
--          multiset dintre instantaneu și liniile de acum; NULL dacă nu s-a
--          schimbat nimic pentru bucătărie (doar prețul / ordinea liniilor);
--        kind = 'cancel' → antet „*** ANULAT ***” (7 limbi), toate liniile cu
--          `-Nx`, fără nota comenzii.
--      Cheia unei linii = produsul (id; numele doar pe rândurile fără produs)
--      + opțiunile + extra-urile (id-uri SORTATE — ordinea din JSON nu contează)
--      + nota liniei. Deci: un produs redenumit între comandă și editare NU
--      apare ca „-vechi +nou”; unitățile adăugate la prețul de azi (linie
--      separată, 320) apar ca `+1x`, nu ca o linie nouă întreagă.
--   §2 `update_order_items` (lanț 079→…→192→313→320→**333**, aceeași
--      semnătură → `create or replace`) = corpul 320 VERBATIM + trei schimbări:
--        (i)   variabila `v_kt_payload`;
--        (ii)  `v_old_lines` (instantaneul de dinainte de DELETE) poartă și
--              `product_name_snapshot` + `notes` (cheile citite de 320 rămân);
--        (iii) un bloc FINAL exception-wrapped: featurea `kitchen_tickets` +
--              o imprimantă + comanda are deja un tichet ne-anulat → tichetul
--              de MODIFICARE. Un eșec = `raise warning`, editarea trece.
--      Toate invariantele 320 rămân (EO1–EO7, plafonul 20/99, scutirea 130,
--      Happy Hour prin `public_happy_hour_now`, lock-ul optimist 40001,
--      `for update`, plăți parțiale, rezumatul de audit, forma răspunsului).
--   §3 `trg_kitchen_ticket_on_cancel` — AFTER UPDATE OF status pe `orders`,
--      WHEN intrarea în `cancelled`; funcția `enqueue_kitchen_cancel_ticket()`
--      (DEFINER `public, pg_temp`, catch-all `raise warning` — un tichet eșuat
--      NU avortează niciodată anularea):
--        (1) tichetele comenzii încă `pending` (netipărite) → `cancelled`
--            (`error_code = ORDER_CANCELLED`). Race-safe cu bridge-ul: claim-ul
--            (227) cere `status = 'pending'` sub lacăt de rând, iar bridge-ul
--            tipărește DOAR după un claim reușit (menuvia-bridge.js) — ori l-a
--            revendicat întâi (→ `sent`, intră la (2)), ori claim-ul lui dă
--            {claimed:false} și nu tipărește nimic;
--        (2) tichetul ANULAT, doar dacă: comanda venea din new/confirmed/
--            preparing (bucătăria o putea găti încă) SAU din ready/served cu
--            un tichet de lucru (nu retipărire) ajuns la bridge DUPĂ momentul
--            terminării (`least(ready_at, served_at)`; „ajuns” = `claimed_at`)
--            — update_order_items acceptă ready/served, deci un produs adăugat
--            la o masă servită iese ca MODIFICARE și trebuie oprit (recenzia
--            C3c) —, anularea e făcută de un
--            OM (`auth.uid()` ne-NULL — janitorul 288, `expire_stale_orders` pe
--            pg_cron fără JWT, ar fi tipărit un ANULAT pentru fiecare comandă
--            uitată, la ore distanță), featurea + imprimanta există și un
--            tichet al comenzii a ajuns la bridge (`sent` / `success` / `error`
--            — `error` include BRIDGE_TIMEOUT, posibil tipărit; hârtie în plus
--            e inofensivă, un bucătar care gătește o comandă anulată nu).
--        Liniile de pe ANULAT = `kitchen_lines` al ultimului tichet ajuns la
--        bridge (ce a PRIMIT bucătăria), nu comanda de acum.
--   §3b-d (recenzia CodeRabbit pe #401): coloanele `is_cancellation` +
--      `kitchen_lines` pe `kitchen_tickets` (§0b; `kitchen_lines` completat de
--      `trg_kitchen_tickets_lines`, BEFORE INSERT, catch-all); `bridge_claim_ticket`
--      (227→333) nu revendică un tichet cât unul MAI VECHI al aceleiași comenzi
--      e `pending`, `sent` revendicat în ultimele 2 minute sau în `error` (un
--      original/o modificare pe care bucătăria nu l-a primit — o diferență
--      peste el n-are sens; vezi `kitchen_ticket_held_by_error`); două
--      bridge-uri nu mai tipăresc MODIFICAREA înaintea originalului, iar un
--      `sent` agățat nu mai ține munca nouă până la janitor;
--      `kitchen_ticket_retry` (227→333) refuză (`order_cancelled`) orice tichet
--      al unei comenzi anulate în afară de ANULAT. Ordinea cozii e `queue_seq`
--      (§0c, secvență atribuită la INSERT, sub lacătul comenzii), folosită de
--      `bridge_get_pending_tickets` (247→333) și de claim; ANULAT fără
--      instantaneu iese GENERIC (fără linii).
--   §3e `kitchen_ticket_reprint` (227→333, aceeași semnătură/ACL) ia lacătul
--      comenzii (`for update`, ca update_order_items) ÎNAINTE de payload: o
--      retipărire concurentă cu o editare NEcomisă nu mai citește liniile vechi
--      și nu mai închide MODIFICAREA SUPERSEDED_BY_REPRINT fără s-o conțină.
--
-- SUPRAFAȚA: cele trei funcții noi DEFINER sunt `public, pg_temp`, cu EXECUTE
-- revocat de la public, anon, authenticated ȘI service_role (default privileges
-- pe Supabase acordă implicit — CJ9): le cheamă doar `update_order_items` și
-- trigger-ele, ca proprietar (RP13 pentru funcțiile de trigger, AH1).
-- `kitchen_ticket_held_by_error` e INVOKER (o cheamă doar funcțiile DEFINER
-- ale cozii, ca proprietar), cu EXECUTE revocat la fel.
-- `bridge_claim_ticket`/`kitchen_ticket_retry`/`bridge_get_pending_tickets` își
-- păstrează ACL-ul din 227/247. Builder-ul
-- are proprietarul lui `restaurant_time_zone` (altfel 42501, înghițit TĂCUT de
-- catch-all — capcana 329 (h)). ACL-ul lui `update_order_items` e neschimbat
-- (instantaneu înainte/după, asertat) și re-afirmat ca în 313.
--
-- ORDINEA: după 320 (corpul) și 329 (etichetele + fusul — precondiții
-- asertate). O re-aplicare ULTERIOARĂ a lui 320 ar scoate tăcut tichetul de
-- modificare (capcana 290/296) — 320 nu se re-aplică după 333.
-- Teste permanente: tests/sql/auto/333_kitchen_change_tickets.sql (KC0–KC21).
-- ═══════════════════════════════════════════════════════════════════

begin;

set local lock_timeout = '10s';
set local statement_timeout = '120s';

-- ── §0. Precondiții + instantaneul ACL al lui update_order_items ────
do $$
begin
  if to_regprocedure('public.restaurant_time_zone(uuid)') is null then
    raise exception 'mig 333: lipsește public.restaurant_time_zone(uuid) — aplică întâi mig 324';
  end if;
  if to_regprocedure('public.build_kitchen_ticket_payload(uuid, boolean)') is null
     or position('restaurant_language' in (select prosrc from pg_proc
          where oid = 'public.build_kitchen_ticket_payload(uuid, boolean)'::regprocedure)) = 0 then
    raise exception 'mig 333: lipsește build_kitchen_ticket_payload din mig 329 (etichetele în limba localului)';
  end if;
  if to_regprocedure('public.update_order_items(uuid, jsonb, numeric)') is null
     or position('v_same_config' in (select prosrc from pg_proc
          where oid = 'public.update_order_items(uuid, jsonb, numeric)'::regprocedure)) = 0 then
    raise exception 'mig 333: update_order_items nu e cel din mig 320 — aplică întâi mig 320';
  end if;
  if to_regclass('public.kitchen_tickets') is null then
    raise exception 'mig 333: lipsește public.kitchen_tickets (mig 227)';
  end if;
end $$;

create temp table m333_acl_before on commit drop as
select p.oid,
       pg_get_userbyid(p.proowner) as owner,
       coalesce(array_to_string(array(select x::text from unnest(p.proacl) x order by x::text collate "C"), ','), '<implicit>') as acl
  from pg_proc p
 where p.oid = 'public.update_order_items(uuid, jsonb, numeric)'::regprocedure;

-- ── §0b. Două coloane noi pe kitchen_tickets (recenzia CodeRabbit pe #401) ──
--   `is_cancellation` — marchează tichetul ANULAT: pe o comandă anulată e
--     SINGURUL tichet pe care kitchen_ticket_retry îl mai pune în coadă (altfel
--     „Reîncearcă” retipărea munca unei comenzi anulate). Payload-ul e în 7
--     limbi, deci un marcaj pe text ar fi fost fragil.
--   `kitchen_lines` — liniile comenzii pe care le reflectă tichetul (forma
--     builder-ului: product_id, product_name_snapshot, quantity,
--     selected_modifiers, extras_added, notes), completate de
--     `trg_kitchen_tickets_lines` la INSERT. ANULAT se construiește din ele
--     (ce a PRIMIT bucătăria), nu din comanda de acum.
alter table public.kitchen_tickets
  add column if not exists is_cancellation boolean not null default false,
  add column if not exists kitchen_lines   jsonb;

-- ── §0c. `queue_seq` — ordinea cozii (recenzia CodeRabbit pe #401, a doua rundă) ──
-- `clock_timestamp()` NU e strict monoton: ceasul sistemului poate fi dat
-- înapoi (NTP) și două apeluri pot întoarce aceeași valoare, iar coada (247)
-- ordona DOAR pe `created_at`, fără departajare. Ordinea cozii e acum o
-- SECVENȚĂ, atribuită la INSERT (implicit `nextval`): tichetele de MODIFICARE
-- și ANULAT se inserează sub lacătul comenzii (update_order_items /
-- advance_order țin `for update`), deci ordinea `nextval` = ordinea
-- schimbărilor. `queue_seq` decide selecția și ordinea răspunsului din
-- `bridge_get_pending_tickets` ȘI comparația „tichet mai vechi” din
-- `bridge_claim_ticket` (§3c); `created_at` rămâne doar informativ.
-- Rândurile existente primesc numere în ordinea veche (created_at, id).
--
-- Concurența reală (recenzia CodeRabbit pe c2e9b60) cere DOUĂ sesiuni, iar
-- suita KC rulează într-o singură tranzacție cu rollback — o fixtură COMISĂ
-- (cerută de dblink) ar rămâne în baza partajată a CI-ului la un eșec la
-- mijloc. Ca la mig 273/282, s-a verificat MANUAL, cu două sesiuni psql
-- concurente pe replay-ul local (`KEEP=1 bash scripts/verify-migrations-local.sh`,
-- PG 16; fixtura KC comisă, comanda cu originalul tipărit). Procedura: A face
-- `begin` PRIMA (now() = 08:58:10.162), doarme 1 s; B face `begin` la +0,4 s,
-- cheamă update_order_items (+Cola) și ține lacătul comenzii 2 s; A cheamă
-- update_order_items (+Pizza) la 08:58:11.164 și se BLOCHEAZĂ; B comite la
-- 08:58:12.587, A primește lacătul (08:58:12.612) și comite. Rezultat cu
-- `nextval`: B queue_seq 4, A queue_seq 5; coada bridge-ului dă [B, A], iar
-- claim-ul lui A cât B e `pending` → `earlier_ticket_open`. MUTAȚIA
-- (`queue_seq` implicit = microsecundele lui now(), adică startul
-- tranzacției): A 1796547505243844 < B 1796547505646759 → coada dă [A, B] și
-- claim-ul lui A reușește peste B — ordinea startului de tranzacție, nu a
-- lacătului. Default-ul `nextval` restabilit după.
create sequence if not exists public.kitchen_tickets_queue_seq as bigint;
alter table public.kitchen_tickets add column if not exists queue_seq bigint;
with ordered as (
  select id, row_number() over (order by created_at, id) as rn
    from public.kitchen_tickets
   where queue_seq is null
)
update public.kitchen_tickets kt
   set queue_seq = o.rn + coalesce((select max(queue_seq) from public.kitchen_tickets), 0)
  from ordered o
 where kt.id = o.id;
select setval('public.kitchen_tickets_queue_seq',
              greatest(coalesce((select max(queue_seq) from public.kitchen_tickets), 0), 1),
              (select max(queue_seq) from public.kitchen_tickets) is not null);
alter table public.kitchen_tickets
  alter column queue_seq set default nextval('public.kitchen_tickets_queue_seq'),
  alter column queue_seq set not null;
alter sequence public.kitchen_tickets_queue_seq owned by public.kitchen_tickets.queue_seq;
-- Scriitorii sunt DOAR funcții DEFINER (proprietarul tabelei); clientul n-are
-- INSERT pe coadă (227), deci nici `nextval` (default privileges 047 i-l dau).
revoke all on sequence public.kitchen_tickets_queue_seq from public, anon, authenticated;
create unique index if not exists kitchen_tickets_queue_seq_key
  on public.kitchen_tickets (queue_seq);
-- Coada bridge-ului: rândurile `pending` ale localului, în ordinea cozii.
create index if not exists kitchen_tickets_pending_queue_idx
  on public.kitchen_tickets (restaurant_id, queue_seq) where status = 'pending';
-- Gate-ul de claim: tichetele aceleiași comenzi, în ordinea cozii.
create index if not exists kitchen_tickets_order_queue_idx
  on public.kitchen_tickets (order_id, queue_seq);

-- ── §1. build_kitchen_ticket_change_payload ─────────────────────────
-- p_old_lines: instantaneul liniilor de DINAINTE (kind = 'change'), fie
-- obiectul `v_old_lines` din update_order_items (id → linie), fie un array de
-- linii; fiecare linie: product_id, product_name_snapshot, quantity,
-- selected_modifiers, extras_added, notes. Pe kind = 'cancel' „după” = nimic,
-- iar „înainte” = instantaneul dat (ce a PRIMIT bucătăria — `kitchen_lines` al
-- ultimului tichet ajuns la bridge, recenzia CodeRabbit pe #401). Pe 'cancel'
-- cu instantaneu NULL (tichet dinainte de 333 sau trigger-ul de instantaneu
-- eșuat) NU se mai citesc liniile de acum — pot conține o editare care n-a
-- ajuns niciodată la bucătărie (MODIFICAREA anulată la pasul (1)), deci o
-- listă GREȘITĂ: ANULAT iese GENERIC, fără nicio linie de produs, doar „toată
-- comanda anulată — opriți tot” (în limba localului, ASCII). Întoarce NULL
-- când nu există nicio diferență pentru bucătărie.
create or replace function public.build_kitchen_ticket_change_payload(
  p_order_id  uuid,
  p_old_lines jsonb,
  p_kind      text
) returns text
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_order   record;
  v_lines   text;
  v_tz      text;
  v_change  text;
  v_cancel  text;
  v_pickup  text;
  v_waiter  text;
  v_table   text;
  v_note    text;
  v_stop    text;
  v_snap    boolean;
begin
  if p_kind is null or p_kind not in ('change', 'cancel') then
    raise exception 'build_kitchen_ticket_change_payload: kind % invalid (change | cancel)', p_kind;
  end if;
  if p_kind = 'change'
     and jsonb_typeof(p_old_lines) is distinct from 'object'
     and jsonb_typeof(p_old_lines) is distinct from 'array' then
    raise exception 'build_kitchen_ticket_change_payload: kind change cere instantaneul liniilor (object sau array)';
  end if;
  v_snap := jsonb_typeof(p_old_lines) in ('object', 'array');

  select o.id, o.restaurant_id, o.source, o.notes,
         coalesce(o._table_name_snapshot, t.name) as table_name,
         r.language as restaurant_language
    into v_order
    from public.orders o
    left join public.tables t on t.id = o.table_id
    left join public.restaurants r on r.id = o.restaurant_id
   where o.id = p_order_id;
  if not found then
    raise exception 'build_kitchen_ticket_change_payload: order % not found', p_order_id;
  end if;

  -- Diferența multiset: fiecare linie intră cu semnul ei (înainte = -1,
  -- după = +1), grupată pe cheia de bucătărie; rămân doar cheile cu sumă ≠ 0.
  -- Pe 'cancel' liniile de acum NU intră NICIODATĂ: o editare încă netipărită
  -- (anulată la pasul (1) al trigger-ului) n-a ajuns la bucătărie.
  with prev as (
    select e.value as j
      from jsonb_array_elements(case when jsonb_typeof(p_old_lines) = 'array'
                                     then p_old_lines else '[]'::jsonb end) e
    union all
    select e.value
      from jsonb_each(case when jsonb_typeof(p_old_lines) = 'object'
                           then p_old_lines else '{}'::jsonb end) e
  ),
  cur as (
    select jsonb_build_object(
             'product_id',            oi.product_id,
             'product_name_snapshot', oi.product_name_snapshot,
             'quantity',              oi.quantity,
             'selected_modifiers',    coalesce(oi.selected_modifiers, '[]'::jsonb),
             'extras_added',          coalesce(oi.extras_added, '[]'::jsonb),
             'notes',                 oi.notes) as j
      from public.order_items oi
     where oi.order_id = p_order_id
       and p_kind = 'change'
  ),
  sides as (
    select prev.j, -1 as sgn from prev
    union all
    select cur.j, case when p_kind = 'change' then 1 else -1 end from cur
  ),
  keyed as (
    select s.sgn, s.j,
           greatest(coalesce((s.j ->> 'quantity')::int, 0), 0) as qty,
           concat_ws('|',
             coalesce(nullif(s.j ->> 'product_id', ''), 'n:' || coalesce(s.j ->> 'product_name_snapshot', '')),
             (select coalesce(string_agg(x.mk, ',' order by x.mk collate "C"), '')
                from (select coalesce(nullif(m ->> 'option_id', ''), 'n:' || coalesce(m ->> 'option_name', '')) as mk
                        from jsonb_array_elements(case when jsonb_typeof(s.j -> 'selected_modifiers') = 'array'
                                                       then s.j -> 'selected_modifiers' else '[]'::jsonb end) m) x),
             (select coalesce(string_agg(x.ek, ',' order by x.ek collate "C"), '')
                from (select coalesce(nullif(e ->> 'extra_id', ''), nullif(e ->> 'id', ''),
                                      'n:' || coalesce(nullif(e ->> 'extra_name', ''), e ->> 'name', '')) as ek
                        from jsonb_array_elements(case when jsonb_typeof(s.j -> 'extras_added') = 'array'
                                                       then s.j -> 'extras_added' else '[]'::jsonb end) e) x),
             coalesce(btrim(s.j ->> 'notes'), '')) as k
      from sides s
  ),
  grouped as (
    select keyed.k,
           sum(keyed.sgn * keyed.qty) as d,
           (array_agg(keyed.j) filter (where keyed.sgn = 1))[1]  as j_after,
           (array_agg(keyed.j) filter (where keyed.sgn = -1))[1] as j_before
      from keyed
     group by keyed.k
    having sum(keyed.sgn * keyed.qty) <> 0
  ),
  rendered as (
    -- Linia arată ca pe tichetul nou (227→316→329), cu semnul în față: numele
    -- din partea care contează (după pentru +, înainte pentru -).
    select (g.d < 0) as is_removal,
           (case when g.d > 0 then '+' else '-' end) || abs(g.d) || 'x ' ||
           regexp_replace(coalesce(r.j ->> 'product_name_snapshot', ''), '[\r\n\t]', ' ', 'g') ||
           coalesce((
             select string_agg(e'\n   + ' ||
                      regexp_replace(coalesce(m->>'option_name', ''), '[\r\n\t]', ' ', 'g'), '')
               from jsonb_array_elements(case when jsonb_typeof(r.j -> 'selected_modifiers') = 'array'
                                              then r.j -> 'selected_modifiers' else '[]'::jsonb end) m
              where coalesce(m->>'option_name', '') <> ''
           ), '') ||
           coalesce((
             select string_agg(e'\n   + ' ||
                      regexp_replace(coalesce(nullif(x->>'extra_name', ''), x->>'name', ''),
                                     '[\r\n\t]', ' ', 'g'), '')
               from jsonb_array_elements(case when jsonb_typeof(r.j -> 'extras_added') = 'array'
                                              then r.j -> 'extras_added' else '[]'::jsonb end) x
              where coalesce(nullif(x->>'extra_name', ''), x->>'name', '') <> ''
           ), '') ||
           case when coalesce(btrim(r.j ->> 'notes'), '') <> ''
                then e'\n   >> ' || regexp_replace(r.j ->> 'notes', '[\r\n\t]', ' ', 'g')
                else '' end as line
      from grouped g
      cross join lateral (select case when g.d > 0 then g.j_after else g.j_before end as j) r
  )
  select string_agg(rendered.line, e'\n' order by rendered.is_removal, rendered.line collate "C")
    into v_lines
    from rendered;

  -- ANULAT generic (instantaneu NULL) trece mai departe; altfel, fără
  -- diferență, nimic de tipărit.
  if v_lines is null and not (p_kind = 'cancel' and not coalesce(v_snap, false)) then
    return null;
  end if;

  -- Fusul localului, O SINGURĂ dată (fus invalid → București), ca în 329.
  v_tz := public.restaurant_time_zone(v_order.restaurant_id);

  -- Etichetele în limba de bază a localului — sursa, masa și nota IDENTICE cu
  -- 329 (KC8 le compară cu tichetul nou pe toate limbile); antetele noi. ASCII
  -- pur (imprimanta termică n-are diacritice); NULL / necunoscută → româna.
  case coalesce(v_order.restaurant_language, 'ro')
    when 'en' then
      v_change  := '*** MODIFIED ***';
      v_cancel  := '*** CANCELLED ***';
      v_pickup  := 'PICKUP';
      v_waiter  := 'WAITER';
      v_table   := 'TABLE:';
      v_note    := 'NOTE:';
      v_stop    := 'WHOLE ORDER CANCELLED - STOP ALL ITEMS';
    when 'de' then
      v_change  := '*** AENDERUNG ***';
      v_cancel  := '*** STORNIERT ***';
      v_pickup  := 'ABHOLUNG';
      v_waiter  := 'SERVICE';
      v_table   := 'TISCH:';
      v_note    := 'HINWEIS:';
      v_stop    := 'GESAMTE BESTELLUNG STORNIERT - ALLES STOPPEN';
    when 'fr' then
      v_change  := '*** MODIFICATION ***';
      v_cancel  := '*** ANNULEE ***';
      v_pickup  := 'A EMPORTER';
      v_waiter  := 'SERVEUR';
      v_table   := 'TABLE:';
      v_note    := 'NOTE:';
      v_stop    := 'COMMANDE ENTIERE ANNULEE - TOUT ARRETER';
    when 'it' then
      v_change  := '*** MODIFICA ***';
      v_cancel  := '*** ANNULLATA ***';
      v_pickup  := 'ASPORTO';
      v_waiter  := 'CAMERIERE';
      v_table   := 'TAVOLO:';
      v_note    := 'NOTA:';
      v_stop    := 'ORDINE INTERO ANNULLATO - FERMARE TUTTO';
    when 'hu' then
      v_change  := '*** MODOSITAS ***';
      v_cancel  := '*** TOROLVE ***';
      v_pickup  := 'ELVITEL';
      v_waiter  := 'PINCER';
      v_table   := 'ASZTAL:';
      v_note    := 'MEGJEGYZES:';
      v_stop    := 'A TELJES RENDELES TOROLVE - MINDENT LEALLITANI';
    when 'es' then
      v_change  := '*** MODIFICACION ***';
      v_cancel  := '*** ANULADA ***';
      v_pickup  := 'PARA RECOGER';
      v_waiter  := 'CAMARERO';
      v_table   := 'MESA:';
      v_note    := 'NOTA:';
      v_stop    := 'PEDIDO COMPLETO ANULADO - DETENER TODO';
    else
      v_change  := '*** MODIFICARE ***';
      v_cancel  := '*** ANULAT ***';
      v_pickup  := 'PICKUP';
      v_waiter  := 'OSPATAR';
      v_table   := 'MASA:';
      v_note    := 'NOTE:';
      v_stop    := 'TOATA COMANDA ANULATA - OPRITI TOT';
  end case;

  -- ANULAT generic: fără liniile primite de bucătărie, nicio listă de produse
  -- (una greșită e mai rea decât niciuna), doar ordinul de oprire.
  if v_lines is null then
    v_lines := v_stop;
  end if;

  return case when p_kind = 'cancel' then v_cancel else v_change end
    || e'\n'
    || case v_order.source
         when 'pickup' then v_pickup
         when 'waiter' then v_waiter ||
           case when v_order.table_name is not null then ' · ' || v_table || ' ' ||
             regexp_replace(v_order.table_name, '[\r\n\t]', ' ', 'g') else '' end
         else v_table || ' ' || coalesce(regexp_replace(v_order.table_name, '[\r\n\t]', ' ', 'g'), '-')
       end
    || e'\n'
    || '#' || upper(right(v_order.id::text, 6)) || ' · '
    || to_char(now() at time zone v_tz, 'HH24:MI DD.MM')
    || e'\n------------------------------\n'
    || v_lines
    || e'\n------------------------------'
    || case when p_kind = 'change' and coalesce(btrim(v_order.notes), '') <> ''
            then e'\n' || v_note || ' ' || regexp_replace(v_order.notes, '[\r\n\t]', ' ', 'g')
            else '' end;
end$$;

-- Helper intern: îl cheamă doar update_order_items și trigger-ul de anulare,
-- ca proprietar. Nicio cale de client și niciun grant implicit (CJ9).
revoke all on function public.build_kitchen_ticket_change_payload(uuid, jsonb, text)
  from public, anon, authenticated, service_role;

-- ── §2. update_order_items, lanț 079→…→313→320→333 ──────────────────
-- Corpul 320 VERBATIM (review-ul se face pe diff față de 320:101–662) +
-- `v_kt_payload`, numele/nota în `v_old_lines` și blocul final al tichetului
-- de MODIFICARE. Aceeași semnătură → `create or replace`.
create or replace function public.update_order_items(
  p_order_id       uuid,
  p_items          jsonb,
  p_expected_total numeric default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller_uid    uuid := auth.uid();
  v_order         public.orders%rowtype;
  v_role          text;
  v_item          jsonb;
  v_product       record;
  v_option_ids    uuid[];
  v_extra_ids     uuid[];
  v_valid_count   integer;
  v_unit_price    numeric(10,2);
  v_options_delta numeric(10,2);
  v_options_json  jsonb;
  v_extras_delta  numeric(10,2);
  v_extras_json   jsonb;
  v_extras_count  integer;
  v_preserved     jsonb;
  v_used          boolean[];
  v_pcount        integer;
  v_idx           integer;
  v_match_idx     integer;
  v_item_total    numeric(10,2);
  v_item_qty      integer;
  v_item_notes    text;
  v_payments_sum  numeric(10,2);
  v_items_count   integer;
  v_was_happy_hour boolean := false;
  v_hh_rule       record;
  v_hh_subtotal   numeric(10,2);
  v_hh_discount   numeric(10,2);
  v_hh_best_disc  numeric(10,2) := 0;
  v_hh_best_name  text;
  v_new_subtotal  numeric(10,2);
  v_old_items     jsonb;
  v_new_items     jsonb;
  v_old_total     numeric(10,2);
  v_group_name    text;
  v_group_min     int;
  v_old_qty       jsonb;
  v_kept_qty      jsonb := '{}'::jsonb;
  v_old_n         integer;
  v_new_n         integer;
  -- mig 320: liniile vechi după id, modul strict și instantaneul liniei-sursă.
  v_old_lines     jsonb;
  v_strict        boolean;
  v_src           jsonb;
  v_src_ids       uuid[] := '{}';
  v_qty_cap       integer;
  v_same_config   boolean;
  v_unavailable   boolean;
  v_kept_part     integer;
  v_new_part      integer;
  v_k_unit        numeric(10,2);
  v_k_opts_json   jsonb;
  v_k_opts_delta  numeric(10,2);
  v_k_extras_json jsonb;
  v_k_extras_delta numeric(10,2);
  -- mig 333: tichetul de MODIFICARE pentru bucătărie (doar diferențele).
  v_kt_payload    text;
begin
  if v_caller_uid is null then
    raise exception 'update_order_items: authentication required';
  end if;

  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'update_order_items: order % not found', p_order_id;
  end if;
  v_old_total := v_order.total;

  -- OPTIMISTIC LOCK: comanda nu s-a schimbat de la deschiderea sheet-ului
  if p_expected_total is not null and v_order.total <> p_expected_total then
    raise exception
      'update_order_items: comanda a fost modificată între timp (total %, așteptat %). Redeschide comanda și încearcă din nou.',
      v_order.total, p_expected_total
      using errcode = '40001';
  end if;

  select role::text into v_role
  from public.restaurant_memberships
  where restaurant_id = v_order.restaurant_id
    and user_id = v_caller_uid;

  if v_role is null then
    raise exception 'update_order_items: caller is not a member of this restaurant';
  end if;
  if v_role not in ('owner', 'manager', 'waiter') then
    raise exception 'update_order_items: role % cannot edit orders', v_role;
  end if;

  if v_order.status in ('paid', 'cancelled', 'closed') then
    raise exception 'update_order_items: order is % — cannot edit terminal state', v_order.status;
  end if;

  select coalesce(sum(amount), 0) into v_payments_sum
  from public.order_payments
  where order_id = p_order_id;
  if v_payments_sum > 0 then
    raise exception
      'update_order_items: order has partial payments (% lei). Anulează plățile întâi.',
      v_payments_sum;
  end if;

  v_items_count := jsonb_array_length(coalesce(p_items, '[]'::jsonb));
  if v_items_count = 0 then
    raise exception 'update_order_items: items array empty. Pentru anulare folosește advance_order(cancel).';
  end if;
  if v_items_count > 100 then
    raise exception 'update_order_items: too many items (max 100)';
  end if;

  v_was_happy_hour := v_order.discount_reason is not null
    and v_order.discount_reason like '%Happy Hour%';

  select coalesce(jsonb_agg(jsonb_build_object(
           'name', product_name_snapshot,
           'qty',  quantity,
           'total', item_total
         ) order by product_name_snapshot), '[]'::jsonb)
    into v_old_items
    from public.order_items where order_id = p_order_id;

  -- mig 313: cât era DEJA comandat din fiecare produs (sumă pe produs).
  select coalesce(jsonb_object_agg(s.product_id::text, s.q), '{}'::jsonb)
    into v_old_qty
    from (select product_id, sum(quantity)::int as q
            from public.order_items
           where order_id = p_order_id and product_id is not null
           group by product_id) s;

  -- mig 320: liniile vechi DUPĂ ID (instantaneul complet, înainte de DELETE).
  select coalesce(jsonb_object_agg(id::text, jsonb_build_object(
           'product_id',          product_id,
           'quantity',            quantity,
           'unit_price_snapshot', unit_price_snapshot,
           'selected_modifiers',  coalesce(selected_modifiers, '[]'::jsonb),
           'extras_added',        coalesce(extras_added, '[]'::jsonb),
           -- mig 333: numele și nota liniei, pentru tichetul de modificare.
           'product_name_snapshot', product_name_snapshot,
           'notes',               notes)), '{}'::jsonb)
    into v_old_lines
    from public.order_items where order_id = p_order_id;

  -- Modul strict = clientul nou (cel puțin o linie cu source_item_id).
  select exists (
    select 1 from jsonb_array_elements(p_items) x where x ? 'source_item_id'
  ) into v_strict;

  -- M1 (mig 146) — DOAR pentru clientul vechi: extra-urile păstrate pe produs.
  select coalesce(jsonb_agg(jsonb_build_object(
           'product_id', product_id,
           'extras',     coalesce(extras_added, '[]'::jsonb)
         ) order by id), '[]'::jsonb)
    into v_preserved
    from public.order_items where order_id = p_order_id;
  v_pcount := jsonb_array_length(v_preserved);
  v_used   := array_fill(false, array[greatest(v_pcount, 1)]);

  perform set_config('menuvia.skip_item_audit', 'on', true);

  delete from public.order_items where order_id = p_order_id;

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    v_item_qty := (v_item ->> 'quantity')::integer;
    if v_item_qty is null or v_item_qty < 1 then
      raise exception 'update_order_items: invalid quantity (1-%)', case when v_strict then 20 else 99 end
        using errcode = 'P0001', hint = 'invalid_quantity';
    end if;

    select id, restaurant_id, name, price, is_active, is_sold_out, is_draft
    into v_product
    from public.products
    where id = (v_item ->> 'product_id')::uuid;

    if not found then
      raise exception 'update_order_items: product % not found', v_item ->> 'product_id'
        using errcode = 'P0001', hint = 'product_not_found';
    end if;
    if v_product.restaurant_id <> v_order.restaurant_id then
      raise exception 'update_order_items: product does not belong to this restaurant';
    end if;

    -- ── Linia-sursă (mig 320) ──────────────────────────────────────────────
    v_src := null;
    if v_item ? 'source_item_id' and nullif(v_item ->> 'source_item_id', '') is not null then
      v_src := v_old_lines -> (v_item ->> 'source_item_id');
      if v_src is null or (v_src ->> 'product_id') is distinct from v_product.id::text then
        raise exception 'update_order_items: linia sursă nu aparține comenzii sau produsului "%"', v_product.name
          using errcode = 'P0001', hint = 'invalid_source_item';
      end if;
      if (v_item ->> 'source_item_id')::uuid = any (v_src_ids) then
        raise exception 'update_order_items: linia sursă apare de două ori'
          using errcode = 'P0001', hint = 'invalid_source_item';
      end if;
      v_src_ids := v_src_ids || (v_item ->> 'source_item_id')::uuid;
    end if;

    -- ── Plafonul pe linie (recenzia O3a) ───────────────────────────────────
    -- Clientul vechi (fără source_item_id) păstrează plafonul din 313 (1–99):
    -- altfel o comandă cu o linie de 25, scrisă înainte de 320, nu mai putea
    -- fi editată deloc din clientul deja instalat. Clientul nou: 20 pe linie
    -- (ca create_order), dar o linie PĂSTRATĂ își poate ține cantitatea veche
    -- chiar peste 20 — fără excepția asta ar fi trebuit ruptă în două, cu
    -- surplusul re-prețuit la azi.
    v_qty_cap := case
      when not v_strict then 99
      when v_src is not null then greatest(20, coalesce((v_src ->> 'quantity')::int, 0))
      else 20
    end;
    if v_item_qty > v_qty_cap then
      raise exception 'update_order_items: invalid quantity (1-%)', v_qty_cap
        using errcode = 'P0001', hint = 'invalid_quantity';
    end if;

    -- ── Produs indisponibil: rămâne DOAR cantitatea deja comandată (313 → 320:
    -- epuizat, scos din meniu sau ciornă).
    v_unavailable := v_product.is_sold_out is true or not v_product.is_active or v_product.is_draft is true;
    if v_unavailable then
      v_old_n := coalesce((v_old_qty ->> v_product.id::text)::int, 0);
      v_new_n := coalesce((v_kept_qty ->> v_product.id::text)::int, 0) + v_item_qty;
      if v_new_n > v_old_n then
        if v_product.is_sold_out is true then
          raise exception 'update_order_items: produsul "%" este epuizat — poți păstra cel mult cantitatea deja comandată (%)',
            v_product.name, v_old_n
            using errcode = 'P0001', hint = 'product_sold_out';
        else
          raise exception 'update_order_items: produsul "%" nu mai e în meniu — poți păstra cel mult cantitatea deja comandată (%)',
            v_product.name, v_old_n
            using errcode = 'P0001', hint = 'product_inactive';
        end if;
      end if;
      v_kept_qty := jsonb_set(v_kept_qty, array[v_product.id::text], to_jsonb(v_new_n));
    end if;

    v_option_ids := array(
      select (x)::uuid
      from jsonb_array_elements_text(coalesce(v_item -> 'option_ids', '[]'::jsonb)) as x
    );
    if array_length(v_option_ids, 1) <> (
         select count(distinct t.v)
         from jsonb_array_elements_text(coalesce(v_item -> 'option_ids', '[]'::jsonb)) as t(v)
       ) then
      raise exception 'update_order_items: option_ids duplicate pentru produsul "%"', v_product.name
        using errcode = 'P0001', hint = 'duplicate_options';
    end if;

    -- Extra-urile cerute: explicit (`extra_ids`), altfel ale liniei-sursă.
    if v_item ? 'extra_ids' then
      v_extra_ids := array(
        select (x)::uuid from jsonb_array_elements_text(coalesce(v_item -> 'extra_ids', '[]'::jsonb)) as x
      );
      if coalesce(array_length(v_extra_ids, 1), 0) <> (
           select count(distinct t.v)
           from jsonb_array_elements_text(coalesce(v_item -> 'extra_ids', '[]'::jsonb)) as t(v)
         ) then
        raise exception 'update_order_items: extra_ids duplicate pentru produsul "%"', v_product.name
          using errcode = 'P0001', hint = 'duplicate_extras';
      end if;
    elsif v_src is not null then
      v_extra_ids := array(
        select (coalesce(e ->> 'extra_id', e ->> 'id'))::uuid
          from jsonb_array_elements(v_src -> 'extras_added') e
         where coalesce(e ->> 'extra_id', e ->> 'id') is not null
      );
    else
      v_extra_ids := null;  -- clientul vechi / linie nouă fără extra_ids
    end if;

    -- Aceeași configurație ca linia-sursă = aceleași opțiuni ȘI aceleași extra-uri.
    v_same_config := v_src is not null
      and (select coalesce(array_agg(x order by x), '{}') from unnest(v_option_ids) x)
          = (select coalesce(array_agg((m ->> 'option_id')::uuid order by (m ->> 'option_id')::uuid), '{}')
               from jsonb_array_elements(v_src -> 'selected_modifiers') m)
      and (select coalesce(array_agg(x order by x), '{}') from unnest(coalesce(v_extra_ids, '{}')) x)
          = (select coalesce(array_agg((coalesce(e ->> 'extra_id', e ->> 'id'))::uuid
                                       order by (coalesce(e ->> 'extra_id', e ->> 'id'))::uuid), '{}')
               from jsonb_array_elements(v_src -> 'extras_added') e
              where coalesce(e ->> 'extra_id', e ->> 'id') is not null);

    v_kept_part := 0;
    v_new_part  := v_item_qty;
    if v_same_config then
      v_kept_part := least(v_item_qty, (v_src ->> 'quantity')::int);
      v_new_part  := v_item_qty - v_kept_part;
      -- Partea păstrată: prețul, opțiunile și extra-urile din instantaneu.
      v_k_unit        := (v_src ->> 'unit_price_snapshot')::numeric;
      v_k_opts_json   := v_src -> 'selected_modifiers';
      v_k_extras_json := v_src -> 'extras_added';
      select coalesce(sum((m ->> 'price_delta')::numeric), 0) into v_k_opts_delta
        from jsonb_array_elements(v_k_opts_json) m;
      select coalesce(sum((e ->> 'price')::numeric), 0) into v_k_extras_delta
        from jsonb_array_elements(v_k_extras_json) e;
    end if;

    -- ── Partea NOUĂ (linie nouă, configurație schimbată sau unități adăugate):
    -- validare completă pe catalogul de azi, la prețul de azi.
    v_unit_price    := v_product.price;
    v_options_delta := 0;
    v_options_json  := '[]'::jsonb;
    v_extras_delta  := 0;
    v_extras_json   := '[]'::jsonb;
    if v_new_part > 0 then
      if array_length(v_option_ids, 1) > 0 then
        select count(*) into v_valid_count
        from public.modifier_options mo
        join public.modifier_groups mg on mg.id = mo.modifier_group_id
        join public.product_modifier_groups pmg on pmg.modifier_group_id = mg.id
        where mo.id = any(v_option_ids)
          and mo.is_available = true
          and pmg.product_id = v_product.id
          and mg.restaurant_id = v_order.restaurant_id;

        if v_valid_count <> array_length(v_option_ids, 1) then
          raise exception 'update_order_items: invalid options for product "%"', v_product.name
            using errcode = 'P0001', hint = 'invalid_options';
        end if;

        if exists (
          select 1
          from public.modifier_options mo
          join public.modifier_groups mg on mg.id = mo.modifier_group_id
          join public.product_modifier_groups pmg on pmg.modifier_group_id = mg.id
          where mo.id = any(v_option_ids)
            and mo.is_available = true
            and pmg.product_id = v_product.id
            and mg.restaurant_id = v_order.restaurant_id
          group by mg.id, mg.selection_type, mg.max_select
          having count(*) > coalesce(
                   case when mg.selection_type = 'single' then 1 else mg.max_select end,
                   2147483647)
        ) then
          raise exception 'update_order_items: prea multe opțiuni selectate într-un grup pentru produsul "%"', v_product.name
            using errcode = 'P0001', hint = 'too_many_in_group';
        end if;

        select
          coalesce(sum(mo.price_delta), 0),
          coalesce(jsonb_agg(jsonb_build_object(
            'group_id',    mg.id,
            'group_name',  mg.name,
            'option_id',   mo.id,
            'option_name', mo.name,
            'price_delta', mo.price_delta
          )), '[]'::jsonb)
        into v_options_delta, v_options_json
        from public.modifier_options mo
        join public.modifier_groups mg on mg.id = mo.modifier_group_id
        where mo.id = any(v_option_ids);
      end if;

      -- MINIM pe grup (mig 192), paritate create_order.
      v_group_name := null;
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
            from public.modifier_options mo
           where mo.modifier_group_id = mg.id
             and mo.id = any(v_option_ids)
             and mo.is_available = true
        ) sel on true
       where pmg.product_id = v_product.id
         and mg.restaurant_id = v_order.restaurant_id
         and (mg.is_required or mg.min_select > 0)
         and sel.cnt < least(
               greatest(mg.min_select, case when mg.is_required then 1 else 0 end),
               case when mg.selection_type = 'single' then 1 else 32767 end
             )
       order by pmg.display_order, mg.name
       limit 1;

      if v_group_name is not null then
        raise exception 'update_order_items: grupul "%" pentru produsul "%" cere cel puțin % %',
          v_group_name, v_product.name, v_group_min,
          case when v_group_min = 1 then 'opțiune selectată' else 'opțiuni selectate' end
          using errcode = 'P0001', hint = 'missing_required_group';
      end if;

      if v_extra_ids is not null then
        -- (a) extra-uri cerute explicit sau ale liniei-sursă: validate azi.
        if coalesce(array_length(v_extra_ids, 1), 0) > 0 then
          select
            coalesce(sum(pe.price), 0),
            coalesce(jsonb_agg(jsonb_build_object(
              'extra_id',   pe.id,
              'extra_name', pe.name,
              'price',      pe.price
            )), '[]'::jsonb),
            count(*)
          into v_extras_delta, v_extras_json, v_extras_count
          from unnest(v_extra_ids) eid
          join public.product_extras pe on pe.id = eid
          where pe.product_id = v_product.id
            and pe.is_available = true;

          if v_extras_count <> array_length(v_extra_ids, 1) then
            raise exception 'update_order_items: extras invalide/indisponibile pentru produsul "%"', v_product.name
              using errcode = 'P0001', hint = 'invalid_extras';
          end if;
        end if;
      elsif not v_strict then
        -- (b) M1, DOAR clientul vechi: extra-urile păstrate pe produs.
        v_match_idx := null;
        if v_pcount > 0 then
          for v_idx in 0 .. v_pcount - 1 loop
            if not v_used[v_idx + 1]
               and (v_preserved -> v_idx ->> 'product_id')::uuid = v_product.id then
              v_match_idx := v_idx;
              exit;
            end if;
          end loop;
        end if;
        if v_match_idx is not null then
          v_used[v_match_idx + 1] := true;
          v_extras_json := v_preserved -> v_match_idx -> 'extras';
          select coalesce(sum((e ->> 'price')::numeric), 0)
            into v_extras_delta
            from jsonb_array_elements(v_extras_json) e;
        end if;
      end if;
      -- (c) modul strict, linie nouă fără extra_ids → fără extra-uri.
    end if;

    v_item_notes := nullif(trim(coalesce(v_item ->> 'notes', '')), '');

    -- Partea nouă are același preț unitar ca cea păstrată → o singură linie.
    if v_kept_part > 0 and v_new_part > 0
       and v_k_unit + v_k_opts_delta + v_k_extras_delta = v_unit_price + v_options_delta + v_extras_delta then
      v_kept_part := v_kept_part + v_new_part;
      v_new_part  := 0;
    end if;

    -- GUC-ul pentru trigger-ul 130: DOAR pe linia unui produs indisponibil
    -- (cantitatea a fost verificată mai sus), golit imediat după.
    perform set_config('menuvia.sold_out_keep_order',
                       case when v_unavailable then p_order_id::text else '' end,
                       true);

    if v_kept_part > 0 then
      insert into public.order_items (
        order_id, product_id, product_name_snapshot, unit_price_snapshot,
        quantity, item_total, selected_modifiers, extras_added, notes
      )
      values (
        p_order_id, v_product.id, v_product.name, v_k_unit,
        v_kept_part, (v_k_unit + v_k_opts_delta + v_k_extras_delta) * v_kept_part,
        v_k_opts_json, v_k_extras_json, v_item_notes
      );
    end if;
    if v_new_part > 0 then
      v_item_total := (v_unit_price + v_options_delta + v_extras_delta) * v_new_part;
      insert into public.order_items (
        order_id, product_id, product_name_snapshot, unit_price_snapshot,
        quantity, item_total, selected_modifiers, extras_added, notes
      )
      values (
        p_order_id, v_product.id, v_product.name, v_unit_price,
        v_new_part, v_item_total, v_options_json, v_extras_json, v_item_notes
      );
    end if;

    perform set_config('menuvia.sold_out_keep_order', '', true);
  end loop;

  if v_was_happy_hour then
    select coalesce(sum(item_total), 0) into v_new_subtotal
    from public.order_items where order_id = p_order_id;

    for v_hh_rule in
      select * from public.public_happy_hour_now(v_order.restaurant_id)
    loop
      if v_hh_rule.scope = 'all' then
        v_hh_subtotal := v_new_subtotal;
      elsif v_hh_rule.scope = 'category' then
        select coalesce(sum(oi.item_total), 0) into v_hh_subtotal
          from public.order_items oi
          join public.products p on p.id = oi.product_id
         where oi.order_id = p_order_id and p.category_id = v_hh_rule.category_id;
      elsif v_hh_rule.scope = 'product' then
        select coalesce(sum(oi.item_total), 0) into v_hh_subtotal
          from public.order_items oi
         where oi.order_id = p_order_id and oi.product_id = v_hh_rule.product_id;
      else
        v_hh_subtotal := 0;
      end if;

      if v_hh_subtotal <= 0 then continue; end if;

      if v_hh_rule.discount_type = 'percent' then
        v_hh_discount := round(v_hh_subtotal * v_hh_rule.discount_value / 100, 2);
      else
        v_hh_discount := least(v_hh_rule.discount_value, v_hh_subtotal);
      end if;

      if v_hh_rule.max_discount is not null and v_hh_discount > v_hh_rule.max_discount then
        v_hh_discount := v_hh_rule.max_discount;
      end if;

      if v_hh_discount > v_hh_best_disc then
        v_hh_best_disc := v_hh_discount;
        v_hh_best_name := v_hh_rule.name;
      end if;
    end loop;

    update public.orders
       set discount_type   = case when v_hh_best_disc > 0 then 'amount'::public.order_discount_type else null end,
           discount_value  = case when v_hh_best_disc > 0 then v_hh_best_disc else null end,
           discount_reason = case
             when v_hh_best_disc > 0 then '🎉 Happy Hour: ' || coalesce(v_hh_best_name, '')
             else null
           end
     where id = p_order_id;
  end if;

  perform public._refresh_order_totals(p_order_id);

  select * into v_order from public.orders where id = p_order_id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'name', product_name_snapshot,
           'qty',  quantity,
           'total', item_total
         ) order by product_name_snapshot), '[]'::jsonb)
    into v_new_items
    from public.order_items where order_id = p_order_id;

  begin
    insert into public.audit_log (
      actor_id, actor_role, table_name, operation, row_id,
      restaurant_id, old_data, new_data, changed_keys
    ) values (
      v_caller_uid,
      coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), current_user),
      'order_items', 'UPDATE', p_order_id::text,
      v_order.restaurant_id,
      jsonb_build_object('items', v_old_items, 'total', v_old_total),
      jsonb_build_object('items', v_new_items, 'total', v_order.total),
      array['items', 'total']
    );
  exception when others then
    raise warning 'update_order_items: audit summary insert failed: %', sqlerrm;
  end;

  -- mig 333: tichetul de MODIFICARE la imprimanta bucătăriei — DOAR liniile
  -- schimbate (+N / −N) față de instantaneul de dinainte (`v_old_lines`).
  -- Gate: featurea `kitchen_tickets` + o imprimantă de bucătărie + comanda are
  -- deja un tichet care n-a fost anulat (bucătăria are sau va avea originalul;
  -- fără el, un „+1” n-ar avea la ce se adăuga). Tichet NEfiscal, hârtie, nu
  -- bani: un eșec NU avortează niciodată editarea (catch-all, ca
  -- enqueue_kitchen_ticket 227). Payload-ul e STOCAT (limba/fusul de acum).
  begin
    if public.restaurant_has_feature(v_order.restaurant_id, 'kitchen_tickets')
       and exists (select 1 from public.bridge_devices
                    where restaurant_id = v_order.restaurant_id
                      and prints_kitchen_receipts = true)
       and exists (select 1 from public.kitchen_tickets
                    where order_id = p_order_id and status <> 'cancelled') then
      v_kt_payload := public.build_kitchen_ticket_change_payload(p_order_id, v_old_lines, 'change');
      -- NULL = nimic de schimbat pentru bucătărie (doar prețul / ordinea).
      -- `created_at = clock_timestamp()`, NU `now()` (recenzia CodeRabbit pe
      -- #401): suntem sub lacătul `for update` al comenzii, deci momentul
      -- INSERT-ului urmează ordinea schimbărilor; `now()` e începutul
      -- tranzacției — două editări concurente pe aceeași comandă ar fi ieșit
      -- la imprimantă în ordinea pornirii tranzacțiilor, nu a schimbărilor.
      if v_kt_payload is not null then
        insert into public.kitchen_tickets (restaurant_id, order_id, payload, created_at)
        values (v_order.restaurant_id, p_order_id, v_kt_payload, clock_timestamp());
      end if;
    end if;
  exception when others then
    raise warning 'update_order_items: kitchen change ticket skipped for order %: %', p_order_id, sqlerrm;
  end;

  return jsonb_build_object(
    'id',              v_order.id,
    'total',           v_order.total,
    'discount_amount', v_order.discount_amount,
    'items_count',     v_items_count
  );
end;
$$;

-- ACL-ul: `create or replace` păstrează ACL-ul și proprietarul 320 —
-- verificat ÎNAINTEA re-afirmării de mai jos (paritate 329 (g)).
do $$
declare
  v_acl text;
begin
  select coalesce(array_to_string(array(select x::text from unnest(p.proacl) x order by x::text collate "C"), ','), '<implicit>')
    into v_acl
    from pg_proc p where p.oid = 'public.update_order_items(uuid, jsonb, numeric)'::regprocedure;
  if (select count(*) from pg_temp.m333_acl_before) <> 1
     or v_acl is distinct from (select acl from pg_temp.m333_acl_before)
     or (select pg_get_userbyid(proowner) from pg_proc
          where oid = 'public.update_order_items(uuid, jsonb, numeric)'::regprocedure)
        is distinct from (select owner from pg_temp.m333_acl_before) then
    raise exception 'ASSERT FAIL (mig 333): create or replace a schimbat ACL-ul/proprietarul lui update_order_items (% → %)',
      (select acl from pg_temp.m333_acl_before), v_acl;
  end if;
end $$;

-- Re-afirmat ca în 313: RPC de personal, nu de oaspete.
revoke all on function public.update_order_items(uuid, jsonb, numeric) from public, anon;
grant execute on function public.update_order_items(uuid, jsonb, numeric) to authenticated;

-- ── §3. Tichetul ANULAT: trigger la intrarea comenzii în `cancelled` ──
create or replace function public.enqueue_kitchen_cancel_ticket()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_payload text;
  v_seen    jsonb;
begin
  -- (1) Ce n-a ajuns încă la imprimantă nu mai pleacă. Race-safe cu bridge-ul:
  --     claim-ul (227) cere status = 'pending' sub lacătul rândului, iar
  --     bridge-ul tipărește DOAR după un claim reușit. Bloc PROPRIU (recenzia
  --     CodeRabbit pe #401): în același bloc cu ANULAT, un builder care aruncă
  --     derula și acest UPDATE, iar MODIFICAREA netipărită a unei comenzi deja
  --     anulate rămânea `pending` și pleca la imprimantă.
  begin
    update public.kitchen_tickets
       set status = 'cancelled', completed_at = now(), error_code = 'ORDER_CANCELLED'
     where order_id = new.id and status = 'pending';
  exception when others then
    raise warning 'enqueue_kitchen_cancel_ticket: pending tickets not cancelled for order %: %', new.id, sqlerrm;
  end;

  begin
    -- (2) Tichetul ANULAT — doar pentru o comandă pe care bucătăria o putea
    --     găti încă: new / confirmed / preparing, SAU ready / served cu un
    --     tichet de LUCRU (nu o retipărire) ajuns la bridge DUPĂ ce bucătăria a
    --     terminat. update_order_items acceptă ready/served, deci un „+1x
    --     Tiramisu” la o masă servită iese ca MODIFICARE; fără ANULAT, bucătăria
    --     l-ar găti pentru o comandă anulată (recenzia C3c). Momentul „ajuns la
    --     bridge” e `claimed_at` (bridge-ul tipărește doar după claim), NU
    --     `created_at`: o MODIFICARE pusă în coadă înainte de ready, cu bridge-ul
    --     offline, și tipărită după ready e tot muncă nouă (recenzia CodeRabbit
    --     pe #401). Ancora e momentul terminării — `least` ignoră NULL-ul
    --     (served direct din preparing n-are ready_at); fără niciunul, crearea
    --     comenzii. O MODIFICARE încă `pending` a fost anulată la pasul (1): n-a
    --     văzut-o nimeni, deci nu contează.
    if old.status in ('ready', 'served') then
      if not exists (
        select 1 from public.kitchen_tickets kt
         where kt.order_id = new.id
           and not kt.is_reprint
           and kt.status in ('sent', 'success', 'error')
           and coalesce(kt.claimed_at, kt.created_at) > coalesce(least(old.ready_at, old.served_at), old.created_at)
      ) then
        return null;
      end if;
    elsif old.status not in ('new', 'confirmed', 'preparing') then
      return null;
    end if;
    -- ... anulată de un OM: janitorul 288 (expire_stale_orders, pg_cron, fără
    -- JWT) n-are voie să tipărească câte un ANULAT pentru fiecare comandă uitată.
    if auth.uid() is null then
      return null;
    end if;
    if not public.restaurant_has_feature(new.restaurant_id, 'kitchen_tickets') then
      return null;
    end if;
    if not exists (
      select 1 from public.bridge_devices
       where restaurant_id = new.restaurant_id and prints_kitchen_receipts = true
    ) then
      return null;
    end if;
    -- ... și doar dacă un tichet al ei a ajuns la bridge (sent / success /
    -- error — error include BRIDGE_TIMEOUT, posibil tipărit). Liniile de pe
    -- ANULAT = ce a PRIMIT bucătăria: `kitchen_lines` al ULTIMULUI tichet ajuns
    -- la bridge (recenzia CodeRabbit pe #401) — Burger tipărit, apoi o editare
    -- Burger → Cola rămasă netipărită: bucătăria are Burger, deci ANULAT
    -- trebuie să spună Burger, nu Cola. NULL (rând dinainte de 333 / trigger-ul
    -- de instantaneu eșuat) → ANULAT GENERIC, fără linii de produs: comanda de
    -- acum poate conține o editare care n-a ajuns la bucătărie (a doua rundă
    -- a recenziei). „Ultimul” = după `queue_seq` (ordinea cozii, §0c).
    select kt.kitchen_lines into v_seen
      from public.kitchen_tickets kt
     where kt.order_id = new.id and kt.status in ('sent', 'success', 'error')
     order by kt.queue_seq desc
     limit 1;
    if not found then
      return null;
    end if;
    v_payload := public.build_kitchen_ticket_change_payload(new.id, v_seen, 'cancel');
    if v_payload is null then
      return null;
    end if;
    -- `is_cancellation` = singurul tichet al unei comenzi anulate care se mai
    -- poate retrimite (kitchen_ticket_retry); `kitchen_lines` gol — după el,
    -- bucătăria nu mai are nimic de gătit. `clock_timestamp()`: sub lacătul
    -- comenzii (advance_order), după orice editare comisă înainte.
    insert into public.kitchen_tickets (restaurant_id, order_id, payload, is_cancellation, kitchen_lines, created_at)
    values (new.restaurant_id, new.id, v_payload, true, '[]'::jsonb, clock_timestamp());
  exception when others then
    -- Un tichet pierdut e hârtie, nu bani — anularea trece mai departe.
    raise warning 'enqueue_kitchen_cancel_ticket skipped for order %: %', new.id, sqlerrm;
  end;
  return null;
end$$;

-- Funcție de TRIGGER: nicio cale /rpc (RP13), niciun grant implicit (CJ9).
revoke all on function public.enqueue_kitchen_cancel_ticket()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_kitchen_ticket_on_cancel on public.orders;
create trigger trg_kitchen_ticket_on_cancel
  after update of status on public.orders
  for each row
  when (new.status = 'cancelled' and old.status is distinct from 'cancelled')
  execute function public.enqueue_kitchen_cancel_ticket();

-- ── §3b. `kitchen_lines` completat la INSERT (orice scriitor) ───────
-- Un trigger, nu fiecare scriitor în parte: originalul îl pune în coadă
-- `enqueue_kitchen_ticket` (227, neatins), retipărirea `kitchen_ticket_reprint`
-- (227), modificarea `update_order_items`. Completează DOAR ce lipsește (ANULAT
-- vine cu `[]`). Catch-all: un eșec lasă NULL (ANULAT cade atunci pe liniile de
-- acum, ca înainte) — NU are voie să arunce, altfel INSERT-ul tichetului ar
-- pica (înghițit de catch-all-ul scriitorului: tichet pierdut).
create or replace function public.kitchen_ticket_lines_snapshot()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if new.kitchen_lines is null then
    begin
      select coalesce(jsonb_agg(jsonb_build_object(
               'product_id',            oi.product_id,
               'product_name_snapshot', oi.product_name_snapshot,
               'quantity',              oi.quantity,
               'selected_modifiers',    coalesce(oi.selected_modifiers, '[]'::jsonb),
               'extras_added',          coalesce(oi.extras_added, '[]'::jsonb),
               'notes',                 oi.notes) order by oi.created_at, oi.id), '[]'::jsonb)
        into new.kitchen_lines
        from public.order_items oi
       where oi.order_id = new.order_id;
    exception when others then
      raise warning 'kitchen_ticket_lines_snapshot skipped for order %: %', new.order_id, sqlerrm;
      new.kitchen_lines := null;
    end;
  end if;
  return new;
end$$;

-- Funcție de TRIGGER: nicio cale /rpc (RP13), niciun grant implicit (CJ9).
revoke all on function public.kitchen_ticket_lines_snapshot()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_kitchen_tickets_lines on public.kitchen_tickets;
create trigger trg_kitchen_tickets_lines
  before insert on public.kitchen_tickets
  for each row execute function public.kitchen_ticket_lines_snapshot();

-- ── §3c0. kitchen_ticket_held_by_error: un tichet anterior în `error` ──
-- A treia rundă a recenziei CodeRabbit pe #401: un original (sau o
-- modificare) în `error` — imprimanta de neatins — NU a ajuns la bucătărie,
-- deci o diferență tipărită peste el („+1x Cola” la o comandă pe care
-- bucătarul n-o are) n-are sens. Tichetul ține în loc tichetele MAI NOI ale
-- comenzii până când e retrimis și tipărit (`kitchen_ticket_retry` → success),
-- anulat de un admin (`kitchen_ticket_cancel`) sau comanda e anulată (pe o
-- comandă anulată singurul tichet viu e ANULAT, scutit). Scutiri, fiecare cu
-- motiv:
--   * tichetul ținut e o RETIPĂRIRE sau ANULAT — retipărirea e chiar remediul
--     (toată comanda, de acum), ANULAT e inofensiv (hârtie în plus);
--   * tichetul în eroare e o RETIPĂRIRE (bucătăria are originalul) sau ANULAT;
--   * `BRIDGE_TIMEOUT` (janitorul 227 pe un `sent` agățat) — posibil tipărit,
--     iar un `sent` agățat nu mai ține munca nouă după 2 minute (f0539e2);
--     altfel același tichet ar bloca din nou, nedefinit, după 10 minute;
--   * o RETIPĂRIRE ajunsă la bridge (`sent`/`success`) între eroare și tichetul
--     ținut — bucătăria a primit atunci toată comanda.
-- INVOKER: o cheamă doar bridge_claim_ticket și bridge_get_pending_tickets
-- (DEFINER, ca proprietar). Nicio cale de client (CJ9).
create or replace function public.kitchen_ticket_held_by_error(
  p_order_id        uuid,
  p_queue_seq       bigint,
  p_is_reprint      boolean,
  p_is_cancellation boolean
) returns boolean
language sql stable
set search_path = public, pg_temp
as $$
  select not coalesce(p_is_reprint, false)
     and not coalesce(p_is_cancellation, false)
     and exists (
       select 1 from public.kitchen_tickets e
        where e.order_id = p_order_id
          and e.queue_seq < p_queue_seq
          and e.status = 'error'
          and not e.is_reprint
          and not e.is_cancellation
          and e.error_code is distinct from 'BRIDGE_TIMEOUT'
          and not exists (
            select 1 from public.kitchen_tickets r
             where r.order_id = p_order_id
               and r.is_reprint
               and r.status in ('sent', 'success')
               and r.queue_seq > e.queue_seq
               and r.queue_seq < p_queue_seq));
$$;
revoke all on function public.kitchen_ticket_held_by_error(uuid, bigint, boolean, boolean)
  from public, anon, authenticated, service_role;

-- ── §3c0b. kitchen_ticket_held_by_reprint: o retipărire MAI NOUĂ în zbor ──
-- A cincea rundă a recenziei CodeRabbit pe #401: original în `error`,
-- MODIFICARE ținută, retipărire `sent`; un admin retrimite originalul, alt
-- bridge îl tipărește → MODIFICAREA devenea revendicabilă (gate-ul de claim
-- privește doar tichetele MAI VECHI), iar confirmarea reușită a retipăririi
-- închide doar ce e încă `pending` — diferența ieșea a doua oară, peste
-- retipărirea care o conține deja (bucătarul gătea în plus). Regula: cât o
-- RETIPĂRIRE mai nouă a comenzii e `pending` sau `sent` PROASPĂT (aceeași
-- regulă de 2 minute ca la originalele `sent`; una agățată se poartă ca
-- înainte), tichetele de LUCRU mai vechi ale comenzii (nu retipăriri, nu
-- ANULAT) NU se revendică și NU intră în lotul bridge-ului — așteaptă
-- rezultatul retipăririi: la succes le închide `SUPERSEDED_BY_REPRINT`
-- (§3c1), la eșec redevin revendicabile (recuperarea diferenței, KC20 (g)).
-- Fără blocaj reciproc: un tichet ținut aici nu ține retipărirea (scutit în
-- gate-ul de claim, ca cel ținut de eroare), iar retipărirea nu e ținută
-- niciodată. INVOKER, fără cale de client (ca §3c0).
create or replace function public.kitchen_ticket_held_by_reprint(
  p_order_id        uuid,
  p_queue_seq       bigint,
  p_is_reprint      boolean,
  p_is_cancellation boolean
) returns boolean
language sql stable
set search_path = public, pg_temp
as $$
  select not coalesce(p_is_reprint, false)
     and not coalesce(p_is_cancellation, false)
     and exists (
       select 1 from public.kitchen_tickets r
        where r.order_id = p_order_id
          and r.is_reprint
          and r.queue_seq > p_queue_seq
          and (r.status = 'pending'
               or (r.status = 'sent' and r.claimed_at > now() - interval '2 minutes')));
$$;
revoke all on function public.kitchen_ticket_held_by_reprint(uuid, bigint, boolean, boolean)
  from public, anon, authenticated, service_role;

-- ── §3c. bridge_claim_ticket (227→333): ordinea pe comandă ──────────
-- Recenzia CodeRabbit pe #401: cu DOUĂ bridge-uri de bucătărie la același
-- local, A revendică originalul și așteaptă imprimanta, iar B (care nu mai vede
-- originalul în coada `pending`) revendica și tipărea MODIFICAREA înaintea lui.
-- Regula stă la CLAIM, singurul punct prin care trece orice bridge: un tichet
-- nu se revendică cât un tichet MAI VECHI al aceleiași comenzi (ordinea
-- `queue_seq` — totală și monotonă, deci fără blocaj reciproc) e încă `pending`,
-- `sent` PROASPĂT (revendicat în ultimele 2 minute) sau în `error` (§3c0).
-- Refuzul e {claimed:false, reason:'earlier_ticket_open'} sau
-- 'earlier_ticket_error' sau, cât o RETIPĂRIRE mai nouă a comenzii e în zbor
-- (§3c0b), 'reprint_in_flight' (bridge-ul sare și reîncearcă la poll-ul
-- următor, DUPĂ pauză — processKitchenOnce numără tichetele revendicate, nu pe
-- cele `pending`). De ce plafonul de 2 minute (recenzia pe e2da1dad): un
-- `bridge_confirm_ticket` pierdut pe un blip de rețea (bridge-ul doar loghează)
-- sau un restart în mijlocul tipăririi lasă originalul `sent`; singurul care îl
-- scoate e kitchen_tickets_mark_stale (orar, prag 10 min), deci MODIFICAREA /
-- ANULAT ar fi stat până la ~70 de minute în spatele lui, fără nicio acțiune de
-- staff (`kitchen_ticket_cancel` acceptă doar pending/error). O tipărire reală
-- durează secunde (timeout TCP implicit 10 s), deci după 2 minute un `sent` e
-- agățat, nu în lucru, și nu mai ține munca nouă. Aceeași semnătură și formă de
-- răspuns (+ `reason`, aditiv).
create or replace function public.bridge_claim_ticket(
  p_device_secret text,
  p_ticket_id     uuid
) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_restaurant_id uuid;
  v_device_id     uuid;
  v_updated       int;
  v_ticket        public.kitchen_tickets%rowtype;
begin
  select restaurant_id, id into v_restaurant_id, v_device_id
    from public.bridge_devices
   where device_secret = p_device_secret and prints_kitchen_receipts = true;
  if not found then
    raise exception 'Invalid device secret';
  end if;

  -- Un `pending` MAI VECHI care e el însuși ținut de o eroare (§3c0) NU ține
  -- tichetul de față: ținerea lui e nedefinită, iar el nu poate pleca înaintea
  -- erorii — fără scutire, error → MODIFICARE → Retipărește bloca comanda
  -- PENTRU TOTDEAUNA (retipărirea, remediul, refuzată `earlier_ticket_open` de
  -- MODIFICAREA ținută, iar MODIFICAREA ținută de o eroare pe care doar o
  -- retipărire ajunsă ÎNTRE ele o deblochează). Un tichet de lucru de după
  -- MODIFICAREA ținută e ținut de aceeași eroare, deci scutirea lasă să treacă
  -- doar ce oricum nu e ținut: retipărirea și ANULAT. La fel un `pending` mai
  -- vechi ținut de o retipărire în zbor (§3c0b): retipărirea, mai nouă, l-ar
  -- aștepta pe el, iar el o așteaptă pe ea — scutirea rupe ciclul.
  update public.kitchen_tickets kt
     set status = 'sent', bridge_device_id = v_device_id, claimed_at = now()
   where kt.id = p_ticket_id and kt.restaurant_id = v_restaurant_id and kt.status = 'pending'
     and not exists (
       select 1 from public.kitchen_tickets e
        where e.order_id = kt.order_id
          and e.id <> kt.id
          and ((e.status = 'pending'
                and not public.kitchen_ticket_held_by_error(e.order_id, e.queue_seq, e.is_reprint, e.is_cancellation)
                and not public.kitchen_ticket_held_by_reprint(e.order_id, e.queue_seq, e.is_reprint, e.is_cancellation))
               or (e.status = 'sent' and e.claimed_at > now() - interval '2 minutes'))
          and e.queue_seq < kt.queue_seq)
     and not public.kitchen_ticket_held_by_error(kt.order_id, kt.queue_seq, kt.is_reprint, kt.is_cancellation)
     and not public.kitchen_ticket_held_by_reprint(kt.order_id, kt.queue_seq, kt.is_reprint, kt.is_cancellation);
  get diagnostics v_updated = row_count;

  -- NU se închide aici nicio diferență acoperită de o retipărire: claim-ul
  -- precede tipărirea, iar o retipărire care apoi PICĂ (imprimanta de neatins)
  -- ar fi lăsat MODIFICAREA `cancelled` — la un retry al originalului bucătăria
  -- primea originalul FĂRĂ diferență (recenzia CodeRabbit pe #401). Închiderea
  -- stă la confirmarea REUȘITĂ a retipăririi (§3c1, bridge_confirm_ticket).
  if v_updated > 0 then
    return jsonb_build_object('claimed', true);
  end if;
  select * into v_ticket from public.kitchen_tickets
   where id = p_ticket_id and restaurant_id = v_restaurant_id and status = 'pending';
  if found then
    return jsonb_build_object('claimed', false, 'reason',
      case when public.kitchen_ticket_held_by_error(v_ticket.order_id, v_ticket.queue_seq,
                                                    v_ticket.is_reprint, v_ticket.is_cancellation)
           then 'earlier_ticket_error'
           when public.kitchen_ticket_held_by_reprint(v_ticket.order_id, v_ticket.queue_seq,
                                                      v_ticket.is_reprint, v_ticket.is_cancellation)
           then 'reprint_in_flight'
           else 'earlier_ticket_open' end);
  end if;
  return jsonb_build_object('claimed', false);
end$$;
-- Re-afirmat ca în 227 (create or replace păstrează oricum ACL-ul; AH1).
revoke all on function public.bridge_claim_ticket(text, uuid) from public;
grant execute on function public.bridge_claim_ticket(text, uuid) to anon, authenticated;

-- ── §3c1. bridge_confirm_ticket (227→333): retipărirea REUȘITĂ închide diferențele ──
-- Copie VERBATIM a lui 227 (auth pe device_secret + flag, doar device-ul care a
-- revendicat, re-confirm idempotent pe starea terminală, `not_claimed` în afara
-- lui `sent`, aceeași semnătură, același ACL anon+authenticated — AH1/297) cu UN
-- pas în plus: o RETIPĂRIRE confirmată `success` conține TOATĂ comanda de la
-- momentul ei, deci tichetele de lucru MAI VECHI încă `pending` ale comenzii
-- (diferențe ținute de un original în eroare — §3c0 — sau un original retrimis
-- între timp) sunt acoperite de ea: rămase `pending`, ar ieși ca hârtie STALE
-- peste comanda tipărită integral. Se închid `cancelled` SUPERSEDED_BY_REPRINT.
-- De ce aici și NU la claim (recenzia CodeRabbit pe #401): claim-ul precede
-- tipărirea; o retipărire revendicată care apoi pică (`error`) lăsa diferența
-- închisă, iar un retry al originalului o pierdea. Cât retipărirea e `sent`,
-- MODIFICAREA rămâne `pending` ȘI ținută (originalul în eroare o ține; o
-- retipărire de DUPĂ ea nu o deblochează; o ține și retipărirea însăși, §3c0b), deci nu se tipărește între timp.
create or replace function public.bridge_confirm_ticket(
  p_device_secret text,
  p_ticket_id     uuid,
  p_success       boolean,
  p_error_code    text default null,
  p_error_info    text default null
) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_restaurant_id uuid;
  v_device_id     uuid;
  v_ticket        record;
begin
  select restaurant_id, id into v_restaurant_id, v_device_id
    from public.bridge_devices
   where device_secret = p_device_secret and prints_kitchen_receipts = true;
  if not found then
    raise exception 'Invalid device secret';
  end if;

  select id, status, bridge_device_id, order_id, queue_seq, is_reprint into v_ticket
    from public.kitchen_tickets
   where id = p_ticket_id and restaurant_id = v_restaurant_id
   for update;
  if not found then
    raise exception 'Ticket not found';
  end if;

  -- Doar device-ul care a claim-uit poate confirma (paritate mig 045).
  if v_ticket.bridge_device_id is distinct from v_device_id then
    raise exception 'Ticket claimed by another device' using hint = 'wrong_bridge_device';
  end if;

  -- Re-confirm idempotent al aceleiași stări terminale.
  if v_ticket.status in ('success', 'error', 'cancelled') then
    return jsonb_build_object('updated', true, 'status', v_ticket.status);
  end if;
  if v_ticket.status <> 'sent' then
    raise exception 'Ticket not in sent state' using hint = 'not_claimed';
  end if;

  if p_success then
    update public.kitchen_tickets
       set status = 'success', completed_at = now(), error_code = null, error_info = null
     where id = p_ticket_id;
    -- Doar pe tipărirea REUȘITĂ a unei retipăriri (vezi antetul §3c1).
    if v_ticket.is_reprint then
      update public.kitchen_tickets
         set status = 'cancelled', completed_at = now(), error_code = 'SUPERSEDED_BY_REPRINT'
       where order_id = v_ticket.order_id
         and status = 'pending'
         and queue_seq < v_ticket.queue_seq
         and not is_reprint
         and not is_cancellation;
    end if;
  else
    update public.kitchen_tickets
       set status = 'error', retry_count = retry_count + 1, completed_at = now(),
           error_code = left(coalesce(p_error_code, 'UNKNOWN'), 64),
           error_info = left(coalesce(p_error_info, ''), 500)
     where id = p_ticket_id;
  end if;

  return jsonb_build_object('updated', true);
end$$;
-- Re-afirmat ca în 227 (create or replace păstrează oricum ACL-ul; AH1).
revoke all on function public.bridge_confirm_ticket(text, uuid, boolean, text, text) from public;
grant execute on function public.bridge_confirm_ticket(text, uuid, boolean, text, text)
  to anon, authenticated;

-- ── §3c2. bridge_get_pending_tickets (227→247→333): ordinea = `queue_seq` ──
-- Copie VERBATIM a lui 247 (auth pe device_secret + flag, heartbeat
-- condiționat la 25 s, coada mută sub plan, plafonul 1–20, aceeași formă de
-- răspuns) cu DOUĂ schimbări: (1) selecția și ordinea răspunsului pe
-- `queue_seq` (§0c), nu pe `created_at` — ordinea schimbărilor, independentă
-- de ceas; (2) tichetele ținute de un tichet anterior în `error` (§3c0) NU
-- intră în lot: ținerea lor e NEDEFINITĂ (până la o acțiune de staff), iar
-- bridge-ul ia primele `p_limit` rânduri — cinci tichete ținute în capul
-- cozii ar fi înfometat toate celelalte comenzi ale localului. Ținerea pe
-- `pending`/`sent` proaspăt rămâne doar la claim: e scurtă, iar în același lot
-- originalul se tipărește înaintea diferenței.
create or replace function public.bridge_get_pending_tickets(
  p_device_secret text,
  p_limit         integer default 5
) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_restaurant_id uuid;
  v_limit         integer;
begin
  -- Device-ul TREBUIE să aibă tipărirea de tichete pornită — fără să divulgăm
  -- prin mesaj diferența dintre „secret greșit" și „flag oprit".
  select restaurant_id into v_restaurant_id
    from public.bridge_devices
   where device_secret = p_device_secret and prints_kitchen_receipts = true;
  if not found then
    raise exception 'Invalid device secret';
  end if;

  update public.bridge_devices
     set last_seen_at = now(), status = 'online'
   where device_secret = p_device_secret
     and (last_seen_at is null
          or last_seen_at < now() - interval '25 seconds'
          or status is distinct from 'online');

  -- Downgrade sub growth → coada devine mută (fără eroare la bridge).
  if not public.restaurant_has_feature(v_restaurant_id, 'kitchen_tickets') then
    return '[]'::jsonb;
  end if;

  v_limit := greatest(1, least(coalesce(p_limit, 5), 20));

  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', kt.id, 'order_id', kt.order_id, 'payload', kt.payload,
             'retry_count', kt.retry_count, 'created_at', kt.created_at
           ) order by kt.queue_seq)
      from (
        select * from public.kitchen_tickets t
        where t.restaurant_id = v_restaurant_id and t.status = 'pending'
          and not public.kitchen_ticket_held_by_error(t.order_id, t.queue_seq, t.is_reprint, t.is_cancellation)
          and not public.kitchen_ticket_held_by_reprint(t.order_id, t.queue_seq, t.is_reprint, t.is_cancellation)
        order by t.queue_seq
        limit v_limit
      ) kt
  ), '[]'::jsonb);
end$$;
-- Re-afirmat ca în 227/247 (create or replace păstrează oricum ACL-ul; AH1).
revoke all on function public.bridge_get_pending_tickets(text, integer) from public;
grant execute on function public.bridge_get_pending_tickets(text, integer) to anon, authenticated;

-- ── §3d. kitchen_ticket_retry (227→333): nu re-pune munca unei comenzi anulate ──
-- Recenzia CodeRabbit pe #401: la anulare, tichetele `pending` devin
-- `cancelled` (ORDER_CANCELLED), iar cele în `error` rămân; „Reîncearcă” le
-- re-punea pe ORICARE în `pending` și bridge-ul tipărea munca unei comenzi
-- anulate (un `error` vechi — chiar DUPĂ ANULAT). Pe o comandă anulată se mai
-- poate retrimite DOAR tichetul ANULAT (`is_cancellation`). Lacăt FOR SHARE pe
-- comandă: o anulare în curs (advance_order ține `for update`) se termină
-- întâi, deci statusul citit e cel comis.
create or replace function public.kitchen_ticket_retry(p_ticket_id uuid)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_rid          uuid;
  v_order_id     uuid;
  v_is_cancel    boolean;
  v_order_status text;
begin
  select restaurant_id, order_id, is_cancellation into v_rid, v_order_id, v_is_cancel
    from public.kitchen_tickets where id = p_ticket_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if not public.is_admin(v_rid) then
    raise exception 'Acces interzis';
  end if;
  select o.status::text into v_order_status
    from public.orders o where o.id = v_order_id
     for share;
  if v_order_status = 'cancelled' and not v_is_cancel then
    return jsonb_build_object('ok', false, 'reason', 'order_cancelled');
  end if;
  update public.kitchen_tickets
     set status = 'pending', bridge_device_id = null, claimed_at = null,
         completed_at = null, error_code = null, error_info = null
   where id = p_ticket_id and status in ('error', 'cancelled');
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_retryable');
  end if;
  return jsonb_build_object('ok', true);
end$$;
revoke all on function public.kitchen_ticket_retry(uuid) from public, anon;
grant execute on function public.kitchen_ticket_retry(uuid) to authenticated;

-- ── §3e. kitchen_ticket_reprint (227→333): retipărirea se serializează după editare ──
-- A șasea rundă a recenziei CodeRabbit pe #401: `update_order_items` pune
-- MODIFICAREA în coadă (queue_seq N) sub `for update` pe comandă, dar încă
-- NEcomisă; retipărirea 227 nu lua niciun lacăt pe comandă, citea liniile
-- VECHI comise, construia payload-ul și primea queue_seq > N. După ambele
-- commit-uri retipărirea se tipărea, iar `bridge_confirm_ticket` (§3c1) închidea
-- MODIFICAREA `SUPERSEDED_BY_REPRINT` deși payload-ul retipăririi n-o conținea
-- — diferența se PIERDEA (bucătarul nu gătea ce s-a adăugat).
-- Remediul: corpul 227 VERBATIM (semnătura, gate-ul `is_member`, featurea,
-- imprimanta, `p_reprint=true` → payload regenerat în limba / pe fusul CURENT
-- al localului, 329) + `perform 1 from public.orders where id = p_order_id
-- for update` — ACELAȘI lacăt pe care îl ia `update_order_items` (și
-- `advance_order`) — DUPĂ gate-uri (un ne-membru nu poate ține lacătul pe
-- comanda altcuiva) și ÎNAINTE de INSERT. Sub READ COMMITTED fiecare
-- instrucțiune ia un instantaneu NOU, deci INSERT-ul de după lacăt (builder-ul
-- 329 + `trg_kitchen_tickets_lines`) vede liniile comise de editare, iar
-- `nextval` (queue_seq) se ia DUPĂ queue_seq-ul MODIFICĂRII. Ordinea inversă
-- (retipărirea întâi) era deja corectă: editarea așteaptă lacătul, MODIFICAREA
-- primește queue_seq > retipărire, deci nu e acoperită de ea și se tipărește.
-- Lacătul ajunge: singurii scriitori de linii care pun un tichet de lucru în
-- coadă sunt `create_order` (comanda nu e vizibilă retipăririi înainte de
-- COMMIT) și `update_order_items` (sub același lacăt). Un `covers_through_seq`
-- pe retipărire ar dubla aceeași garanție cu o coloană în plus — nefăcut.
-- Teste: KC21 (structural: lacătul înaintea builder-ului; payload-ul și
-- `kitchen_lines` reflectă ultima editare comisă).
--
-- Concurența reală, verificată MANUAL cu două sesiuni psql pe replay-ul local
-- (`KEEP=1 bash scripts/verify-migrations-local.sh`, PG 16; fixtura KC comisă,
-- o comandă NOUĂ cu originalul tipărit la fiecare rulare), ca §0c: A face
-- `begin`, cheamă update_order_items (+Cola) la 09:20:52.525 și ține lacătul
-- 3 s, NEcomisă; B cheamă kitchen_ticket_reprint la 09:20:53.527 și așteaptă;
-- A comite la 09:20:55.553, B se întoarce la 09:20:55.558. Rezultat:
-- MODIFICAREA queue_seq 422, retipărirea 423 cu Cola în payload ȘI în
-- `kitchen_lines`; claim + confirm success pe retipărire → MODIFICAREA
-- `SUPERSEDED_BY_REPRINT`, dar acoperită de conținut. MUTAȚIA (lacătul scos):
-- B tot așteaptă ~2 s (verificarea FK `kitchen_tickets.order_id` ia KEY SHARE
-- pe comandă — DAR abia după ce payload-ul și `nextval` au fost evaluate, pe
-- instantaneul de dinaintea commit-ului lui A; `pg_blocking_pids` arată B
-- blocat pe tranzacția lui A, `transactionid`), deci MODIFICAREA 419 are Cola,
-- retipărirea 420 NU (nici payload, nici `kitchen_lines`), iar confirmarea ei
-- închide 419 SUPERSEDED_BY_REPRINT — exact pierderea raportată. Așteptarea
-- singură NU dovedește nimic; dovada e CONȚINUTUL retipăririi. Lacătul
-- restabilit după (definiția din acest fișier).
create or replace function public.kitchen_ticket_reprint(p_order_id uuid)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_rid uuid;
  v_id  uuid;
begin
  select restaurant_id into v_rid from public.orders where id = p_order_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if not public.is_member(v_rid) then
    raise exception 'Acces interzis';
  end if;
  perform public.enforce_feature_for_restaurant(v_rid, 'kitchen_tickets');
  if not exists (
    select 1 from public.bridge_devices
    where restaurant_id = v_rid and prints_kitchen_receipts = true
  ) then
    return jsonb_build_object('ok', false, 'reason', 'no_kitchen_printer');
  end if;

  -- Lacătul editării (§3e): o editare în curs se comite întâi, deci payload-ul
  -- și queue_seq-ul de mai jos o includ / vin după ea.
  perform 1 from public.orders where id = p_order_id for update;

  insert into public.kitchen_tickets (restaurant_id, order_id, payload, is_reprint)
  values (v_rid, p_order_id, public.build_kitchen_ticket_payload(p_order_id, true), true)
  returning id into v_id;

  return jsonb_build_object('ok', true, 'ticket_id', v_id);
end$$;
-- Re-afirmat ca în 227 (create or replace păstrează oricum ACL-ul).
revoke all on function public.kitchen_ticket_reprint(uuid) from public, anon;
grant execute on function public.kitchen_ticket_reprint(uuid) to authenticated;

-- ── §4. Asserții fail-closed ────────────────────────────────────────
do $$
declare
  c_bld  constant regprocedure := 'public.build_kitchen_ticket_change_payload(uuid, jsonb, text)'::regprocedure;
  c_trg  constant regprocedure := 'public.enqueue_kitchen_cancel_ticket()'::regprocedure;
  c_uoi  constant regprocedure := 'public.update_order_items(uuid, jsonb, numeric)'::regprocedure;
  c_lns  constant regprocedure := 'public.kitchen_ticket_lines_snapshot()'::regprocedure;
  c_clm  constant regprocedure := 'public.bridge_claim_ticket(text, uuid)'::regprocedure;
  c_cnf  constant regprocedure := 'public.bridge_confirm_ticket(text, uuid, boolean, text, text)'::regprocedure;
  c_rty  constant regprocedure := 'public.kitchen_ticket_retry(uuid)'::regprocedure;
  c_hld  constant regprocedure := 'public.kitchen_ticket_held_by_error(uuid, bigint, boolean, boolean)'::regprocedure;
  c_hrp  constant regprocedure := 'public.kitchen_ticket_held_by_reprint(uuid, bigint, boolean, boolean)'::regprocedure;
  c_get  constant regprocedure := 'public.bridge_get_pending_tickets(text, integer)'::regprocedure;
  c_rpr  constant regprocedure := 'public.kitchen_ticket_reprint(uuid)'::regprocedure;
  v_n    int;
  v_src  text;
  v_bad  text;
  v_lang text;
  v_role text;
  v_fn   regprocedure;
begin
  -- (a) builder: o semnătură, STABLE DEFINER, search_path exact, fără client,
  --     proprietarul lui restaurant_time_zone, fusul O dată, ASCII, 7 limbi.
  select count(*) into v_n
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'build_kitchen_ticket_change_payload';
  if v_n <> 1 then
    raise exception 'ASSERT FAIL (mig 333): build_kitchen_ticket_change_payload are % semnături (aștept 1)', v_n;
  end if;
  if not (select p.prosecdef and p.provolatile = 's' from pg_proc p where p.oid = c_bld) then
    raise exception 'ASSERT FAIL (mig 333): builder-ul trebuie să fie STABLE SECURITY DEFINER';
  end if;
  foreach v_fn in array array[c_bld, c_trg, c_lns] loop
    if not exists (select 1 from pg_proc p, unnest(p.proconfig) c(e)
                    where p.oid = v_fn
                      and lower(regexp_replace(c.e, '[[:space:]]+', '', 'g')) = 'search_path=public,pg_temp') then
      raise exception 'ASSERT FAIL (mig 333): % fără search_path = public, pg_temp', v_fn;
    end if;
    foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
      if has_function_privilege(v_role, v_fn, 'execute') then
        raise exception 'ASSERT FAIL (mig 333): % apelabil de %', v_fn, v_role;
      end if;
    end loop;
    if exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                where p.oid = v_fn and a.grantee = 0) then
      raise exception 'ASSERT FAIL (mig 333): % executabil de PUBLIC', v_fn;
    end if;
  end loop;
  if (select proowner from pg_proc where oid = c_bld)
     is distinct from (select proowner from pg_proc where oid = 'public.restaurant_time_zone(uuid)'::regprocedure) then
    raise exception 'ASSERT FAIL (mig 333): builder-ul are alt proprietar decât restaurant_time_zone (42501 tăcut la enqueue)';
  end if;
  select prosrc into v_src from pg_proc where oid = c_bld;
  if position('''Europe/Bucharest''' in v_src) > 0 then
    raise exception 'ASSERT FAIL (mig 333): literalul de fus București în builder';
  end if;
  v_n := (length(v_src) - length(replace(v_src, 'restaurant_time_zone(', ''))) / length('restaurant_time_zone(');
  if v_n <> 1 or position('safe_time_zone(' in v_src) > 0 or position('at time zone v_tz' in v_src) = 0 then
    raise exception 'ASSERT FAIL (mig 333): fusul evaluat de % ori / ocolind restaurant_time_zone', v_n;
  end if;
  if position('extra_name' in v_src) = 0 then
    raise exception 'ASSERT FAIL (mig 333): builder-ul nu citește extra_name (mig 316)';
  end if;
  foreach v_lang in array array['en', 'de', 'fr', 'it', 'hu', 'es'] loop
    if position(format('when %L then', v_lang) in v_src) = 0 then
      raise exception 'ASSERT FAIL (mig 333): lipsește ramura de etichete pentru limba %', v_lang;
    end if;
  end loop;
  if position('coalesce(v_order.restaurant_language, ''ro'')' in v_src) = 0
     or position('''*** MODIFICARE ***''' in v_src) = 0
     or position('''*** ANULAT ***''' in v_src) = 0 then
    raise exception 'ASSERT FAIL (mig 333): rezerva românească lipsește din CASE';
  end if;
  select string_agg(btrim(l), ' | ') into v_bad
    from regexp_split_to_table(v_src, e'\n') l
   where l ~ ':= ''' and l !~ '^[ -~]*$';
  if v_bad is not null then
    raise exception 'ASSERT FAIL (mig 333): etichete ne-ASCII pe tichet: %', v_bad;
  end if;

  -- (b) funcția de trigger: DEFINER, catch-all, gate-ul pe om, nu pică JL1
  --     (fără „now() -” — nu e un janitor).
  select prosrc into v_src from pg_proc where oid = c_trg;
  if not (select prosecdef from pg_proc where oid = c_trg)
     or position('exception when others' in v_src) = 0
     or position('raise warning' in v_src) = 0
     or position('auth.uid() is null' in v_src) = 0
     or position('status = ''pending''' in v_src) = 0
     or position('''kitchen_tickets''' in v_src) = 0
     or position('prints_kitchen_receipts' in v_src) = 0
     or v_src ~* 'now\(\)[[:space:]]*-' then
    raise exception 'ASSERT FAIL (mig 333): enqueue_kitchen_cancel_ticket a pierdut un invariant';
  end if;
  -- ... și ramura ready/served (recenzia C3c): muncă nouă tipărită DUPĂ ce
  -- bucătăria a terminat → ANULAT. Fără ea, un produs adăugat la o masă
  -- servită se gătea pentru o comandă anulată.
  if position('old.status in (''ready'', ''served'')' in v_src) = 0
     or position('not kt.is_reprint' in v_src) = 0
     or position('coalesce(kt.claimed_at, kt.created_at) > coalesce(least(old.ready_at, old.served_at), old.created_at)' in v_src) = 0 then
    raise exception 'ASSERT FAIL (mig 333): enqueue_kitchen_cancel_ticket fără ANULAT pe ready/served cu muncă nouă (ancora pe claimed_at)';
  end if;
  -- ... pasul (1) în bloc PROPRIU (un builder care aruncă nu-l derulează),
  -- ANULAT din `kitchen_lines`, marcat și ordonat sub lacăt.
  v_n := (length(v_src) - length(replace(v_src, 'exception when others', ''))) / length('exception when others');
  if v_n < 2
     or position('kt.kitchen_lines into v_seen' in v_src) = 0
     or position('build_kitchen_ticket_change_payload(new.id, v_seen, ''cancel'')' in v_src) = 0
     or position('is_cancellation' in v_src) = 0
     or position('clock_timestamp()' in v_src) = 0 then
    raise exception 'ASSERT FAIL (mig 333): enqueue_kitchen_cancel_ticket — blocuri separate / kitchen_lines / is_cancellation / clock_timestamp';
  end if;

  -- (b2) coloanele noi + trigger-ul de instantaneu (BEFORE INSERT ROW, tgtype 7).
  if not exists (select 1 from pg_attribute where attrelid = 'public.kitchen_tickets'::regclass
                  and attname = 'is_cancellation' and attnotnull and not attisdropped)
     or not exists (select 1 from pg_attribute where attrelid = 'public.kitchen_tickets'::regclass
                     and attname = 'kitchen_lines' and atttypid = 'jsonb'::regtype and not attisdropped) then
    raise exception 'ASSERT FAIL (mig 333): coloanele is_cancellation / kitchen_lines lipsesc';
  end if;
  if not exists (select 1 from pg_trigger t
                  where t.tgname = 'trg_kitchen_tickets_lines' and t.tgrelid = 'public.kitchen_tickets'::regclass
                    and t.tgfoid = c_lns and t.tgtype = 7 and t.tgenabled = 'O')
     or not (select prosecdef from pg_proc where oid = c_lns)
     or position('exception when others' in (select prosrc from pg_proc where oid = c_lns)) = 0 then
    raise exception 'ASSERT FAIL (mig 333): trg_kitchen_tickets_lines lipsește / nu e BEFORE INSERT ROW DEFINER cu catch-all';
  end if;

  -- (b3) claim-ul păstrează ordinea pe comandă; retry-ul refuză comanda anulată.
  select prosrc into v_src from pg_proc where oid = c_clm;
  if position('e.queue_seq < kt.queue_seq' in v_src) = 0
     or position('created_at' in v_src) > 0
     or position('kitchen_ticket_held_by_error(kt.order_id, kt.queue_seq' in v_src) = 0
     or position('earlier_ticket_error' in v_src) = 0
     or position('e.status = ''pending''' in v_src) = 0
     or position('kitchen_ticket_held_by_error(e.order_id, e.queue_seq' in v_src) = 0
     or position('SUPERSEDED_BY_REPRINT' in v_src) > 0
     or position('e.claimed_at > now() - interval ''2 minutes''' in v_src) = 0
     -- §3c0b: o retipărire mai nouă în zbor ține tichetul (și îl scutește ca
     -- tichet care ar ține retipărirea); motivul e distinct. KC20 (h).
     or position('kitchen_ticket_held_by_reprint(kt.order_id, kt.queue_seq' in v_src) = 0
     or position('kitchen_ticket_held_by_reprint(e.order_id, e.queue_seq' in v_src) = 0
     or position('reprint_in_flight' in v_src) = 0
     or not has_function_privilege('anon', c_clm, 'execute')
     or not has_function_privilege('authenticated', c_clm, 'execute') then
    raise exception 'ASSERT FAIL (mig 333): bridge_claim_ticket fără gate-ul de ordine / ACL-ul 227';
  end if;
  -- (b3b) diferențele acoperite de o retipărire se închid DOAR la confirmarea
  --       ei REUȘITĂ (în ramura `p_success`, pe `is_reprint`), nu la claim
  --       (verificat mai sus: claim-ul nu mai pomenește SUPERSEDED_BY_REPRINT);
  --       contractul 227 (device, `not_claimed`, idempotență) + ACL-ul 297.
  select prosrc into v_src from pg_proc where oid = c_cnf;
  if position('SUPERSEDED_BY_REPRINT' in v_src) = 0
     or position('if v_ticket.is_reprint then' in v_src) = 0
     or position('if v_ticket.is_reprint then' in v_src) < position('if p_success then' in v_src)
     or position('if v_ticket.is_reprint then' in v_src) > position('set status = ''error''' in v_src)
     or position('wrong_bridge_device' in v_src) = 0
     or position('not_claimed' in v_src) = 0
     or position('prints_kitchen_receipts = true' in v_src) = 0
     or not (select prosecdef from pg_proc where oid = c_cnf)
     or not has_function_privilege('anon', c_cnf, 'execute')
     or not has_function_privilege('authenticated', c_cnf, 'execute') then
    raise exception 'ASSERT FAIL (mig 333): bridge_confirm_ticket fără închiderea pe retipărirea reușită / contractul 227';
  end if;
  select prosrc into v_src from pg_proc where oid = c_rty;
  if position('order_cancelled' in v_src) = 0
     or position('not v_is_cancel' in v_src) = 0
     or position('for share' in v_src) = 0
     or not (select prosecdef from pg_proc where oid = c_rty)
     or has_function_privilege('anon', c_rty, 'execute')
     or not has_function_privilege('authenticated', c_rty, 'execute') then
    raise exception 'ASSERT FAIL (mig 333): kitchen_ticket_retry fără gate-ul pe comanda anulată / ACL-ul 227';
  end if;
  -- (b3c) §3e: retipărirea ia lacătul editării (`for update` pe comandă)
  --       ÎNAINTEA builder-ului, după gate-ul de membru; o semnătură, DEFINER,
  --       search_path exact, ACL-ul 227 (authenticated da, anon nu).
  select prosrc into v_src from pg_proc where oid = c_rpr;
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'kitchen_ticket_reprint') <> 1
     or position('perform 1 from public.orders where id = p_order_id for update' in v_src) = 0
     or position('build_kitchen_ticket_payload(p_order_id, true)' in v_src) = 0
     or position('perform 1 from public.orders where id = p_order_id for update' in v_src)
        > position('build_kitchen_ticket_payload(p_order_id, true)' in v_src)
     or position('is_member(v_rid)' in v_src) = 0
     or position('is_member(v_rid)' in v_src)
        > position('perform 1 from public.orders where id = p_order_id for update' in v_src)
     or not (select prosecdef from pg_proc where oid = c_rpr)
     or not exists (select 1 from pg_proc p, unnest(p.proconfig) c(e)
                     where p.oid = c_rpr
                       and lower(regexp_replace(c.e, '[[:space:]]+', '', 'g')) = 'search_path=public,pg_temp')
     or has_function_privilege('anon', c_rpr, 'execute')
     or not has_function_privilege('authenticated', c_rpr, 'execute') then
    raise exception 'ASSERT FAIL (mig 333): kitchen_ticket_reprint fără lacătul pe comandă înaintea payload-ului / contractul 227';
  end if;

  -- (b4) ordinea cozii (§0c): secvență, implicit nextval, NOT NULL, unică,
  --      fără `nextval` pentru clienți; coada 247 pe queue_seq + scutirea
  --      tichetelor ținute de o eroare; helper-ul fără cale de client.
  if not exists (select 1 from pg_attribute a
                  join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
                 where a.attrelid = 'public.kitchen_tickets'::regclass and a.attname = 'queue_seq'
                   and a.atttypid = 'int8'::regtype and a.attnotnull and not a.attisdropped
                   and pg_get_expr(d.adbin, d.adrelid) like 'nextval(%kitchen_tickets_queue_seq%')
     or not exists (select 1 from pg_index i
                     where i.indrelid = 'public.kitchen_tickets'::regclass and i.indisunique
                       and i.indkey::text = (select attnum::text from pg_attribute
                                              where attrelid = 'public.kitchen_tickets'::regclass and attname = 'queue_seq'))
     or exists (select 1 from public.kitchen_tickets where queue_seq is null)
     or has_sequence_privilege('anon', 'public.kitchen_tickets_queue_seq', 'usage')
     or has_sequence_privilege('authenticated', 'public.kitchen_tickets_queue_seq', 'usage') then
    raise exception 'ASSERT FAIL (mig 333): kitchen_tickets.queue_seq (secvență, not null, unic, fără client)';
  end if;
  select prosrc into v_src from pg_proc where oid = c_get;
  if position('order by kt.queue_seq' in v_src) = 0
     or position('order by t.queue_seq' in v_src) = 0
     or position('order by created_at' in v_src) > 0
     or position('kitchen_ticket_held_by_error(t.order_id, t.queue_seq' in v_src) = 0
     or position('kitchen_ticket_held_by_reprint(t.order_id, t.queue_seq' in v_src) = 0
     or position('25 seconds' in v_src) = 0
     or position('prints_kitchen_receipts = true' in v_src) = 0
     or position('least(coalesce(p_limit, 5), 20)' in v_src) = 0
     or not (select prosecdef from pg_proc where oid = c_get)
     or not has_function_privilege('anon', c_get, 'execute')
     or not has_function_privilege('authenticated', c_get, 'execute') then
    raise exception 'ASSERT FAIL (mig 333): bridge_get_pending_tickets fără ordinea pe queue_seq / contractul 247';
  end if;
  select prosrc into v_src from pg_proc where oid = c_hld;
  if (select prosecdef from pg_proc where oid = c_hld)
     or position('e.status = ''error''' in v_src) = 0
     or position('BRIDGE_TIMEOUT' in v_src) = 0
     -- scutirile: tichetul ȚINUT (retipărire / ANULAT) și tichetul ÎN EROARE
     -- (retipărire — bucătăria are originalul; ANULAT — hârtie în plus). KC20 (f).
     or position('not coalesce(p_is_reprint, false)' in v_src) = 0
     or position('not coalesce(p_is_cancellation, false)' in v_src) = 0
     or position('and not e.is_reprint' in v_src) = 0
     or position('and not e.is_cancellation' in v_src) = 0
     or not exists (select 1 from pg_proc p, unnest(p.proconfig) c(e)
                     where p.oid = c_hld
                       and lower(regexp_replace(c.e, '[[:space:]]+', '', 'g')) = 'search_path=public,pg_temp') then
    raise exception 'ASSERT FAIL (mig 333): kitchen_ticket_held_by_error (INVOKER, error, scutirile BRIDGE_TIMEOUT / retipărire / ANULAT)';
  end if;
  foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
    if has_function_privilege(v_role, c_hld, 'execute') then
      raise exception 'ASSERT FAIL (mig 333): kitchen_ticket_held_by_error apelabil de %', v_role;
    end if;
  end loop;
  -- (b5) §3c0b: retipărirea MAI NOUĂ (`r.queue_seq > p_queue_seq`), `pending`
  --      sau `sent` proaspăt (2 minute, ca originalele), ține doar tichetele de
  --      LUCRU (retipărirea și ANULAT scutite); INVOKER, fără client.
  select prosrc into v_src from pg_proc where oid = c_hrp;
  if (select prosecdef from pg_proc where oid = c_hrp)
     or position('r.is_reprint' in v_src) = 0
     or position('r.queue_seq > p_queue_seq' in v_src) = 0
     or position('r.status = ''pending''' in v_src) = 0
     or position('r.claimed_at > now() - interval ''2 minutes''' in v_src) = 0
     or position('not coalesce(p_is_reprint, false)' in v_src) = 0
     or position('not coalesce(p_is_cancellation, false)' in v_src) = 0
     or not exists (select 1 from pg_proc p, unnest(p.proconfig) c(e)
                     where p.oid = c_hrp
                       and lower(regexp_replace(c.e, '[[:space:]]+', '', 'g')) = 'search_path=public,pg_temp') then
    raise exception 'ASSERT FAIL (mig 333): kitchen_ticket_held_by_reprint (INVOKER, retipărire mai nouă pending / sent proaspăt, scutirile)';
  end if;
  foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
    if has_function_privilege(v_role, c_hrp, 'execute') then
      raise exception 'ASSERT FAIL (mig 333): kitchen_ticket_held_by_reprint apelabil de %', v_role;
    end if;
  end loop;

  -- (c) trigger-ul: AFTER UPDATE ROW (tgtype 17 EXACT), UPDATE OF status ȘI
  --     doar status, cu WHEN, ne-amânat, activ.
  if not exists (
    select 1 from pg_trigger t
     where t.tgname = 'trg_kitchen_ticket_on_cancel'
       and t.tgrelid = 'public.orders'::regclass
       and t.tgfoid = c_trg
       and t.tgtype = 17
       and t.tgenabled = 'O'
       and not t.tgdeferrable
       and t.tgqual is not null
       -- int2vector → text = numerele coloanelor separate prin spațiu
       and t.tgattr::text = (select attnum::text from pg_attribute
                              where attrelid = 'public.orders'::regclass and attname = 'status')
  ) then
    raise exception 'ASSERT FAIL (mig 333): trg_kitchen_ticket_on_cancel lipsește sau are altă formă';
  end if;
  -- trigger-ul de enqueue 227 rămâne neatins (after insert, deferred)
  if not exists (
    select 1 from pg_trigger
     where tgname = 'trg_enqueue_kitchen_ticket' and tgrelid = 'public.orders'::regclass
       and tgtype = 5 and tgdeferrable and tginitdeferred
  ) then
    raise exception 'ASSERT FAIL (mig 333): trg_enqueue_kitchen_ticket (227) nu mai e after insert deferred';
  end if;

  -- (d) update_order_items: o semnătură, invariantele 079…320 + blocul nou.
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'update_order_items') <> 1 then
    raise exception 'ASSERT FAIL (mig 333): update_order_items trebuie să aibă O singură semnătură';
  end if;
  select prosrc into v_src from pg_proc where oid = c_uoi;
  if v_src !~ 'source_item_id' or v_src !~ 'v_same_config' or v_src !~ 'not v_strict'
     or v_src !~ 'for update' or v_src !~ '40001' or v_src !~ 'missing_required_group'
     or v_src !~ 'too_many_in_group' or v_src !~ 'duplicate_options' or v_src !~ 'skip_item_audit'
     or v_src !~ '_refresh_order_totals' or v_src !~ 'public_happy_hour_now' or v_src !~ 'partial payments'
     or v_src !~ 'sold_out_keep_order' or v_src !~ 'invalid_quantity' or v_src !~ 'greatest\(20' then
    raise exception 'ASSERT FAIL (mig 333): update_order_items a pierdut un invariant al lanțului 079…320';
  end if;
  if position('build_kitchen_ticket_change_payload(p_order_id, v_old_lines, ''change'')' in v_src) = 0
     or position('kitchen change ticket skipped' in v_src) = 0
     or position('''product_name_snapshot'', product_name_snapshot' in v_src) = 0
     or position('v_kt_payload, clock_timestamp()' in v_src) = 0 then
    raise exception 'ASSERT FAIL (mig 333): update_order_items fără tichetul de modificare (catch-all)';
  end if;
  if not exists (select 1 from pg_proc p, unnest(p.proconfig) c(e)
                  where p.oid = c_uoi
                    and lower(regexp_replace(c.e, '[[:space:]]+', '', 'g')) = 'search_path=public,pg_temp') then
    raise exception 'ASSERT FAIL (mig 333): update_order_items fără search_path = public, pg_temp';
  end if;
  if has_function_privilege('anon', c_uoi, 'execute')
     or not has_function_privilege('authenticated', c_uoi, 'execute') then
    raise exception 'ASSERT FAIL (mig 333): ACL-ul lui update_order_items (anon interzis, authenticated permis)';
  end if;

  -- (e) coada rămâne închisă scrierilor directe de client (227).
  if has_table_privilege('authenticated', 'public.kitchen_tickets', 'INSERT')
     or has_table_privilege('authenticated', 'public.kitchen_tickets', 'UPDATE') then
    raise exception 'ASSERT FAIL (mig 333): authenticated poate scrie direct în kitchen_tickets';
  end if;

  raise notice 'mig 333: tichetele de MODIFICARE și ANULARE pentru bucătărie OK';
end $$;

commit;
