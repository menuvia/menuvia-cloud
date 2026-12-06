-- tests/sql/auto/337_loyalty_phone_e164.sql
-- =============================================================================
-- C8cP1–C8cP8 — clichetul PERMANENT al mig 337 (PH-4b, lotul C8c): telefonul
-- cardului de fidelitate în E.164 fără coliziuni RO↔străin, iar portofelul unui
-- număr nu mai e citit/folosit de alt dispozitiv fără codul cardului.
-- Autonom, ROLLBACK la final. Fiecare verificare are între paranteze mutația
-- care o face să pice; „PICĂ pe 336" = pică pe codul de dinainte (verificat pe
-- replay cu mig 337 scoasă).
--
--   C8cP1  Echivalența românească: „07…", „+40 7…", „0040 7…", „40 7…" și forma
--        cu spații/paranteze dau md5('07…') — hash-ul EXACT al portofelelor
--        existente (226). [PICĂ: ramura `40%` scoasă din hash → '+40…' pe
--        md5('407…'), portofelele românești pierdute]
--   C8cP2  Ne-coliziunea străină: E.164 din SE/CH/FR/KE cu aceleași cifre
--        naționale ca un mobil românesc („07…") dau alt hash, iar forma „+"
--        rămâne md5(cifrele fără „+") — hash-ul de dinainte. [PICĂ: o
--        normalizare pe ultimele 9 cifre („0" || right(cifre, 9))]
--   C8cP3  „0046…" ≡ „+46…" (același număr străin, un singur portofel).
--        [PICĂ pe 336: md5('0046…') ≠ md5('46…')]
--   C8cP4  Citirea: dispozitivul B cu telefonul lui A și FĂRĂ cod primește un
--        răspuns IDENTIC (jsonb egal) cu cel pentru un număr neînrolat — fără
--        puncte, fără cod, fără oracol. A își vede cardul; B cu codul corect
--        (litere mici) îl vede; cod greșit sau cod fără telefon = neînrolat.
--        [PICĂ pe 336: B primea punctele și codul lui A]
--   C8cP5  Ocuparea: X leagă primul numărul LIBER al victimei; comanda victimei
--        (alt dispozitiv, același număr) merge pe cardul VICTIMEI, nu pe al lui
--        X, iar numărul nu se mută. [PICĂ pe 336: comanda victimei pe cardul X]
--   C8cP6  Cross-device legitim: B cu telefon + codul lui A leagă comanda de
--        cardul lui A; telefonul singur, fără card anonim și fără cod →
--        identity_required, comanda rămâne nelegată. [PICĂ pe 336: semnătura
--        fără p_short_code / telefonul singur lega comanda de cardul lui A]
--   C8cP7  Forma anti-oracol neschimbată: exact cele 7 chei pe răspunsul normal,
--        exact {enabled, rate_limited} peste plafonul 258 (40/5 min per token),
--        inclusiv când se trimite un cod (ghicirea codului e plafonată).
--        [PICĂ: rate-limit scos / o cheie nouă în răspuns]
--   C8cP9  Ghicirea codului are plafon pe (restaurant, număr) în AMBELE RPC-uri
--        (recenzia lotului C8c): `loyalty_attach_order` cu `p_anon_id => null`
--        și 20 de coduri greșite pe ACEEAȘI comandă (comanda nu se consumă);
--        a 21-a încercare, cu codul CORECT, e `rate_limited` și comanda rămâne
--        nelegată; `get_loyalty_state` de pe alt dispozitiv, cu codul corect și
--        pe un token proaspăt (258 nu se atinge), e `{enabled, rate_limited}`.
--        Un număr NEÎNROLAT primește același `rate_limited` (fără oracol).
--        Control pozitiv: dispozitivul proprietar (anon A) NU e plafonat, iar
--        sub plafon codul greșit dă `identity_required`. [PICĂ pe eb5d7ea: a
--        21-a încercare cu codul corect întorcea ok:true + codul cardului; PICĂ
--        și cu plafonul scos doar din get_loyalty_state sau doar din attach]
--   C8cP8  Catalog: o singură semnătură per RPC (anti PGRST203), DEFINER cu
--        `public, pg_temp`, get_loyalty_state VOLATILE, executabile de anon;
--        helperii (hash, regula de citire) NU. [PICĂ: `create or replace` fără
--        DROP → 2 semnături; helper fără revoke]
-- =============================================================================

\set ON_ERROR_STOP on

begin;

-- ── Fixtură: un restaurant growth cu loyalty activ, 4 mese/token-uri ────────
insert into auth.users (id, email) values
  ('33700000-0000-4000-8000-000000000001', 'lp-owner@lp337.test');
update public.profiles set plan = 'growth'
 where id = '33700000-0000-4000-8000-000000000001';

insert into public.restaurants (id, owner_id, name, slug, city, is_active) values
  ('33710000-0000-4000-8000-000000000001', '33700000-0000-4000-8000-000000000001',
   'LP 337', 'lp-337-slug', 'Cluj', true);
insert into public.restaurant_modules (restaurant_id, module_key, enabled) values
  ('33710000-0000-4000-8000-000000000001', 'loyalty', true);
insert into public.loyalty_programs (restaurant_id, points_per_leu, reward_threshold, reward_description) values
  ('33710000-0000-4000-8000-000000000001', 1, 30, 'Un desert');

insert into public.tables (id, restaurant_id, name, slug, seats, is_active)
select ('33720000-0000-4000-8000-00000000000' || i)::uuid,
       '33710000-0000-4000-8000-000000000001', 'Masa LP' || i, 'masa-lp337-' || i, 4, true
from generate_series(1, 4) i;
insert into public.qr_tokens (id, restaurant_id, table_id, token, is_active)
select ('33730000-0000-4000-8000-00000000000' || i)::uuid,
       '33710000-0000-4000-8000-000000000001',
       ('33720000-0000-4000-8000-00000000000' || i)::uuid, 'tok_lp337_' || i, true
from generate_series(1, 4) i;

-- Comenzi proaspete (o1 pe T1 … o6), câte una per legare.
insert into public.orders (id, restaurant_id, source, status, total, table_id, qr_token_id)
select ('33740000-0000-4000-8000-00000000000' || i)::uuid,
       '33710000-0000-4000-8000-000000000001', 'qr', 'served', 30,
       ('33720000-0000-4000-8000-00000000000' || (1 + (i % 3)))::uuid,
       ('33730000-0000-4000-8000-00000000000' || (1 + (i % 3)))::uuid
from generate_series(1, 6) i;

-- ── C8cP1: echivalența românească ──────────────────────────────────────────────
do $$
declare v text; v_in text;
begin
  foreach v_in in array array['0712345678', '+40712345678', '+40 712 345 678',
                              '0040 712 345 678', '40712345678', '+40 (712) 345-678'] loop
    v := public.fn_loyalty_phone_hash(v_in);
    if v is distinct from md5('0712345678') then
      raise exception 'C8cP1 FAIL: % → % (trebuia md5(''0712345678''))', v_in, v;
    end if;
  end loop;
  raise notice 'C8cP1 OK: +40/0040/40/07 → același hash ca portofelele existente';
end $$;

-- ── C8cP2: E.164 străin ≠ mobil românesc cu aceleași cifre naționale ─────────
do $$
declare r record;
begin
  for r in select * from (values
      ('+46 70 123 45 67', '0701234567', '46701234567'),   -- SE
      ('+41 79 123 45 67', '0791234567', '41791234567'),   -- CH
      ('+33 7 12 34 56 78', '0712345678', '33712345678'),  -- FR (seria 07)
      ('+254 712 345 678', '0712345678', '254712345678')   -- KE
    ) t(intl, ro_national, digits) loop
    if public.fn_loyalty_phone_hash(r.intl) = public.fn_loyalty_phone_hash(r.ro_national) then
      raise exception 'C8cP2 FAIL: % cade pe portofelul românesc %', r.intl, r.ro_national;
    end if;
    if public.fn_loyalty_phone_hash(r.intl) is distinct from md5(r.digits) then
      raise exception 'C8cP2 FAIL: hash-ul formei + pentru % s-a schimbat', r.intl;
    end if;
  end loop;
  raise notice 'C8cP2 OK: E.164 străin nu colizionează cu un mobil românesc';
end $$;

-- ── C8cP3: „00" străin ≡ „+" ───────────────────────────────────────────────────
do $$
begin
  if public.fn_loyalty_phone_hash('0046 70 123 45 67') is distinct from
     public.fn_loyalty_phone_hash('+46 70 123 45 67') then
    raise exception 'C8cP3 FAIL: 0046… și +46… dau portofele diferite';
  end if;
  raise notice 'C8cP3 OK: 00<prefix> ≡ +<prefix>';
end $$;

-- ── Scenariul: A își face card cu telefonul P1 și strânge 30 de puncte ──────
do $$
declare v jsonb;
begin
  v := public.loyalty_attach_order('33740000-0000-4000-8000-000000000001',
        '33730000-0000-4000-8000-000000000002', 'anonLP337deviceA', '+40 712 345 678');
  if (v->>'ok')::boolean is not true then
    raise exception 'LP fixture FAIL: A nu și-a putut lega comanda (%)', v;
  end if;
  update public.orders set status = 'closed' where id = '33740000-0000-4000-8000-000000000001';
  if (select points from public.loyalty_wallets where anon_id = 'anonLP337deviceA') is distinct from 30 then
    raise exception 'LP fixture FAIL: A nu are 30 de puncte';
  end if;
end $$;

-- ── C8cP4: citirea pe telefon cere dispozitivul sau codul ─────────────────────
do $$
declare
  t constant uuid := '33730000-0000-4000-8000-000000000001';
  v_code   text;
  v_a      jsonb;
  v_b      jsonb;
  v_empty  jsonb;
  v_ok     jsonb;
begin
  select short_code into v_code from public.loyalty_wallets where anon_id = 'anonLP337deviceA';

  -- A însuși (cardul lui + telefonul) își vede punctele și codul.
  v_a := public.get_loyalty_state(t, 'anonLP337deviceA', '0712345678');
  if (v_a->>'points')::int is distinct from 30 or v_a->>'short_code' is distinct from v_code then
    raise exception 'C8cP4 FAIL: A nu-și mai vede cardul (%)', v_a;
  end if;

  -- B cu telefonul lui A, fără cod ≡ B cu un număr neînrolat.
  v_b     := public.get_loyalty_state(t, 'anonLP337deviceB', '+40712345678');
  v_empty := public.get_loyalty_state(t, 'anonLP337deviceB', '+40799999999');
  if v_b is distinct from v_empty then
    raise exception 'C8cP4 FAIL: oracol de înrolare — % vs %', v_b, v_empty;
  end if;
  if (v_b->>'points')::int <> 0 or v_b->>'short_code' is not null then
    raise exception 'C8cP4 FAIL: B citește cardul lui A fără cod (%)', v_b;
  end if;
  -- Fără card anonim (navigare privată), tot fără cod → nimic.
  if (public.get_loyalty_state(t, null, '0712345678')->>'short_code') is not null then
    raise exception 'C8cP4 FAIL: telefonul singur deschide cardul lui A';
  end if;

  -- B cu codul corect (litere mici, spații) vede cardul lui A.
  v_ok := public.get_loyalty_state(t, 'anonLP337deviceB', '+40712345678', ' ' || lower(v_code) || ' ');
  if (v_ok->>'points')::int is distinct from 30 or v_ok->>'short_code' is distinct from v_code then
    raise exception 'C8cP4 FAIL: codul corect nu deschide cardul (%)', v_ok;
  end if;
  -- Cod greșit ≡ neînrolat; cod fără telefon ≡ neînrolat.
  if public.get_loyalty_state(t, 'anonLP337deviceB', '+40712345678', 'ZZZZZZ') is distinct from v_empty then
    raise exception 'C8cP4 FAIL: un cod greșit schimbă răspunsul';
  end if;
  if public.get_loyalty_state(t, 'anonLP337deviceB', null, v_code) is distinct from v_empty then
    raise exception 'C8cP4 FAIL: codul singur (fără telefon) deschide un card';
  end if;
  raise notice 'C8cP4 OK: cardul de pe telefon se citește doar de pe dispozitivul lui sau cu codul';
end $$;

-- ── C8cP5: ocuparea unui număr liber nu fură punctele victimei ────────────────
do $$
declare v jsonb; v_x uuid; v_v uuid; v_linked uuid;
begin
  -- X leagă primul numărul victimei (liber) de cardul lui.
  v := public.loyalty_attach_order('33740000-0000-4000-8000-000000000002',
        '33730000-0000-4000-8000-000000000003', 'anonLP337squatter', '+40 722 000 111');
  if (v->>'ok')::boolean is not true then raise exception 'C8cP5 FAIL: fixtura X (%)', v; end if;
  select id into v_x from public.loyalty_wallets where anon_id = 'anonLP337squatter';
  if (select phone_hash from public.loyalty_wallets where id = v_x) is distinct from md5('0722000111') then
    raise exception 'C8cP5 FAIL: control pozitiv — numărul liber nu s-a lipit pe cardul X';
  end if;

  -- Victima, de pe telefonul ei, cu același număr.
  v := public.loyalty_attach_order('33740000-0000-4000-8000-000000000003',
        '33730000-0000-4000-8000-000000000001', 'anonLP337victim1', '0722 000 111');
  if (v->>'ok')::boolean is not true then raise exception 'C8cP5 FAIL: victima respinsă (%)', v; end if;
  select loyalty_wallet_id into v_linked from public.orders where id = '33740000-0000-4000-8000-000000000003';
  select id into v_v from public.loyalty_wallets where anon_id = 'anonLP337victim1';
  if v_linked is distinct from v_v or v_linked = v_x then
    raise exception 'C8cP5 FAIL: comanda victimei a mers pe cardul lui X';
  end if;
  if (select phone_hash from public.loyalty_wallets where id = v_v) is not null then
    raise exception 'C8cP5 FAIL: numărul deja luat a fost copiat pe cardul victimei';
  end if;
  if v->>'short_code' is distinct from (select short_code from public.loyalty_wallets where id = v_v) then
    raise exception 'C8cP5 FAIL: răspunsul nu e al cardului victimei (%)', v;
  end if;
  raise notice 'C8cP5 OK: numărul ocupat nu deturnează punctele victimei';
end $$;

-- ── C8cP6: cross-device cu cod; telefonul singur nu mai leagă nimic ───────────
do $$
declare v jsonb; v_a uuid; v_code text;
begin
  select id, short_code into v_a, v_code from public.loyalty_wallets where anon_id = 'anonLP337deviceA';

  v := public.loyalty_attach_order('33740000-0000-4000-8000-000000000004',
        '33730000-0000-4000-8000-000000000002', null, '0712345678');
  if v->>'reason' is distinct from 'identity_required' then
    raise exception 'C8cP6 FAIL: telefonul singur a legat comanda (%)', v;
  end if;
  if (select loyalty_wallet_id from public.orders where id = '33740000-0000-4000-8000-000000000004') is not null then
    raise exception 'C8cP6 FAIL: comanda legată fără identitate';
  end if;

  v := public.loyalty_attach_order('33740000-0000-4000-8000-000000000004',
        '33730000-0000-4000-8000-000000000002', 'anonLP337deviceB', '+40 712 345 678', lower(v_code));
  if (v->>'ok')::boolean is not true or (v->>'points')::int is distinct from 30 then
    raise exception 'C8cP6 FAIL: B cu codul nu a legat comanda de cardul lui A (%)', v;
  end if;
  if (select loyalty_wallet_id from public.orders where id = '33740000-0000-4000-8000-000000000004') is distinct from v_a then
    raise exception 'C8cP6 FAIL: comanda nu e pe cardul lui A';
  end if;
  raise notice 'C8cP6 OK: telefon + cod = același card pe alt dispozitiv';
end $$;

-- ── C8cP7: forma anti-oracol + plafonul 258 ────────────────────────────────────
do $$
declare
  t constant uuid := '33730000-0000-4000-8000-000000000004';
  v jsonb; i int;
  v_keys text[];
begin
  v := public.get_loyalty_state(t, 'anonLP337deviceA', '0712345678');
  select array_agg(k order by k collate "C") into v_keys from jsonb_object_keys(v) k;
  if v_keys is distinct from array['enabled','points','points_per_leu','reward_available',
                                   'reward_description','reward_threshold','short_code'] collate "C" then
    raise exception 'C8cP7 FAIL: forma răspunsului s-a schimbat: %', v_keys;
  end if;
  for i in 2..40 loop
    perform public.get_loyalty_state(t, 'anonLP337scan' || i, '+4071234' || lpad(i::text, 4, '0'));
  end loop;
  v := public.get_loyalty_state(t, 'anonLP337deviceB', '+40712345678', 'ABCDEF');
  select array_agg(k order by k collate "C") into v_keys from jsonb_object_keys(v) k;
  if v_keys is distinct from array['enabled','rate_limited'] collate "C"
     or (v->>'rate_limited')::boolean is not true then
    raise exception 'C8cP7 FAIL: peste plafon răspunsul nu e {enabled, rate_limited} (%)', v;
  end if;
  raise notice 'C8cP7 OK: forma anti-oracol și plafonul de 40/5 min neschimbate';
end $$;

-- ── C8cP9: plafonul pe ghicirea codului (per restaurant + număr) ─────────────
do $$
declare
  v jsonb; i int; v_code text; v_keys text[];
  o constant uuid := '33740000-0000-4000-8000-000000000005';
begin
  select short_code into v_code from public.loyalty_wallets where anon_id = 'anonLP337deviceA';
  -- Bugetul consumat deja pe P1 în C8cP4/C8cP6 (fereastra de 15 min e aceeași
  -- în tranzacție) — completăm până la exact 20 de încercări.
  i := coalesce((select sum(request_count) from public.function_rate_limits
                  where function_name = 'loyalty_code_guess'
                    and scope_key = '33710000-0000-4000-8000-000000000001:' || md5('0712345678')), 0);
  while i < 20 loop
    v := public.loyalty_attach_order(o, '33730000-0000-4000-8000-000000000003', null,
           '+40712345678', 'ZZ' || lpad(i::text, 4, '0'));
    if v->>'reason' is distinct from 'identity_required' then
      raise exception 'C8cP9 FAIL: sub plafon un cod greșit trebuia identity_required (%)', v;
    end if;
    i := i + 1;
  end loop;
  -- A 21-a, cu codul CORECT: plafonată, comanda neatinsă.
  v := public.loyalty_attach_order(o, '33730000-0000-4000-8000-000000000003', null,
         '+40712345678', v_code);
  if v is distinct from jsonb_build_object('ok', false, 'reason', 'rate_limited') then
    raise exception 'C8cP9 FAIL: peste plafon codul corect a trecut prin attach (%)', v;
  end if;
  if (select loyalty_wallet_id from public.orders where id = o) is not null then
    raise exception 'C8cP9 FAIL: comanda legată peste plafon';
  end if;
  -- Aceeași cheie și în get_loyalty_state (token 3: puțin folosit, 258 intact).
  v := public.get_loyalty_state('33730000-0000-4000-8000-000000000003', 'anonLP337deviceB',
         '0712345678', v_code);
  select array_agg(k order by k collate "C") into v_keys from jsonb_object_keys(v) k;
  if v_keys is distinct from array['enabled','rate_limited'] collate "C" then
    raise exception 'C8cP9 FAIL: get_loyalty_state cu codul corect peste plafon (%)', v;
  end if;
  -- Control pozitiv: proprietarul (anon A) nu e plafonat, nici cu codul.
  v := public.get_loyalty_state('33730000-0000-4000-8000-000000000003', 'anonLP337deviceA',
         '0712345678', v_code);
  if (v->>'points')::int is distinct from 30 then
    raise exception 'C8cP9 FAIL: proprietarul a fost plafonat (%)', v;
  end if;
  v := public.loyalty_attach_order(o, '33730000-0000-4000-8000-000000000003', 'anonLP337deviceA',
         '+40712345678', v_code);
  if (v->>'ok')::boolean is not true then
    raise exception 'C8cP9 FAIL: proprietarul nu și-a putut lega comanda (%)', v;
  end if;
  -- Număr neînrolat: același plafon, deci același răspuns (fără oracol).
  for i in 1..20 loop
    perform public.loyalty_attach_order('33740000-0000-4000-8000-000000000006',
      '33730000-0000-4000-8000-000000000003', null, '+40733000999', 'ABC' || lpad(i::text, 3, '0'));
  end loop;
  v := public.loyalty_attach_order('33740000-0000-4000-8000-000000000006',
         '33730000-0000-4000-8000-000000000003', null, '+40733000999', 'ABCDEF');
  if v is distinct from jsonb_build_object('ok', false, 'reason', 'rate_limited') then
    raise exception 'C8cP9 FAIL: numărul neînrolat răspunde altfel peste plafon (%)', v;
  end if;
  raise notice 'C8cP9 OK: ghicirea codului e plafonată pe număr în ambele RPC-uri';
end $$;

-- ── C8cP8: catalog ─────────────────────────────────────────────────────────────
do $$
declare r record; v_n int;
begin
  select count(*) into v_n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'get_loyalty_state';
  if v_n <> 1 then raise exception 'C8cP8 FAIL: % semnături get_loyalty_state', v_n; end if;
  select count(*) into v_n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'loyalty_attach_order';
  if v_n <> 1 then raise exception 'C8cP8 FAIL: % semnături loyalty_attach_order', v_n; end if;

  for r in select p.oid, p.proname, p.prosecdef, p.provolatile, p.proconfig
             from pg_proc p
            where p.oid in ('public.get_loyalty_state(uuid,text,text,text)'::regprocedure,
                            'public.loyalty_attach_order(uuid,uuid,text,text,text)'::regprocedure) loop
    if not r.prosecdef then raise exception 'C8cP8 FAIL: % nu e DEFINER', r.proname; end if;
    if not (r.proconfig @> array['search_path=public, pg_temp']) then
      raise exception 'C8cP8 FAIL: % fără search_path public, pg_temp (%)', r.proname, r.proconfig;
    end if;
    if not has_function_privilege('anon', r.oid, 'execute') then
      raise exception 'C8cP8 FAIL: anon nu poate apela %', r.proname;
    end if;
  end loop;
  if (select provolatile from pg_proc
       where oid = 'public.get_loyalty_state(uuid,text,text,text)'::regprocedure) <> 'v' then
    raise exception 'C8cP8 FAIL: get_loyalty_state nu e VOLATILE';
  end if;
  if has_function_privilege('anon', 'public.fn_loyalty_code_guess_allowed(uuid,text,text,text,text)', 'execute')
     or has_function_privilege('authenticated', 'public.fn_loyalty_code_guess_allowed(uuid,text,text,text,text)', 'execute')
     or has_function_privilege('anon', 'public.fn_loyalty_wallet_readable(text,text,text,text)', 'execute')
     or has_function_privilege('authenticated', 'public.fn_loyalty_wallet_readable(text,text,text,text)', 'execute')
     or has_function_privilege('anon', 'public.fn_loyalty_phone_hash(text)', 'execute')
     or has_function_privilege('authenticated', 'public.fn_loyalty_phone_hash(text)', 'execute') then
    raise exception 'C8cP8 FAIL: helperii de fidelitate sunt apelabili de rolurile client';
  end if;
  raise notice 'C8cP8 OK: o semnătură per RPC, DEFINER + pg_temp, VOLATILE, helperi închiși';
end $$;

rollback;
