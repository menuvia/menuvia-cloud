import type { Restaurant, Category, Product } from '../hooks/useData'

// Coloane pe care clientul are voie să le scrie via .update() / .insert().
// Câmpuri controlate exclusiv server-side (id, owner_id, qr_token, is_active,
// timestamps) sunt OMISE intenționat — RLS owner_id-policy permite altfel
// transferul de proprietate prin payload fabricat.
//
// `slug` este OMIS deliberat din PR 1B (mig 096B): privilegiul column-level
// UPDATE pe `restaurants.slug` este revocat la nivel de DB. Schimbarea slug-ului
// trece exclusiv prin RPC-ul `change_restaurant_slug` (vezi
// src/lib/restaurants.ts:130 + src/components/SettingsTab.tsx:124). Dacă slug-ul
// ar fi păstrat în whitelist, un caller hipotetic l-ar putea trimite prin
// `useRestaurants.update()` și PostgREST l-ar respinge cu 42501 — fail-closed
// dar inutil. Mai bine îl excludem aici ca whitelist-ul TS să oglindească exact
// privilegiile DB.
//
// `floor_layout` e OMIS deliberat (mig 322): harta sălii se scrie DOAR prin
// RPC-ul `save_floor_layout` (gate-urile de rol + `floor_plan` + obiect JSON +
// plafon de 1 MiB). În DB grant-ul de coloană RĂMÂNE (bundle-urile vechi cară
// coloana în orice PATCH din Setări, iar un revoke le-ar fi blocat toată
// salvarea cu 42501); gate-ul e trigger-ul `trg_restaurants_floor_layout_rpc_only`,
// care păstrează valoarea veche pentru rolurile client. Excepție deliberată de la
// regula „whitelist-ul TS oglindește privilegiile DB” de mai sus.
// Formularul din Setări pornește de la rândul încărcat la montare și trimitea
// rândul întreg, deci o salvare din Setări rescria harta cu copia VECHE — inclusiv
// peste o hartă salvată între timp pe alt dispozitiv. Excluderea de aici închide
// suprascrierea (SettingsTab rămâne neschimbat: filtrarea e în pickAllowed, ca
// la slug), iar merge-ul local din `update()` ia acum floor_layout CURENT din
// rândul întors de server.
export const RESTAURANT_UPDATE_FIELDS = [
  'name',
  'tagline',
  'city',
  'description',
  'address',
  'phone',
  'hours',
  'hours_structured',
  'timezone',
  'wifi_password',
  'primary_color',
  'logo_url',
  'cover_url',
  'socials',
  'amenities',
  'checkout_suggestion_settings',
  'theme_settings',
  'pickup_settings',
  'google_place_id',
  'google_review_url',
  'menu_languages',
  'currency',
  // mig 296 — țara (regula de aur pe țară); schimbarea e owner-only în DATE.
  'country',
  // mig 298 — limba de bază a meniului (CHECK pe cele 7 limbi ale meniului).
  'language',
] as const satisfies readonly (keyof Restaurant)[]

export const CATEGORY_UPDATE_FIELDS = [
  'name',
  'emoji',
  'display_order',
  'meta_text',
  'translations',
  // mig 335 — programul categoriei (lotul C4b).
  'available_from',
  'available_until',
  'available_days',
] as const satisfies readonly (keyof Category)[]

// `is_sold_out` NU e aici (mig 313): starea „Epuizat” se schimbă DOAR prin
// comutator / RPC-ul `set_product_sold_out`, niciodată prin PATCH-ul
// formularului de produs. Formularul pornește de la lista încărcată la
// deschidere; dacă stocul a epuizat produsul între timp, o simplă editare de
// descriere trimitea `is_sold_out:false`, iar baza îl consemna ca deblocare
// MANUALĂ — produs deblocat tăcut, sub porție. La CREARE câmpul e permis
// (PRODUCT_INSERT_FIELDS): un produs nou n-are stare veche de suprascris.
export const PRODUCT_UPDATE_FIELDS = [
  'category_id',
  'name',
  'description',
  'price',
  'emoji',
  'image_url',
  'is_active',
  'is_daily_special',
  'is_draft',
  'display_order',
  'allergens',
  'dietary_tags',
  'prep_time_minutes',
  'portion_size',
  'vat_group',
  'calories',
  'protein_g',
  'carbs_g',
  'fat_g',
  'ai_generated_fields',
  'translations',
] as const satisfies readonly (keyof Product)[]

/** Câmpurile permise la INSERT-ul unui produs nou: cele de UPDATE + starea
 *  inițială „Epuizat” aleasă în formular. */
export const PRODUCT_INSERT_FIELDS = [
  ...PRODUCT_UPDATE_FIELDS,
  'is_sold_out',
] as const satisfies readonly (keyof Product)[]

export function pickAllowed<T extends object, K extends keyof T>(
  obj: Partial<T>,
  allowed: readonly K[],
): Pick<Partial<T>, K> {
  const out = {} as Pick<Partial<T>, K>
  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      out[key] = obj[key]
    }
  }
  return out
}
