// Perioada filei Statistici (lotul C6b) — `analyticsRange`, pur.
// (Prefixul C6BP: verificat cu grep în src/, tests/, e2e/, supabase/, docs/ și
// CLAUDE.md, nefolosit înainte.)
//   C6BP1  „Azi” = [azi, azi]; „ultimele N zile” = N date, inclusiv azi, cu
//          capătul de SUS pe azi. Mutația care pică: `to` lăsat deschis /
//          `lastDaysStartYmd(today, N + 1)`.
//   C6BP2  intervalul ales trece neschimbat (control pozitiv), iar capetele
//          inversate se schimbă între ele. Mutația care pică: fără swap.
//   C6BP3  nimic după azi: un `to` în viitor se oprește pe azi, iar un interval
//          întreg în viitor devine [azi, azi]. Mutația care pică: clamp-ul scos.
//   C6BP4  o dată invalidă (câmp golit, 30 februarie) cade pe azi. Mutația care
//          pică: validarea doar pe formă (regex).
//   C6BP5  plafonul de 366 de zile păstrează ULTIMELE zile; exact 366 trece
//          neatins. Mutația care pică: plafonul scos (sau tăiat de la început).
//   C6BP6  granița anului (31 dec → 1 ian) pe „ultimele 7 zile”.
import { describe, expect, it } from 'vitest'
import { ANALYTICS_MAX_CUSTOM_DAYS, analyticsRange } from '../analyticsPeriod'

const TODAY = '2026-11-15'
const any = { from: '2026-01-01', to: '2026-01-31' }

describe('analyticsRange', () => {
  it('C6BP1: Azi și ultimele N zile', () => {
    expect(analyticsRange('today', any, TODAY)).toEqual({ from: TODAY, to: TODAY })
    expect(analyticsRange(7, any, TODAY)).toEqual({ from: '2026-11-09', to: TODAY })
    expect(analyticsRange(14, any, TODAY)).toEqual({ from: '2026-11-02', to: TODAY })
    expect(analyticsRange(30, any, TODAY)).toEqual({ from: '2026-10-17', to: TODAY })
  })

  it('C6BP2: intervalul ales, și cu capetele inversate', () => {
    expect(analyticsRange('custom', { from: '2026-10-01', to: '2026-10-31' }, TODAY)).toEqual({
      from: '2026-10-01',
      to: '2026-10-31',
    })
    expect(analyticsRange('custom', { from: '2026-10-31', to: '2026-10-01' }, TODAY)).toEqual({
      from: '2026-10-01',
      to: '2026-10-31',
    })
  })

  it('C6BP3: nimic după azi', () => {
    expect(analyticsRange('custom', { from: '2026-11-10', to: '2026-12-31' }, TODAY)).toEqual({
      from: '2026-11-10',
      to: TODAY,
    })
    expect(analyticsRange('custom', { from: '2027-01-01', to: '2027-01-05' }, TODAY)).toEqual({
      from: TODAY,
      to: TODAY,
    })
  })

  it('C6BP4: o dată invalidă cade pe azi', () => {
    expect(analyticsRange('custom', { from: '', to: '' }, TODAY)).toEqual({ from: TODAY, to: TODAY })
    expect(analyticsRange('custom', { from: '2026-02-30', to: '2026-03-02' }, TODAY)).toEqual({
      from: '2026-03-02',
      to: TODAY,
    })
  })

  it('C6BP5: plafonul păstrează ultimele 366 de zile', () => {
    expect(ANALYTICS_MAX_CUSTOM_DAYS).toBe(366)
    expect(analyticsRange('custom', { from: '2020-01-01', to: '2026-11-15' }, TODAY)).toEqual({
      from: '2025-11-15',
      to: TODAY,
    })
    // Exact 366 de date (2025-11-15 … 2026-11-15): neatins.
    expect(analyticsRange('custom', { from: '2025-11-15', to: TODAY }, TODAY)).toEqual({
      from: '2025-11-15',
      to: TODAY,
    })
  })

  it('C6BP6: granița anului', () => {
    expect(analyticsRange(7, any, '2027-01-03')).toEqual({ from: '2026-12-28', to: '2027-01-03' })
  })
})
