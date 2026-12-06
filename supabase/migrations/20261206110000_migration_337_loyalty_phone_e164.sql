-- =============================================================================
-- Migration 337: telefonul cardului de fidelitate în E.164 + cardul unui număr
-- nu mai poate fi citit/folosit de alt dispozitiv fără codul cardului (PH-4b,
-- lotul C8c)
-- =============================================================================
-- Context: PH-4 (sept 2026) a pus prefixul de țară VIZIBIL pe telefoanele
-- oaspetelui (rezervare, ridicare), dar câmpul de telefon al cardului de puncte
-- de pe meniul QR a rămas un `<input>` liber: turistul suedez care scria
-- „070 123 45 67" ajungea, prin `fn_loyalty_phone_hash` (226), pe ACELAȘI hash
-- ca românul cu 0701 234 567 — adică pe PORTOFELUL lui. Iar portofelul se
-- citea doar cu telefonul: `get_loyalty_state` întorcea punctele ȘI
-- `short_code`-ul (exact codul pe care staff-ul îl răscumpără, 226 §8), deci
-- oricine tasta numărul altcuiva îi vedea codul și îi putea ridica recompensa.
--
-- Ce face:
--   1. `fn_loyalty_phone_hash` (226→337) — aceeași funcție, plus O regulă:
--      forma internațională cu „00" a unui număr STRĂIN („0046…") devine aceeași
--      cu forma cu „+" („+46…"). Toate celelalte intrări dau EXACT hash-ul de
--      dinainte (portofelele existente nu se pierd):
--        • „07…", „+40 7…", „0040 7…", „40 7…" (11 cifre) → md5('07…'),
--          neschimbat (sursa: 226 §4a);
--        • „+46 70…" → md5('4670…'), neschimbat — cifrele unui E.164 străin
--          încep cu 1–9, iar forma canonică românească începe cu 0, deci un
--          E.164 străin NU poate cădea pe un portofel românesc.
--      Clientul trimite acum MEREU E.164 (PhoneInput + toE164), deci coliziunea
--      PH-4b dispare pentru orice număr salvat de acum încolo.
--   2. `fn_loyalty_wallet_readable` — sursa UNICĂ a regulii „portofelul găsit pe
--      telefon e al acestui dispozitiv": dispozitivul l-a creat (`anon_id`
--      egal) SAU arată codul cardului (`short_code`, 6 caractere).
--   3. `get_loyalty_state` (226→258→337, semnătură NOUĂ cu `p_short_code`,
--      DROP + CREATE — un `create or replace` ar lăsa ambele semnături și
--      PostgREST ar da PGRST203 la ORICE apel, ca `register_affiliate` 243):
--      un portofel găsit pe telefon care NU e al dispozitivului e tratat ca
--      INEXISTENT (cade pe cardul anonim al dispozitivului, ca înainte) — deci
--      răspunsul e IDENTIC cu cel pentru un număr neînrolat: fără oracol de
--      înrolare. Rate-limit-ul 258 (40/5 min per token, ÎNAINTEA oricărei
--      citiri, deci și înaintea verificării codului) și VOLATILE rămân; forma
--      răspunsului e neschimbată (7 chei; `{enabled, rate_limited}` peste plafon).
--   4. `loyalty_attach_order` (226→337, semnătură NOUĂ, DROP + CREATE): o
--      comandă se leagă de portofelul unui număr DOAR dacă e al dispozitivului
--      (aceeași regulă); altfel merge pe cardul anonim al dispozitivului, iar
--      numărul NU se mai lipește pe el (e deja luat). Închide „ocuparea": cine
--      lega primul numărul altcuiva de cardul LUI primea, pe codul vechi, toate
--      punctele pe care victima le câștiga ulterior cu numărul ei. Identitatea
--      cere acum un `anon_id` valid SAU telefon + cod (fără cod, telefonul singur
--      nu mai deschide un portofel).
--   5. Ghicirea CODULUI are plafon propriu, pe (restaurant, număr), în AMBELE
--      RPC-uri (`fn_loyalty_code_guess_allowed`, 20 / 15 min): rate-limit-ul 258
--      e per token de masă și există DOAR în `get_loyalty_state`, iar
--      `loyalty_attach_order` cu `p_anon_id => null` + cod greșit întorcea
--      `identity_required` FĂRĂ să consume comanda — o singură comandă reală
--      dădea încercări NELIMITATE pe cele 16^6 coduri (recenzia lotului C8c).
--      Plafonul se aplică ORICUI arată un cod pe un număr, cu excepția
--      dispozitivului care deține deja portofelul (`anon_id` egal) — deci și pe
--      numerele NEÎNROLATE (răspunsul peste plafon nu e oracol de înrolare);
--      cheia pe număr, nu pe token, ca rotirea meselor să nu înmulțească
--      încercările. Peste plafon: `{enabled, rate_limited}` / `{ok:false,
--      reason:'rate_limited'}`, comanda NEATINSĂ. Rezidual: cineva care ghicește
--      poate ține blocată ~15 min verificarea codului pentru un număr (nu și
--      dispozitivul proprietar).
--
-- Rezidual consemnat (fără SMS nu există dovadă de posesie a numărului):
--   • primul dispozitiv care leagă un număr LIBER îl „ocupă"; proprietarul
--     real își strânge apoi punctele pe cardul propriului dispozitiv (nu le
--     pierde, dar nu le poate uni cu cele de pe număr);
--   • un oracol de înrolare prin EFECT rămâne posibil cu o comandă REALĂ per
--     încercare (dacă numărul era liber, se lipește pe cardul încercătorului) —
--     mult mai scump decât cele 40 de interogări / 5 min de dinainte;
--   • portofelele create pe telefon FĂRĂ card anonim (navigare privată, pe
--     codul vechi) se citesc de acum doar cu codul; staff-ul le răscumpără ca
--     înainte, pe cod;
--   • portofelele create pe forma „00<prefix străin>" (codul vechi) nu mai sunt
--     găsite pe telefon; dispozitivul care le-a creat le citește în continuare
--     prin cardul anonim.
-- Teste: C8cP1–C8cP9 `tests/sql/auto/337_loyalty_phone_e164.sql` + LY4 rescris în
-- `tests/sql/loyalty_assertions.sql`.
-- =============================================================================

begin;

-- ── 1. Hash-ul telefonului (226 §4a → 337) ──────────────────────────────────
-- `create or replace`: aceeași semnătură. IMMUTABLE, NE-definer, ZERO EXECUTE
-- pentru rolurile client (226: e doar helper intern al RPC-urilor DEFINER).
create or replace function public.fn_loyalty_phone_hash(p_phone text)
returns text
language sql immutable
set search_path = public, pg_temp
as $$
  select case
    when length(d.digits) between 8 and 15 then md5(d.digits)
  end
  from (
    select case
      -- 0040712345678 → 0712345678 ; 40712345678 → 0712345678 (ca în 226)
      when raw like '0040%'                        then '0' || substr(raw, 5)
      when raw like '40%' and length(raw) = 11     then '0' || substr(raw, 3)
      -- 337: „00" + prefix STRĂIN = aceeași formă ca „+" (cifrele fără prefix)
      when raw like '00%'                          then substr(raw, 3)
      else raw
    end as digits
    from (select regexp_replace(coalesce(p_phone, ''), '\D', '', 'g') as raw) r
  ) d
$$;
revoke all on function public.fn_loyalty_phone_hash(text) from public, anon, authenticated;

-- ── 2. Regula „portofelul de pe telefon e al acestui dispozitiv" ────────────
create or replace function public.fn_loyalty_wallet_readable(
  p_wallet_anon_id text,
  p_wallet_code    text,
  p_anon_id        text,
  p_short_code     text
) returns boolean
language sql immutable
set search_path = public, pg_temp
as $$
  select coalesce(
    (p_anon_id is not null and p_wallet_anon_id = p_anon_id)
    or (upper(btrim(coalesce(p_short_code, ''))) <> ''
        and p_wallet_code = upper(btrim(p_short_code))),
    false)
$$;
revoke all on function public.fn_loyalty_wallet_readable(text, text, text, text)
  from public, anon, authenticated;

-- ── 2b. Plafonul pe ghicirea codului (per restaurant + număr) ────────────────
-- Cheamă `check_rate_limit` (038), care SCRIE → VOLATILE. NE-definer: e apelat
-- doar din RPC-urile DEFINER de mai jos (rulează ca proprietarul lor).
create or replace function public.fn_loyalty_code_guess_allowed(
  p_restaurant_id uuid,
  p_phone_hash    text,
  p_short_code    text,
  p_wallet_anon   text,
  p_anon_id       text
) returns boolean
language plpgsql volatile
set search_path = public, pg_temp
as $$
begin
  -- Fără cod sau fără număr nu se ghicește nimic; dispozitivul care deține
  -- portofelul nu are ce ghici (îl citește prin `anon_id`).
  if p_phone_hash is null or upper(btrim(coalesce(p_short_code, ''))) = ''
     or (p_anon_id is not null and p_wallet_anon = p_anon_id) then
    return true;
  end if;
  return public.check_rate_limit('loyalty_code_guess',
    p_restaurant_id::text || ':' || p_phone_hash, 20, 15);
end$$;
revoke all on function public.fn_loyalty_code_guess_allowed(uuid, text, text, text, text)
  from public, anon, authenticated;

-- ── 3. get_loyalty_state (258 → 337) ────────────────────────────────────────
drop function if exists public.get_loyalty_state(uuid, text, text);

create or replace function public.get_loyalty_state(
  p_qr_token_id uuid,
  p_anon_id     text default null,
  p_phone       text default null,
  p_short_code  text default null
) returns jsonb
-- VOLATILE (258): rate-limit-ul scrie în function_rate_limits.
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare
  v_token   record;
  v_prog    public.loyalty_programs;
  v_wallet  public.loyalty_wallets;
  v_phone_w public.loyalty_wallets;
  v_hash    text;
begin
  select qt.restaurant_id into v_token
  from public.qr_tokens qt
  where qt.id = p_qr_token_id and qt.is_active = true;
  if not found then
    return jsonb_build_object('enabled', false);
  end if;

  if not public.fn_loyalty_active(v_token.restaurant_id) then
    return jsonb_build_object('enabled', false);
  end if;

  -- RATE-LIMIT ANTI-ENUMERARE (258), ÎNAINTEA oricărei citiri: plafonează
  -- deopotrivă scanarea de telefoane și ghicirea codului pe un număr cunoscut.
  if not public.check_rate_limit('get_loyalty_state', p_qr_token_id::text, 40, 5) then
    return jsonb_build_object('enabled', true, 'rate_limited', true);
  end if;

  select * into v_prog from public.loyalty_programs
   where restaurant_id = v_token.restaurant_id;

  -- Telefonul are prioritate DOAR dacă portofelul lui e al acestui dispozitiv
  -- (337); altfel e tratat ca inexistent → răspuns identic cu „neînrolat".
  v_hash := public.fn_loyalty_phone_hash(p_phone);
  if v_hash is not null then
    select * into v_phone_w from public.loyalty_wallets
     where restaurant_id = v_token.restaurant_id and phone_hash = v_hash;
    -- Plafonul pe cod (§2b), ÎNAINTEA verificării lui; aplicat și când numărul
    -- nu are portofel, deci răspunsul nu deosebește înrolat de neînrolat.
    if not public.fn_loyalty_code_guess_allowed(v_token.restaurant_id, v_hash,
             p_short_code, v_phone_w.anon_id, p_anon_id) then
      return jsonb_build_object('enabled', true, 'rate_limited', true);
    end if;
    if v_phone_w.id is not null
       and public.fn_loyalty_wallet_readable(v_phone_w.anon_id, v_phone_w.short_code,
                                             p_anon_id, p_short_code) then
      v_wallet := v_phone_w;
    end if;
  end if;
  if v_wallet.id is null and p_anon_id is not null then
    select * into v_wallet from public.loyalty_wallets
     where restaurant_id = v_token.restaurant_id and anon_id = p_anon_id;
  end if;

  return jsonb_build_object(
    'enabled', true,
    'points_per_leu', v_prog.points_per_leu,
    'reward_threshold', v_prog.reward_threshold,
    'reward_description', v_prog.reward_description,
    'points', coalesce(v_wallet.points, 0),
    'short_code', v_wallet.short_code,
    'reward_available', coalesce(v_wallet.points, 0) >= v_prog.reward_threshold
  );
end$$;

revoke all on function public.get_loyalty_state(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.get_loyalty_state(uuid, text, text, text) to anon, authenticated;

-- ── 4. loyalty_attach_order (226 → 337) ─────────────────────────────────────
drop function if exists public.loyalty_attach_order(uuid, uuid, text, text);

create or replace function public.loyalty_attach_order(
  p_order_id    uuid,
  p_qr_token_id uuid,
  p_anon_id     text default null,
  p_phone       text default null,
  p_short_code  text default null
) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_token    record;
  v_order    record;
  v_hash     text;
  v_anon     text;
  v_wallet   public.loyalty_wallets;
  v_phone_w  public.loyalty_wallets;
  v_new_hash text;
  v_code     text;
  v_try      int := 0;
begin
  select qt.restaurant_id into v_token
  from public.qr_tokens qt
  where qt.id = p_qr_token_id and qt.is_active = true;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'invalid_token');
  end if;

  if not public.fn_loyalty_active(v_token.restaurant_id) then
    return jsonb_build_object('ok', false, 'reason', 'loyalty_disabled');
  end if;

  -- Comanda trebuie să fie a restaurantului tokenului, proaspătă și nelegată
  -- (fereastra de 4h limitează abuzul pe order_id-uri ghicite/vechi — 226).
  select id, restaurant_id, status, loyalty_wallet_id, created_at
    into v_order from public.orders where id = p_order_id;
  if not found or v_order.restaurant_id <> v_token.restaurant_id then
    return jsonb_build_object('ok', false, 'reason', 'order_not_found');
  end if;
  if v_order.loyalty_wallet_id is not null then
    return jsonb_build_object('ok', false, 'reason', 'already_attached');
  end if;
  if v_order.created_at < now() - interval '4 hours'
     or v_order.status in ('cancelled') then
    return jsonb_build_object('ok', false, 'reason', 'order_not_eligible');
  end if;

  v_hash := public.fn_loyalty_phone_hash(p_phone);
  v_anon := case when p_anon_id ~ '^[A-Za-z0-9_-]{8,64}$' then p_anon_id end;

  -- 1) Portofelul numărului — DOAR dacă e al acestui dispozitiv (337).
  if v_hash is not null then
    select * into v_phone_w from public.loyalty_wallets
     where restaurant_id = v_token.restaurant_id and phone_hash = v_hash;
    -- Plafonul pe cod (§2b), ÎNAINTEA verificării lui: fără el, `p_anon_id =>
    -- null` + cod greșit dădea `identity_required` fără să consume comanda,
    -- adică încercări nelimitate pe o singură comandă. Comanda rămâne NEATINSĂ.
    if not public.fn_loyalty_code_guess_allowed(v_token.restaurant_id, v_hash,
             p_short_code, v_phone_w.anon_id, v_anon) then
      return jsonb_build_object('ok', false, 'reason', 'rate_limited');
    end if;
    if v_phone_w.id is not null
       and public.fn_loyalty_wallet_readable(v_phone_w.anon_id, v_phone_w.short_code,
                                             v_anon, p_short_code) then
      v_wallet := v_phone_w;
    end if;
  end if;

  -- 2) Altfel, cardul anonim al dispozitivului. Numărul se lipește pe el doar
  --    dacă e LIBER (226 „upgrade"); un număr deja luat NU se mută.
  if v_wallet.id is null and v_anon is not null then
    if v_hash is not null and v_phone_w.id is null then
      update public.loyalty_wallets
         set phone_hash = v_hash, updated_at = now()
       where restaurant_id = v_token.restaurant_id and anon_id = v_anon
         and phone_hash is null
      returning * into v_wallet;
    end if;
    if v_wallet.id is null then
      select * into v_wallet from public.loyalty_wallets
       where restaurant_id = v_token.restaurant_id and anon_id = v_anon;
    end if;
  end if;

  -- 3) Card nou — cere un card anonim valid (telefonul singur nu mai deschide
  --    un portofel: fără cod, nu putem ști al cui e numărul).
  if v_wallet.id is null then
    if v_anon is null then
      return jsonb_build_object('ok', false, 'reason', 'identity_required');
    end if;
    v_new_hash := case when v_phone_w.id is null then v_hash end;
    loop
      v_try := v_try + 1;
      v_code := upper(substr(md5(gen_random_uuid()::text), 1, 6));
      exit when not exists (
        select 1 from public.loyalty_wallets
        where restaurant_id = v_token.restaurant_id and short_code = v_code
      );
      if v_try > 10 then
        raise exception 'loyalty_attach_order: could not generate short_code';
      end if;
    end loop;
    begin
      insert into public.loyalty_wallets (restaurant_id, phone_hash, anon_id, short_code)
      values (v_token.restaurant_id, v_new_hash, v_anon, v_code)
      returning * into v_wallet;
    exception when unique_violation then
      -- Cursă (dublu-tap pe același card, sau numărul luat între timp de alt
      -- dispozitiv): refolosim cardul dispozitivului; altfel card fără număr.
      select * into v_wallet from public.loyalty_wallets
       where restaurant_id = v_token.restaurant_id and anon_id = v_anon;
      if v_wallet.id is null then
        insert into public.loyalty_wallets (restaurant_id, phone_hash, anon_id, short_code)
        values (v_token.restaurant_id, null, v_anon, v_code)
        returning * into v_wallet;
      end if;
    end;
  end if;

  update public.orders set loyalty_wallet_id = v_wallet.id
   where id = p_order_id and loyalty_wallet_id is null;

  -- Portofelul folosit e MEREU al dispozitivului (creat de el sau deschis cu
  -- codul), deci punctele și codul lui nu scurg nimic despre alt client.
  return jsonb_build_object('ok', true, 'points', v_wallet.points,
    'short_code', v_wallet.short_code);
end$$;

revoke all on function public.loyalty_attach_order(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.loyalty_attach_order(uuid, uuid, text, text, text) to anon, authenticated;

-- ── Asserții fail-closed (copia PERMANENTĂ: tests/sql/auto/337_…) ──────────
do $$
declare
  v_n int;
begin
  -- Echivalența românească: hash-urile portofelelor existente nu se mișcă.
  if public.fn_loyalty_phone_hash('+40 712 345 678') is distinct from md5('0712345678')
     or public.fn_loyalty_phone_hash('0712345678') is distinct from md5('0712345678')
     or public.fn_loyalty_phone_hash('0040712345678') is distinct from md5('0712345678') then
    raise exception 'mig 337: hash-ul românesc s-a schimbat — portofelele existente s-ar pierde';
  end if;
  -- E.164 străin ≠ număr românesc cu aceleași cifre naționale.
  if public.fn_loyalty_phone_hash('+46 70 123 45 67') = public.fn_loyalty_phone_hash('0701234567')
     or public.fn_loyalty_phone_hash('+46 70 123 45 67') is distinct from md5('46701234567') then
    raise exception 'mig 337: un E.164 străin cade pe un portofel românesc';
  end if;
  -- Exact o semnătură per RPC (anti PGRST203).
  select count(*) into v_n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('get_loyalty_state', 'loyalty_attach_order');
  if v_n <> 2 then
    raise exception 'mig 337: % semnături pentru get_loyalty_state/loyalty_attach_order (trebuie 2)', v_n;
  end if;
  if (select provolatile from pg_proc
       where oid = 'public.get_loyalty_state(uuid,text,text,text)'::regprocedure) <> 'v' then
    raise exception 'mig 337: get_loyalty_state nu mai e VOLATILE (258)';
  end if;
  if position('check_rate_limit' in pg_get_functiondef(
       'public.get_loyalty_state(uuid,text,text,text)'::regprocedure)) = 0 then
    raise exception 'mig 337: rate-limit-ul 258 a dispărut din get_loyalty_state';
  end if;
  if not has_function_privilege('anon', 'public.get_loyalty_state(uuid,text,text,text)', 'execute')
     or not has_function_privilege('anon', 'public.loyalty_attach_order(uuid,uuid,text,text,text)', 'execute') then
    raise exception 'mig 337: oaspetele (anon) a pierdut RPC-urile de fidelitate';
  end if;
  if position('fn_loyalty_code_guess_allowed' in pg_get_functiondef(
       'public.loyalty_attach_order(uuid,uuid,text,text,text)'::regprocedure)) = 0
     or position('fn_loyalty_code_guess_allowed' in pg_get_functiondef(
       'public.get_loyalty_state(uuid,text,text,text)'::regprocedure)) = 0 then
    raise exception 'mig 337: plafonul pe ghicirea codului lipsește dintr-un RPC';
  end if;
  if has_function_privilege('anon', 'public.fn_loyalty_code_guess_allowed(uuid,text,text,text,text)', 'execute')
     or has_function_privilege('authenticated', 'public.fn_loyalty_code_guess_allowed(uuid,text,text,text,text)', 'execute') then
    raise exception 'mig 337: plafonul pe cod e apelabil de rolurile client';
  end if;
  if has_function_privilege('anon', 'public.fn_loyalty_wallet_readable(text,text,text,text)', 'execute')
     or has_function_privilege('anon', 'public.fn_loyalty_phone_hash(text)', 'execute') then
    raise exception 'mig 337: helperii de fidelitate sunt executabili de anon';
  end if;
end $$;

commit;
