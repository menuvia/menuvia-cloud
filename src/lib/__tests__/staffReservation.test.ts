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
})
