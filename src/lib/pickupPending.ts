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

/** Peste 6 h de la ULTIMA trimitere instantaneul e „vechi” (recenzia #414,
 *  runda 3). Vechimea NU îl mai aruncă și NU rotește cheia: o rotație oarbă
 *  lăsa coșul salvat retrimisibil sub o cheie nouă, adică o comandă DUBLĂ
 *  dacă prima ajunsese. Un instantaneu vechi se rezolvă tot prin server
 *  (create_order găsește cheia și întoarce comanda — inclusiv `cancelled`
 *  după janitorul 288 la 12 h — sau o refuză), iar unul deja rezolvat arată
 *  comanda găsită DOAR după ce starea ei de ACUM e citită la server
 *  (get_order_public_status, la montare și înaintea confirmării — `resolved`
 *  e starea de atunci; anulată acum → rezultat final „anulată”; citire
 *  eșuată pe un instantaneu vechi → nicio confirmare oarbă). Vechimea decide doar că oaspetele poate păstra coșul
 *  pentru o comandă NOUĂ chiar și când coșul e identic (altfel nu mai putea
 *  recomanda aceleași produse a doua zi, în același tab). */
export const PICKUP_PENDING_TTL_MS = 6 * 60 * 60 * 1000

/** Cât timp după ultima trimitere — sau după MOARTEA ei văzută de client
 *  (`lastEndedAt`) — o cerere poate încă ajunge la server și comite.
 *  `statement_timeout` pe prod: anon 3 s, authenticator 8 s (verificat 8 dec
 *  2026); 60 s acoperă larg și coada de rețea. Tot el plafonează marcajul „în
 *  zbor”: o cerere agățată (fetch pe care browserul nu-l omoară) nu mai ține
 *  refuzurile ne-finale pe veci. */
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
  /** Ultima dată când o cerere pe cheia asta s-a încheiat FĂRĂ răspuns de
   *  server (rețea): serverul o poate încă comite, deci fereastra de grație
   *  se măsoară și de aici, nu doar de la trimitere. */
  lastEndedAt?: number
  /** Momentele de plecare ale trimiterilor care N-AU primit încă un răspuns
   *  de SERVER (recenzia #414, runda 5). O trimitere care a primit răspuns
   *  (comandă sau refuz cu SQLSTATE/hint) nu mai poate comite nimic, deci nu
   *  mai ține fereastra de grație: fără lista asta, fiecare „Încearcă din nou”
   *  terminat cu un refuz prelungea grația cu încă 60 s. Lipsă pe
   *  instantaneele scrise de versiunea anterioară → `lastSentAt` (prudent). */
  openSends?: number[]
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
    typeof r.sends === 'number' &&
    (r.lastEndedAt === undefined || typeof r.lastEndedAt === 'number') &&
    (r.openSends === undefined ||
      (Array.isArray(r.openSends) && r.openSends.every((n) => typeof n === 'number')))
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

/** Instantaneul e mai vechi de 6 h de la ULTIMA trimitere. NU se aruncă
 *  (vezi PICKUP_PENDING_TTL_MS): doar deblochează „păstrează coșul pentru o
 *  comandă nouă” și pe un coș identic. */
export function isPickupPendingStale(record: PickupPendingRecord, now: number = Date.now()): boolean {
  return now - record.lastSentAt > PICKUP_PENDING_TTL_MS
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

/** O cerere pe cheia `key` s-a încheiat fără răspuns de server: momentul
 *  intră în instantaneu (fereastra de grație se măsoară și de aici). */
export function markPickupAttemptEnded(scope: string, key: string, now: number = Date.now()): void {
  const cur = readRaw(scope)
  if (!cur || cur.key !== key) return
  writePickupPending(scope, { ...cur, lastEndedAt: Math.max(cur.lastEndedAt ?? 0, now) })
}

// ── Trimiterile fără răspuns de server (persistente) ─────────────
/** Câte momente de plecare se păstrează. Doar MAXIMUL contează pentru grație,
 *  deci tăierea celor mai vechi nu schimbă niciodată rezultatul. */
const OPEN_SENDS_CAP = 20

/** Instantaneul care pleacă acum: `sends`/`lastSentAt` la zi și plecarea
 *  adăugată la trimiterile fără răspuns. Un instantaneu fără listă (versiunea
 *  anterioară) își păstrează ultima trimitere ca deschisă — nu știm dacă a
 *  primit răspuns. */
export function pickupRecordForSend(
  rec: PickupPendingRecord,
  now: number = Date.now(),
): PickupPendingRecord {
  const prior = rec.openSends ?? (rec.sends > 0 ? [rec.lastSentAt] : [])
  const openSends = [...prior, now].sort((a, b) => a - b).slice(-OPEN_SENDS_CAP)
  return { ...rec, lastSentAt: now, sends: rec.sends + 1, openSends }
}

/** Trimiterea plecată la `sentAt` pe cheia `key` a primit răspuns de server:
 *  nu mai poate comite, iese din grație. */
export function markPickupAttemptAnswered(scope: string, key: string, sentAt: number): void {
  const cur = readRaw(scope)
  if (!cur || cur.key !== key || !cur.openSends) return
  const i = cur.openSends.indexOf(sentAt)
  if (i < 0) return
  const openSends = [...cur.openSends]
  openSends.splice(i, 1)
  writePickupPending(scope, { ...cur, openSends })
}

/**
 * De când e „liniște” pentru refuzul trimiterii plecate la `ownSentAt`:
 * maximul dintre celelalte trimiteri FĂRĂ răspuns de server (pot încă comite)
 * și ultima cerere moartă fără răspuns (`lastEndedAt`). `null` = nicio altă
 * trimitere nu mai poate comite. O trimitere anterioară care a primit răspuns
 * NU contează (recenzia #414, runda 5).
 */
export function pickupQuietSince(record: PickupPendingRecord, ownSentAt: number): number | null {
  const others = [...(record.openSends ?? [record.lastSentAt])]
  const i = others.indexOf(ownSentAt)
  if (i >= 0) others.splice(i, 1)
  let quiet: number | null = record.lastEndedAt ?? null
  for (const s of others) quiet = quiet == null ? s : Math.max(quiet, s)
  return quiet
}

// ── Cererile în zbor (pe pagină) ────────────────────────────────
// Fiecare cerere poartă momentul plecării: contează „în zbor” cel mult
// PICKUP_IN_FLIGHT_GRACE_MS. Fără plafon, un create_order agățat (fetch pe care
// browserul nu-l omoară) făcea ORICE refuz ne-final până la reîncărcare —
// oaspetele rămânea în bucla „neconfirmat / încearcă din nou”.
const inFlight = new Map<string, Map<number, number>>()
let attemptSeq = 0

/** Marchează o cerere pe `scope` ca în zbor; funcția întoarsă o încheie. */
export function beginPickupAttempt(scope: string, now: number = Date.now()): () => void {
  const id = ++attemptSeq
  const forScope = inFlight.get(scope) ?? new Map<number, number>()
  forScope.set(id, now)
  inFlight.set(scope, forScope)
  return () => {
    const m = inFlight.get(scope)
    if (!m) return
    m.delete(id)
    if (m.size === 0) inFlight.delete(scope)
  }
}

/** Cererile pe `scope` care pot încă comite: pornite acum mai puțin de
 *  PICKUP_IN_FLIGHT_GRACE_MS și neîncheiate. */
export function pickupAttemptsInFlight(scope: string, now: number = Date.now()): number {
  const m = inFlight.get(scope)
  if (!m) return 0
  let n = 0
  for (const startedAt of m.values()) if (now - startedAt < PICKUP_IN_FLIGHT_GRACE_MS) n++
  return n
}

/** Cârlig de TEST: harta e la nivel de modul, deci fără reset o suită care
 *  lasă o cerere agățată ar schimba finalitatea refuzurilor din suita următoare. */
export function resetPickupAttempts(): void {
  inFlight.clear()
}

/**
 * Un refuz e FINAL (instantaneul se șterge, cheia rămâne — nefolosită) doar
 * dacă nicio ALTĂ cerere pe aceeași cheie nu mai poate comite: nimic în zbor
 * pe pagina asta (plafonat, vezi mai sus) ȘI fie nicio altă trimitere n-a
 * rămas fără răspuns, fie au trecut PICKUP_IN_FLIGHT_GRACE_MS de la ultima
 * trimitere FĂRĂ răspuns de server și de la ultima cerere moartă fără răspuns
 * (`quietSince` = maximul lor, `pickupQuietSince`; o cerere abandonată
 * dintr-o încărcare anterioară a paginii nu apare în contorul de mai sus).
 * Altfel cererea originală ar putea comite DUPĂ refuz și s-ar întoarce, sub
 * cheia refolosită, ca comanda VECHE în locul coșului nou.
 */
export function refusalIsFinal(
  scope: string,
  quietSince: number | null,
  now: number = Date.now(),
): boolean {
  if (pickupAttemptsInFlight(scope, now) > 0) return false
  return quietSince == null || now - quietSince >= PICKUP_IN_FLIGHT_GRACE_MS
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
