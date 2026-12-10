// ─────────────────────────────────────────────────────────────
// Editarea unei linii din coșul oaspetelui (lotul C8d).
//
// Înainte, singura cale de a schimba opțiunile, extra-urile sau mențiunea unei
// linii era „✕” + reluarea produsului din meniu — iar pe /m (ridicare) nici
// cantitatea nu se putea schimba din coș. Acum linia se redeschide în fișa
// produsului (ProductSheet cu `editLine`) și se ÎNLOCUIEȘTE pe loc.
//
// Reguli:
//   * linia își păstrează `_key` (cheia de randare) și `upsell_source`
//     (atribuirea sugestiei care a adus-o rămâne corectă după editare);
//   * dacă după editare linia devine IDENTICĂ cu alta deja din coș, cele două
//     se UNESC (paritate cu `addOrMergeCartItem`, OPT-8) — altfel bucătăria
//     vedea două rânduri pentru același lucru; peste plafonul pe linie
//     (MAX_LINE_QTY, mig 191) rămân separate, ca nimic să nu se piardă;
//   * linia dispărută între timp (coșul golit de o trimitere) se ADAUGĂ;
//   * nicio funcție de aici nu atinge cheia de idempotență: o retrimitere după
//     un răspuns pierdut rămâne deduplicată de server (lotul C8a).
// Funcții PURE, fără React.
// ─────────────────────────────────────────────────────────────
import { addOrMergeCartItem, cartLineIdentity, MAX_LINE_QTY, type CartItem } from './orders'
import { cartLineIssue } from './cartReconcile'
import type { Product } from './qr'

/** Înlocuiește linia `key` cu `next`; unește cu o linie identică dacă încape. */
export function replaceCartLine(cart: readonly CartItem[], key: string, next: CartItem): CartItem[] {
  const idx = cart.findIndex((c) => c._key === key)
  if (idx < 0) return addOrMergeCartItem([...cart], next)
  const old = cart[idx]
  const updated: CartItem = { ...next, _key: old._key }
  if (old.upsell_source !== undefined) updated.upsell_source = old.upsell_source
  else delete updated.upsell_source
  const id = cartLineIdentity(updated)
  const twin = cart.findIndex(
    (c, i) => i !== idx && cartLineIdentity(c) === id && c.quantity + updated.quantity <= MAX_LINE_QTY,
  )
  if (twin < 0) return cart.map((c, i) => (i === idx ? updated : c))
  return cart
    .map((c, i) => (i === twin ? { ...c, quantity: c.quantity + updated.quantity } : c))
    .filter((_, i) => i !== idx)
}

/** Cantitatea liniei ± delta, între 1 și plafonul serverului pe linie (OPT-13). */
export function changeCartLineQty(cart: readonly CartItem[], key: string, delta: number): CartItem[] {
  return cart.map((i) =>
    i._key === key ? { ...i, quantity: Math.min(MAX_LINE_QTY, Math.max(1, i.quantity + delta)) } : i,
  )
}

/**
 * Produsul în care se poate redeschide linia, sau null. O linie al cărei
 * produs a dispărut sau e epuizat nu se editează (fișa n-ar avea ce adăuga);
 * cea cu opțiuni schimbate DA — editarea e chiar calea de a o repara.
 */
export function editableLineProduct(
  item: CartItem,
  menu: ReadonlyMap<string, Product>,
  menuLoaded = false,
): Product | null {
  const product = menu.get(item.product_id)
  if (!product) return null
  const issue = cartLineIssue(item, menu, menuLoaded)
  return issue === 'sold_out' || issue === 'unavailable' ? null : product
}
