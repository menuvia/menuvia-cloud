-- Migration 343: ospătarul alege / schimbă masa unei rezervări la „Așezat”
-- (decizie de fondator, dec 2026; lotul C2b, PR #404)
--
-- Problema: ecranul ospătarului (WaiterPage) are de mult un selector de masă
-- lângă „Așezat”, iar `useReservations.seat` trimitea UN UPDATE direct
-- `{status:'seated', table_id}`. Pentru ospătar, UPDATE-ul trece de politica
-- `reservations_waiter_update` (143: seated e un status-țintă permis), dar
-- trigger-ul de coloane `trg_waiter_reservation_columns` (143) respinge ORICE
-- diferență în afara statusului → `waiter_field_locked`. Deci ospătarul putea
-- așeza DOAR pe masa pre-alocată; o rezervare fără masă (cazul cel mai des) sau
-- o mutare la altă masă la sosire cădea pe eroare — selectorul mințea.
--
-- Ce face (DEFINER îngust, NU lărgirea politicii PUBLIC de UPDATE):
--   1. `seat_reservation(p_reservation_id uuid, p_table_id uuid) returns jsonb`
--      — DEFINER `public, pg_temp`, EXECUTE doar `authenticated`. Ordinea:
--        a. `auth.uid()` obligatoriu (`auth_required`);
--        b. rândul blocat `for update`; inexistent SAU al unui local la care
--           apelantul nu e membru → ACEEAȘI eroare (`reservation_not_found`,
--           fără oracol de existență pe id-uri străine);
--        c. rolul: owner / manager / waiter (`my_role`) + apartenență REALĂ;
--           bucătăria → `role_insufficient`. Fondatorul în founder-view, deși
--           primește din `my_role` un rol virtual de manager, e refuzat la fel:
--           pe rezervări e read-only (decizie de fondator, mig 339);
--        d. dublu-tap: rândul DEJA `seated` pe ACEEAȘI masă → `{ok, already}`;
--           orice altă stare decât pending/confirmed → `reservation_not_seatable`
--           (fără re-activarea unei rezervări anulate/no-show/expirate/încheiate,
--           exact restricția din 143; mutarea unei mese DUPĂ așezare nu face
--           parte din decizie);
--        e. masa: a ACELUIAȘI restaurant și activă (`table_invalid` — tot o
--           singură eroare pentru „nu există” și „e a altuia”);
--        f. serializare cu rezervările publice pe același lacăt ca
--           `create_reservation_public` (199/273: `reservation:<restaurant>`);
--        g. disponibilitatea: nicio ALTĂ rezervare pe masa aleasă care se
--           suprapune pe `[starts_at, ends_at)`, cu predicatul EXACT al
--           constrângerii `excl_reservations_no_overlap` (121 → 289:
--           `status not in ('cancelled','no_show','expired')`) → refuz curat
--           `table_unavailable` ÎNAINTEA scrierii; constrângerea rămâne
--           autoritatea (backstop `exclusion_violation` → același hint);
--        h. scrierea: `status='seated', table_id=p_table_id`, cu markerul
--           tranzacțional `menuvia.seat_reservation = <id>` aprins DOAR pe
--           durata UPDATE-ului.
--   2. `enforce_waiter_reservation_columns` (143 → 343): copie VERBATIM + O
--      singură excepție — când markerul de mai sus e egal cu id-ul rândului ȘI
--      noul status e `seated`, comparația exclude și `table_id`. Orice altă
--      coloană rămâne blocată pentru ospătar (PII/ora/...). Markerul e un GUC
--      tranzacțional pe care un client NU îl poate seta: PostgREST nu expune
--      `set_config` și execută o singură instrucțiune per cerere; iar un
--      UPDATE direct al ospătarului cu masă schimbată e respins exact ca
--      înainte (SR2/SR7).
--
-- Neatins: politicile pe `reservations` (073/143/297), EXCLUDE-ul 121/289,
-- trigger-ul de tenant 128. Owner/manager își păstrează UPDATE-ul direct.
--
-- Rezidual consemnat, NEadresat: o rezervare `completed` mai devreme decât
-- `ends_at` încă blochează masa pe intervalul ei (predicatul EXCLUDE-ului din
-- 121 include `completed`) — RPC-ul îl oglindește deliberat, altfel ar promite
-- o așezare pe care constrângerea o respinge. Schimbarea e o decizie separată.
--
-- Teste: tests/sql/auto/343_waiter_seat_reservation.sql (SR1–SR9, sub rolul
-- REAL `authenticated`, cu control pozitiv).

begin;

set local lock_timeout      = '10s';
set local statement_timeout = '120s';

-- ── 1. Trigger-ul de coloane al ospătarului (143 → 343) ─────────────────────
create or replace function public.enforce_waiter_reservation_columns()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_role public.member_role;
  v_ignore text[] := array['status'];
begin
  if auth.uid() is null then
    return new;  -- service_role / context intern (definer): neatins
  end if;
  select role into v_role from public.restaurant_memberships
   where restaurant_id = new.restaurant_id and user_id = auth.uid();

  if v_role = 'waiter'::public.member_role then
    -- Mig 343: așezarea prin `seat_reservation` (DEFINER) poate schimba și
    -- masa. Markerul e tranzacțional, setat DOAR de acel RPC, pe id-ul exact.
    if new.status = 'seated'
       and coalesce(current_setting('menuvia.seat_reservation', true), '') = new.id::text then
      v_ignore := array['status', 'table_id'];
    end if;
    -- updated_at e owned de DB: îl normalizăm la valoarea veche ÎNAINTE de comparație, ca un
    -- waiter să nu poată falsifica timestamp-ul rezervarii schimbând doar statusul. După ce
    -- column-lock-ul trece, îl setăm server-side la now().
    new.updated_at := old.updated_at;
    if (to_jsonb(new) - v_ignore)
       is distinct from
       (to_jsonb(old) - v_ignore) then
      raise exception 'Un waiter poate schimba doar statusul rezervarii (nu PII/ora/masa)'
        using errcode = 'P0001', hint = 'waiter_field_locked';
    end if;
    new.updated_at := now();
  end if;
  return new;
end;
$$;
-- Funcție de trigger: nechemabilă prin /rpc (279, RP13).
revoke all on function public.enforce_waiter_reservation_columns() from public, anon, authenticated;

-- ── 2. RPC-ul de așezare ────────────────────────────────────────────────────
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
  if v_res.status = 'seated' and v_res.table_id is not distinct from p_table_id then
    return jsonb_build_object('ok', true, 'already', true,
                              'reservation_id', v_res.id, 'table_id', v_res.table_id);
  end if;

  if v_res.status not in ('pending', 'confirmed') then
    raise exception 'Rezervarea nu mai poate fi marcată ca așezată'
      using errcode = 'P0001', hint = 'reservation_not_seatable';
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

-- ── 3. Asserții fail-closed ────────────────────────────────────────────────
do $$
declare v_src text;
begin
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = 'seat_reservation'
                    and p.prosecdef
                    and p.proconfig @> array['search_path=public, pg_temp']) then
    raise exception 'mig 343: seat_reservation nu e DEFINER cu public, pg_temp'; end if;
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'seat_reservation') <> 1 then
    raise exception 'mig 343: seat_reservation are mai multe semnături'; end if;
  if has_function_privilege('anon', 'public.seat_reservation(uuid,uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.seat_reservation(uuid,uuid)', 'execute') then
    raise exception 'mig 343: EXECUTE greșit pe seat_reservation'; end if;
  v_src := pg_get_functiondef('public.seat_reservation(uuid,uuid)'::regprocedure);
  if position($q$not in ('cancelled', 'no_show', 'expired')$q$ in v_src) = 0 then
    raise exception 'mig 343: predicatul de suprapunere nu oglindește EXCLUDE-ul 289'; end if;
  if position('for update' in v_src) = 0 or position('pg_advisory_xact_lock' in v_src) = 0 then
    raise exception 'mig 343: lipsesc lock-ul pe rând sau lacătul per restaurant'; end if;
  v_src := pg_get_functiondef('public.enforce_waiter_reservation_columns()'::regprocedure);
  if position('waiter_field_locked' in v_src) = 0
     or position('menuvia.seat_reservation' in v_src) = 0 then
    raise exception 'mig 343: trigger-ul de coloane al ospătarului e incomplet'; end if;
  if not exists (select 1 from pg_trigger where tgname = 'trg_waiter_reservation_columns'
                  and tgrelid = 'public.reservations'::regclass and not tgisinternal and tgenabled <> 'D') then
    raise exception 'mig 343: trigger-ul de coloane lipsește'; end if;
  raise notice 'mig 343: ospătarul așază pe masa aleasă prin seat_reservation OK';
end $$;

commit;
