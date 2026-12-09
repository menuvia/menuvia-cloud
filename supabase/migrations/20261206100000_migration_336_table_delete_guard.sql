-- =============================================================================
-- Migration 336 — ștergerea unei mese folosite e refuzată în DATE (lotul C5c)
-- =============================================================================
-- Ce se întâmpla la `DELETE from tables` (politica „tables: admin delete”, deci
-- owner/manager și partenerul cu acces acordat, mig 286), după FK-urile vii:
--   orders.table_id            → SET NULL (003)
--   reservations.table_id      → SET NULL (057)
--   table_sessions.table_id    → CASCADE  (084)
--     └ orders.session_id      → SET NULL
--     └ table_payments         → CASCADE  (203)
--         └ table_payment_items → CASCADE (229)
--   qr_tokens / waiter_table_assignments → CASCADE (config, inofensiv)
-- Defecte REALE, reproduse pe replay:
--   (1) o comandă DESCHISĂ (new…served) rămânea fără masă: dispărea din „Stadiu
--       mese”, ospătarul nu mai știa unde s-o ducă, nota mesei nu se mai putea
--       închide prin `close_session_orders` (sesiunea fusese ștearsă);
--   (2) sesiunea QR DESCHISĂ era ștearsă în cascadă: oaspeții de la masă
--       pierdeau nota, iar comenzile lor pierdeau `session_id`;
--   (3) o rezervare VIITOARE (pending/confirmed/seated) pierdea masa TĂCUT —
--       clientul vine, masa nu mai e a lui, iar EXCLUDE-ul (121) nu mai apără
--       intervalul;
--   (4) o plată online ÎN CURS (`processing`; `created`/`failed` CU intent
--       atașat — `failed` e încă confirmabil, mig 207; `created` fără intent
--       doar în fereastra begin→attach de 15 min, TTL-ul din 229) era ștearsă: webhook-ul Stripe care vine
--       după aceea găsește `unknown_intent` în `settle_table_payment`, deci
--       banii sunt luați de pe card și NU ajung în `order_payments` — clasa
--       „bani fără bon”;
--   (5) o plată online REUȘITĂ (`succeeded`) era și ea ștearsă în cascadă,
--       împreună cu sesiunea închisă: dispărea singura legătură intent Stripe ↔
--       sesiune ↔ comenzi (și `settle_note`, nota de verificare a refund-ului).
-- Fix: `trg_tables_block_delete_in_use` (BEFORE DELETE ROW, tgtype 11) refuză
-- ștergerea cât timp masa are (1)–(5), cu hint `table_in_use`, un mesaj care
-- spune CE blochează și DETAIL = lista de coduri (`open_orders`,
-- `open_session`, `reservations`, `online_payments`), pe care clientul o
-- traduce. Recomandarea e DEZACTIVAREA (`is_active = false`), care păstrează
-- tot și închide sesiunea (trg_close_sessions_on_table_deactivate, 084).
-- ISTORICUL NU blochează: comenzile paid/cancelled/closed își pierd masa ca
-- azi (SET NULL), rezervările trecute la fel, sesiunile închise FĂRĂ plăți
-- online reușite se șterg ca azi. (5) blochează DELIBERAT: alternativa
-- „table_sessions.table_id → SET NULL” ar face coloana NULL-abilă, iar
-- verificările de token din begin_table_payment / begin_split_payment /
-- get_table_bill (`v_tok.table_id <> v_sess.table_id`) ar da NULL = trecut pe
-- o sesiune orfană — o slăbire a unui gate de bani, deci respinsă.
-- `canceled` nu blochează (nu s-au mișcat bani, intentul nu mai poate reuși);
-- nici `created`/`failed` FĂRĂ intent mai vechi de 15 min (un „Plătește
-- online” abandonat: niciun webhook nu mai poate veni pentru el, iar nimic nu-l
-- mută vreodată în `canceled` — altfel masa n-ar mai putea fi ștearsă NICIODATĂ).
--
-- DEFINER (`public, pg_temp`): sub INVOKER, partenerul cu acces acordat nu
-- vede comenzile/rezervările/plățile prin RLS (mig 286 — doar meniu + mese),
-- deci gate-ul ar fi ORB exact pentru el. Partenerul FĂRĂ consimțământ nu
-- ajunge la trigger: RLS-ul filtrează rândul (0 rânduri, fără oracol).
-- Erasure-ul de tenant e SCUTIT: în cascada de la `restaurants` (GDPR, mig
-- 282/284) părintele e deja șters la momentul acțiunii RI (tiparul mig 275),
-- altfel o comandă deschisă ar bloca ștergerea contului (Art. 17).
-- Funcție de trigger: ZERO EXECUTE pentru roluri client (RP13).
-- =============================================================================

begin;

create or replace function public.tables_block_delete_in_use()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_codes  text[] := '{}';
  v_labels text[] := '{}';
begin
  -- Erasure de tenant (cascada de la restaurants): restaurantul nu mai există.
  if not exists (select 1 from public.restaurants r where r.id = old.restaurant_id) then
    return old;
  end if;

  -- Serializare cu schimbările CONCURENTE de status (recenzie CodeRabbit pe
  -- #422): un UPDATE doar pe status (rezervare cancelled→confirmed, comandă
  -- closed→served prin `orders: admin all`, plată created→cu intent) NU
  -- schimbă cheia FK, deci NU așteaptă lacătul pe rândul mesei. Fără blocare,
  -- verificarea de mai jos citea starea veche, schimbarea comitea înaintea
  -- acțiunii FK, iar SET NULL / CASCADE lovea un rând devenit între timp
  -- blocant (rezervare confirmată fără masă, plată cu intent ștearsă). Se
  -- blochează TOATE rândurile dependente (inclusiv cele terminale — tocmai
  -- ele pot redeveni active), ÎNAINTE de decizie: un updater concurent e
  -- așteptat, iar verificarea vede rezultatul lui comis. Cost proporțional:
  -- acțiunile FK ating oricum fiecare dintre aceste rânduri în aceeași
  -- instrucțiune. Inserările noi cu `table_id = old.id` așteaptă deja lacătul
  -- DELETE-ului pe rândul mesei (KEY SHARE vs FOR UPDATE).
  perform 1 from public.reservations rv where rv.table_id = old.id for share;
  perform 1 from public.orders o where o.table_id = old.id for share;
  perform 1 from public.table_sessions s where s.table_id = old.id for share;
  perform 1
     from public.table_payments tp
     join public.table_sessions s on s.id = tp.session_id
    where s.table_id = old.id
      for share of tp;

  if exists (
    select 1 from public.orders o
     where o.table_id = old.id
       and o.status not in ('paid', 'cancelled', 'closed')
  ) then
    v_codes  := v_codes  || 'open_orders'::text;
    v_labels := v_labels || 'comenzi deschise'::text;
  end if;

  if exists (
    select 1 from public.table_sessions s
     where s.table_id = old.id
       and s.status = 'open'
  ) then
    v_codes  := v_codes  || 'open_session'::text;
    v_labels := v_labels || 'o sesiune QR deschisă'::text;
  end if;

  if exists (
    select 1 from public.reservations rv
     where rv.table_id = old.id
       and rv.status in ('pending', 'confirmed', 'seated')
       and rv.ends_at > now()
  ) then
    v_codes  := v_codes  || 'reservations'::text;
    v_labels := v_labels || 'rezervări viitoare'::text;
  end if;

  if exists (
    select 1
      from public.table_payments tp
      join public.table_sessions s on s.id = tp.session_id
     where s.table_id = old.id
       and (
             tp.status in ('processing', 'succeeded')
             -- created/failed sunt VII doar cu intent atașat (confirmabil, 207/292)
             -- sau, fără intent, în fereastra begin→attach (TTL 15 min, 229):
             -- un „Plătește online” abandonat nu mai poate primi webhook, deci
             -- nu are voie să blocheze ștergerea pe veci.
             or (tp.status in ('created', 'failed')
                 and (tp.stripe_payment_intent_id is not null
                      or tp.created_at > now() - interval '15 minutes'))
           )
  ) then
    v_codes  := v_codes  || 'online_payments'::text;
    v_labels := v_labels || 'plăți online (în curs sau încasate)'::text;
  end if;

  if cardinality(v_codes) > 0 then
    raise exception 'Masa „%” nu poate fi ștearsă: are %. Dezactiveaz-o în loc s-o ștergi — istoricul rămâne intact.',
      old.name, array_to_string(v_labels, ', ')
      using errcode = 'P0001',
            hint    = 'table_in_use',
            detail  = array_to_string(v_codes, ',');
  end if;

  return old;
end;
$$;

revoke all on function public.tables_block_delete_in_use() from public, anon, authenticated, service_role;

drop trigger if exists trg_tables_block_delete_in_use on public.tables;
create trigger trg_tables_block_delete_in_use
  before delete on public.tables
  for each row execute function public.tables_block_delete_in_use();

-- ── Asserții fail-closed ─────────────────────────────────────────────────────
do $$
declare
  v_tgtype int;
  v_def    boolean;
  v_cfg    text[];
  v_src    text;
begin
  select t.tgtype into v_tgtype
    from pg_trigger t
   where t.tgrelid = 'public.tables'::regclass
     and t.tgname = 'trg_tables_block_delete_in_use'
     and t.tgenabled = 'O';
  if v_tgtype is distinct from 11 then
    raise exception '336: trg_tables_block_delete_in_use lipsește / tgtype % (trebuia 11 = BEFORE DELETE ROW)', v_tgtype;
  end if;

  select p.prosecdef, p.proconfig, p.prosrc into v_def, v_cfg, v_src
    from pg_proc p where p.oid = 'public.tables_block_delete_in_use()'::regprocedure;
  if not v_def or not ('search_path=public, pg_temp' = any (v_cfg)) then
    raise exception '336: tables_block_delete_in_use trebuie DEFINER cu search_path = public, pg_temp';
  end if;

  -- Lacătele de serializare stau ÎNAINTEA primei verificări (recenzia #422).
  if position('where rv.table_id = old.id for share;' in v_src) = 0
     or position('where o.table_id = old.id for share;' in v_src) = 0
     or position('where s.table_id = old.id for share;' in v_src) = 0
     or position('for share of tp;' in v_src) = 0
     or position('for share of tp;' in v_src) > position('if exists (' in v_src) then
    raise exception '336: tables_block_delete_in_use trebuie să blocheze dependenții (for share) ÎNAINTEA verificărilor';
  end if;

  if has_function_privilege('anon', 'public.tables_block_delete_in_use()', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.tables_block_delete_in_use()', 'EXECUTE') then
    raise exception '336: funcția de trigger nu are voie să fie executabilă de roluri client (RP13)';
  end if;
end $$;

commit;
