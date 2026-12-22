// Rezervarea publică: cheia de idempotență + apelul RPC.
//
// De ce e nevoie (audit v3, RES-29): `ReservationSheet` se completează pe un
// telefon, pe rețea mobilă. Un dublu-tap pe „Rezervă", o revenire cu Back sau o
// reîncărcare după ce răspunsul s-a pierdut pe drum trimiteau A DOUA cerere —
// și, până la mig 273, a doua cerere însemna a doua REZERVARE: aceeași
// persoană, același interval, două mese blocate, două emailuri către local și,
// pe `auto_confirm`, două SMS-uri către client. Localul vedea o „dublă
// rezervare" pe care nimeni nu o făcuse intenționat.
//
// Cheia se citește la montarea formularului și se rotește DOAR pe SUCCES —
// aceeași regulă ca la comanda QR și la cea pickup. O rotire prea devreme face
// retrimiterea să pară o cerere nouă (dublura revine); una prea târziu face ca
// următoarea rezervare legitimă de pe același telefon să fie deduplicată tăcut
// de server (rezervare pierdută, fără niciun semn pentru client).

import { supabase } from './supabase'
import { createIdempotencyKeyStore } from './idempotency'
import { zeroRowsAsDenied } from './userMessages'
import type { ReservationStatus } from '../hooks/useReservations'

const reservationKeys = createIdempotencyKeyStore('menuvia_idem_resv:')

/** Cheia curentă pentru formularul de rezervare al unui restaurant (scope = id-ul
 *  localului: ne-opțional ȘI stabil, pe când slug-ul se poate schimba). */
export function getReservationIdempotencyKey(scope: string): string {
  return reservationKeys.get(scope)
}

/** Cheie nouă. Se apelează DUPĂ o rezervare confirmată de server. */
export function rotateReservationIdempotencyKey(scope: string): string {
  return reservationKeys.rotate(scope)
}

export interface CreateReservationArgs {
  p_slug: string
  p_customer_name: string
  p_customer_phone: string
  p_party_size: number
  p_starts_at: string
  p_customer_email: string | null
  p_special_requests: string | null
  p_duration_minutes: number | null
  p_zone: string | null
  p_table_id: string | null
}

export interface CreatedReservation {
  reservation_id: string
  confirmation_code: string
  status: string
  table_name: string | null
  starts_at: string
  ends_at: string
  requested_zone: string | null
  party_size: number
}

/**
 * Limbile oaspetelui pe care le acceptă rezervarea (mig 328): oglinda
 * `MENU_LANGS` din `i18nMenu.ts` și a CHECK-ului de pe
 * `reservations.guest_language` (R14 le compară). Tabela stă aici, nu importată
 * din `i18nMenu.ts`, ca modulul să rămână ușor pentru panou (care îl citește
 * pentru etichetele de status).
 */
export const RESERVATION_GUEST_LANGS: readonly string[] = ['ro', 'en', 'de', 'fr', 'it', 'hu', 'es']

/**
 * Limba oaspetelui pentru `p_guest_language`: subeticheta primară, lowercase
 * ('en-US' → 'en'), doar una din cele 7; altfel `null` — atunci parametrul nu
 * se trimite deloc. Serverul normalizează la fel (o etichetă necunoscută nu
 * respinge niciodată rezervarea), deci aici e doar ca să nu trimitem gunoi.
 */
export function reservationGuestLanguage(lang: string | null | undefined): string | null {
  if (typeof lang !== 'string') return null
  const m = /^([A-Za-z]{2,3})(?:[-_].*)?$/.exec(lang.trim())
  const primary = m ? m[1].toLowerCase() : ''
  return RESERVATION_GUEST_LANGS.includes(primary) ? primary : null
}

/**
 * Cheamă `create_reservation_public` cu cheia de idempotență și limba oaspetelui.
 *
 * Contractele, de la cel mai nou la cel mai vechi — PostgREST potrivește
 * funcția după NUMELE argumentelor, deci o bază rămasă în urmă răspunde
 * PGRST202 („function not found") la un argument pe care nu-l cunoaște:
 *   1. mig 328: + `p_guest_language` (doar dacă limba e cunoscută);
 *   2. mig 273: + `p_idempotency_key` (doar dacă există cheie);
 *   3. contractul de dinainte, fără niciunul.
 * Pe PGRST202 se coboară O treaptă și se reîncearcă; orice altă eroare iese
 * imediat. Ordinea de deploy e liberă: o bază fără 328 primește rezervarea cu
 * cheie (fără limbă), una fără 273 o primește fără protecția la dublură —
 * exact ca înainte. Fără trepte, clientul deployat înaintea migrației ar fi
 * rupt complet rezervările.
 */
export async function createReservationPublic(
  args: CreateReservationArgs,
  idempotencyKey: string | null,
  guestLanguage: string | null = null,
): Promise<CreatedReservation> {
  const lang = reservationGuestLanguage(guestLanguage)
  const withKey: Record<string, unknown> =
    idempotencyKey === null ? { ...args } : { ...args, p_idempotency_key: idempotencyKey }
  const attempts: Record<string, unknown>[] = []
  if (lang !== null) attempts.push({ ...withKey, p_guest_language: lang })
  attempts.push(withKey)
  if (idempotencyKey !== null) attempts.push({ ...args })

  let last: { message?: string; hint?: string; code?: string } | null = null
  for (let i = 0; i < attempts.length; i++) {
    const { data, error } = await supabase.rpc('create_reservation_public', attempts[i])
    if (!error) return firstRow(data, args)
    last = error
    if (error.code !== 'PGRST202') break
  }
  throw toReservationError(last ?? {})
}

function firstRow(data: unknown, args: CreateReservationArgs): CreatedReservation {
  const rows = (Array.isArray(data) ? data : [data]) as Partial<CreatedReservation>[]
  const row = rows[0]
  if (!row || !row.reservation_id) {
    throw new Error('Rezervarea nu a putut fi confirmată')
  }
  // Pe calea de COMPATIBILITATE (bază fără mig 273) proiecția are 7 coloane, fără
  // `party_size` — iar ecranul de confirmare îl afișează de acum din rândul
  // serverului, deci fără asta ar randa un număr GOL. Acolo rândul e întotdeauna
  // cel tocmai creat (vechiul RPC nu deduplică), deci numărul cerut ESTE corect.
  return {
    ...(row as CreatedReservation),
    party_size: typeof row.party_size === 'number' ? row.party_size : args.p_party_size,
  }
}

/**
 * Stări în care rezervarea NU mai e vie. O retrimitere idempotentă poate întoarce
 * o rezervare anulată între timp (cheia rămâne legată de rândul ei), iar ecranul
 * de succes are doar două stări — „confirmată" și „în așteptare" — deci ar
 * prezenta un rând mort drept rezervare primită.
 */
export const TERMINAL_RESERVATION_STATUSES = ['cancelled', 'no_show', 'expired']

/**
 * Etichetele de status din dashboard. `expired` (mig 289) = rezervare `pending`
 * rămasă în trecut, pe care nimeni nu a confirmat-o — NU „anulată" (nu a anulat
 * nimeni) și NU „no-show" (clientul nu a ratat nimic confirmat).
 */
export const RESERVATION_STATUS_LABEL: Record<ReservationStatus, string> = {
  pending: 'În așteptare',
  confirmed: 'Confirmată',
  seated: 'La masă',
  completed: 'Finalizată',
  cancelled: 'Anulată',
  no_show: 'No-show',
  expired: 'Expirată',
}

/** Pragul peste care o rezervare `confirmed` rămasă neînchisă e „nerezolvată" (mig 289: nu se rescrie automat). */
export const STALE_CONFIRMED_HOURS = 48

/**
 * Câte zile rămân vizibile rezervările `expired` în secțiunea „Neconfirmate /
 * expirate". `expired` nu are nicio acțiune (e terminal), deci fără plafon
 * secțiunea ar crește la nesfârșit; o săptămână ajunge ca owner-ul să vadă ce
 * a ratat. `pending`/`confirmed` vechi NU au plafon — acelea cer o decizie.
 */
export const STALE_EXPIRED_DAYS = 7

/**
 * Filtrul PostgREST `or` pentru secțiunea „Neconfirmate / expirate" din
 * dashboard: `pending` din trecut FĂRĂ limită inferioară de dată (janitorul
 * orar le mută pe cele vechi în `expired`, dar între ticuri `pending` încă
 * există) + `expired` doar din ultimele `STALE_EXPIRED_DAYS` zile (informativ,
 * fără acțiuni) + `confirmed` mai vechi de 48h, pe care fereastra no-show
 * (mig 234) nu le mai atinge și care trebuie rezolvate de mână.
 */
export function buildStaleReservationsFilter(now: Date): string {
  const nowIso = now.toISOString()
  const staleIso = new Date(now.getTime() - STALE_CONFIRMED_HOURS * 3600 * 1000).toISOString()
  const expiredFloorIso = new Date(
    now.getTime() - STALE_EXPIRED_DAYS * 24 * 3600 * 1000,
  ).toISOString()
  return (
    `and(status.eq.pending,starts_at.lt.${nowIso}),` +
    `and(status.eq.expired,starts_at.gte.${expiredFloorIso},starts_at.lt.${nowIso}),` +
    `and(status.eq.confirmed,starts_at.lt.${staleIso})`
  )
}

/** `true` dacă rezervarea întoarsă nu mai e vie și nu poate fi prezentată drept primită. */
export function isTerminalReservation(status: string): boolean {
  return TERMINAL_RESERVATION_STATUSES.includes(status)
}

// Ca la `createOrder` (orders.ts): aruncăm un `Error` REAL, nu obiectul
// PostgrestError brut — altfel apelantul care testează `e instanceof Error`
// cade pe un mesaj generic și ascunde cauza. `hint`/`code` se păstrează, fiindcă
// `ReservationSheet` mapează pe ele mesajele prietenoase (`table_unavailable`,
// `module_disabled`, `reservation_rate_limit`).
function toReservationError(e: { message?: string; hint?: string; code?: string }): Error {
  const err = new Error(e.message || 'Rezervarea nu a putut fi făcută') as Error & {
    hint?: string
    code?: string
  }
  if (e.hint) err.hint = e.hint
  if (e.code) err.code = e.code
  return err
}

/**
 * „Așezat” de pe ecranul ospătarului: statusul `seated` + masa ALEASĂ la
 * sosire, printr-un singur apel (mig 343, `seat_reservation`, DEFINER).
 *
 * De ce RPC și nu UPDATE: pentru ospătar, trigger-ul de coloane din mig 143
 * respinge orice schimbare în afara statusului (`waiter_field_locked`), deci
 * UPDATE-ul direct `{status, table_id}` trecea DOAR pe masa pre-alocată —
 * selectorul de masă al ospătarului mințea. RPC-ul verifică rolul, masa
 * (același local, activă) și suprapunerea cu alte rezervări (predicatul
 * EXCLUDE-ului 121/289), cu refuzuri pe HINT: `table_unavailable`,
 * `table_invalid`, `reservation_not_seatable`, `reservation_not_found`,
 * `role_insufficient`.
 *
 * Ordinea de deploy e liberă: pe o bază fără 343 (PGRST202) se cade pe
 * UPDATE-ul de dinainte — owner/manager merg ca până acum, ospătarul doar pe
 * masa pre-alocată. UPDATE-ul își numără rândurile (`zeroRowsAsDenied`): un
 * refuz RLS dă 200 cu ZERO rânduri, deci fără numărare „Așezat” ar părea
 * reușit. Orice altă eroare iese imediat, ca `Error` real cu `hint`/`code`
 * (ecranul mapează mesajul în limba personalului pe hint).
 */
export async function seatReservationOnTable(id: string, tableId: string): Promise<void> {
  const { error } = await supabase.rpc('seat_reservation', {
    p_reservation_id: id,
    p_table_id: tableId,
  })
  if (!error) return
  if (error.code !== 'PGRST202') throw toReservationError(error)
  const denied = zeroRowsAsDenied(
    await supabase
      .from('reservations')
      .update({ status: 'seated', table_id: tableId })
      .eq('id', id)
      .select('id'),
  )
  if (denied) throw toReservationError(denied)
}


/**
 * Rollback-ul unei scrieri optimiste refuzate, PE UN SINGUR RÂND (recenzie
 * CodeRabbit pe #429). Înainte se restaura lista capturată la începutul
 * scrierii (`setReservations(prev)`): dacă între timp omul trecuse pe „Mâine”
 * sau pe alt restaurant, refuzul care sosea după fetch suprascria lista NOUĂ cu
 * rândurile de ieri. Câmpurile atinse revin la valorile de dinainte DOAR dacă
 * rândul e încă în lista curentă ȘI poartă încă exact valorile optimiste.
 *
 * ATENȚIE: egalitatea valorilor NU dovedește că rândul e încă al scrierii — un
 * eveniment realtime cu o valoare AUTORITARĂ egală cu cea optimistă trece și el
 * de verificare. Proprietatea o decide registrul de mai jos
 * (`beginOptimisticWrite`/`settleOptimisticWrite`); funcția asta e doar a doua
 * plasă, la aplicarea rollback-ului deja autorizat.
 */
export function revertOptimisticRow<T extends { id: string }>(
  list: T[],
  id: string,
  before: Partial<T>,
  optimistic: Partial<T>,
): T[] {
  const keys = Object.keys(optimistic) as (keyof T)[]
  let changed = false
  const next = list.map((r) => {
    if (r.id !== id) return r
    if (!keys.every((k) => r[k] === optimistic[k])) return r
    changed = true
    return { ...r, ...before }
  })
  return changed ? next : list
}

/**
 * Registrul scrierilor optimiste în zbor, PE RÂND (a doua recenzie CodeRabbit
 * pe #429). Fiecare rând cu scrieri în zbor are:
 *  - `token` = jetonul scrierii CURENTE (ultima pornită) — doar ea are voie să
 *    facă rollback; o scriere mai veche refuzată nu atinge rândul;
 *  - `since` = jetonul primei scrieri a intrării (o scriere pornită înaintea ei
 *    aparține unei linii de bază deja invalidate);
 *  - `base` = ultima valoare AUTORITARĂ (de la server) a câmpurilor atinse,
 *    ținută SEPARAT de patch-urile optimiste. A doua scriere suprapusă își ia
 *    linia de bază de aici, nu din patch-ul primei (Confirmă → Așezat, ambele
 *    refuzate: înainte rândul rămânea `confirmed` deși baza avea `pending`).
 * Orice valoare autoritară care atinge rândul (eveniment realtime, re-citire,
 * fetch integral) ȘTERGE intrarea (`ledger.delete(id)` / `ledger.clear()`):
 * după ea nu mai există ce restaura, deci un refuz sosit apoi nu readuce starea
 * veche peste cea autoritară, chiar dacă valorile coincid cu cele optimiste.
 */
export interface OptimisticWrite<T> {
  token: number
  since: number
  base: Partial<T>
}
export type OptimisticLedger<T> = Map<string, OptimisticWrite<T>>

/** Înregistrează o scriere optimistă pe `row` ÎNAINTE de aplicarea patch-ului. */
export function beginOptimisticWrite<T extends { id: string }>(
  ledger: OptimisticLedger<T>,
  row: T | undefined,
  patch: Partial<T>,
  token: number,
): void {
  if (!row) return
  const prev = ledger.get(row.id)
  const base: Partial<T> = prev ? { ...prev.base } : {}
  for (const k of Object.keys(patch) as (keyof T)[]) {
    // Un câmp atins deja de o scriere în zbor are linia de bază în registru;
    // altfel valoarea din rând e încă autoritară.
    if (!(prev && k in prev.base)) base[k] = row[k]
  }
  ledger.set(row.id, { token, since: prev?.since ?? token, base })
}

/**
 * Încheie scrierea `token`. Întoarce valorile de restaurat DOAR când scrierea
 * a fost refuzată ȘI e încă proprietara rândului; altfel `null`.
 */
export function settleOptimisticWrite<T>(
  ledger: OptimisticLedger<T>,
  id: string,
  token: number,
  patch: Partial<T>,
  ok: boolean,
): Partial<T> | null {
  const cur = ledger.get(id)
  if (!cur || token < cur.since) return null
  if (ok) {
    if (cur.token === token) ledger.delete(id)
    // O scriere mai veche a reușit cât una mai nouă e în zbor: baza are acum
    // valorile ei — un refuz ulterior al celei noi revine la ele, nu mai jos.
    else cur.base = { ...cur.base, ...patch }
    return null
  }
  if (cur.token !== token) return null
  ledger.delete(id)
  return cur.base
}

/**
 * Scrierile ÎN ZBOR pe rând, numărate SEPARAT de registrul de mai sus (a treia
 * recenzie pe #429). Registrul e golit de orice valoare autoritară și de
 * rollback-ul proprietarului; numărătoarea NU, fiindcă cererile încă pleacă.
 * Golul închis: A (Confirmă) în zbor, B (Așezat) REFUZAT primul → rollback la
 * `pending` + intrarea ștearsă; A reușește apoi, nu mai găsește intrarea și UI-ul
 * rămânea `pending` deși serverul are `confirmed`. Nu ghicim starea: un rollback
 * făcut cât alte scrieri sunt încă în zbor marchează rândul „murdar”, iar când
 * ULTIMA scriere se încheie rândul se RE-CITEȘTE de la server (autoritar).
 */
export interface RowFlights {
  count: number
  dirty: boolean
  /**
   * Linia de bază din registru NU mai e sigură (a patra recenzie pe #429): o
   * scriere a REUȘIT cât alte scrieri pe rând erau încă în zbor, deci a mutat
   * baza în ORDINEA RĂSPUNSURILOR, care nu e ordinea commit-urilor (Confirmă →
   * Așezat → Finalizează: Confirmă comis înaintea lui Așezat, dar cu răspunsul
   * ultimul → baza devenea `confirmed`). Un refuz ulterior face tot rollback-ul
   * imediat (UX), dar rândul se RE-CITEȘTE după ultima scriere — serverul e
   * arbitrul, nu ordinea răspunsurilor.
   */
  uncertain?: boolean
}
export type OptimisticFlights = Map<string, RowFlights>

/** O scriere pornește pe rând. */
export function startOptimisticFlight(flights: OptimisticFlights, id: string): void {
  const cur = flights.get(id)
  flights.set(id, {
    count: (cur?.count ?? 0) + 1,
    dirty: cur?.dirty ?? false,
    uncertain: cur?.uncertain ?? false,
  })
}

/**
 * O scriere a reușit; se cheamă ÎNAINTE de `endOptimisticFlight`. Dacă alte
 * scrieri pe rând sunt încă în zbor, succesul a mutat linia de bază în ordinea
 * răspunsurilor → rândul devine „nesigur” (vezi `RowFlights.uncertain`).
 */
export function noteOptimisticSuccess(flights: OptimisticFlights, id: string): void {
  const cur = flights.get(id)
  if (cur && cur.count > 1) cur.uncertain = true
}

/**
 * O scriere se încheie. `rolledBack` = scrierea tocmai a făcut rollback (era
 * proprietara rândului). Întoarce `true` când rândul trebuie re-citit ACUM:
 * ultima scriere s-a încheiat, iar între timp un rollback s-a făcut peste alte
 * scrieri în zbor (al căror rezultat nu mai are unde fi reconciliat).
 */
export function endOptimisticFlight(
  flights: OptimisticFlights,
  id: string,
  rolledBack: boolean,
): boolean {
  const cur = flights.get(id)
  if (!cur) return false
  const count = cur.count - 1
  const dirty = cur.dirty || (rolledBack && (count > 0 || cur.uncertain === true))
  if (count > 0) {
    flights.set(id, { count, dirty, uncertain: cur.uncertain })
    return false
  }
  flights.delete(id)
  return dirty
}

/**
 * `startsAt` cade în intervalul închis [from, to], comparat pe INSTANTE, nu pe
 * șiruri (a patra recenzie pe #429). PostgREST întoarce `timestamptz` ca
 * `…+00:00`, iar intervalul e construit cu `toISOString()` (`….000Z`): ca
 * șiruri, `2026-10-01T00:00:00+00:00` < `2026-10-01T00:00:00.000Z` (`+` < `.`),
 * deci o rezervare fix la începutul intervalului, păstrată de lista filtrată pe
 * server cu `gte`, dispărea la re-citirea rândului. Un șir neparsabil → `false`.
 */
export function startsWithinRange(startsAt: string, from: string, to: string): boolean {
  const t = Date.parse(startsAt)
  const lo = Date.parse(from)
  const hi = Date.parse(to)
  if (Number.isNaN(t) || Number.isNaN(lo) || Number.isNaN(hi)) return false
  return t >= lo && t <= hi
}

/**
 * O re-citire a sosit. Dacă între timp a pornit o scriere nouă pe rând,
 * rezultatul poate fi dinaintea ei: NU se aplică, rândul rămâne „murdar” și se
 * re-citește când se încheie și acea scriere. Întoarce `true` = amânată.
 */
export function deferRereadIfInFlight(flights: OptimisticFlights, id: string): boolean {
  const cur = flights.get(id)
  if (!cur || cur.count === 0) return false
  cur.dirty = true
  return true
}
