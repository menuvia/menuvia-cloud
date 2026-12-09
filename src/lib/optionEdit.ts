// ─────────────────────────────────────────────────────────────
// Editarea pe loc și ordinea opțiunilor de produs (lotul C4c).
//
// Opțiunile grupurilor (Meniu → Opțiuni) și extra-urile din fișa produsului
// se puteau doar ADĂUGA și ȘTERGE: o greșeală de preț sau de nume cerea
// ștergerea și re-crearea (cu pierderea traducerilor și a locului în listă),
// iar ordinea în care le vede oaspetele (`display_order`, citit de
// `get_menu_for_restaurant`) nu se putea schimba deloc — rămânea ordinea
// creării. Aici stă partea PURĂ: validarea unei editări și renumerotarea
// după o mutare sus/jos.
// ─────────────────────────────────────────────────────────────
import { parseDecimalCents } from './decimal'

/** Ciorna unui rând editat pe loc: textele câmpurilor, așa cum sunt tastate. */
export interface ItemDraft {
  name: string
  price: string
  emoji: string
}

/** Regulile unui câmp de preț: opțiunea poate fi o REDUCERE (minus, CHECK-ul
 *  ±10000 din mig 120), extra-ul nu (CHECK `price >= 0` din mig 023). */
export interface PriceRules {
  allowNegative: boolean
  /** Plafonul absolut, în lei. */
  max: number
  /** Câmp gol: „Inclus” (0) la opțiune, obligatoriu la extra. */
  emptyIsZero: boolean
}

export const OPTION_PRICE_RULES: PriceRules = { allowNegative: true, max: 10000, emptyIsZero: true }
// numeric(10,2) → cel mult 99 999 999,99; plafonul de aici e doar o plasă
// contra unui zero în plus, nu o regulă de business.
export const EXTRA_PRICE_RULES: PriceRules = { allowNegative: false, max: 100000, emptyIsZero: false }

/** Lungimea maximă a numelui extra-ului (CHECK-ul din mig 023). */
export const EXTRA_NAME_MAX = 100

/**
 * Prețul tastat, cu virgula sau punctul („4,50”, „-1,5”, „−2”), în lei rotunjiți
 * la cenți ca `numeric(…, 2)`. Gol → `null`; orice altceva decât un preț → NaN,
 * inclusiv minusul acolo unde nu e permis — un „-5” la extra nu devine tăcut 5.
 */
export function parseItemPrice(text: string, allowNegative: boolean): number | null {
  const t = text.trim()
  if (t === '') return null
  const negative = t.startsWith('-') || t.startsWith('−')
  if (negative && !allowNegative) return Number.NaN
  const cents = parseDecimalCents(negative ? t.slice(1) : t)
  if (cents == null || Number.isNaN(cents)) return Number.NaN
  const value = cents / 100
  return negative && value !== 0 ? -value : value
}

export type ItemEditError = 'nameRequired' | 'nameTooLong' | 'priceInvalid'
export type ItemEditResult = { ok: true; name: string; price: number } | { ok: false; error: ItemEditError }

/** Validarea unei editări: numele tăiat și ne-gol, prețul în regulile câmpului. */
export function validateItemEdit(
  input: { name: string; price: string },
  rules: PriceRules,
  maxNameLength?: number,
): ItemEditResult {
  const name = input.name.trim()
  if (name === '') return { ok: false, error: 'nameRequired' }
  if (maxNameLength != null && name.length > maxNameLength) return { ok: false, error: 'nameTooLong' }
  const parsed = parseItemPrice(input.price, rules.allowNegative)
  if (parsed == null) return rules.emptyIsZero ? { ok: true, name, price: 0 } : { ok: false, error: 'priceInvalid' }
  if (Number.isNaN(parsed) || Math.abs(parsed) > rules.max) return { ok: false, error: 'priceInvalid' }
  return { ok: true, name, price: parsed }
}

/** Textul de pornire al câmpului de preț la editare: forma cu punct, fără „0”
 *  în plus la opțiunile incluse (câmp gol = „Inclus”). */
export function priceEditText(price: number, emptyIsZero: boolean): string {
  if (price === 0 && emptyIsZero) return ''
  return String(price)
}

/**
 * Ciorna unui editor deschis diferă de rândul salvat? Numele și emoji-ul se
 * compară tăiate, prețul ca VALOARE („5” = „5,00” = „5.0”), ca un editor doar
 * deschis și lăsat neatins să nu ceară confirmare la închiderea fișei. Un preț
 * fără formă de număr, diferit ca text, contează ca modificare.
 * Câmpul gol = 0 DOAR unde golul înseamnă „Inclus” (`emptyIsZero`, opțiunea):
 * la extra golul e INVALID, deci un preț salvat 0 șters e o modificare
 * (recenzia CodeRabbit pe #421 — altfel ✕ închidea fișa fără întrebare).
 */
export function itemDraftDirty(draft: ItemDraft, saved: ItemDraft, emptyIsZero = true): boolean {
  if (draft.name.trim() !== saved.name.trim()) return true
  if (draft.emoji.trim() !== saved.emoji.trim()) return true
  if (draft.price.trim() === saved.price.trim()) return false
  const a = parseItemPrice(draft.price, true)
  const b = parseItemPrice(saved.price, true)
  if (a === b) return false
  return !(emptyIsZero && ((a === 0 && b == null) || (a == null && b === 0)))
}

/**
 * Editările OPTIMISTE încă în aer (lotul C4c, recenzia CodeRabbit pe #421):
 * câmpurile salvate pe un rând și pozițiile unei reordonări. O citire
 * „liniștită” a listei (după o bifă, o ștergere, o recuperare) poate întoarce
 * rândul DINAINTEA scrierii; fără suprapunere, valoarea nouă dispărea de pe
 * ecran și rămânea afișată cea veche până la următoarea citire.
 *
 * O intrare NU dispare când scrierea reușește: o citire pornită ÎNAINTE de
 * reușită (care a apucat să citească rândul vechi și abia apoi i se aplică
 * răspunsul) trebuie s-o suprapună și ea — altfel prețul vechi rămânea pe ecran
 * DUPĂ o salvare reușită, iar la o reordonare următoarea mutare calcula
 * scrierile din poziții vechi și lăsa două rânduri pe aceeași poziție. De aceea
 * reușita doar ștampilează intrarea cu ceasul scrierilor (`settledAt`), iar
 * intrarea se scoate abia când se aplică o citire PORNITĂ după acel moment
 * (care vede deja scrierea). Refuzul o scoate imediat: baza are valoarea veche.
 */
interface PendingEntry<V> {
  value: V
  /** `null` = scrierea e încă în aer; altfel momentul reușitei pe `clock`. */
  settledAt: number | null
}

export interface PendingEdits<T> {
  fields: Map<string, PendingEntry<Partial<T>>>
  order: Map<string, PendingEntry<number>>
  /** Ceasul scrierilor reușite (crește la fiecare reușită). */
  clock: number
  /** Numărul de ordine al ultimei citiri PORNITE. */
  reads: number
  /** Numărul de ordine al ultimei citiri APLICATE. */
  applied: number
}

export function createPendingEdits<T>(): PendingEdits<T> {
  return { fields: new Map(), order: new Map(), clock: 0, reads: 0, applied: 0 }
}

/** Câmpurile unei salvări optimiste, suprapuse peste orice citire până după reușită. */
export function holdPendingFields<T>(p: PendingEdits<T>, id: string, value: Partial<T>): void {
  p.fields.set(id, { value, settledAt: null })
}

/** Pozițiile unei reordonări optimiste. */
export function holdPendingOrder<T>(p: PendingEdits<T>, updates: readonly OrderUpdate[]): void {
  for (const u of updates) p.order.set(u.id, { value: u.display_order, settledAt: null })
}

function pendingMap<T>(p: PendingEdits<T>, kind: 'fields' | 'order'): Map<string, PendingEntry<unknown>> {
  return kind === 'fields' ? p.fields : p.order
}

/**
 * Scrierea a reușit: intrările rămân până la prima citire pornită DUPĂ acest
 * moment (vezi `acceptRead`).
 */
export function settlePending<T>(p: PendingEdits<T>, kind: 'fields' | 'order', ids: readonly string[]): void {
  p.clock += 1
  const map = pendingMap(p, kind)
  for (const id of ids) {
    const e = map.get(id)
    if (e != null && e.settledAt == null) e.settledAt = p.clock
  }
}

/** Scrierea a fost refuzată: baza are valoarea veche, nimic de suprapus. */
export function dropPending<T>(p: PendingEdits<T>, kind: 'fields' | 'order', ids: readonly string[]): void {
  const map = pendingMap(p, kind)
  for (const id of ids) map.delete(id)
}

/** Bonul unei citiri, luat ÎNAINTEA primei ei cereri. */
export interface ReadTicket {
  seq: number
  at: number
}

export function beginRead<T>(p: PendingEdits<T>): ReadTicket {
  p.reads += 1
  return { seq: p.reads, at: p.clock }
}

/** O citire pornită MAI TÂRZIU a fost deja aplicată: răspunsul acesta e mai vechi și se aruncă. */
export function isReadSuperseded<T>(p: PendingEdits<T>, ticket: ReadTicket): boolean {
  return ticket.seq < p.applied
}

/**
 * Citirea poate fi aplicată? `false` dacă una pornită mai târziu a fost deja
 * aplicată (răspunsurile pot sosi în altă ordine decât cererile). La `true`,
 * scoate intrările reușite ÎNAINTE de pornirea ei — citirea le vede deja; cele
 * încă în aer sau reușite după pornire rămân și se suprapun (`reconcilePending`).
 */
export function acceptRead<T>(p: PendingEdits<T>, ticket: ReadTicket): boolean {
  if (isReadSuperseded(p, ticket)) return false
  p.applied = ticket.seq
  for (const map of [pendingMap(p, 'fields'), pendingMap(p, 'order')])
    for (const [id, e] of map) if (e.settledAt != null && e.settledAt <= ticket.at) map.delete(id)
  return true
}

/**
 * Suprapune editările rămase peste rândurile citite: câmpurile, apoi pozițiile
 * reordonării, cu sortare STABILĂ pe `display_order` doar dacă o reordonare e
 * suprapusă (altfel ordinea citirii rămâne neatinsă). Se cheamă DUPĂ
 * `acceptRead`, care a scos intrările deja văzute de citire.
 */
export function reconcilePending<T extends { id: string; display_order: number }>(
  rows: readonly T[],
  pending: PendingEdits<T>,
): T[] {
  let touchedOrder = false
  const out = rows.map((r) => {
    const f = pending.fields.get(r.id)
    const pos = pending.order.get(r.id)
    if (f == null && pos == null) return r
    if (pos != null) touchedOrder = true
    return { ...r, ...(f?.value ?? {}), ...(pos != null ? { display_order: pos.value } : {}) }
  })
  if (!touchedOrder) return out
  return out
    .map((r, i) => ({ r, i }))
    .sort((x, y) => x.r.display_order - y.r.display_order || x.i - y.i)
    .map((x) => x.r)
}

/**
 * Revine la ordinea `prev` (dinaintea unei reordonări refuzate) PĂSTRÂND
 * câmpurile actuale ale rândurilor: un `set(prev)` brut ar fi șters o editare
 * de preț/disponibilitate făcută în timpul reordonării. Rândurile care nu erau
 * în `prev` rămân la coadă, în ordinea lor.
 */
export function restoreOrder<T extends { id: string; display_order: number }>(
  current: readonly T[],
  prev: readonly T[],
): T[] {
  const at = new Map(prev.map((r, i) => [r.id, { i, pos: r.display_order }]))
  return current
    .map((r, k) => ({ r, k, p: at.get(r.id) }))
    .sort((x, y) => (x.p?.i ?? prev.length + x.k) - (y.p?.i ?? prev.length + y.k))
    .map(({ r, p }) => (p == null || p.pos === r.display_order ? r : { ...r, display_order: p.pos }))
}

export interface OrderUpdate {
  id: string
  display_order: number
}

/**
 * Mută elementul `id` cu o poziție (`-1` sus, `+1` jos) și RENUMEROTEAZĂ lista
 * 0…n-1. Renumerotarea (nu doar schimbul a două valori) e necesară: rândurile
 * vechi pot avea aceeași poziție (adăugate înainte de „max + 1”, ModifiersTab),
 * iar schimbul a două valori egale n-ar fi mutat nimic. Întoarce lista nouă și
 * DOAR rândurile a căror poziție s-a schimbat; `null` la margine sau pe un id
 * necunoscut (nimic de scris).
 */
export function moveInOrder<T extends { id: string; display_order: number }>(
  items: readonly T[],
  id: string,
  dir: -1 | 1,
): { items: T[]; updates: OrderUpdate[] } | null {
  const i = items.findIndex((x) => x.id === id)
  const j = i + dir
  if (i < 0 || j < 0 || j >= items.length) return null
  const moved = [...items]
  const a = moved[i] as T
  moved[i] = moved[j] as T
  moved[j] = a
  const updates: OrderUpdate[] = []
  const next = moved.map((x, k) => {
    if (x.display_order === k) return x
    updates.push({ id: x.id, display_order: k })
    return { ...x, display_order: k }
  })
  return { items: next, updates }
}
