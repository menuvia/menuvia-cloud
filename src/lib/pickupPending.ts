// pickupPending — comanda cu ridicare al cărei rezultat NU e cunoscut
// (recenzia #414, „retry-to-resolve").
//
// create_order (mig 191 → 317) caută cheia de idempotență ÎNAINTEA oricărei
// validări și, la potrivire, întoarce comanda EXISTENTĂ fără să compare
// conținutul. Deci un apel cu o cheie deja trimisă are exact trei rezultate:
//   (a) întoarce o comandă → comanda există, cheia e consumată (poate fi
//       `cancelled`: janitorul 288 după 12 h sau personalul);
//   (b) un refuz al SERVERULUI (SQLSTATE/hint) → sub cheia asta nu s-a inserat
//       nimic, altfel potrivirea ar fi răspuns prima. Final — cu condiția ca
//       nicio altă cerere pe aceeași cheie să nu mai fie în zbor (vezi
//       `refusalIsFinal`);
//   (c) o eroare de REȚEA sau plafonul clientului → NECUNOSCUT: serverul poate
//       fi comis comanda (răspuns pierdut, reset după POST).
//
// Pe (c) clientul nu are voie nici să spună „nu s-a trimis" (comandă tăcută
// pe care oaspetele n-a văzut-o), nici să trimită alt coș sub aceeași cheie
// (serverul ar întoarce comanda VECHE → confirmare pentru coșul dinainte de
// editare, modificarea pierdută tăcut), nici să rotească cheia (comandă
// DUBLĂ). De aceea instantaneul EXACT trimis stă aici, lângă cheie, și e
// SINGURA sursă a retrimiterilor până la un rezultat final — nu coșul viu.
//
// Stocarea: `sessionStorage` cu try/catch + hartă la nivel de modul, aceeași
// disciplină ca `createIdempotencyKeyStore` (RESID-15): un storage care aruncă
// nu are voie să rupă foaia, iar în private mode instantaneul trăiește cât
// pagina — fix cât cheia.
import type { CartItem, OrderConfirmationPayload } from './orders'
import { isNetworkError } from './networkError'

/** Prefixul instantaneului. Cheia de idempotență rămâne sub
 *  `menuvia_idem_pickup:` (lib/orders) — NESCHIMBAT. */
export const PICKUP_PENDING_PREFIX = 'menuvia_pickup_pending:'

/** Peste 6 h instantaneul se aruncă și cheia se rotește (sub cele 12 h ale
 *  janitorului 288). Rezidual declarat: o comandă plasată acum peste 6 h și
 *  nevăzută de oaspete rămâne la personal, care are telefonul. */
export const PICKUP_PENDING_TTL_MS = 6 * 60 * 60 * 1000

/** Cât timp după ultima trimitere o cerere abandonată poate încă ajunge la
 *  server și comite. `statement_timeout` pe prod: anon 3 s, authenticator 8 s
 *  (verificat 8 dec 2026); 60 s acoperă larg și coada de rețea. */
export const PICKUP_IN_FLIGHT_GRACE_MS = 60_000

export interface PickupPendingPayload {
  cart: CartItem[]
  pickup_time: string | null
  customer_name: string
  /** E.164 (PH-4). */
  customer_phone: string
}

export type PickupResolved = Pick<OrderConfirmationPayload, 'id' | 'short_id' | 'status' | 'total'>

export interface PickupPendingRecord {
  v: 1
  /** Cheia de idempotență CU CARE a plecat instantaneul. */
  key: string
  payload: PickupPendingPayload
  /** Amprenta întregului payload (coș canonic + ora + nume + telefon). */
  fingerprint: string
  /** Amprenta DOAR a coșului — comparația cu coșul viu. */
  itemsFingerprint: string
  /** Prima trimitere (TTL). */
  sentAt: number
  /** Ultima trimitere (fereastra în care o cerere poate fi încă în zbor). */
  lastSentAt: number
  sends: number
  /** Răspunsul întârziat al unei cereri abandonate, păstrat pentru
   *  redeschiderea foii (niciodată onSuccess după demontare). */
  resolved?: PickupResolved
}

// ── Amprenta ────────────────────────────────────────────────────
// Exact ce pleacă în `p_items` (createOrder), canonic: opțiuni/extra-uri
// sortate, liniile sortate. Prețurile, `_key` și câmpurile-instantaneu NU intră:
// repriceCart pe un meniu reîmprospătat schimbă prețuri, nu ce s-a comandat.
function canonicalItems(cart: readonly CartItem[]): string[] {
  return cart
    .map((item) =>
      JSON.stringify([
        item.product_id,
        item.quantity,
        [...item.selected_modifiers.map((m) => m.option_id)].sort(),
        [...(item.selected_extras ?? []).map((e) => e.id)].sort(),
        (item.notes ?? '').trim(),
        item.upsell_source ?? null,
      ]),
    )
    .sort()
}

export function pickupItemsFingerprint(cart: readonly CartItem[]): string {
  return JSON.stringify(canonicalItems(cart))
}

export function pickupFingerprint(p: PickupPendingPayload): string {
  return JSON.stringify([
    canonicalItems(p.cart),
    p.pickup_time ?? null,
    p.customer_name.trim(),
    p.customer_phone,
  ])
}

export function newPickupPendingRecord(
  key: string,
  payload: PickupPendingPayload,
  now: number = Date.now(),
): PickupPendingRecord {
  return {
    v: 1,
    key,
    payload,
    fingerprint: pickupFingerprint(payload),
    itemsFingerprint: pickupItemsFingerprint(payload.cart),
    sentAt: now,
    lastSentAt: now,
    sends: 0,
  }
}

// ── Stocarea ──────────────────────────────────────────────────────
// Harta e sursa DOAR pentru scope-urile a căror scriere persistentă a eșuat
// (sau când storage-ul aruncă la citire). Cât storage-ul merge, el e
// autoritatea: un instantaneu șters de acolo nu învie din memorie.
const fallback = new Map<string, PickupPendingRecord>()
const memoryOnly = new Set<string>()

function isRecord(x: unknown): x is PickupPendingRecord {
  if (x == null || typeof x !== 'object') return false
  const r = x as Partial<PickupPendingRecord>
  return (
    r.v === 1 &&
    typeof r.key === 'string' &&
    r.key !== '' &&
    r.payload != null &&
    Array.isArray(r.payload.cart) &&
    typeof r.payload.customer_name === 'string' &&
    typeof r.payload.customer_phone === 'string' &&
    typeof r.fingerprint === 'string' &&
    typeof r.itemsFingerprint === 'string' &&
    typeof r.sentAt === 'number' &&
    typeof r.lastSentAt === 'number' &&
    typeof r.sends === 'number'
  )
}

function readRaw(scope: string): PickupPendingRecord | null {
  let raw: string | null
  try {
    raw = sessionStorage.getItem(PICKUP_PENDING_PREFIX + scope)
  } catch {
    // Storage indisponibil (private mode, „Block All Cookies”): harta e sursa.
    return fallback.get(scope) ?? null
  }
  if (raw == null) return memoryOnly.has(scope) ? (fallback.get(scope) ?? null) : null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (isRecord(parsed)) return parsed
  } catch {
    /* JSON stricat — tratat ca formă necunoscută */
  }
  // Formă necunoscută: nu e un instantaneu al nostru, nu-l folosim.
  return memoryOnly.has(scope) ? (fallback.get(scope) ?? null) : null
}

export interface LoadedPickupPending {
  record: PickupPendingRecord | null
  /** Instantaneul exista dar a depășit TTL-ul: a fost aruncat, iar apelantul
   *  TREBUIE să rotească cheia (cheia veche e a unei comenzi posibil plasate). */
  expired: boolean
}

/** Instantaneul a depășit TTL-ul (6 h): se aruncă, iar cheia se rotește. */
export function isPickupPendingExpired(record: PickupPendingRecord, now: number = Date.now()): boolean {
  return now - record.sentAt > PICKUP_PENDING_TTL_MS
}

export function loadPickupPending(scope: string, now: number = Date.now()): LoadedPickupPending {
  const record = readRaw(scope)
  if (!record) return { record: null, expired: false }
  if (isPickupPendingExpired(record, now)) {
    clearPickupPending(scope)
    return { record: null, expired: true }
  }
  return { record, expired: false }
}

export function readPickupPending(scope: string): PickupPendingRecord | null {
  return readRaw(scope)
}

export function writePickupPending(scope: string, record: PickupPendingRecord): void {
  fallback.set(scope, record)
  try {
    sessionStorage.setItem(PICKUP_PENDING_PREFIX + scope, JSON.stringify(record))
    memoryOnly.delete(scope)
  } catch {
    memoryOnly.add(scope)
    // Scrierea persistentă a eșuat: ștergem o versiune VECHE, altfel o
    // recitire ar găsi alt instantaneu decât cel din memorie.
    try {
      sessionStorage.removeItem(PICKUP_PENDING_PREFIX + scope)
    } catch {
      /* storage complet indisponibil */
    }
  }
}

export function clearPickupPending(scope: string): void {
  fallback.delete(scope)
  memoryOnly.delete(scope)
  try {
    sessionStorage.removeItem(PICKUP_PENDING_PREFIX + scope)
  } catch {
    /* storage indisponibil */
  }
}

// ── Cererile în zbor (pe pagină) ────────────────────────────────
const inFlight = new Map<string, number>()

/** Marchează o cerere pe `scope` ca în zbor; funcția întoarsă o încheie. */
export function beginPickupAttempt(scope: string): () => void {
  inFlight.set(scope, (inFlight.get(scope) ?? 0) + 1)
  let done = false
  return () => {
    if (done) return
    done = true
    const n = (inFlight.get(scope) ?? 1) - 1
    if (n <= 0) inFlight.delete(scope)
    else inFlight.set(scope, n)
  }
}

export function pickupAttemptsInFlight(scope: string): number {
  return inFlight.get(scope) ?? 0
}

/**
 * Un refuz e FINAL (instantaneul se șterge, cheia rămâne — nefolosită) doar
 * dacă nicio ALTĂ cerere pe aceeași cheie nu mai poate comite: nimic în zbor
 * pe pagina asta ȘI fie refuzul vine chiar la prima trimitere, fie trimiterea
 * anterioară e mai veche decât fereastra de grație (o cerere abandonată
 * dintr-o încărcare anterioară a paginii nu apare în contorul de mai sus).
 * Altfel cererea originală ar putea comite DUPĂ refuz și s-ar întoarce, sub
 * cheia refolosită, ca comanda VECHE în locul coșului nou.
 */
export function refusalIsFinal(
  scope: string,
  prevSentAt: number | null,
  now: number = Date.now(),
): boolean {
  if (pickupAttemptsInFlight(scope) > 0) return false
  return prevSentAt == null || now - prevSentAt >= PICKUP_IN_FLIGHT_GRACE_MS
}

/**
 * Refuz al SERVERULUI (răspuns cu SQLSTATE/hint: tranzacția s-a derulat
 * înapoi) vs. rezultat NECUNOSCUT. Orice eroare de rețea, plafonul, sau o
 * eroare fără cod (ex. un 504 al gateway-ului cu corp HTML) e necunoscută —
 * serverul poate fi comis.
 */
export function isFinalServerRefusal(err: unknown): boolean {
  if (isNetworkError(err)) return false
  if (err == null || typeof err !== 'object') return false
  const e = err as { code?: unknown; hint?: unknown }
  const code = typeof e.code === 'string' ? e.code.trim() : ''
  const hint = typeof e.hint === 'string' ? e.hint.trim() : ''
  return code !== '' || hint !== ''
}
