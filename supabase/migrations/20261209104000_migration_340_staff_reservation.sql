-- Migration 340: rezervare la telefon / walk-in adăugată de PERSONAL
-- (lotul C2e, decizie de fondator, dec 2026)
--
-- Problema: tabela `reservations` primea rânduri doar din widgetul public
-- (`create_reservation_public`, anon) și din INSERT-ul direct al owner-ului /
-- managerului sub `reservations_admin`. Nu exista niciun formular în panou, iar
-- ospătarul NU are nicio politică de INSERT (073/143: doar citire + tranziții
-- de status) — deci un client care suna sau intra pe ușă nu putea fi trecut în
-- sistem de omul care îl primea. Și chiar și owner-ul, pe INSERT direct, ar fi
-- trebuit să inventeze un telefon: `customer_phone` e NOT NULL + CHECK
-- `length(trim) > 0` (057).
--
-- DECIZIE DE FONDATOR: telefonul e OPȚIONAL pentru rezervările personalului.
-- Lipsa lui se stochează ca o SANTINELĂ FĂRĂ NICIO CIFRĂ: '—' (U+2014).
-- Aceeași regulă ca '[anonimizat]' (mig 280) — o cerință, nu o coincidență:
--   * `get_reservation_no_show_counts` (234) grupează recidiviștii pe ultimele
--     9 cifre cu filtru `length(cifre) >= 9` → santinela cade SINGURĂ din
--     raport (o santinelă cu cifre ar lipi TOȚI clienții fără telefon într-un
--     singur „recidivist” inventat);
--   * `fn_sms_normalize_ro_phone` (228) întoarce NULL pe un șir fără cifre →
--     `enqueue_sms` sare (return null) → niciun SMS; `claim_reservation_reminders`
--     (234) cere email SAU mobil normalizabil → rândul nu e revendicat;
--   * CHECK-ul 057 rămâne NEATINS (santinela are lungime 1).
-- Clientul (`NO_PHONE_SENTINEL` în src/lib/staffReservation.ts) o recunoaște ca
-- să afișeze „fără telefon” în limba personalului și să NU randeze `tel:`.
--
-- Ce face:
--   1. `create_reservation_staff(...) returns jsonb` — DEFINER `public, pg_temp`,
--      EXECUTE DOAR `authenticated` (revoke explicit din public, anon,
--      service_role). Ordinea guard-urilor (toate ÎNAINTEA scrierii, fiecare cu
--      hint — contractul e HINT-ul):
--        a. `auth.uid()` obligatoriu                → `auth_required` (42501);
--        b. rolul prin `my_role`: owner / manager / waiter; bucătăria sau un
--           străin                                 → `role_insufficient` (42501).
--           Plus apartenență REALĂ (owner-ul restaurantului sau un rând în
--           `restaurant_memberships`): fondatorul în founder-view CITEȘTE
--           rezervările, read-only (decizie de fondator, mig 339) — rolul
--           virtual de manager pe care `my_role` i-l dă prin
--           `is_platform_admin()` nu ajunge ca să SCRIE prin acest DEFINER,
--           exact cum politicile de scriere îl refuză pe tabelă;
--        c. idempotența, pasul 1 (cheie opțională, ACELAȘI index unic parțial
--           (restaurant_id, idempotency_key) din 273): retrimiterea întoarce
--           rândul existent cu `already = true` — imediat DUPĂ autorizare și
--           ÎNAINTEA validărilor (ca 273: o retrimitere după ce fereastra de
--           timp a expirat își găsește rândul, nu `starts_out_of_range`);
--        c'. modulul `reservations` pornit          → `module_disabled`;
--        d. sursa ∈ {phone, walk_in, dashboard}      → `invalid_source`
--           (NICIODATĂ `public`: rate-limit-ul 115 se aplică DOAR pe `public`,
--           iar personalul nu are voie să se dea drept widget);
--        e. numele: obligatoriu, cu excepția walk-in-ului, unde gol = 'Walk-in';
--           ≤ 120 caractere                         → `name_required`;
--        f. telefonul: gol → santinela; altfel E.164 STRICT
--           `^\+[1-9][0-9]{7,14}$` (clientul convertește cu `toE164` din
--           PhoneInput — un „07…” național ar reintroduce coliziunea PH-4)
--                                                   → `invalid_phone`;
--        g. persoane 1–100                          → `invalid_party_size`;
--        h. ora: NULL = acum (walk-in); fereastră [acum − 30 min, acum + 400
--           zile] pe telefon / panou (o rezervare `confirmed` mai veche de
--           grația no-show-ului 234 ar deveni `no_show` FALS la tick-ul
--           următor, numărat la recidiviști), [acum − 6 h, …] pe walk-in
--           (`seated`, fără no-show automat) → `starts_out_of_range`;
--        i. idempotența, pasul 2: același lookup DUPĂ lacăt (cursa
--           concurentă), plus backstop pe unique_violation care RE-ARUNCĂ
--           violările străine;
--        j. masa (opțională): a ACELUIAȘI local și activă → `table_invalid`
--           (o singură eroare pentru „nu există” și „e a altuia”); lacătul per
--           restaurant al lui `create_reservation_public` (199/273:
--           `reservation:<restaurant>`), apoi predicatul EXACT al EXCLUDE-ului
--           121/289 (`status not in ('cancelled','no_show','expired')`,
--           `tstzrange [)`) → `table_unavailable`; constrângerea rămâne
--           autoritatea (backstop exclusion_violation → același hint).
--      Starea: walk-in → `seated` (omul e deja în local; fără SMS de
--      confirmare, fără reminder, fără no-show automat); telefon / panou →
--      `confirmed` (personalul a acceptat-o — SMS-ul de confirmare pleacă doar
--      dacă există telefon, prin trigger-ul existent 228/328).
--      Durata: `reservation_settings.reservation_duration` (implicit 90).
--      Fără validarea programului / preavizului: acelea protejează localul de
--      oaspetele anonim; personalul ÎȘI cunoaște programul (și walk-in-ul e prin
--      definiție „acum”).
--
-- Neatins: politicile pe `reservations`, EXCLUDE-ul 121/289, rate-limit-ul 115,
-- trigger-ele SMS (228/328) și email (255/327), `create_reservation_public`.
--
-- Rezidual consemnat, NEadresat: trigger-ul de email către owner (255) trimite
-- „rezervare nouă” și pentru rezervările introduse de personal (inclusiv
-- walk-in-uri) — semnal operațional, nu gate; filtrarea pe `source` e o
-- decizie separată.
--
-- Teste: tests/sql/auto/340_staff_reservation.sql (SR40-1…SR40-13).

begin;

set local lock_timeout      = '10s';
set local statement_timeout = '60s';

create or replace function public.create_reservation_staff(
  p_restaurant_id    uuid,
  p_customer_name    text,
  p_customer_phone   text,
  p_party_size       integer,
  p_starts_at        timestamptz default null,
  p_source           text        default 'phone',
  p_table_id         uuid        default null,
  p_special_requests text        default null,
  p_customer_email   text        default null,
  p_idempotency_key  uuid        default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  -- Santinela „fără telefon”: FĂRĂ CIFRE (vezi antetul). Paritate cu
  -- NO_PHONE_SENTINEL din src/lib/staffReservation.ts (test STR1).
  c_no_phone constant text := '—';
  v_uid      uuid := auth.uid();
  v_role     public.member_role;
  v_name     text;
  v_phone    text;
  v_email    text;
  v_starts   timestamptz;
  v_ends     timestamptz;
  v_duration integer;
  v_status   text;
  v_table    uuid;
  v_ex       record;
  v_new_id   uuid;
  v_new_code text;
begin
  if v_uid is null then
    raise exception 'Autentificare necesară'
      using errcode = '42501', hint = 'auth_required';
  end if;

  -- Rolul + apartenența REALĂ: fondatorul în founder-view primește din
  -- `my_role` un rol virtual de manager, dar pe rezervări e read-only (339).
  v_role := public.my_role(p_restaurant_id);
  if v_role is null or v_role not in ('owner', 'manager', 'waiter')
     or not (exists (select 1 from public.restaurants r
                      where r.id = p_restaurant_id and r.owner_id = v_uid)
             or exists (select 1 from public.restaurant_memberships m
                         where m.restaurant_id = p_restaurant_id and m.user_id = v_uid)) then
    raise exception 'Rolul tău nu poate adăuga rezervări'
      using errcode = '42501', hint = 'role_insufficient';
  end if;

  -- Idempotență, pasul 1: retrimiterea SECVENȚIALĂ (dublu-tap, răspuns
  -- pierdut). Stă imediat DUPĂ autorizare și ÎNAINTEA tuturor validărilor
  -- (precedentul 273): o retrimitere a unei rezervări deja comise trebuie să-și
  -- găsească rândul chiar dacă între timp fereastra de timp a expirat (telefon
  -- la −29 min, răspuns pierdut, retrimis peste 2 min → altfel
  -- `starts_out_of_range` pe o rezervare care EXISTĂ). Validările de mai jos se
  -- aplică doar la CREAREA unui rând nou.
  if p_idempotency_key is not null then
    select r.id, r.status, r.confirmation_code into v_ex
      from public.reservations r
     where r.restaurant_id = p_restaurant_id
       and r.idempotency_key = p_idempotency_key;
    if found then
      return jsonb_build_object('ok', true, 'already', true, 'id', v_ex.id,
                                'status', v_ex.status, 'confirmation_code', v_ex.confirmation_code);
    end if;
  end if;

  if not public.is_module_enabled(p_restaurant_id, 'reservations') then
    raise exception 'Modulul de rezervări nu este activ'
      using hint = 'module_disabled';
  end if;

  if p_source is null or p_source not in ('phone', 'walk_in', 'dashboard') then
    raise exception 'Sursă de rezervare invalidă'
      using hint = 'invalid_source';
  end if;

  v_name := nullif(trim(coalesce(p_customer_name, '')), '');
  if v_name is null and p_source = 'walk_in' then
    v_name := 'Walk-in';
  end if;
  if v_name is null or length(v_name) > 120 then
    raise exception 'Numele clientului este obligatoriu (max. 120 de caractere)'
      using hint = 'name_required';
  end if;

  v_phone := nullif(trim(coalesce(p_customer_phone, '')), '');
  if v_phone is null then
    v_phone := c_no_phone;
  elsif v_phone !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception 'Telefon invalid (format internațional, ex. +40722123456)'
      using hint = 'invalid_phone';
  end if;

  if p_party_size is null or p_party_size < 1 or p_party_size > 100 then
    raise exception 'Numărul de persoane trebuie să fie între 1 și 100'
      using hint = 'invalid_party_size';
  end if;

  v_starts := coalesce(p_starts_at, now());
  -- Podeaua în trecut depinde de sursă: o rezervare `confirmed` cu ora trecută
  -- de grația no-show-ului (234, podea 30 min) ar fi marcată `no_show` la
  -- următorul tick orar și numărată la recidiviști pe telefonul unui om care a
  -- venit sau încă stă la masă. Oaspetele deja în local se înregistrează ca
  -- walk-in (`seated`), care păstrează fereastra de 6 ore.
  -- (CASE-ul stă în paranteze: parserul PL/pgSQL ar lua primul `then` drept
  -- sfârșitul condiției din IF.)
  if v_starts < now() - (case when p_source = 'walk_in' then interval '6 hours'
                              else interval '30 minutes' end)
     or v_starts > now() + interval '400 days' then
    raise exception 'Ora rezervării este în afara intervalului permis'
      using hint = 'starts_out_of_range';
  end if;

  v_email := nullif(trim(coalesce(p_customer_email, '')), '');

  if p_table_id is not null then
    select t.id into v_table
      from public.tables t
     where t.id = p_table_id
       and t.restaurant_id = p_restaurant_id
       and t.is_active = true;
    if v_table is null then
      raise exception 'Masa aleasă nu există'
        using hint = 'table_invalid';
    end if;
  end if;

  select coalesce(
           (select s.reservation_duration from public.reservation_settings s
             where s.restaurant_id = p_restaurant_id),
           90)
    into v_duration;
  v_ends := v_starts + make_interval(mins => greatest(v_duration, 1));

  -- Serializare cu rezervările publice (același lacăt ca 199/273).
  perform pg_advisory_xact_lock(hashtext('reservation:' || p_restaurant_id::text));

  -- Idempotență, pasul 2: cursa CONCURENTĂ (cine a intrat primul a comis deja).
  if p_idempotency_key is not null then
    select r.id, r.status, r.confirmation_code into v_ex
      from public.reservations r
     where r.restaurant_id = p_restaurant_id
       and r.idempotency_key = p_idempotency_key;
    if found then
      return jsonb_build_object('ok', true, 'already', true, 'id', v_ex.id,
                                'status', v_ex.status, 'confirmation_code', v_ex.confirmation_code);
    end if;
  end if;

  if v_table is not null and exists (
    select 1 from public.reservations r
     where r.table_id = v_table
       and r.status not in ('cancelled', 'no_show', 'expired')
       and tstzrange(r.starts_at, r.ends_at, '[)') && tstzrange(v_starts, v_ends, '[)')
  ) then
    raise exception 'Masa aleasă nu mai este disponibilă pentru acest interval'
      using errcode = 'check_violation', hint = 'table_unavailable';
  end if;

  v_status := case when p_source = 'walk_in' then 'seated' else 'confirmed' end;

  begin
    insert into public.reservations as r (
      restaurant_id, table_id,
      customer_name, customer_phone, customer_email,
      party_size, special_requests,
      starts_at, ends_at,
      status, source, idempotency_key
    )
    values (
      p_restaurant_id, v_table,
      v_name, v_phone, v_email,
      p_party_size, nullif(trim(coalesce(p_special_requests, '')), ''),
      v_starts, v_ends,
      v_status, p_source, p_idempotency_key
    )
    returning r.id, r.confirmation_code into v_new_id, v_new_code;
  exception
    when exclusion_violation then
      raise exception 'Masa aleasă nu mai este disponibilă pentru acest interval'
        using errcode = 'check_violation', hint = 'table_unavailable';
    when unique_violation then
      select r.id, r.status, r.confirmation_code into v_ex
        from public.reservations r
       where r.restaurant_id = p_restaurant_id
         and p_idempotency_key is not null
         and r.idempotency_key = p_idempotency_key;
      if not found then
        raise;
      end if;
      return jsonb_build_object('ok', true, 'already', true, 'id', v_ex.id,
                                'status', v_ex.status, 'confirmation_code', v_ex.confirmation_code);
  end;

  return jsonb_build_object('ok', true, 'already', false, 'id', v_new_id,
                            'status', v_status, 'confirmation_code', v_new_code);
end;
$$;

comment on function public.create_reservation_staff(uuid, text, text, integer, timestamptz, text, uuid, text, text, uuid) is
  'Mig 340: rezervare la telefon / walk-in adăugată de personal (owner/manager/waiter). Telefon opțional → santinela fără cifre ''—''. Contractul e HINT-ul.';

revoke all on function public.create_reservation_staff(uuid, text, text, integer, timestamptz, text, uuid, text, text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.create_reservation_staff(uuid, text, text, integer, timestamptz, text, uuid, text, text, uuid)
  to authenticated;

-- Asserții fail-closed (o singură evaluare; clichetul VIU e suita auto/340).
do $$
declare
  v_oid oid := 'public.create_reservation_staff(uuid, text, text, integer, timestamptz, text, uuid, text, text, uuid)'::regprocedure;
begin
  if (select count(*) from pg_proc where proname = 'create_reservation_staff'
        and pronamespace = 'public'::regnamespace) <> 1 then
    raise exception 'mig 340: create_reservation_staff trebuie să aibă exact o semnătură';
  end if;
  if has_function_privilege('anon', v_oid, 'execute')
     or not has_function_privilege('authenticated', v_oid, 'execute') then
    raise exception 'mig 340: EXECUTE greșit pe create_reservation_staff';
  end if;
  if (select proconfig from pg_proc where oid = v_oid) is distinct from array['search_path=public, pg_temp'] then
    raise exception 'mig 340: search_path fără pg_temp';
  end if;
end $$;

commit;
