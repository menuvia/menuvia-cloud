// Lotul C8c (mig 337; PH-4b) — clientul cardului de puncte.
//
//   C8cL1  Codul păstrat pleacă în AMBELE RPC-uri (`p_short_code`), normalizat.
//          [PICĂ: codul nu e trimis → cardul de pe alt dispozitiv nu se mai
//          citește după mig 337]
//   C8cL2  Bază fără mig 337 (PGRST202 pe parametrul nou) → O SINGURĂ
//          reîncercare pe contractul vechi. [PICĂ: fără fallback, un client
//          deployat înaintea migrației pierde cardul]
//   C8cL3  Fără cod nu se trimite parametrul (contract vechi intact, fără
//          reîncercare). Control pozitiv pentru C8cL2.
//   C8cL4  formatE164ForDisplay: prefixul despărțit de număr, grupe de 3;
//          prefix necunoscut lipit. [PICĂ: afișarea cifrelor brute]
//   C8cL5  Codul e păstrat PER RESTAURANT: codul de la A pleacă doar la A, iar
//          la B nu se trimite nimic (portofelele și codurile sunt per local).
//          [PICĂ: o cheie globală `menuvia_loyalty_code` — codul lui A pleca
//          la B]. Control pozitiv: la A codul pleacă.
//   C8cL6  Telefonul dat explicit pleacă în `p_phone` și bate numărul păstrat;
//          fără argument rămâne fallback-ul pe localStorage (control pozitiv).
//          [PICĂ: `fetchLoyaltyState` ignoră argumentul și recitește storage-ul
//          → cu un storage care aruncă pleca `p_phone: null`]
//   C8cL7  `attachOrderToLoyalty` trimite telefonul + codul date explicit (și
//          normalizează codul); fără ele rămâne fallback-ul pe storage.
//          [PICĂ: legarea comenzii citește doar localStorage → cu storage care
//          aruncă, comanda nu se leagă de wallet și nu primește puncte]
import { describe, it, expect, vi, beforeEach } from 'vitest'

const { rpcMock } = vi.hoisted(() => ({ rpcMock: vi.fn() }))
vi.mock('../supabase', () => ({ supabase: { rpc: rpcMock } }))

import { attachOrderToLoyalty, fetchLoyaltyState, normalizeLoyaltyCode, storeLoyaltyCode } from '../loyalty'
import { formatE164ForDisplay } from '../phone'

beforeEach(() => {
  localStorage.clear()
  rpcMock.mockReset()
})

describe('loyalty client (C8c)', () => {
  it('C8cL1 codul păstrat pleacă în ambele RPC-uri', async () => {
    storeLoyaltyCode('rest-a', ' ab c123 ')
    rpcMock.mockResolvedValue({ data: { enabled: true }, error: null })
    await fetchLoyaltyState('tok', 'rest-a')
    await attachOrderToLoyalty('ord', 'tok', 'rest-a')
    expect(rpcMock.mock.calls[0][0]).toBe('get_loyalty_state')
    expect(rpcMock.mock.calls[0][1]).toMatchObject({ p_short_code: 'ABC123' })
    expect(rpcMock.mock.calls[1][0]).toBe('loyalty_attach_order')
    expect(rpcMock.mock.calls[1][1]).toMatchObject({ p_short_code: 'ABC123' })
    expect(normalizeLoyaltyCode(' ab c123 ')).toBe('ABC123')
  })

  it('C8cL2 PGRST202 → o reîncercare pe contractul vechi', async () => {
    storeLoyaltyCode('rest-a', 'ABC123')
    rpcMock
      .mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'not found' } })
      .mockResolvedValueOnce({ data: { enabled: true, points: 4 }, error: null })
    const s = await fetchLoyaltyState('tok', 'rest-a')
    expect(s).toMatchObject({ points: 4 })
    expect(rpcMock).toHaveBeenCalledTimes(2)
    expect(rpcMock.mock.calls[1][1]).not.toHaveProperty('p_short_code')
  })

  it('C8cL3 fără cod: fără parametru și fără reîncercare', async () => {
    rpcMock.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'x' } })
    expect(await fetchLoyaltyState('tok', 'rest-a')).toBeNull()
    expect(rpcMock).toHaveBeenCalledTimes(1)
    expect(rpcMock.mock.calls[0][1]).not.toHaveProperty('p_short_code')
  })

  it('C8cL5 codul cardului e păstrat per restaurant', async () => {
    storeLoyaltyCode('rest-a', 'ABC123')
    rpcMock.mockResolvedValue({ data: { enabled: true }, error: null })
    await fetchLoyaltyState('tok-b', 'rest-b')
    await attachOrderToLoyalty('ord-b', 'tok-b', 'rest-b')
    expect(rpcMock.mock.calls[0][1]).not.toHaveProperty('p_short_code')
    expect(rpcMock.mock.calls[1][1]).not.toHaveProperty('p_short_code')
    await fetchLoyaltyState('tok-a', 'rest-a')
    expect(rpcMock.mock.calls[2][1]).toMatchObject({ p_short_code: 'ABC123' })
  })

  it('C8cL4 numărul confirmat se afișează cu prefixul despărțit', () => {
    expect(formatE164ForDisplay('+40712345678')).toBe('+40 712 345 678')
    expect(formatE164ForDisplay('+46701234567')).toBe('+46 701 234 567')
    expect(formatE164ForDisplay('+254712345678')).toBe('+254712345678')
  })

  it('C8cL6 telefonul dat explicit pleacă în p_phone, storage-ul rămâne fallback', async () => {
    localStorage.setItem('menuvia_loyalty_phone', '+40700000000')
    rpcMock.mockResolvedValue({ data: { enabled: true }, error: null })
    await fetchLoyaltyState('tok', 'rest-a', undefined, '+46701234567')
    expect(rpcMock.mock.calls[0][1]).toMatchObject({ p_phone: '+46701234567' })
    await fetchLoyaltyState('tok', 'rest-a')
    expect(rpcMock.mock.calls[1][1]).toMatchObject({ p_phone: '+40700000000' })
  })

  it('C8cL7 legarea comenzii folosește identitatea explicită, cu fallback pe storage', async () => {
    localStorage.setItem('menuvia_loyalty_phone', '+40700000000')
    storeLoyaltyCode('rest-a', 'OLD111')
    rpcMock.mockResolvedValue({ data: { ok: true }, error: null })
    await attachOrderToLoyalty('ord', 'tok', 'rest-a', '+46701234567', ' ab c123 ')
    expect(rpcMock.mock.calls[0][1]).toMatchObject({ p_phone: '+46701234567', p_short_code: 'ABC123' })
    await attachOrderToLoyalty('ord', 'tok', 'rest-a')
    expect(rpcMock.mock.calls[1][1]).toMatchObject({ p_phone: '+40700000000', p_short_code: 'OLD111' })
  })
})
