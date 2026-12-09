// src/lib/staffReservation.ts — rezervarea la telefon / walk-in introdusă de
// PERSONAL (lotul C2e, mig 340). Logica de formular e PURĂ (testabilă fără
// DOM); apelul trece prin RPC-ul DEFINER `create_reservation_staff` — ospătarul
// nu are politică de INSERT pe `reservations`, iar serverul validează din nou
// totul (contractul e HINT-ul).
import { supabase } from './supabase'
import { toE164 } from './phone'
import { safeTimeZone, zonedWallToInstant } from './dates'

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
    const ms = zonedWallToInstant(Number(d[1]), Number(d[2]), Number(d[3]), hour, minute, safeTimeZone(timeZone))
    if (Number.isNaN(ms)) return { ok: false, error: 'when' }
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

export interface CreatedStaffReservation {
  id: string
  status: string
  already: boolean
}

/** Hint-urile de business ale RPC-ului (mig 340) — ecranul le traduce. */
export const STAFF_RESERVATION_HINTS = [
  'role_insufficient',
  'module_disabled',
  'invalid_source',
  'name_required',
  'invalid_phone',
  'invalid_party_size',
  'starts_out_of_range',
  'table_invalid',
  'table_unavailable',
] as const

export type StaffReservationHint = (typeof STAFF_RESERVATION_HINTS)[number]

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
