-- Migration 345: textul implicit al sugestiilor din coș, fără emoji
-- (decizie de fondator, dec 2026: interfața oaspetelui nu are emoji)
--
-- Problema: valoarea implicită a coloanei
-- `restaurants.checkout_suggestion_settings` (mig 023, neschimbată de atunci)
-- are un `message` care începe cu „🍰”. E textul NOSTRU, nu al restaurantului,
-- dar stă în fiecare rând creat până acum. Clientul îl recunoaște și îl
-- înlocuiește (`lib/upsellMessage.ts`), însă Setările îl arată localului așa
-- cum e salvat, iar orice restaurant nou îl primește din nou.
--
-- Ce face:
--   1. implicitul coloanei: același obiect, cu mesajul fără emoji;
--   2. rândurile existente al căror `message` e EXACT vechiul implicit primesc
--      textul nou, prin `jsonb_set` pe o singură cheie: `enabled`, `categories`
--      și `max_suggestions` rămân cum le-a pus localul. Potrivirea e pe tot
--      șirul: un mesaj scris sau modificat de restaurant, inclusiv unul care
--      începe cu un emoji, nu se atinge. Idempotent: a doua rulare nu mai
--      găsește niciun rând.
--
-- Efectele UPDATE-ului pe `restaurants` (verificate pe replay, SGD3/SGD4):
--   * auditul (`audit_restaurants`, 044) scrie UN rând per restaurant schimbat,
--     cu actorul NULL. Rămâne pornit: e o schimbare reală a unei setări pe care
--     o vede localul, iar jurnalul trebuie s-o poată explica;
--   * `updated_at` se mută (set_updated_at);
--   * trigger-ele pe temă, țară, monedă și proprietar sunt pe `UPDATE OF`
--     altă coloană, deci nu se declanșează: `hide_branding` al unui local
--     coborât de pe planul lui (225/281) NU e rescris.
--
-- Clientul merge și cu baza veche, și cu cea nouă, deci ordinea față de
-- publicarea site-ului e liberă. Celelalte șase limbi salvate cândva din Setări
-- cu același emoji rămân în seama clientului (lista înghețată din
-- lib/upsellMessage.ts).
--
-- Teste: tests/sql/auto/345_cart_suggestion_default_no_emoji.sql (SGD1–SGD5).

begin;

set local lock_timeout      = '5s';
set local statement_timeout = '60s';

alter table public.restaurants
  alter column checkout_suggestion_settings set default '{
    "enabled": false,
    "categories": [],
    "max_suggestions": 2,
    "message": "Înainte să trimiți... ai vrea ceva în plus?"
  }'::jsonb;

update public.restaurants
   set checkout_suggestion_settings = jsonb_set(
         checkout_suggestion_settings,
         '{message}',
         to_jsonb('Înainte să trimiți... ai vrea ceva în plus?'::text)
       )
 where checkout_suggestion_settings ->> 'message' = '🍰 Înainte să trimiți... ai vrea ceva în plus?';

-- ── Asserții fail-closed ─────────────────────────────────────────────────────
do $$
declare
  v_default text;
begin
  select pg_get_expr(d.adbin, d.adrelid) into v_default
    from pg_attrdef d
    join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
   where d.adrelid = 'public.restaurants'::regclass
     and a.attname = 'checkout_suggestion_settings';
  if v_default is null
     or position('Înainte să trimiți' in v_default) = 0
     or position('🍰' in v_default) > 0 then
    raise exception 'mig 345: implicitul coloanei nu e cel așteptat: %', v_default;
  end if;
  if exists (
    select 1 from public.restaurants
     where checkout_suggestion_settings ->> 'message' = '🍰 Înainte să trimiți... ai vrea ceva în plus?'
  ) then
    raise exception 'mig 345: au rămas rânduri cu vechiul implicit';
  end if;
end $$;

commit;
