// Teste pe polling-ul din OrderTracker (audit v3 RES-36). După o stare
// TERMINALĂ a serverului (paid/cancelled/closed) nimic nu mai variază, deci
// polling-ul anon (get_order_public_status, fără rate-limit) trebuie să se
// OPREASCĂ. Înainte, `paid` rămânea poll-uit la 5 s cât timp ecranul „Plată
// confirmată" stătea deschis — pe o justificare falsă.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, act, screen } from '@testing-library/react'
import { useState } from 'react'

const { statusMock } = vi.hoisted(() => ({ statusMock: vi.fn() }))
vi.mock('../../lib/orders', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/orders')>()
  return { ...actual, getOrderPublicStatus: statusMock, requestFiscalReceipt: vi.fn() }
})

import { OrderTracker, ActiveOrdersBanner } from '../OrderTracker'
import type { OrderConfirmationPayload } from '../../lib/orders'
import { readableTextOn } from '../../lib/themes'
import { payableTableTotal, withServerOrderStatus, withServerOrderTotal } from '../../lib/qrSession'

const CONF: OrderConfirmationPayload = {
  id: 'o1',
  short_id: 'ABC123',
  status: 'new',
  total: 30,
  created_at: '2026-09-07T10:00:00Z',
}

async function tick(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

describe('OrderTracker — polling-ul se oprește pe stări terminale', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    statusMock.mockReset()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('paid → un singur poll, apoi intervalul e oprit', async () => {
    statusMock.mockResolvedValue({ id: 'o1', short_id: 'ABC123', status: 'paid', total: 30, paid_amount: 30, tips_amount: 0 })
    render(<OrderTracker confirmation={CONF} accent="#000" onReset={() => {}} previousOrders={[]} sessionId="s1" />)
    await tick(0)
    expect(statusMock).toHaveBeenCalledTimes(1)
    await tick(5000 * 4)
    expect(statusMock).toHaveBeenCalledTimes(1)
  })

  it('preparing (ne-terminal) → polling-ul continuă la fiecare 5 s (control pozitiv)', async () => {
    statusMock.mockResolvedValue({ id: 'o1', short_id: 'ABC123', status: 'preparing', total: 30 })
    render(<OrderTracker confirmation={CONF} accent="#000" onReset={() => {}} previousOrders={[]} sessionId="s1" />)
    await tick(0)
    expect(statusMock).toHaveBeenCalledTimes(1)
    await tick(5000 * 3)
    expect(statusMock.mock.calls.length).toBeGreaterThanOrEqual(4)
  })

  // perf-guest-11: după servire mai urmează doar închiderea/plata (minute), deci
  // ritmul de 5 s pe toată durata mesei era risipă pe un RPC anon nelimitat.
  // Mutația care pică: intervalul fix de 5 s (aici ar fi 4 apeluri, nu 1).
  it('served → ritmul încetinește la 20 s', async () => {
    statusMock.mockResolvedValue({ id: 'o1', short_id: 'ABC123', status: 'served', total: 30 })
    render(<OrderTracker confirmation={CONF} accent="#000" onReset={() => {}} previousOrders={[]} sessionId="s1" />)
    await tick(0)
    expect(statusMock).toHaveBeenCalledTimes(1)
    await tick(15000)
    expect(statusMock).toHaveBeenCalledTimes(1)
    await tick(5000)
    expect(statusMock).toHaveBeenCalledTimes(2)
  })

  // perf-guest-11: cu fila ascunsă nu pleacă nicio cerere, iar la revenire
  // starea vine IMEDIAT, nu la următorul tick. Mutația care pică: fără
  // ascultătorul de `visibilitychange`.
  it('fila ascunsă → zero cereri; la revenire → poll imediat', async () => {
    let hidden = false
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    try {
      statusMock.mockResolvedValue({ id: 'o1', short_id: 'ABC123', status: 'preparing', total: 30 })
      render(<OrderTracker confirmation={CONF} accent="#000" onReset={() => {}} previousOrders={[]} sessionId="s1" />)
      await tick(0)
      expect(statusMock).toHaveBeenCalledTimes(1)
      hidden = true
      await tick(30000)
      expect(statusMock).toHaveBeenCalledTimes(1)
      hidden = false
      document.dispatchEvent(new Event('visibilitychange'))
      await tick(0)
      expect(statusMock).toHaveBeenCalledTimes(2)
    } finally {
      Reflect.deleteProperty(document, 'hidden')
    }
  })

  it('ActiveOrdersBanner: la revenirea în tab reîmprospătează imediat', async () => {
    let hidden = false
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    try {
      statusMock.mockResolvedValue({ id: 'o1', short_id: 'ABC123', status: 'preparing', total: 30 })
      render(<ActiveOrdersBanner orders={[CONF]} accent="#000" onAddMore={() => {}} sessionId="s1" />)
      await tick(0)
      expect(statusMock).toHaveBeenCalledTimes(1)
      hidden = true
      await tick(12000)
      expect(statusMock).toHaveBeenCalledTimes(1)
      hidden = false
      document.dispatchEvent(new Event('visibilitychange'))
      await tick(0)
      expect(statusMock).toHaveBeenCalledTimes(2)
    } finally {
      Reflect.deleteProperty(document, 'hidden')
    }
  })

  it('cancelled → un singur poll (paritate cu paid/closed)', async () => {
    statusMock.mockResolvedValue({ id: 'o1', short_id: 'ABC123', status: 'cancelled', total: 30 })
    render(<OrderTracker confirmation={CONF} accent="#000" onReset={() => {}} previousOrders={[]} sessionId="s1" />)
    await tick(0)
    await tick(5000 * 3)
    expect(statusMock).toHaveBeenCalledTimes(1)
  })
})

// ux-guest-4: pe auriul implicit din Setări albul are 2,66:1. Mutația care pică:
// `color: '#fff'` readus pe „+ Adaugă produse" (ecranul de urmărire).
describe('OrderTracker — text lizibil peste accent', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    statusMock.mockReset()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('„+ Adaugă produse" folosește culoarea calculată, nu alb', async () => {
    statusMock.mockResolvedValue({ id: 'o1', short_id: 'ABC123', status: 'preparing', total: 30 })
    render(<OrderTracker confirmation={CONF} accent="#C8963C" onReset={() => {}} previousOrders={[]} sessionId="s1" />)
    await tick(0)
    const expected = readableTextOn('#C8963C', '#1A1208')
    expect(expected).not.toBe('#FFFFFF')
    expect(screen.getByRole('button', { name: /adaugă produse/i })).toHaveStyle({ color: expected })
  })
})

// Lotul C8b: după trimitere banii vin din payload-ul SERVERULUI. create_order
// întoarce totalul DINAINTEA reducerii (contract mig 191, HH1 — 24.00 vs
// 21.60), iar Happy Hour se aplică la COMMIT (trigger amânat, mig 077); poll-ul
// aducea deja `total` + `discount_amount`, dar ecranul afișa `confirmation.total`.
// Mutațiile care pică: totalul afișat revenit la `confirmation.total` (SVT1,
// SVT3); `onServerTotal` necomunicat părintelui (SVT1 — butonul „Plătește
// masa” rămânea pe prețul întreg); deduplicarea scoasă (SVT1, un apel per
// poll); ActiveOrdersBanner care citește doar statusul (SVT4). Controale
// pozitive: payload-ul MINIM (fără sesiune, mig 092) păstrează totalul știut și
// nu raportează nimic (SVT2, SVT5).
describe('OrderTracker — totalul confirmat de server (Happy Hour, lotul C8b)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    statusMock.mockReset()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('SVT1 totalul și reducerea vin din poll; părintele află o singură dată', async () => {
    statusMock.mockResolvedValue({
      id: 'o1',
      short_id: 'ABC123',
      status: 'preparing',
      total: 27,
      discount_amount: 3,
    })
    const onServerTotal = vi.fn()
    render(
      <OrderTracker
        confirmation={CONF}
        accent="#000"
        onReset={() => {}}
        previousOrders={[]}
        sessionId="s1"
        onServerTotal={onServerTotal}
      />,
    )
    await tick(0)
    expect(screen.getByText('27.00 lei')).toBeInTheDocument()
    expect(screen.queryByText('30.00 lei')).not.toBeInTheDocument()
    expect(screen.getByTestId('ot-discount')).toHaveTextContent('Reducere aplicată: −3.00 lei')
    await tick(5000 * 2)
    expect(statusMock.mock.calls.length).toBeGreaterThanOrEqual(3)
    expect(onServerTotal).toHaveBeenCalledTimes(1)
    expect(onServerTotal).toHaveBeenCalledWith('o1', 27)
  })

  it('SVT2 payload minim (fără bani) → totalul știut, fără rândul de reducere, fără raport', async () => {
    statusMock.mockResolvedValue({ id: 'o1', short_id: 'ABC123', status: 'preparing' })
    const onServerTotal = vi.fn()
    render(
      <OrderTracker
        confirmation={CONF}
        accent="#000"
        onReset={() => {}}
        previousOrders={[]}
        onServerTotal={onServerTotal}
      />,
    )
    await tick(0)
    expect(screen.getByText('30.00 lei')).toBeInTheDocument()
    expect(screen.queryByTestId('ot-discount')).not.toBeInTheDocument()
    expect(onServerTotal).not.toHaveBeenCalled()
  })

  it('SVT3 totalul sesiunii și ecranul `closed` folosesc numărul serverului', async () => {
    statusMock.mockResolvedValueOnce({
      id: 'o1',
      short_id: 'ABC123',
      status: 'preparing',
      total: 27,
      discount_amount: 3,
    })
    const prev: OrderConfirmationPayload = { ...CONF, id: 'o0', short_id: 'ZZZ999', total: 10 }
    render(
      <OrderTracker
        confirmation={CONF}
        accent="#000"
        onReset={() => {}}
        previousOrders={[prev]}
        sessionId="s1"
      />,
    )
    await tick(0)
    // 10 (runda anterioară) + 27 (server), nu 10 + 30.
    expect(screen.getByText(/37\.00 lei/)).toBeInTheDocument()

    statusMock.mockResolvedValue({
      id: 'o1',
      short_id: 'ABC123',
      status: 'closed',
      total: 27,
      discount_amount: 3,
    })
    await tick(5000)
    expect(screen.getByRole('status')).toHaveTextContent(/27\.00 lei/)
    expect(screen.getByRole('status')).not.toHaveTextContent(/30\.00 lei/)
  })

  it('SVT4 ActiveOrdersBanner: totalul de server în antet + raportat părintelui', async () => {
    statusMock.mockResolvedValue({ id: 'o1', short_id: 'ABC123', status: 'preparing', total: 27 })
    const onServerTotal = vi.fn()
    render(
      <ActiveOrdersBanner
        orders={[CONF]}
        accent="#000"
        onAddMore={() => {}}
        sessionId="s1"
        onServerTotal={onServerTotal}
      />,
    )
    await tick(0)
    expect(screen.getByText(/27\.00 lei/)).toBeInTheDocument()
    expect(screen.queryByText(/30\.00 lei/)).not.toBeInTheDocument()
    expect(onServerTotal).toHaveBeenCalledWith('o1', 27)
  })

  it('SVT5 ActiveOrdersBanner: payload minim → totalul din listă, fără raport', async () => {
    statusMock.mockResolvedValue({ id: 'o1', short_id: 'ABC123', status: 'preparing' })
    const onServerTotal = vi.fn()
    render(
      <ActiveOrdersBanner
        orders={[CONF]}
        accent="#000"
        onAddMore={() => {}}
        onServerTotal={onServerTotal}
      />,
    )
    await tick(0)
    expect(screen.getByText(/30\.00 lei/)).toBeInTheDocument()
    expect(onServerTotal).not.toHaveBeenCalled()
  })
})

// Recenzia lotului C8b: bannerul trata `served` ca TERMINAL, deci o comandă
// servită nu mai era poll-uită — iar reducerea manuală e permisă tocmai pe
// `served` (apply_order_discount, mig 291), la notă. Totalul din listă rămânea
// cel vechi, iar „Plătește masa · 100” contrazicea PayTableSheet (90).
// Mutațiile care pică: `served` readus în TERMINAL-ul bannerului (SVT12 —
// niciun poll la 18 s; SVT14 — reîmprospătarea forțată sare comanda); ritmul
// rar scos, adică `served` la fiecare tick (SVT12 — 3 apeluri la 12 s);
// TERMINAL golit (SVT13 — comanda `paid` poll-uită mai departe); efectul de pe
// `billOpen` scos (SVT14 — un singur apel) sau declanșat și la montare, nu doar
// pe tranziție (SVT15 — 2 apeluri). Control pozitiv: comanda încă în lucru e
// poll-uită la fiecare tick (SVT13, 7 apeluri în 36 s).
describe('ActiveOrdersBanner — banii comenzilor `served` rămân urmăriți (recenzia C8b)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    statusMock.mockReset()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('SVT12 `served` rămâne poll-uit, mai rar; reducerea de la notă ajunge în antet și la părinte', async () => {
    statusMock.mockResolvedValue({ id: 'o1', short_id: 'ABC123', status: 'served', total: 30 })
    const onServerTotal = vi.fn()
    render(
      <ActiveOrdersBanner
        orders={[CONF]}
        accent="#000"
        onAddMore={() => {}}
        sessionId="s1"
        onServerTotal={onServerTotal}
      />,
    )
    await tick(0)
    expect(statusMock).toHaveBeenCalledTimes(1)
    expect(onServerTotal).not.toHaveBeenCalled()
    // Ospătarul aplică o reducere pe comanda servită: 30 → 27.
    statusMock.mockResolvedValue({
      id: 'o1',
      short_id: 'ABC123',
      status: 'served',
      total: 27,
      discount_amount: 3,
    })
    await tick(6000 * 2)
    expect(statusMock).toHaveBeenCalledTimes(1)
    await tick(6000)
    expect(statusMock).toHaveBeenCalledTimes(2)
    expect(screen.getByText(/27\.00 lei/)).toBeInTheDocument()
    expect(screen.queryByText(/30\.00 lei/)).not.toBeInTheDocument()
    expect(onServerTotal).toHaveBeenCalledWith('o1', 27)
  })

  it('SVT13 `paid` oprește polling-ul; comanda în lucru rămâne la fiecare tick (control)', async () => {
    const o2: OrderConfirmationPayload = { ...CONF, id: 'o2', short_id: 'DEF456' }
    statusMock.mockImplementation(async (id: string) =>
      id === 'o1'
        ? { id: 'o1', short_id: 'ABC123', status: 'paid', total: 30 }
        : { id: 'o2', short_id: 'DEF456', status: 'preparing', total: 30 },
    )
    render(
      <ActiveOrdersBanner orders={[CONF, o2]} accent="#000" onAddMore={() => {}} sessionId="s1" />,
    )
    await tick(0)
    await tick(6000 * 6)
    const callsFor = (id: string): number => statusMock.mock.calls.filter((c) => c[0] === id).length
    expect(callsFor('o1')).toBe(1)
    expect(callsFor('o2')).toBe(7)
  })

  it('SVT14 deschiderea coșului reîmprospătează imediat și comenzile `served`, o singură dată', async () => {
    statusMock.mockResolvedValue({ id: 'o1', short_id: 'ABC123', status: 'served', total: 30 })
    // Aceeași referință la fiecare randare: o listă nouă ar reporni efectul de
    // polling și ar masca efectul de pe `billOpen`.
    const orders = [CONF]
    const onServerTotal = vi.fn()
    const { rerender } = render(
      <ActiveOrdersBanner
        orders={orders}
        accent="#000"
        onAddMore={() => {}}
        sessionId="s1"
        onServerTotal={onServerTotal}
        billOpen={false}
      />,
    )
    await tick(0)
    expect(statusMock).toHaveBeenCalledTimes(1)
    statusMock.mockResolvedValue({ id: 'o1', short_id: 'ABC123', status: 'served', total: 27 })
    rerender(
      <ActiveOrdersBanner
        orders={orders}
        accent="#000"
        onAddMore={() => {}}
        sessionId="s1"
        onServerTotal={onServerTotal}
        billOpen
      />,
    )
    await tick(0)
    expect(statusMock).toHaveBeenCalledTimes(2)
    expect(screen.getByText(/27\.00 lei/)).toBeInTheDocument()
    expect(onServerTotal).toHaveBeenCalledWith('o1', 27)
    // Coșul rămâne deschis: o re-randare nu mai trimite nimic.
    rerender(
      <ActiveOrdersBanner
        orders={orders}
        accent="#000"
        onAddMore={() => {}}
        sessionId="s1"
        onServerTotal={onServerTotal}
        billOpen
      />,
    )
    await tick(0)
    expect(statusMock).toHaveBeenCalledTimes(2)
  })

  it('SVT15 montat cu coșul deja deschis → doar poll-ul de montare, nu două', async () => {
    statusMock.mockResolvedValue({ id: 'o1', short_id: 'ABC123', status: 'served', total: 30 })
    render(
      <ActiveOrdersBanner
        orders={[CONF]}
        accent="#000"
        onAddMore={() => {}}
        sessionId="s1"
        billOpen
      />,
    )
    await tick(0)
    expect(statusMock).toHaveBeenCalledTimes(1)
  })
})

// Recenzia CodeRabbit pe #414: tick-ul de interval și reîmprospătarea de la
// deschiderea coșului se pot suprapune, iar răspunsul mai VECHI, sosit ultimul,
// rescria totalul mai nou (suma din „Plătește masa”).
//   BNS1 două tick-uri suprapuse: răspunsul celui mai nou scrie, cel vechi
//        sosit târziu e ignorat (nici antet, nici părinte). Mutația care pică:
//        scrierea fără verificarea `latestPollRef` (rămâne 27).
//   BNS2 reîmprospătarea de la deschiderea coșului pleacă și cu un tick în
//        zbor, iar tick-ul vechi nu o rescrie. Mutațiile care pică: un simplu
//        „skip cât e o cerere în zbor” (2 apeluri, nu 3) și scrierea
//        necondiționată (rămâne 27). Control pozitiv: răspunsul cel mai nou
//        ajunge în antet și la părinte (ambele teste).
describe('ActiveOrdersBanner — răspunsurile vechi nu rescriu totalul (recenzia #414)', () => {
  interface Deferred<T> {
    promise: Promise<T>
    resolve: (v: T) => void
  }
  function deferred<T>(): Deferred<T> {
    let resolve: (v: T) => void = () => undefined
    const promise = new Promise<T>((r) => {
      resolve = r
    })
    return { promise, resolve }
  }
  const payload = (total: number) => ({ id: 'o1', short_id: 'ABC123', status: 'preparing', total })

  beforeEach(() => {
    vi.useFakeTimers()
    statusMock.mockReset()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('BNS1 tick-uri suprapuse: cel mai nou câștigă, chiar dacă sosește primul', async () => {
    const older = deferred<ReturnType<typeof payload>>()
    const newer = deferred<ReturnType<typeof payload>>()
    statusMock.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)
    const onServerTotal = vi.fn()
    render(
      <ActiveOrdersBanner
        orders={[CONF]}
        accent="#000"
        onAddMore={() => {}}
        sessionId="s1"
        onServerTotal={onServerTotal}
      />,
    )
    await tick(0)
    await tick(6000)
    expect(statusMock).toHaveBeenCalledTimes(2)

    newer.resolve(payload(25))
    await tick(0)
    expect(screen.getByText(/25\.00 lei/)).toBeInTheDocument()
    expect(onServerTotal).toHaveBeenCalledWith('o1', 25)

    older.resolve(payload(27))
    await tick(0)
    expect(screen.getByText(/25\.00 lei/)).toBeInTheDocument()
    expect(screen.queryByText(/27\.00 lei/)).not.toBeInTheDocument()
    expect(onServerTotal).not.toHaveBeenCalledWith('o1', 27)
  })

  it('BNS2 deschiderea coșului pleacă și cu un tick în zbor; tick-ul vechi nu o rescrie', async () => {
    statusMock.mockResolvedValue(payload(30))
    const orders = [CONF]
    const onServerTotal = vi.fn()
    const { rerender } = render(
      <ActiveOrdersBanner
        orders={orders}
        accent="#000"
        onAddMore={() => {}}
        sessionId="s1"
        onServerTotal={onServerTotal}
        billOpen={false}
      />,
    )
    await tick(0)
    expect(statusMock).toHaveBeenCalledTimes(1)

    const interval = deferred<ReturnType<typeof payload>>()
    statusMock.mockReturnValueOnce(interval.promise)
    await tick(6000)
    expect(statusMock).toHaveBeenCalledTimes(2)

    // Ospătarul a aplicat o reducere: coșul se deschide cu tick-ul în zbor.
    statusMock.mockResolvedValueOnce(payload(24))
    rerender(
      <ActiveOrdersBanner
        orders={orders}
        accent="#000"
        onAddMore={() => {}}
        sessionId="s1"
        onServerTotal={onServerTotal}
        billOpen
      />,
    )
    await tick(0)
    expect(statusMock).toHaveBeenCalledTimes(3)
    expect(screen.getByText(/24\.00 lei/)).toBeInTheDocument()
    expect(onServerTotal).toHaveBeenCalledWith('o1', 24)

    interval.resolve(payload(27))
    await tick(0)
    expect(screen.getByText(/24\.00 lei/)).toBeInTheDocument()
    expect(screen.queryByText(/27\.00 lei/)).not.toBeInTheDocument()
    expect(onServerTotal).not.toHaveBeenCalledWith('o1', 27)
  })
})

// A doua recenzie adversarială a lotului C8b: bannerul poll-uia statusul, dar
// raporta părintelui DOAR totalul, iar „Plătește masa · X” (și baza bacșișului)
// însuma toate rundele în afara celor plătite online — și una anulată de
// personal sau încasată de ospătar la casă, pe care begin_table_payment (mig
// 292) NU o mai încasează: A = 100 servită + B = 40 anulată → butonul spunea
// 140, PayTableSheet încasa 100.
// Mutațiile care pică: statusul neraportat (SVS1, SVS3 — rămâne 175);
// deduplicarea scoasă (SVS1 — `served` re-raportat la fiecare poll rar);
// raportul și când statusul e deja cel din listă (SVS1 — o3 raportat);
// raportul doar pe payload-ul complet, lângă bani (SVS2 — payload-ul minim
// poartă statusul); payableTableTotal fără filtrul pe status (SVS3).
// Controale pozitive: comanda în lucru rămâne poll-uită la fiecare tick (SVS1),
// rundele încă deschise rămân în sumă (SVS3: A servită + D în lucru = 110).
describe('ActiveOrdersBanner — statusul serverului urcă în listă (a doua recenzie C8b)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    statusMock.mockReset()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const callsFor = (id: string): number =>
    statusMock.mock.calls.filter((c: unknown[]) => c[0] === id).length

  it('SVS1 anularea e raportată o singură dată; un status neschimbat nu se raportează', async () => {
    const o2: OrderConfirmationPayload = { ...CONF, id: 'o2', short_id: 'DEF456' }
    const o3: OrderConfirmationPayload = { ...CONF, id: 'o3', short_id: 'GHI789' }
    statusMock.mockImplementation(async (id: string) => {
      if (id === 'o1') return { id, short_id: 'ABC123', status: 'cancelled', total: 30 }
      if (id === 'o2') return { id, short_id: 'DEF456', status: 'served', total: 30 }
      return { id, short_id: 'GHI789', status: 'new', total: 30 }
    })
    const onServerStatus = vi.fn()
    // Părintele NU preia statusul în listă: deduplicarea e a bannerului.
    render(
      <ActiveOrdersBanner
        orders={[CONF, o2, o3]}
        accent="#000"
        onAddMore={() => {}}
        sessionId="s1"
        onServerStatus={onServerStatus}
      />,
    )
    await tick(0)
    await tick(6000 * 6)
    expect(onServerStatus).toHaveBeenCalledTimes(2)
    expect(onServerStatus).toHaveBeenCalledWith('o1', 'cancelled')
    expect(onServerStatus).toHaveBeenCalledWith('o2', 'served')
    // Anulată = terminală: un singur poll. `served` reluat la ticurile 3 și 6.
    expect(callsFor('o1')).toBe(1)
    expect(callsFor('o2')).toBe(3)
    // Control pozitiv: comanda încă `new` e poll-uită la fiecare tick.
    expect(callsFor('o3')).toBe(7)
  })

  it('SVS2 payload minim (fără sesiune): statusul se raportează, totalul nu', async () => {
    statusMock.mockResolvedValue({ id: 'o1', short_id: 'ABC123', status: 'cancelled' })
    const onServerStatus = vi.fn()
    const onServerTotal = vi.fn()
    render(
      <ActiveOrdersBanner
        orders={[CONF]}
        accent="#000"
        onAddMore={() => {}}
        onServerTotal={onServerTotal}
        onServerStatus={onServerStatus}
      />,
    )
    await tick(0)
    expect(onServerStatus).toHaveBeenCalledTimes(1)
    expect(onServerStatus).toHaveBeenCalledWith('o1', 'cancelled')
    expect(onServerTotal).not.toHaveBeenCalled()
  })

  // Același cablaj ca în QrMenuPage (applyServerTotal / applyServerStatus +
  // `tableTotal={payableTableTotal(previousOrders, paidOrderIds)}`, păzit de
  // clichetul SVS6 din guestPagesRatchet), cu lista ținută de un părinte real.
  function PayHarness({ initial }: { initial: OrderConfirmationPayload[] }) {
    const [orders, setOrders] = useState<OrderConfirmationPayload[]>(initial)
    return (
      <>
        <ActiveOrdersBanner
          orders={orders}
          accent="#000"
          onAddMore={() => {}}
          sessionId="s1"
          onServerTotal={(id, total) => setOrders((prev) => withServerOrderTotal(prev, id, total))}
          onServerStatus={(id, status) =>
            setOrders((prev) => withServerOrderStatus(prev, id, status))
          }
        />
        <span data-testid="payable">{payableTableTotal(orders, new Set<string>())}</span>
        <span data-testid="statuses">{orders.map((o) => o.status).join(',')}</span>
      </>
    )
  }

  it('SVS3 runda anulată și cea încasată la casă ies din „Plătește masa”; cele deschise rămân', async () => {
    const round = (id: string, total: number): OrderConfirmationPayload => ({
      ...CONF,
      id,
      short_id: id.toUpperCase(),
      total,
    })
    const SERVER: Record<string, { status: string; total: number }> = {
      a: { status: 'served', total: 100 },
      b: { status: 'cancelled', total: 40 },
      c: { status: 'paid', total: 25 },
      d: { status: 'preparing', total: 10 },
    }
    statusMock.mockImplementation(async (id: string) => ({ id, short_id: id, ...SERVER[id] }))
    render(
      <PayHarness initial={[round('a', 100), round('b', 40), round('c', 25), round('d', 10)]} />,
    )
    // Înainte de primul răspuns lista știe doar ce a trimis: 175.
    expect(screen.getByTestId('payable')).toHaveTextContent(/^175$/)
    await tick(0)
    // B anulată de personal și C încasată de ospătar (mark_paid) nu mai sunt
    // încasate de begin_table_payment: rămân A (servită) + D (în lucru).
    expect(screen.getByTestId('payable')).toHaveTextContent(/^110$/)
    await tick(6000 * 3)
    expect(screen.getByTestId('payable')).toHaveTextContent(/^110$/)
    // Terminale: câte un singur poll, și după repornirea efectului pe lista nouă.
    expect(callsFor('b')).toBe(1)
    expect(callsFor('c')).toBe(1)
  })

  // A treia recenzie a lotului C8b: pe Planurile 1–2 ospătarul închide runda
  // după servire („Închide comanda”, fără confirmare din `served`), iar plata
  // se face la casă — `closed` NU înseamnă „plătit”. Bannerul raportează
  // statusul (și oprește poll-ul, e terminal), dar suma rămâne 140.
  // Mutația care pică: 'closed' readăugat în NOT_CHARGED_STATUSES (→ 40).
  // Control pozitiv: statusul chiar a ajuns în lista părintelui („closed,served”)
  // și runda închisă nu mai e poll-uită — 140 nu vine dintr-un raport ratat.
  it('SVS8 runda închisă pe Planul 2 rămâne în „Cere nota · X”', async () => {
    const round = (id: string, total: number): OrderConfirmationPayload => ({
      ...CONF,
      id,
      short_id: id.toUpperCase(),
      total,
    })
    const SERVER: Record<string, { status: string; total: number }> = {
      a: { status: 'closed', total: 100 },
      b: { status: 'served', total: 40 },
    }
    statusMock.mockImplementation(async (id: string) => ({ id, short_id: id, ...SERVER[id] }))
    render(<PayHarness initial={[round('a', 100), round('b', 40)]} />)
    await tick(0)
    expect(screen.getByTestId('statuses')).toHaveTextContent(/^closed,served$/)
    expect(screen.getByTestId('payable')).toHaveTextContent(/^140$/)
    await tick(6000 * 3)
    expect(screen.getByTestId('payable')).toHaveTextContent(/^140$/)
    expect(callsFor('a')).toBe(1)
  })
})
