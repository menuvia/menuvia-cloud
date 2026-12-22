// „Anulate recent” (mig 342): cine a anulat comanda, vizibil întregului
// personal (ospătar + bucătărie). Prefixul RC — verificat cu grep, nefolosit.
//   RC1  TRISTATE: cât lista e necunoscută (încărcare / eroare) nu se randează
//        NIMIC; o listă goală tot nimic. Mutația care pică: `rows ?? []` cu un
//        „0 anulări” randat, sau panoul arătat pe eroare.
//   RC2  numele celui care a anulat + motivul; anularea AUTOMATĂ (fără autor)
//        și colegul fără nume au texte proprii — nu „Anulată de null”.
//        Mutația care pică: `t('recentCancel_by', { name: r.cancelled_by_name })`
//        direct, fără describeCanceller.
//   RC3  `refreshKey` schimbat (o comandă a ieșit din listă) → reîncărcare.
//        Mutația care pică: `refreshKey` scos din dependențele efectului.
//   RC4  describeCanceller e pur și tratează numele gol ca „fără nume”;
//        „automat” DOAR pe motivul janitorului 288 — un NULL fără el (anulare
//        de dinaintea mig 342, cont șters) e „autor necunoscut”, nu „automat”.
//        Mutația care pică: `if (c.cancelled_by == null) return { kind: 'auto' }`.
//   RCP1 poll-uri SUPRAPUSE (recenzie CodeRabbit pe #433): cererea A (veche)
//        se rezolvă DUPĂ B (nouă) → rămân rândurile lui B. Mutația care pică:
//        `if (alive) setRows(r)` fără numărul de ordine (codul de dinainte).
//        Control pozitiv: dacă B PICĂ, A (singura știre) SE aplică — pică pe
//        varianta naivă „doar ultima trimisă” (`seq === issued`).
//   RCS1 clichet pe sursă: niciun sufix hex lipit de un token `D.*` în
//        fișierele panoului (D.red e `var(--color-danger, …)` → CSS invalid,
//        panoul își pierdea fundalul/conturul). Mutația care pică: fundalul
//        scris ca D.red urmat de „0d”. Control pozitiv: tiparul prinde forma veche.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'

const h = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../../lib/cancellations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/cancellations')>()
  return { ...actual, fetchRecentCancellations: h.fetch }
})

import RecentCancellations from '../RecentCancellations'
import { describeCanceller, type RecentCancellation } from '../../lib/cancellations'

const ROWS: RecentCancellation[] = [
  {
    order_id: '00000000-0000-4000-8000-00000000abc1',
    table_name: '4',
    source: 'waiter',
    total: 45,
    cancelled_at: '2026-12-09T10:30:00Z',
    cancel_reason: 'clientul a plecat',
    cancelled_by: 'u-waiter',
    cancelled_by_name: 'Ion Ospătar',
  },
  {
    order_id: '00000000-0000-4000-8000-00000000abc2',
    table_name: null,
    source: 'qr',
    total: 12.5,
    cancelled_at: '2026-12-09T10:00:00Z',
    cancel_reason: 'Expirată automat (neprocesată)',
    cancelled_by: null,
    cancelled_by_name: null,
  },
  {
    order_id: '00000000-0000-4000-8000-00000000abc3',
    table_name: '7',
    source: 'waiter',
    total: 20,
    cancelled_at: '2026-12-09T09:00:00Z',
    cancel_reason: null,
    cancelled_by: 'u-ghost',
    cancelled_by_name: null,
  },
  {
    // Anulată de un om ÎNAINTE de mig 342 (fără backfill): autor NULL, dar
    // motivul nu e al janitorului → „autor necunoscut”, nu „automat”.
    order_id: '00000000-0000-4000-8000-00000000abc4',
    table_name: '2',
    source: 'waiter',
    total: 30,
    cancelled_at: '2026-12-09T08:00:00Z',
    cancel_reason: 'greșeală de introducere',
    cancelled_by: null,
    cancelled_by_name: null,
  },
]

beforeEach(() => {
  h.fetch.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

/** Promisiune rezolvabilă din afară (ordinea răspunsurilor o decide testul). */
function deferred<T>() {
  let resolveFn!: (v: T) => void
  let rejectFn!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolveFn = res
    rejectFn = rej
  })
  return { promise, resolve: resolveFn, reject: rejectFn }
}

describe('RecentCancellations', () => {
  it('RC1 necunoscut (în zbor / eroare) sau gol → nimic randat', async () => {
    h.fetch.mockReturnValue(new Promise(() => {}))
    const a = render(<RecentCancellations restaurantId="r1" />)
    expect(a.container).toBeEmptyDOMElement()
    a.unmount()

    h.fetch.mockRejectedValue(new Error('PGRST202'))
    const b = render(<RecentCancellations restaurantId="r1" />)
    await waitFor(() => expect(h.fetch).toHaveBeenCalled())
    await act(async () => {})
    expect(b.container).toBeEmptyDOMElement()
    b.unmount()

    h.fetch.mockResolvedValue([])
    const c = render(<RecentCancellations restaurantId="r1" />)
    await act(async () => {})
    expect(c.container).toBeEmptyDOMElement()
  })

  it('RC2 cine a anulat și de ce; automat și coleg fără nume au textul lor', async () => {
    h.fetch.mockResolvedValue(ROWS)
    render(<RecentCancellations restaurantId="r1" timeZone="Europe/Bucharest" />)
    const toggle = await screen.findByRole('button', { name: /anulate recent · 4/i })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(toggle)
    const lines = screen.getAllByTestId('recent-cancel-by').map((n) => n.textContent)
    expect(lines).toEqual([
      'Anulată de Ion Ospătar · clientul a plecat',
      'Anulată automat · Expirată automat (neprocesată)',
      'Anulată de un coleg',
      'Anulată (autor necunoscut) · greșeală de introducere',
    ])
    // Antetul: id scurt, masa, suma și ora în fusul localului (10:30Z = 12:30).
    expect(screen.getByText('#00ABC1 · Masa 4 · 45.00 lei · 12:30')).toBeInTheDocument()
    expect(screen.getByText(/#00ABC2 · Fără masă · 12\.50 lei/)).toBeInTheDocument()
    expect(screen.queryByText(/null/)).toBeNull()
  })

  it('RC3 refreshKey schimbat → lista se reîncarcă', async () => {
    h.fetch.mockResolvedValue(ROWS)
    const { rerender } = render(<RecentCancellations restaurantId="r1" refreshKey="a,b" />)
    await screen.findByRole('button', { name: /anulate recent/i })
    expect(h.fetch).toHaveBeenCalledTimes(1)
    rerender(<RecentCancellations restaurantId="r1" refreshKey="a" />)
    await waitFor(() => expect(h.fetch).toHaveBeenCalledTimes(2))
    expect(h.fetch).toHaveBeenLastCalledWith('r1')
  })

  it('RC4 describeCanceller', () => {
    const auto = 'Expirată automat (neprocesată)'
    expect(describeCanceller({ cancelled_by: null, cancelled_by_name: 'X', cancel_reason: auto })).toEqual({ kind: 'auto' })
    // NULL fără motivul janitorului: om de dinaintea 342 / cont șters.
    expect(describeCanceller({ cancelled_by: null, cancelled_by_name: null, cancel_reason: 'clientul a plecat' })).toEqual({ kind: 'unknown' })
    expect(describeCanceller({ cancelled_by: null, cancelled_by_name: null, cancel_reason: null })).toEqual({ kind: 'unknown' })
    // „Masă închisă” vine de la close_session_orders (un om), nu de la janitor.
    expect(describeCanceller({ cancelled_by: null, cancelled_by_name: null, cancel_reason: 'Masă închisă — comandă neservită' })).toEqual({ kind: 'unknown' })
    expect(describeCanceller({ cancelled_by: 'u', cancelled_by_name: '   ', cancel_reason: null })).toEqual({ kind: 'unnamed' })
    expect(describeCanceller({ cancelled_by: 'u', cancelled_by_name: ' Ana ', cancel_reason: auto })).toEqual({ kind: 'named', name: 'Ana' })
  })

  it('RCP1 un poll vechi rezolvat după unul nou nu-i suprascrie rezultatul', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const a = deferred<RecentCancellation[]>()
    const b = deferred<RecentCancellation[]>()
    h.fetch.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise)
    render(<RecentCancellations restaurantId="r1" />)
    expect(h.fetch).toHaveBeenCalledTimes(1)
    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(h.fetch).toHaveBeenCalledTimes(2)
    // B (nou): o singură anulare rămasă în fereastră.
    await act(async () => {
      b.resolve([ROWS[0]])
    })
    expect(screen.getByRole('button', { name: /anulate recent · 1/i })).toBeInTheDocument()
    // A (vechi) sosește abia acum, cu toate cele 4 — nu are voie să câștige.
    await act(async () => {
      a.resolve(ROWS)
    })
    expect(screen.getByRole('button', { name: /anulate recent · 1/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /anulate recent · 4/i })).toBeNull()
  })

  it('RCP1 control pozitiv: dacă poll-ul nou pică, cel vechi tot se aplică', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const a = deferred<RecentCancellation[]>()
    const b = deferred<RecentCancellation[]>()
    h.fetch.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise)
    render(<RecentCancellations restaurantId="r1" />)
    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    await act(async () => {
      b.reject(new Error('network'))
    })
    await act(async () => {
      a.resolve(ROWS)
    })
    expect(screen.getByRole('button', { name: /anulate recent · 4/i })).toBeInTheDocument()
  })

  it('RCS1 fără sufix hex lipit de un token D.* în fișierele panoului', () => {
    // Ambele forme ale aceleiași greșeli: template literal și concatenare.
    const re = /\$\{D\.\w+\}[0-9a-fA-F]{2}\b|D\.\w+\s*\+\s*['"`][0-9a-fA-F]{2}['"`]/
    // Control pozitiv: tiparul chiar prinde forma veche.
    expect(re.test('background: `${D.red}0d`')).toBe(true)
    expect(re.test("border: '1px solid ' + D.red + '44'")).toBe(true)
    expect(re.test('background: D.redA')).toBe(false)
    // Din process.cwd(), NU din import.meta.url (capcana din qr-scan.test.ts).
    for (const f of ['src/components/RecentCancellations.tsx', 'src/components/CancelOrderDialog.tsx']) {
      const src = readFileSync(resolve(process.cwd(), f), 'utf8')
      expect({ f, hit: re.exec(src)?.[0] ?? null }).toEqual({ f, hit: null })
    }
  })
})
