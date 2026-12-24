-- Migration 344: masa unui grup deja așezat FĂRĂ masă (walk-in „fără masă”)
-- (follow-up la lotul 3, constatare CodeRabbit pe #451)
--
-- Problema: `create_reservation_staff` (340) creează un walk-in direct `seated`,
-- iar foaia oferă „Fără masă”. După aceea nimeni nu-i mai putea da o masă de pe
-- ecranul ospătarului: `seat_reservation` (343) admitea doar `pending/confirmed`
-- (`reservation_not_seatable`), iar cu `table_id` NULL grupul nu apare în nicio
-- verificare de suprapunere — masa pe care stă se putea aloca altcuiva.
--
-- Ce face: recreează `seat_reservation` (343 → 344) din definiția VIE, cu TREI
-- diferențe, restul literă cu literă:
--   1. stările admise: `pending`, `confirmed` SAU `seated` cu `table_id` NULL.
--      `seated` cu ALTĂ masă rămâne refuzat (mutarea după așezare nu face parte
--      din decizia din 343); lacătul pe rând face ca, din doi ospătari care aleg
--      simultan mese diferite, al doilea să primească refuzul.
--   2. retrimiterea idempotentă compară cu `=`, nu cu `is not distinct from`:
--      `(seated, NULL)` + masă NULL întorcea `{ok, already}` fără nicio masă
--      alocată; acum cade pe `table_invalid`, ca orice cerere fără masă.
--   3. un grup așezat fără masă al cărui interval s-a ÎNCHEIAT (`ends_at` trecut;
--      implicit 90 de minute) e refuzat cu hint `reservation_ended`. Panoul
--      „Stadiu mese” și verificările de suprapunere se opresc la `ends_at`, deci
--      alocarea ar fi răspuns „ok” pe o masă care rămâne liberă pentru toți
--      ceilalți. Intervalul NU se prelungește singur: ar bloca masa pentru
--      altcineva fără ca cineva să fi cerut-o. Drumul ospătarului: „Finalizează”
--      și un walk-in nou, cu masă. O rezervare NESOSITĂ întârziată peste
--      interval se poate așeza ca în 343 (altfel ar rămâne no-show).
-- Toate gărzile rămân: rol + apartenență REALĂ (fondatorul e read-only), rând
-- blocat, lacătul per restaurant, masa localului și activă, suprapunerea cu
-- predicatul EXCLUDE-ului 121/289, backstop pe `exclusion_violation`.
--
-- Momentul așezării: `reservations` NU are coloană `seated_at`; panoul „Stadiu
-- mese” citește `updated_at` (30 min de grație), scris de
-- `trg_reservations_updated_at` și, pentru ospătar, de
-- `trg_waiter_reservation_columns` la ORICE UPDATE — deci și la seated → seated.
-- Alocarea mesei îl mută la „acum”: corect, masa devine ocupată abia acum (până
-- atunci grupul nu era pe nicio masă a panoului), iar clientul scrie optimist
-- aceeași valoare. `starts_at`/`ends_at` nu se ating. SMS-ul de confirmare (228)
-- se trimite doar la intrarea în `confirmed`, deci nu pleacă nimic.
--
-- Ordinea de deploy e liberă: un client nou pe o bază fără 344 primește
-- `reservation_not_seatable` și arată un mesaj propriu, iar rândul revine.
--
-- Teste: tests/sql/auto/344_seat_party_without_table.sql (SR44-1…SR44-10, sub
-- rolul REAL `authenticated`); SR1–SR10 (343) rămân neschimbate și verzi.

begin;

set local lock_timeout      = '10s';
set local statement_timeout = '120s';

create or replace function public.seat_reservation(p_reservation_id uuid, p_table_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_res   public.reservations%rowtype;
  v_role  public.member_role;
begin
  if auth.uid() is null then
    raise exception 'Autentificare necesară'
      using errcode = '42501', hint = 'auth_required';
  end if;

  select * into v_res from public.reservations
   where id = p_reservation_id
   for update;
  -- O singură eroare pentru „nu există” și „e a altui restaurant”.
  if not found or not public.is_member(v_res.restaurant_id) then
    raise exception 'Rezervarea nu există'
      using errcode = 'P0002', hint = 'reservation_not_found';
  end if;

  -- Rolul + apartenența REALĂ: fondatorul în founder-view primește din
  -- `my_role` un rol virtual de manager, dar pe rezervări e read-only (decizia
  -- de fondator din 339) — ca politicile de scriere, care îl refuză pe tabelă.
  v_role := public.my_role(v_res.restaurant_id);
  if v_role is null or v_role not in ('owner'::public.member_role,
                                      'manager'::public.member_role,
                                      'waiter'::public.member_role)
     or not (exists (select 1 from public.restaurants r
                      where r.id = v_res.restaurant_id and r.owner_id = auth.uid())
             or exists (select 1 from public.restaurant_memberships m
                         where m.restaurant_id = v_res.restaurant_id and m.user_id = auth.uid())) then
    raise exception 'Rolul tău nu poate așeza rezervări'
      using errcode = '42501', hint = 'role_insufficient';
  end if;

  -- Dublu-tap / retrimitere: deja așezată pe ACEEAȘI masă → succes idempotent.
  -- `=` (nu `is not distinct from`): fără masă cerută nu există succes (mig 344).
  if v_res.status = 'seated' and v_res.table_id = p_table_id then
    return jsonb_build_object('ok', true, 'already', true,
                              'reservation_id', v_res.id, 'table_id', v_res.table_id);
  end if;

  -- Mig 344: și un grup deja așezat FĂRĂ masă (walk-in „fără masă”). Cu altă
  -- masă deja alocată rămâne refuzat.
  if not (v_res.status in ('pending', 'confirmed')
          or (v_res.status = 'seated' and v_res.table_id is null)) then
    raise exception 'Rezervarea nu mai poate fi marcată ca așezată'
      using errcode = 'P0001', hint = 'reservation_not_seatable';
  end if;

  -- Mig 344: aici `seated` înseamnă grup fără masă. Cu intervalul încheiat, masa
  -- alocată ar rămâne „liberă” pe panou și în verificările de suprapunere.
  if v_res.status = 'seated' and v_res.ends_at <= now() then
    raise exception 'Intervalul rezervării s-a încheiat'
      using errcode = 'P0001', hint = 'reservation_ended';
  end if;

  if p_table_id is null or not exists (
       select 1 from public.tables t
        where t.id = p_table_id
          and t.restaurant_id = v_res.restaurant_id
          and t.is_active) then
    raise exception 'Masa aleasă nu există'
      using errcode = 'P0001', hint = 'table_invalid';
  end if;

  -- Același lacăt ca rezervările publice (199/273): fără el, o rezervare
  -- publică pe aceeași masă/interval ar putea intra între verificare și scriere.
  perform pg_advisory_xact_lock(hashtext('reservation:' || v_res.restaurant_id::text));

  -- Predicatul EXACT al lui excl_reservations_no_overlap (121 → 289).
  if exists (
       select 1 from public.reservations r
        where r.table_id = p_table_id
          and r.id <> v_res.id
          and r.status not in ('cancelled', 'no_show', 'expired')
          and tstzrange(r.starts_at, r.ends_at, '[)') && tstzrange(v_res.starts_at, v_res.ends_at, '[)')) then
    raise exception 'Masa aleasă nu mai este disponibilă'
      using errcode = 'P0001', hint = 'table_unavailable';
  end if;

  perform set_config('menuvia.seat_reservation', v_res.id::text, true);
  begin
    update public.reservations
       set status = 'seated', table_id = p_table_id
     where id = v_res.id;
  exception when exclusion_violation then
    perform set_config('menuvia.seat_reservation', '', true);
    raise exception 'Masa aleasă nu mai este disponibilă'
      using errcode = 'P0001', hint = 'table_unavailable';
  end;
  perform set_config('menuvia.seat_reservation', '', true);

  return jsonb_build_object('ok', true, 'already', false,
                            'reservation_id', v_res.id, 'table_id', p_table_id);
end;
$$;

revoke all on function public.seat_reservation(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.seat_reservation(uuid, uuid) to authenticated;

-- ── Asserții fail-closed ────────────────────────────────────────────────────
do $$
declare
  v_oid regprocedure := 'public.seat_reservation(uuid,uuid)'::regprocedure;
  v_src text := pg_get_functiondef('public.seat_reservation(uuid,uuid)'::regprocedure);
  v_part text;
begin
  if not exists (select 1 from pg_proc where oid = v_oid and prosecdef
                  and proconfig @> array['search_path=public, pg_temp']) then
    raise exception 'mig 344: seat_reservation nu e DEFINER cu public, pg_temp'; end if;
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'seat_reservation') <> 1 then
    raise exception 'mig 344: seat_reservation are mai multe semnături'; end if;
  if has_function_privilege('anon', v_oid, 'execute')
     or has_function_privilege('service_role', v_oid, 'execute')
     or not has_function_privilege('authenticated', v_oid, 'execute') then
    raise exception 'mig 344: EXECUTE greșit pe seat_reservation'; end if;
  -- Starea nouă + fiecare gardă din 343.
  foreach v_part in array array[
    $q$v_res.status = 'seated' and v_res.table_id is null$q$,
    $q$v_res.status = 'seated' and v_res.ends_at <= now()$q$,
    'for update',
    'public.is_member(v_res.restaurant_id)',
    'r.owner_id = auth.uid()',
    'm.user_id = auth.uid()',
    't.restaurant_id = v_res.restaurant_id',
    'pg_advisory_xact_lock',
    $q$not in ('cancelled', 'no_show', 'expired')$q$,
    'exclusion_violation',
    'menuvia.seat_reservation'
  ] loop
    if position(v_part in v_src) = 0 then
      raise exception 'mig 344: din seat_reservation lipsește „%”', v_part; end if;
  end loop;
  -- Excepția pe marker a trigger-ului ospătarului (343) trebuie să existe, altfel
  -- alocarea mesei cade pe `waiter_field_locked`.
  if position('menuvia.seat_reservation' in
       pg_get_functiondef('public.enforce_waiter_reservation_columns()'::regprocedure)) = 0 then
    raise exception 'mig 344: trigger-ul de coloane al ospătarului nu are excepția din 343'; end if;
  raise notice 'mig 344: un grup așezat fără masă primește masă prin seat_reservation OK';
end $$;

commit;
