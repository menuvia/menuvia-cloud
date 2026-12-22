// src/lib/staffReservation.ts — rezervarea la telefon / walk-in introdusă de
// PERSONAL (lotul C2e, mig 340). Logica de formular e PURĂ (testabilă fără
// DOM); apelul trece prin RPC-ul DEFINER `create_reservation_staff` — ospătarul
// nu are politică de INSERT pe `reservations`, iar serverul validează din nou
// totul (contractul e HINT-ul).
import { supabase } from './supabase'
import { toE164 } from './phone'
import { safeTimeZone, wallTimeInZone, zonedWallToInstant } from './dates'

/**
 * Telefonul LIPSĂ (decizie de fondator: e opțional pentru personal). Paritate
 * EXACTĂ cu `c_no_phone` din mig 340 (testul STR1 citește migrația). FĂRĂ
 * cifre — cerință: recidiviștii (234) se grupează pe ultimele 9 cifre, iar
 * SMS-ul (228) normalizează doar cifre, deci santinela cade singură din ambele.
 */
export const NO_PHONE_SENTINEL = '—'

export type StaffReservationSource = 'phone' | 'walk_in'

/** `true` dacă telefonul se poate suna (`tel:`). Santinela și pseudonimizarea
 *  (mig 280, '[anonimizat]') nu au cifre, deci nu sunt apelabile. */
export function isDialablePhone(phone: string | null | undefined): boolean {
  return (phone ?? '').replace(/\D/g, '').length >= 8
}

/** `true` doar pentru santinela „fără telefon” (afișată tradus). */
export function isNoPhone(phone: string | null | undefined): boolean {
  return (phone ?? '').trim() === NO_PHONE_SENTINEL
}

export interface StaffReservationForm {
  source: StaffReservationSource
  name: string
  /** Codul de țară din PhoneInput (implicit '40'). */
  cc: string
  /** Numărul tastat; gol = fără telefon. */
  national: string
  partySize: string
  /** YYYY-MM-DD, ziua LOCALULUI (ignorată la walk-in: serverul pune „acum”). */
  date: string
  /** HH:mm, ora de perete a LOCALULUI (ignorată la walk-in). */
  time: string
  /** '' = fără masă. */
  tableId: string
  notes: string
}

export interface StaffReservationArgs {
  p_restaurant_id: string
  p_customer_name: string
  p_customer_phone: string | null
  p_party_size: number
  p_starts_at: string | null
  p_source: StaffReservationSource
  p_table_id: string | null
  p_special_requests: string | null
}

export type StaffFormError = 'name' | 'phone' | 'party' | 'when'

export type StaffFormResult =
  | { ok: true; args: StaffReservationArgs }
  | { ok: false; error: StaffFormError }

/**
 * Formularul → argumentele RPC-ului. Ora se convertește în fusul LOCALULUI
 * (nu al dispozitivului): un manager care deschide panoul din alt fus trece
 * „20:00” ca ora 20 a localului, ca restul filei (lotul G2b).
 */
export function buildStaffReservationArgs(
  restaurantId: string,
  form: StaffReservationForm,
  timeZone: string,
): StaffFormResult {
  const name = form.name.trim()
  // La walk-in numele e opțional — serverul pune „Walk-in”.
  if (form.source === 'phone' && name === '') return { ok: false, error: 'name' }
  if (name.length > 120) return { ok: false, error: 'name' }

  let phone: string | null = null
  if (form.national.trim() !== '') {
    phone = toE164(form.cc, form.national)
    if (phone === null) return { ok: false, error: 'phone' }
  }

  const party = Number(form.partySize)
  if (!Number.isInteger(party) || party < 1 || party > 100) return { ok: false, error: 'party' }

  let startsAt: string | null = null
  if (form.source === 'phone') {
    const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(form.date)
    const t = /^(\d{1,2}):(\d{2})$/.exec(form.time)
    if (!d || !t) return { ok: false, error: 'when' }
    const hour = Number(t[1])
    const minute = Number(t[2])
    if (hour > 23 || minute > 59) return { ok: false, error: 'when' }
    const tz = safeTimeZone(timeZone)
    const ms = zonedWallToInstant(Number(d[1]), Number(d[2]), Number(d[3]), hour, minute, tz)
    if (Number.isNaN(ms)) return { ok: false, error: 'when' }
    // O oră de perete INEXISTENTĂ (saltul de vară: 28 mar 2027 03:30 la
    // București) ar fi mutată tăcut pe 04:30. Reconvertim instantul în fusul
    // localului și respingem dacă nu mai e ziua/ora aleasă (recenzie pe #434).
    const back = wallTimeInZone(ms, tz)
    if (
      back.year !== Number(d[1]) ||
      back.month !== Number(d[2]) ||
      back.day !== Number(d[3]) ||
      back.hour !== hour ||
      back.minute !== minute
    )
      return { ok: false, error: 'when' }
    startsAt = new Date(ms).toISOString()
  }

  return {
    ok: true,
    args: {
      p_restaurant_id: restaurantId,
      p_customer_name: name,
      p_customer_phone: phone,
      p_party_size: party,
      p_starts_at: startsAt,
      p_source: form.source,
      p_table_id: form.tableId === '' ? null : form.tableId,
      p_special_requests: form.notes.trim() === '' ? null : form.notes.trim(),
    },
  }
}

/** Sursa minimă de aleatoriu (subset din Web Crypto) — injectabilă în teste. */
export interface RandomSource {
  randomUUID?(): string
  getRandomValues?(array: Uint8Array<ArrayBuffer>): unknown
}

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** `true` pentru un UUID v4 — forma pe care `p_idempotency_key uuid` o acceptă. */
export function isUuidV4(value: string): boolean {
  return UUID_V4.test(value)
}

/**
 * Cheia de idempotență a unei încercări. Parametrul RPC-ului e `uuid`, deci
 * orice altă formă e respinsă de Postgres (22P02) ÎNAINTEA corpului funcției,
 * fără hint — adică FIECARE rezervare ar eșua cu mesajul generic. De aceea
 * rezerva (contexte ne-securizate, iOS < 15.4, fără `randomUUID`) produce tot
 * un UUID v4 valid, din `getRandomValues` sau, în ultimă instanță, din
 * `Math.random` (cheia previne dubluri, nu e un secret).
 */
export function newIdempotencyKey(
  source: RandomSource | undefined = typeof crypto !== 'undefined' ? crypto : undefined,
): string {
  if (source && typeof source.randomUUID === 'function') {
    const k = source.randomUUID()
    if (isUuidV4(k)) return k
  }
  const bytes = new Uint8Array(16)
  if (source && typeof source.getRandomValues === 'function') {
    source.getRandomValues(bytes)
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256)
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** Ultima încercare trimisă: cheia + amprenta argumentelor. */
export interface IdempotencyAttempt {
  key: string
  fingerprint: string
}

/** Amprenta argumentelor care definesc rezervarea (fără cheie). */
export function staffArgsFingerprint(args: StaffReservationArgs): string {
  return JSON.stringify([
    args.p_restaurant_id,
    args.p_customer_name,
    args.p_customer_phone,
    args.p_party_size,
    args.p_starts_at,
    args.p_source,
    args.p_table_id,
    args.p_special_requests,
  ])
}

/**
 * Cheia pentru o nouă trimitere. ACEEAȘI cheie doar dacă argumentele sunt
 * IDENTICE cu încercarea precedentă (dublu-tap, răspuns pierdut → același
 * rând). Dacă personalul a modificat ora / masa / persoanele / numele după un
 * eșec, cheia se ROTEȘTE: altfel serverul ar întoarce rândul VECHI (`already`)
 * și ecranul ar confirma o rezervare care nu mai corespunde formularului.
 */
export function attemptFor(
  prev: IdempotencyAttempt | null,
  args: StaffReservationArgs,
  makeKey: () => string = newIdempotencyKey,
): IdempotencyAttempt {
  const fingerprint = staffArgsFingerprint(args)
  if (prev && prev.fingerprint === fingerprint) return prev
  return { key: makeKey(), fingerprint }
}

/**
 * Încercările ÎN AȘTEPTARE, la nivel de MODUL (nu în instanța foii): închiderea
 * foii după un răspuns pierdut + redeschiderea cu ACELEAȘI date (cazul tipic:
 * walk-in fără nume și fără masă) trebuie să trimită aceeași cheie — altfel
 * serverul inserează a doua rezervare `seated` (recenzia CodeRabbit pe #434).
 *
 * Harta e cheiată pe AMPRENTĂ (`staffArgsFingerprint`, care include restaurantul
 * și sursa): fiecare set de argumente are intrarea LUI `{key, fingerprint, at,
 * inFlight}`. Până la a cincea recenzie harta avea UN SINGUR slot per
 * (restaurant, sursă), deci o trimitere cu alte date înlocuia intrarea chiar cu
 * cererea veche în zbor: A (walk-in) agățat + foaie închisă → walk-in B cu alte
 * date → retrimiterea lui A primea cheie NOUĂ → duplicat. Cu o intrare per
 * amprentă, nicio trimitere nu mai poate atinge cheia altor date.
 *
 * INVARIANȚI
 *   I1  O amprentă are cel mult O intrare; cheia ei se schimbă DOAR prin
 *       `settleStaffAttempt` (succes văzut / „Același grup” / „Alt grup”) sau
 *       prin expirare.
 *   I2  O intrare cu `inFlight > 0` nu expiră și nu e ștearsă de curățare.
 *   I3  O trimitere cu amprenta X citește și scrie DOAR intrarea lui X.
 *   I4  O intrare rezolvată (`inFlight = 0`) expiră la `STAFF_ATTEMPT_TTL_MS`
 *       de la ULTIMA rezolvare (`releaseStaffAttempt`), nu de la trimitere: o
 *       încercare eșuată de acum o oră nu are voie să deduplice un walk-in nou
 *       cu date identice (alt grup, aceeași formă a formularului).
 *   I5  `releaseStaffAttempt` / `settleStaffAttempt` cu o cheie care nu mai e
 *       a intrării (înlocuită după expirare / „Alt grup”) nu au efect.
 *   I6  Curățarea e oportunistă, la fiecare `takeStaffAttempt` (fără timer):
 *       șterge doar intrările cu `inFlight = 0` și expirate — harta nu crește
 *       nelimitat, iar I2 rămâne adevărat.
 *
 * INTERCALĂRI VERIFICATE (X, Y = amprente diferite; „în zbor” = fără răspuns)
 *   1. Trimitere → succes VĂZUT → `settle` șterge X; următorul X = cheie nouă
 *      (rezervarea legitimă următoare). STR10, SRS8.
 *   2. Trimitere → eșec → retrimitere X sub TTL = aceeași cheie (răspuns pierdut
 *      → `already`). SRS2.
 *   3. Trimitere → eșec → datele EDITATE (Y) → cheie proprie Y; X neatins (I3).
 *      SRS6, STR8.
 *   4. X în zbor → foaia închisă → redeschisă cu X, oricât de târziu → aceeași
 *      cheie, `inFlight = 2` (I2). STR11, SRS11.
 *   5. X în zbor → închisă → X reușește NEVĂZUT → `release` (fără `settle`) →
 *      retrimiterea X sub TTL = aceeași cheie → `already` → panoul de decizie.
 *      SRS9.
 *   6. `already` → „Același grup” → `settle` X (rândul existent e al lor). SRS9.
 *   7. `already` → „Alt grup” → `settle` DOAR X, retrimiterea X ia cheie nouă;
 *      intrările altor amprente (inclusiv una în zbor) rămân. SRS10.
 *   8. X în zbor → închisă → Y trimis (în zbor / reușit / eșuat / „Alt grup”) →
 *      retrimiterea X = cheia inițială a lui X (I3). STR12, SRS12.
 *   9. X rezolvat → trec > TTL fără nimic în zbor → X = cheie nouă; un
 *      `release` întârziat cu cheia veche nu atinge intrarea nouă (I5). STR10,
 *      STR11.
 *  10. Două cereri concurente pe X (foaie redeschisă peste una agățată) → același
 *      `key`, `inFlight` numără ambele; TTL pornește abia după ultima rezolvare.
 *      Dacă una e succes VĂZUT, `settle` încheie X; cealaltă, la răspuns, e
 *      ignorată (I5) — serverul a deduplicat-o pe aceeași cheie. STR11.
 *  11. „Alt grup” pe X cu o altă cerere X încă în zbor: decizia explicită a
 *      personalului („alt grup”) câștigă — cererea veche rămâne pe cheia ei,
 *      deci nu poate produce un al doilea rând pentru grupul nou.
 *  12. Închiderea foii nu atinge harta (doar `mountedRef`); `release` din
 *      `finally` rulează și pe foaia demontată, altfel I2 ar ține intrarea pe
 *      veci. SRS7.
 */
export const STAFF_ATTEMPT_TTL_MS = 10 * 60_000

interface PendingAttempt extends IdempotencyAttempt {
  /** Momentul ultimei trimiteri sau rezolvări (baza TTL-ului, I4). */
  at: number
  /** Câte cereri cu această cheie n-au primit încă răspuns (I2). */
  inFlight: number
}

const pendingAttempts = new Map<string, PendingAttempt>()

function isLive(entry: PendingAttempt, now: number): boolean {
  return entry.inFlight > 0 || now - entry.at <= STAFF_ATTEMPT_TTL_MS
}

/** I6: șterge intrările rezolvate și expirate (niciodată una în zbor). */
function pruneStaffAttempts(now: number): void {
  for (const [fp, entry] of pendingAttempts) {
    if (!isLive(entry, now)) pendingAttempts.delete(fp)
  }
}

/** Cheia pentru trimiterea curentă: reia intrarea AMPRENTEI dacă are cereri în
 *  zbor sau n-a expirat, altfel una nouă. Marchează o cerere ÎN ZBOR:
 *  apelantul cheamă OBLIGATORIU `releaseStaffAttempt` la rezolvare (succes,
 *  eșec, foaie demontată). */
export function takeStaffAttempt(
  args: StaffReservationArgs,
  now: number = Date.now(),
  makeKey: () => string = newIdempotencyKey,
): IdempotencyAttempt {
  pruneStaffAttempts(now)
  const fingerprint = staffArgsFingerprint(args)
  const prev = pendingAttempts.get(fingerprint) ?? null
  const attempt = attemptFor(prev, args, makeKey)
  const inFlight = prev && prev.key === attempt.key ? prev.inFlight + 1 : 1
  pendingAttempts.set(fingerprint, { key: attempt.key, fingerprint, at: now, inFlight })
  return { key: attempt.key, fingerprint }
}

/** Cererea cu `key` a primit răspuns (orice răspuns): nu mai e în zbor, iar
 *  TTL-ul pornește de acum. Fără efect dacă intrarea amprentei a fost între
 *  timp încheiată (`settleStaffAttempt`) sau înlocuită de una cu altă cheie. */
export function releaseStaffAttempt(
  args: StaffReservationArgs,
  key: string,
  now: number = Date.now(),
): void {
  const entry = pendingAttempts.get(staffArgsFingerprint(args))
  if (!entry || entry.key !== key) return
  entry.inFlight = Math.max(0, entry.inFlight - 1)
  entry.at = now
}

/** Succes văzut / decizia personalului: încheie DOAR intrarea amprentei, care
 *  primește cheie nouă data viitoare; celelalte amprente rămân neatinse. */
export function settleStaffAttempt(args: StaffReservationArgs, key: string): void {
  const fingerprint = staffArgsFingerprint(args)
  if (pendingAttempts.get(fingerprint)?.key === key) pendingAttempts.delete(fingerprint)
}

/** Doar pentru teste: golește încercările în așteptare. */
export function resetStaffAttempts(): void {
  pendingAttempts.clear()
}

export interface CreatedStaffReservation {
  id: string
  status: string
  already: boolean
}

/**
 * Apelul RPC. Aruncă un `Error` REAL cu `hint`/`code` păstrate (ca
 * `createOrder` / `createReservationPublic`), ca `describeStaffError` să
 * găsească hint-ul. `idempotencyKey`: același pe toate retrimiterile aceluiași
 * formular (dublu-tap, răspuns pierdut) — serverul întoarce rândul existent.
 */
export async function createStaffReservation(
  args: StaffReservationArgs,
  idempotencyKey: string,
): Promise<CreatedStaffReservation> {
  const { data, error } = await supabase.rpc('create_reservation_staff', {
    ...args,
    p_idempotency_key: idempotencyKey,
  })
  if (error) {
    const err = new Error(error.message || 'create_reservation_staff') as Error & {
      hint?: string
      code?: string
    }
    if (error.hint) err.hint = error.hint
    if (error.code) err.code = error.code
    throw err
  }
  const row = (data ?? {}) as Partial<CreatedStaffReservation> & { ok?: boolean }
  if (row.ok !== true || typeof row.id !== 'string') {
    throw new Error('create_reservation_staff: răspuns neașteptat')
  }
  return { id: row.id, status: String(row.status ?? ''), already: row.already === true }
}
