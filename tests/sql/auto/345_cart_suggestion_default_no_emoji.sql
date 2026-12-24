-- tests/sql/auto/345_cart_suggestion_default_no_emoji.sql
-- =============================================================================
-- SGD1–SGD5 — clichetul PERMANENT al mig 345: textul implicit al sugestiilor
-- din coș nu mai are emoji, iar rescrierea atinge DOAR rândurile cu vechiul
-- implicit, pe meniuri cu limba de bază româna. Autonom, ROLLBACK la final.
--
-- UPDATE-ul verificat e CEL din fișierul migrației, citit de acolo (`\set` cu
-- comandă), nu o copie: o copie ar rămâne verde și dacă migrația s-ar schimba.
-- Rulează din rădăcina repo-ului, ca runner-ul (scripts/run-sql-auto.sh).
--
--   SGD1  implicitul coloanei: exact obiectul vechi, cu mesajul fără emoji; un
--         restaurant nou îl primește.
--         [PICĂ: implicitul din 023 / o cheie pierdută la rescriere]
--   SGD2  rândul cu vechiul implicit primește textul nou, iar restul setării
--         (pornit, categorii, câte sugestii) rămâne cum l-a pus localul.
--         [PICĂ: coloana înlocuită cu totul în loc de `jsonb_set`]
--   SGD3  mesajul restaurantului nu se atinge: propriul text cu emoji,
--         vechiul implicit cu un caracter în plus, implicitul german salvat din
--         Setări, setarea fără `message`, setarea NULL. La fel vechiul implicit
--         pe un meniu cu altă limbă de bază: clientul publicat îl recunoaște doar
--         cu emoji, deci rescris ar fi ajuns la oaspete în română. Fără audit și
--         fără `updated_at` mutat pe rândurile astea.
--         [PICĂ: `like '🍰%'` în loc de egalitate / UPDATE fără `where` /
--         `and language = 'ro'` scos]
--   SGD4  efectele pe rândul schimbat: UN rând de audit, care numește doar
--         setarea; `hide_branding` al unui local coborât de pe planul lui rămâne
--         cum era. [PICĂ: UPDATE care scrie și `theme_settings` (225/281 l-ar
--         stinge)]
--   SGD5  a doua rulare nu schimbă nimic (niciun rând de audit în plus).
-- =============================================================================

\set ON_ERROR_STOP on
\set rewrite `sed -n '/^update public\.restaurants/,/;$/p' supabase/migrations/20261224230000_migration_345_cart_suggestion_default_no_emoji.sql`

begin;

-- ── Fixtură ──────────────────────────────────────────────────────────────────
-- `updated_at` e pus în trecut la INSERT: `now()` e înghețat în tranzacție, deci
-- altfel mutarea lui de către UPDATE nu s-ar vedea.
insert into auth.users (id, email) values
  ('34500000-0000-4000-8000-000000000001', 'sgd-owner@sgd345.test'),
  ('34500000-0000-4000-8000-000000000002', 'sgd-brand@sgd345.test');
update public.profiles set plan = 'enterprise'
 where id in ('34500000-0000-4000-8000-000000000001', '34500000-0000-4000-8000-000000000002');

-- R_NEW nu trimite coloana: primește implicitul bazei.
insert into public.restaurants (id, owner_id, name, slug, city, is_active, updated_at) values
  ('34510000-0000-4000-8000-000000000001', '34500000-0000-4000-8000-000000000001',
   'SGD nou', 'sgd-345-nou', 'Cluj', true, '2026-01-01');

insert into public.restaurants
  (id, owner_id, name, slug, city, is_active, updated_at, checkout_suggestion_settings) values
  -- Neatins de local: exact implicitul din mig 023.
  ('34510000-0000-4000-8000-000000000002', '34500000-0000-4000-8000-000000000001',
   'SGD vechi', 'sgd-345-vechi', 'Cluj', true, '2026-01-01',
   '{"enabled": false, "categories": [], "max_suggestions": 2, "message": "🍰 Înainte să trimiți... ai vrea ceva în plus?"}'),
  -- Pornit și configurat de local, cu mesajul nostru.
  ('34510000-0000-4000-8000-000000000003', '34500000-0000-4000-8000-000000000001',
   'SGD pornit', 'sgd-345-pornit', 'Cluj', true, '2026-01-01',
   '{"enabled": true, "categories": ["c1"], "max_suggestions": 4, "message": "🍰 Înainte să trimiți... ai vrea ceva în plus?"}'),
  -- Mesaje care NU sunt vechiul implicit.
  ('34510000-0000-4000-8000-000000000004', '34500000-0000-4000-8000-000000000001',
   'SGD propriu', 'sgd-345-propriu', 'Cluj', true, '2026-01-01',
   '{"enabled": true, "categories": [], "max_suggestions": 2, "message": "🍰 Tortul zilei: ciocolată"}'),
  ('34510000-0000-4000-8000-000000000005', '34500000-0000-4000-8000-000000000001',
   'SGD modificat', 'sgd-345-modificat', 'Cluj', true, '2026-01-01',
   '{"enabled": true, "categories": [], "max_suggestions": 2, "message": "🍰 Înainte să trimiți... ai vrea ceva în plus?!"}'),
  ('34510000-0000-4000-8000-000000000006', '34500000-0000-4000-8000-000000000001',
   'SGD german', 'sgd-345-german', 'Cluj', true, '2026-01-01',
   '{"enabled": true, "categories": [], "max_suggestions": 2, "message": "🍰 Bevor du bestellst … darf es noch etwas sein?"}'),
  ('34510000-0000-4000-8000-000000000007', '34500000-0000-4000-8000-000000000001',
   'SGD fără mesaj', 'sgd-345-fara', 'Cluj', true, '2026-01-01', '{"enabled": true}'),
  ('34510000-0000-4000-8000-000000000008', '34500000-0000-4000-8000-000000000001',
   'SGD null', 'sgd-345-null', 'Cluj', true, '2026-01-01', null);

-- Vechiul implicit, neatins de local, pe un meniu cu limba de bază germana.
insert into public.restaurants
  (id, owner_id, name, slug, city, language, is_active, updated_at, checkout_suggestion_settings) values
  ('34510000-0000-4000-8000-000000000010', '34500000-0000-4000-8000-000000000001',
   'SGD bază germană', 'sgd-345-baza-de', 'Berlin', 'de', true, '2026-01-01',
   '{"enabled": true, "categories": [], "max_suggestions": 2, "message": "🍰 Înainte să trimiți... ai vrea ceva în plus?"}');

-- Brandingul ascuns pe un plan plătit, apoi coborârea pe free (scenariul 281).
insert into public.restaurants
  (id, owner_id, name, slug, city, is_active, updated_at, theme_settings, checkout_suggestion_settings) values
  ('34510000-0000-4000-8000-000000000009', '34500000-0000-4000-8000-000000000002',
   'SGD branding', 'sgd-345-branding', 'Cluj', true, '2026-01-01', '{"hide_branding": true}',
   '{"enabled": false, "categories": [], "max_suggestions": 2, "message": "🍰 Înainte să trimiți... ai vrea ceva în plus?"}');
update public.profiles set plan = 'free'
 where id = '34500000-0000-4000-8000-000000000002';

create temp table sgd_before on commit drop as
  select r.id, to_jsonb(r) as doc,
         (select count(*) from public.audit_log a
           where a.table_name = 'restaurants' and a.row_id = r.id::text) as audits
    from public.restaurants r where r.id::text like '34510000-%';

-- UPDATE-ul REAL al migrației, de două ori.
:rewrite

create temp table sgd_first on commit drop as
  select r.id, to_jsonb(r) as doc,
         (select count(*) from public.audit_log a
           where a.table_name = 'restaurants' and a.row_id = r.id::text) as audits
    from public.restaurants r where r.id::text like '34510000-%';

:rewrite

do $$
declare
  c_new constant text := 'Înainte să trimiți... ai vrea ceva în plus?';
  v jsonb;
  v_keys text[];
  r record;
begin
  -- Anti-vacuitate: fixtura chiar are vechiul text pe cele trei rânduri în
  -- română și pe cel german.
  if (select array_agg(doc ->> 'language' order by id) from sgd_before
       where doc -> 'checkout_suggestion_settings' ->> 'message' = '🍰 ' || c_new)
     is distinct from array['ro', 'ro', 'ro', 'de'] then
    raise exception 'SGD: fixtura nu are cele 4 rânduri cu vechiul implicit';
  end if;

  -- SGD1: din instantaneul DINAINTEA rescrierii, altfel UPDATE-ul de mai sus ar
  -- repara și un implicit rămas vechi.
  select doc -> 'checkout_suggestion_settings' into v from sgd_before
   where id = '34510000-0000-4000-8000-000000000001';
  if v is distinct from jsonb_build_object(
       'enabled', false, 'categories', '[]'::jsonb, 'max_suggestions', 2, 'message', c_new) then
    raise exception 'SGD1 FAIL: implicitul coloanei: %', v;
  end if;
  raise notice 'SGD1 PASS';

  -- SGD2
  select checkout_suggestion_settings into v from public.restaurants
   where id = '34510000-0000-4000-8000-000000000002';
  if v is distinct from jsonb_build_object(
       'enabled', false, 'categories', '[]'::jsonb, 'max_suggestions', 2, 'message', c_new) then
    raise exception 'SGD2 FAIL: rândul neatins de local: %', v;
  end if;
  select checkout_suggestion_settings into v from public.restaurants
   where id = '34510000-0000-4000-8000-000000000003';
  if v is distinct from jsonb_build_object(
       'enabled', true, 'categories', '["c1"]'::jsonb, 'max_suggestions', 4, 'message', c_new) then
    raise exception 'SGD2 FAIL: setarea localului s-a pierdut: %', v;
  end if;
  raise notice 'SGD2 PASS';

  -- SGD3
  for r in
    select b.id, b.doc as before, f.doc as after, f.audits - b.audits as audits
      from sgd_before b join sgd_first f using (id)
     -- Tot ce nu e verificat mai jos ca rescris (SGD2/SGD4).
     where b.id not in ('34510000-0000-4000-8000-000000000002', '34510000-0000-4000-8000-000000000003',
                        '34510000-0000-4000-8000-000000000009')
  loop
    if r.after is distinct from r.before or r.audits is distinct from 0 then
      raise exception 'SGD3 FAIL: rând care nu trebuia atins, dar s-a schimbat: % → % (audit %)',
        r.before -> 'checkout_suggestion_settings', r.after -> 'checkout_suggestion_settings', r.audits;
    end if;
  end loop;
  raise notice 'SGD3 PASS';

  -- SGD4
  for r in
    select b.id, b.doc as before, f.doc as after, f.audits - b.audits as audits
      from sgd_before b join sgd_first f using (id)
     where b.id in ('34510000-0000-4000-8000-000000000002', '34510000-0000-4000-8000-000000000003',
                    '34510000-0000-4000-8000-000000000009')
  loop
    if r.audits is distinct from 1 then
      raise exception 'SGD4 FAIL: % rânduri de audit pe %', r.audits, r.id;
    end if;
    select a.changed_keys into v_keys from public.audit_log a
     where a.table_name = 'restaurants' and a.row_id = r.id::text
     order by a.id desc limit 1;
    if not (v_keys <@ array['checkout_suggestion_settings', 'updated_at']
            and v_keys @> array['checkout_suggestion_settings']) then
      raise exception 'SGD4 FAIL: s-a schimbat și altceva: %', v_keys;
    end if;
    if r.after ->> 'updated_at' is not distinct from r.before ->> 'updated_at' then
      raise exception 'SGD4 FAIL: updated_at nu s-a mutat pe %', r.id;
    end if;
  end loop;
  select theme_settings into v from public.restaurants
   where id = '34510000-0000-4000-8000-000000000009';
  if v is distinct from '{"hide_branding": true}'::jsonb then
    raise exception 'SGD4 FAIL: brandingul localului coborât pe free s-a rescris: %', v;
  end if;
  raise notice 'SGD4 PASS';

  -- SGD5
  if exists (
    select 1 from sgd_first f
     where f.audits is distinct from (select count(*) from public.audit_log a
                                       where a.table_name = 'restaurants' and a.row_id = f.id::text)
        or f.doc is distinct from (select to_jsonb(x) from public.restaurants x where x.id = f.id)
  ) then
    raise exception 'SGD5 FAIL: a doua rulare a schimbat ceva';
  end if;
  raise notice 'SGD5 PASS';
end $$;

rollback;
