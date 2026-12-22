// „Așezat” cu masa aleasă de ospătar (mig 343).
//   RS1 apelul trece prin RPC-ul `seat_reservation`, nu prin UPDATE direct.
//       [PICĂ: codul de dinainte — `from('reservations').update(...)`, pe care
//        trigger-ul 143 îl respinge pentru ospătar cu `waiter_field_locked`]
//   RS2 refuzul serverului iese ca `Error` real CU `hint` și `code` — ecranul
//       traduce mesajul pe hint. [PICĂ: `throw new Error(e.message)` (hint-ul
//       pierdut, ospătarul vedea textul brut / mesajul generic)]
//   RS3 bază fără 343 (PGRST202) → UPDATE-ul de dinainte, o singură dată.
//       [PICĂ: fără treapta de compatibilitate (deploy înaintea migrației)]
//   RS4 orice altă eroare NU cade pe UPDATE (altfel un refuz legitim ar fi
//       ocolit pe calea directă). Control pozitiv al lui RS3.
//   RS5 calea de compatibilitate își numără rândurile: UPDATE-ul refuzat de
//       RLS (200 + zero rânduri) → `Error` cu `code` 42501, nu succes fals.
//       Control pozitiv: RS3 (un rând atins → rezolvă). [PICĂ: UPDATE-ul fără
//       `.select('id')` + `zeroRowsAsDenied` — „Așezat” pe un rând neatins]
//   TT1 mesele ocupate oglindesc EXCLUDE-ul 121/289: suprapunere activă (și
//       `completed`) ocupă; `expired`/`cancelled`/`no_show`, rândul propriu și
//       intervalul adiacent `[)` NU. [PICĂ: `expired` lipsă din listă;
//       comparația `<=` pe capete]
import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { Reservation, ReservationStatus } from '../../hooks/useReservations'

const h = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  update: vi.fn(),
  eq: vi.fn(),
  select: vi.fn(),
}))
vi.mock('../supabase', () => ({ supabase: { rpc: h.rpc, from: h.from } }))

import { seatReservationOnTable } from '../reservations'
import { NON_BLOCKING_RESERVATION_STATUSES, takenTablesFor } from '../waiterReservations'

beforeEach(() => {
  vi.clearAllMocks()
  h.select.mockResolvedValue({ data: [{ id: 'res-1' }], error: null })
  h.eq.mockReturnValue({ select: h.select })
  h.update.mockReturnValue({ eq: h.eq })
  h.from.mockReturnValue({ update: h.update })
})

describe('seatReservationOnTable (mig 343)', () => {
  it('RS1 cheamă seat_reservation cu rezervarea și masa aleasă', async () => {
    h.rpc.mockResolvedValue({ data: { ok: true }, error: null })
    await seatReservationOnTable('res-1', 'tbl-3')
    expect(h.rpc).toHaveBeenCalledWith('seat_reservation', {
      p_reservation_id: 'res-1',
      p_table_id: 'tbl-3',
    })
    expect(h.from).not.toHaveBeenCalled()
  })

  it('RS2 refuzul păstrează hint-ul și codul', async () => {
    h.rpc.mockResolvedValue({
      data: null,
      error: { code: 'P0001', message: 'Masa aleasă nu mai este disponibilă', hint: 'table_unavailable' },
    })
    const err = await seatReservationOnTable('res-1', 'tbl-3').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error & { hint?: string }).hint).toBe('table_unavailable')
    expect((err as Error & { code?: string }).code).toBe('P0001')
    expect(h.from).not.toHaveBeenCalled()
  })

  it('RS3 PGRST202 → UPDATE-ul de dinainte', async () => {
    h.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'not found' } })
    await seatReservationOnTable('res-1', 'tbl-3')
    expect(h.from).toHaveBeenCalledWith('reservations')
    expect(h.update).toHaveBeenCalledWith({ status: 'seated', table_id: 'tbl-3' })
    expect(h.eq).toHaveBeenCalledWith('id', 'res-1')
    expect(h.select).toHaveBeenCalledWith('id')
  })

  it('RS5 calea veche: zero rânduri atinse = refuz de drepturi', async () => {
    h.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'not found' } })
    h.select.mockResolvedValue({ data: [], error: null })
    const err = await seatReservationOnTable('res-1', 'tbl-3').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error & { code?: string }).code).toBe('42501')
  })

  it('RS4 altă eroare nu ocolește RPC-ul pe UPDATE', async () => {
    h.rpc.mockResolvedValue({
      data: null,
      error: { code: '42501', message: 'Rolul tău nu poate așeza rezervări', hint: 'role_insufficient' },
    })
    await expect(seatReservationOnTable('res-1', 'tbl-3')).rejects.toThrow(/nu poate așeza/)
    expect(h.from).not.toHaveBeenCalled()
  })
})

function r(id: string, status: ReservationStatus, table: string | null, from: string, to: string): Reservation {
  return {
    id,
    restaurant_id: 'r1',
    table_id: table,
    customer_name: id,
    customer_phone: '+40722000000',
    customer_email: null,
    party_size: 2,
    special_requests: null,
    starts_at: `2026-07-20T${from}:00Z`,
    ends_at: `2026-07-20T${to}:00Z`,
    status,
    source: 'phone',
    reminder_sent_at: null,
    confirmation_code: id,
    requested_zone: null,
    created_at: '2026-07-20T09:00:00Z',
    updated_at: '2026-07-20T09:00:00Z',
    table: null,
  }
}

describe('takenTablesFor — oglinda EXCLUDE-ului 121/289', () => {
  it('TT1 suprapunerile active ocupă; cele moarte, propria și adiacenta nu', () => {
    const target = r('T', 'confirmed', 'own', '18:00', '20:00')
    const all = [
      target,
      r('A', 'seated', 't-seated', '17:00', '18:30'),
      r('B', 'confirmed', 't-confirmed', '19:30', '21:00'),
      r('C', 'completed', 't-completed', '18:00', '19:00'),
      r('D', 'expired', 't-expired', '18:00', '20:00'),
      r('E', 'cancelled', 't-cancelled', '18:00', '20:00'),
      r('F', 'no_show', 't-noshow', '18:00', '20:00'),
      r('G', 'confirmed', 't-adjacent', '20:00', '22:00'),
      r('H', 'pending', 't-before', '16:00', '18:00'),
      r('I', 'pending', null, '18:00', '20:00'),
    ]
    expect(new Set(takenTablesFor(target, all))).toEqual(
      new Set(['t-seated', 't-confirmed', 't-completed']),
    )
    // Propria masă (pre-alocată) nu e „ocupată” pentru ea însăși.
    expect(takenTablesFor(target, all)).not.toContain('own')
  })

  it('TT2 lista statusurilor care NU blochează e exact predicatul din mig 289', () => {
    expect([...NON_BLOCKING_RESERVATION_STATUSES].sort()).toEqual(['cancelled', 'expired', 'no_show'])
  })
})
