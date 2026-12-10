// src/lib/__tests__/staffReservation.test.ts — rezervarea introdusă de personal
// (lotul C2e, mig 340), partea pură + apelul RPC.
//   STR1  santinela „fără telefon” e IDENTICĂ cu `c_no_phone` din mig 340 și
//         nu are cifre (recidiviștii 234 / SMS-ul 228 o ignoră doar așa).
//         [PICĂ: o constantă clientă divergentă / o santinelă cu cifre]
//   STR2  telefonul: gol → null (serverul pune santinela); național + țară →
//         E.164 (PH-4); invalid → 'phone'. [PICĂ: numărul trimis ca atare]
//   STR3  numele: obligatoriu la telefon, opțional la walk-in; persoanele 1–100.
//   STR4  ora în fusul LOCALULUI, nu al dispozitivului: 25 oct 2026 (după
//         schimbarea orei) 20:00 București = 18:00Z; 20:00 New York = 00:00Z a
//         doua zi. Walk-in → null (serverul pune „acum”). Instante FIXE.
//         [PICĂ: `new Date('YYYY-MM-DDTHH:mm')` — în CI e UTC → 20:00Z]
//   STR5  `isDialablePhone` / `isNoPhone`: santinela și '[anonimizat]' nu se sună.
//   STR6  RPC-ul: cheia de idempotență pleacă; refuzul aruncă un Error REAL cu
//         `hint`/`code`; un răspuns fără `ok` aruncă. CONTROL POZITIV: succesul.
//   STR7  cheia e UUID v4 și FĂRĂ `randomUUID` (iOS < 15.4, context
//         ne-securizat): parametrul RPC e `uuid`, o altă formă = 22P02 la
//         FIECARE apel. [PICĂ: rezerva `Date.now()-Math.random()`]
//   STR8  `attemptFor`: argumente identice → ACEEAȘI cheie (dublu-tap);
//         orice câmp care definește rezervarea schimbat → cheie NOUĂ.
//         [PICĂ: o cheie per formular]
//   STR9  ora de perete INEXISTENTĂ la saltul de vară (Europe/Bucharest,
//         28 mar 2027 03:30) e respinsă cu 'when', nu mutată tăcut pe 04:30.
//         CONTROL POZITIV: 04:30 aceeași zi → 2027-03-28T01:30:00.000Z, iar
//         02:59 → 00:59Z. Instante FIXE. [PICĂ: fără reconversia instantului]
//   STR10 încercările în așteptare trăiesc la nivel de MODUL, per restaurant +
//         sursă: aceleași date în fereastra TTL → aceeași cheie (foaia închisă
//         și redeschisă); după `settleStaffAttempt` sau după TTL → cheie NOUĂ;
//         alt restaurant / altă sursă → cheie proprie. [PICĂ: TTL ignorat —
//         un walk-in identic peste o oră ar fi deduplicat tăcut]
//   STR11 o încercare cu cererea ÎN ZBOR nu expiră: trimisă la t0, avans peste
//         TTL fără răspuns → `takeStaffAttempt` întoarce ACEEAȘI cheie (cererea
//         agățată poate fi comisă oricând; cheie nouă = a doua rezervare, fără
//         panoul `already`). CONTROL POZITIV: după `releaseStaffAttempt` (toate
//         cererile rezolvate) + avans peste TTL de la REZOLVARE → cheie nouă;
//         sub TTL de la rezolvare → aceeași. [PICĂ: TTL măsurat de la ultima
//         trimitere, fără contorul `inFlight` (comportamentul de pe 7ebaa71c)]
//   STR12 harta e pe AMPRENTĂ: A (walk-in gol) în zbor; B cu ALTE date e
//         luat, rezolvat (eșec) și apoi încheiat (succes) → `takeStaffAttempt(A)`
//         întoarce TOT cheia lui A (cererea lui A poate fi comisă oricând).
//         CONTROL POZITIV: B a avut cheia LUI, distinctă de a lui A; după
//         succesul lui B, B primește cheie nouă. [PICĂ: un singur slot per
//         (restaurant, sursă) — B înlocuia intrarea lui A (comportamentul de
//         pe 376f5bba)]
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  calls: [] as { fn: string; args: Record<string, unknown> }[],
  result: { data: null as unknown, error: null as null | { message: string; hint?: string; code?: string } },
}))
vi.mock('../supabase', () => ({
  supabase: {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      h.calls.push({ fn, args })
      return h.result
    },
  },
}))

import {
  NO_PHONE_SENTINEL,
  attemptFor,
  buildStaffReservationArgs,
  isUuidV4,
  newIdempotencyKey,
  createStaffReservation,
  isDialablePhone,
  isNoPhone,
  releaseStaffAttempt,
  resetStaffAttempts,
  settleStaffAttempt,
  STAFF_ATTEMPT_TTL_MS,
  takeStaffAttempt,
  type StaffReservationArgs,
  type StaffReservationForm,
} from '../staffReservation'

const BASE: StaffReservationForm = {
  source: 'phone',
  name: 'Ana Pop',
  cc: '40',
  national: '',
  partySize: '4',
  date: '2026-10-25',
  time: '20:00',
  tableId: '',
  notes: '',
}

beforeEach(() => {
  h.calls = []
  h.result = { data: null, error: null }
})

describe('rezervarea introdusă de personal', () => {
  it('STR1 santinela = c_no_phone din mig 340, fără cifre', () => {
    const dir = join(process.cwd(), 'supabase/migrations')
    const file = readdirSync(dir).find((f) => /_migration_340_/.test(f))
    expect(file).toBeDefined()
    const sql = readFileSync(join(dir, file!), 'utf8')
    const m = /c_no_phone constant text := '([^']*)';/.exec(sql)
    expect(m).not.toBeNull()
    expect(m![1]).toBe(NO_PHONE_SENTINEL)
    expect(NO_PHONE_SENTINEL).not.toMatch(/\d/)
    expect(NO_PHONE_SENTINEL.trim().length).toBeGreaterThan(0)
  })

  it('STR2 telefonul: gol → null, național → E.164, invalid → eroare', () => {
    const blank = buildStaffReservationArgs('r1', { ...BASE, national: '   ' }, 'Europe/Bucharest')
    expect(blank.ok && blank.args.p_customer_phone).toBeNull()
    const ro = buildStaffReservationArgs('r1', { ...BASE, national: '0722 123 456' }, 'Europe/Bucharest')
    expect(ro.ok && ro.args.p_customer_phone).toBe('+40722123456')
    const se = buildStaffReservationArgs('r1', { ...BASE, cc: '46', national: '070 123 45 67' }, 'Europe/Bucharest')
    expect(se.ok && se.args.p_customer_phone).toBe('+46701234567')
    expect(buildStaffReservationArgs('r1', { ...BASE, national: '12' }, 'Europe/Bucharest')).toEqual({
      ok: false,
      error: 'phone',
    })
  })

  it('STR3 numele și persoanele', () => {
    expect(buildStaffReservationArgs('r1', { ...BASE, name: '  ' }, 'Europe/Bucharest')).toEqual({ ok: false, error: 'name' })
    const walk = buildStaffReservationArgs('r1', { ...BASE, source: 'walk_in', name: '' }, 'Europe/Bucharest')
    expect(walk.ok).toBe(true)
    for (const p of ['0', '101', 'abc', '2.5', ''])
      expect(buildStaffReservationArgs('r1', { ...BASE, partySize: p }, 'Europe/Bucharest')).toEqual({
        ok: false,
        error: 'party',
      })
    const ok = buildStaffReservationArgs('r1', { ...BASE, partySize: '100', tableId: 't9', notes: ' geam ' }, 'Europe/Bucharest')
    expect(ok).toEqual({
      ok: true,
      args: {
        p_restaurant_id: 'r1',
        p_customer_name: 'Ana Pop',
        p_customer_phone: null,
        p_party_size: 100,
        p_starts_at: '2026-10-25T18:00:00.000Z',
        p_source: 'phone',
        p_table_id: 't9',
        p_special_requests: 'geam',
      },
    })
  })

  it('STR4 ora în fusul localului; walk-in fără oră', () => {
    const buc = buildStaffReservationArgs('r1', BASE, 'Europe/Bucharest')
    expect(buc.ok && buc.args.p_starts_at).toBe('2026-10-25T18:00:00.000Z')
    const ny = buildStaffReservationArgs('r1', BASE, 'America/New_York')
    expect(ny.ok && ny.args.p_starts_at).toBe('2026-10-26T00:00:00.000Z')
    const walk = buildStaffReservationArgs('r1', { ...BASE, source: 'walk_in', date: '', time: '' }, 'Europe/Bucharest')
    expect(walk.ok && walk.args.p_starts_at).toBeNull()
    expect(buildStaffReservationArgs('r1', { ...BASE, time: '' }, 'Europe/Bucharest')).toEqual({ ok: false, error: 'when' })
    expect(buildStaffReservationArgs('r1', { ...BASE, time: '25:00' }, 'Europe/Bucharest')).toEqual({ ok: false, error: 'when' })
  })

  it('STR5 telefoanele apelabile', () => {
    expect(isDialablePhone(NO_PHONE_SENTINEL)).toBe(false)
    expect(isDialablePhone('[anonimizat]')).toBe(false)
    expect(isDialablePhone('+40722123456')).toBe(true)
    expect(isDialablePhone('0722 111 222')).toBe(true)
    expect(isNoPhone(NO_PHONE_SENTINEL)).toBe(true)
    expect(isNoPhone('[anonimizat]')).toBe(false)
    expect(isNoPhone('+40722123456')).toBe(false)
  })

  it('STR6 apelul RPC: cheia pleacă, refuzul păstrează hint-ul', async () => {
    const built = buildStaffReservationArgs('r1', BASE, 'Europe/Bucharest')
    if (!built.ok) throw new Error('fixture')
    // CONTROL POZITIV
    h.result = { data: { ok: true, already: false, id: 'x1', status: 'confirmed' }, error: null }
    await expect(createStaffReservation(built.args, 'k-1')).resolves.toEqual({ id: 'x1', status: 'confirmed', already: false })
    expect(h.calls[0]).toEqual({ fn: 'create_reservation_staff', args: { ...built.args, p_idempotency_key: 'k-1' } })

    h.result = { data: null, error: { message: 'Masa…', hint: 'table_unavailable', code: '23514' } }
    const err = await createStaffReservation(built.args, 'k-1').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as { hint?: string }).hint).toBe('table_unavailable')
    expect((err as { code?: string }).code).toBe('23514')

    h.result = { data: { already: false }, error: null }
    await expect(createStaffReservation(built.args, 'k-1')).rejects.toBeInstanceOf(Error)
  })

  it('STR7 cheia e UUID v4 cu și fără randomUUID', () => {
    expect(isUuidV4(newIdempotencyKey())).toBe(true)
    const rv = (a: Uint8Array) => {
      for (let i = 0; i < a.length; i++) a[i] = (i * 37 + 11) & 0xff
      return a
    }
    const k1 = newIdempotencyKey({ getRandomValues: rv })
    expect(isUuidV4(k1)).toBe(true)
    const k2 = newIdempotencyKey({})
    expect(isUuidV4(k2)).toBe(true)
    // Un randomUUID stricat nu trece mai departe.
    expect(isUuidV4(newIdempotencyKey({ randomUUID: () => 'nu-e-uuid', getRandomValues: rv }))).toBe(true)
    // Control: verificatorul respinge forma rezervei vechi.
    expect(isUuidV4(`${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`)).toBe(false)
  })

  it('STR8 attemptFor: aceleași date → aceeași cheie; date schimbate → cheie nouă', () => {
    const built = buildStaffReservationArgs('rest-1', BASE, 'Europe/Bucharest')
    if (!built.ok) throw new Error('fixture')
    let n = 0
    const mk = () => `k${++n}`
    const a1 = attemptFor(null, built.args, mk)
    expect(a1.key).toBe('k1')
    expect(attemptFor(a1, { ...built.args }, mk).key).toBe('k1')
    const fields: Partial<StaffReservationArgs>[] = [
      { p_starts_at: '2026-10-25T19:00:00.000Z' },
      { p_table_id: 't2' },
      { p_party_size: 5 },
      { p_customer_name: 'Alt Nume' },
      { p_customer_phone: '+40722123456' },
      { p_special_requests: 'fereastră' },
    ]
    for (const f of fields) {
      expect(attemptFor(a1, { ...built.args, ...f }, mk).key).not.toBe('k1')
    }
  })

  it('STR9 ora inexistentă la saltul de vară e respinsă', () => {
    const at = (time: string) =>
      buildStaffReservationArgs('r1', { ...BASE, date: '2027-03-28', time }, 'Europe/Bucharest')
    expect(at('03:30')).toEqual({ ok: false, error: 'when' })
    expect(at('03:00')).toEqual({ ok: false, error: 'when' })
    // CONTROL POZITIV: orele existente din jurul saltului trec.
    const after = at('04:30')
    expect(after.ok && after.args.p_starts_at).toBe('2027-03-28T01:30:00.000Z')
    const before = at('02:59')
    expect(before.ok && before.args.p_starts_at).toBe('2027-03-28T00:59:00.000Z')
  })

  it('STR10 încercările în așteptare: scope, succes, TTL', () => {
    resetStaffAttempts()
    const built = buildStaffReservationArgs('rest-1', { ...BASE, source: 'walk_in', name: '' }, 'Europe/Bucharest')
    if (!built.ok) throw new Error('fixture')
    let n = 0
    const mk = () => `k${++n}`
    const t0 = 1_800_000_000_000
    const a = takeStaffAttempt(built.args, t0, mk)
    expect(a.key).toBe('k1')
    // Redeschisă cu aceleași date, în fereastră → aceeași cheie.
    expect(takeStaffAttempt(built.args, t0 + 60_000, mk).key).toBe('k1')
    // Alt restaurant / altă sursă → cheie proprie, fără s-o strice pe prima.
    expect(takeStaffAttempt({ ...built.args, p_restaurant_id: 'rest-2' }, t0, mk).key).toBe('k2')
    expect(takeStaffAttempt({ ...built.args, p_source: 'phone' }, t0, mk).key).toBe('k3')
    expect(takeStaffAttempt(built.args, t0 + 120_000, mk).key).toBe('k1')
    // Succes → cheie nouă data viitoare (CONTROL POZITIV pentru reutilizare).
    settleStaffAttempt(built.args, 'k1')
    expect(takeStaffAttempt(built.args, t0 + 180_000, mk).key).toBe('k4')
    // Cererea k4 a primit răspuns (eșec) → peste TTL de la rezolvare → cheie nouă.
    releaseStaffAttempt(built.args, 'k4', t0 + 180_000)
    expect(takeStaffAttempt(built.args, t0 + 180_000 + STAFF_ATTEMPT_TTL_MS + 1, mk).key).toBe('k5')
    resetStaffAttempts()
  })

  it('STR11 cererea în zbor ține cheia peste TTL; TTL-ul curge de la rezolvare', () => {
    resetStaffAttempts()
    const built = buildStaffReservationArgs('rest-1', { ...BASE, source: 'walk_in', name: '' }, 'Europe/Bucharest')
    if (!built.ok) throw new Error('fixture')
    let n = 0
    const mk = () => `k${++n}`
    const t0 = 1_800_000_000_000
    // Cererea A pleacă și rămâne agățată.
    expect(takeStaffAttempt(built.args, t0, mk).key).toBe('k1')
    // Foaia închisă, redeschisă după 11 min, aceleași date: A e ÎNCĂ în zbor.
    const t1 = t0 + STAFF_ATTEMPT_TTL_MS + 60_000
    expect(takeStaffAttempt(built.args, t1, mk).key).toBe('k1')
    // A doua cerere (B) primește răspuns; A rămâne în zbor → tot nu expiră.
    releaseStaffAttempt(built.args, 'k1', t1)
    expect(takeStaffAttempt(built.args, t1 + STAFF_ATTEMPT_TTL_MS + 1, mk).key).toBe('k1')
    // Acum se rezolvă AMÂNDOUĂ cererile rămase (A și a treia).
    const t2 = t1 + STAFF_ATTEMPT_TTL_MS + 2
    releaseStaffAttempt(built.args, 'k1', t2)
    releaseStaffAttempt(built.args, 'k1', t2)
    // Sub TTL de la rezolvare → aceeași cheie (răspuns pierdut, retrimitere).
    expect(takeStaffAttempt(built.args, t2 + 60_000, mk).key).toBe('k1')
    releaseStaffAttempt(built.args, 'k1', t2 + 60_000)
    // CONTROL POZITIV: peste TTL de la ULTIMA rezolvare, fără nimic în zbor → cheie nouă.
    expect(takeStaffAttempt(built.args, t2 + 60_000 + STAFF_ATTEMPT_TTL_MS + 1, mk).key).toBe('k2')
    // O eliberare cu cheia VECHE nu atinge încercarea nouă.
    releaseStaffAttempt(built.args, 'k1', t2 + 60_000 + STAFF_ATTEMPT_TTL_MS + 1)
    expect(takeStaffAttempt(built.args, t2 + 60_000 + 3 * STAFF_ATTEMPT_TTL_MS, mk).key).toBe('k2')
    resetStaffAttempts()
  })

  it('STR12 altă amprentă nu atinge cheia unei încercări în zbor', () => {
    resetStaffAttempts()
    const a = buildStaffReservationArgs('rest-1', { ...BASE, source: 'walk_in', name: '' }, 'Europe/Bucharest')
    const b = buildStaffReservationArgs(
      'rest-1',
      { ...BASE, source: 'walk_in', name: 'Grupul B', partySize: '6' },
      'Europe/Bucharest',
    )
    if (!a.ok || !b.ok) throw new Error('fixture')
    let n = 0
    const mk = () => `k${++n}`
    const t0 = 1_800_000_000_000
    // A pleacă și rămâne agățată; foaia se închide.
    expect(takeStaffAttempt(a.args, t0, mk).key).toBe('k1')
    // B (alte date, același restaurant + sursă): cheie PROPRIE (control pozitiv).
    const kb = takeStaffAttempt(b.args, t0 + 1_000, mk).key
    expect(kb).toBe('k2')
    expect(kb).not.toBe('k1')
    // B eșuează, apoi reușește văzut.
    releaseStaffAttempt(b.args, kb, t0 + 2_000)
    expect(takeStaffAttempt(b.args, t0 + 3_000, mk).key).toBe(kb)
    releaseStaffAttempt(b.args, kb, t0 + 4_000)
    settleStaffAttempt(b.args, kb)
    // Retrimiterea lui A (chiar peste TTL — A e încă în zbor) → cheia inițială.
    expect(takeStaffAttempt(a.args, t0 + STAFF_ATTEMPT_TTL_MS + 60_000, mk).key).toBe('k1')
    // CONTROL POZITIV: B, încheiat, primește cheie nouă.
    expect(takeStaffAttempt(b.args, t0 + STAFF_ATTEMPT_TTL_MS + 61_000, mk).key).toBe('k3')
    resetStaffAttempts()
  })
})
