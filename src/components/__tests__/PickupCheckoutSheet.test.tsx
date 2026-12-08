// Teste pe PickupCheckoutSheet — fluxul de bani al comenzii cu ridicare
// (audit v3 FC-01 / RES-24). Cheia de idempotență e SINGURA barieră contra
// comenzii pickup DUBLE la răspuns pierdut: trebuie să fie STABILĂ între
// retrimiteri (inclusiv după închiderea/redeschiderea sheet-ului) și ROTITĂ
// doar pe succes. Înainte de #237 stătea într-un useRef care murea cu sheet-ul.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const { createOrderMock, statusMock } = vi.hoisted(() => ({
  createOrderMock: vi.fn(),
  statusMock: vi.fn(),
}))

vi.mock('../../lib/orders', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/orders')>()
  return { ...actual, createOrder: createOrderMock, getOrderPublicStatus: statusMock }
})
// Sloturi deterministe (fără ceas); componenta le formatează cu
// toLocaleTimeString și trimite ISO-ul brut ca pickup_time.
vi.mock('../../lib/pickupSlots', () => ({
  buildPickupSlots: () => ['2026-09-07T10:00:00.000Z', '2026-09-07T10:30:00.000Z'],
}))

import PickupCheckoutSheet from '../PickupCheckoutSheet'
import { getTheme } from '../../lib/themes'
import { makeRestaurant, makeCartItem } from './fixtures'
import type { CreateOrderArgs } from '../../lib/orders'
import { readableTextOn } from '../../lib/themes'
import { T } from '../../lib/publicMenuStrings'

// Lotul C8b: după create_order reușit, sheet-ul cere O DATĂ totalul de server
// (Happy Hour se aplică la COMMIT). Implicit: payload indisponibil → fallback pe
// totalul întors, deci testele existente (S4 = 30) rămân controlul pozitiv.
beforeEach(() => {
  statusMock.mockReset()
  statusMock.mockResolvedValue(null)
})

const STORAGE_KEY = 'menuvia_idem_pickup:demo'
const PUB = {
  bg: '#fff',
  surface: '#f6f6f6',
  text: '#111',
  text2: '#444',
  text3: '#777',
  border: '#ddd',
  borderStrong: '#bbb',
}

function renderSheet(onSuccess = vi.fn(), accent = '#c8102e', onClose: () => void = () => {}) {
  return render(
    <PickupCheckoutSheet
      restaurant={makeRestaurant({ slug: 'demo' })}
      cart={[makeCartItem({ quantity: 1 })]}
      cartTotal={30}
      theme={getTheme('cafe')}
      accent={accent}
      PUB={PUB}
      onClose={onClose}
      onSuccess={onSuccess}
    />,
  )
}

async function fillAndSubmit(phone = '0722000111', cc?: string): Promise<void> {
  await userEvent.type(screen.getByPlaceholderText('Ion Popescu'), 'Ana Pop')
  if (cc !== undefined) {
    await userEvent.selectOptions(screen.getByRole('combobox', { name: /prefixul țării/i }), cc)
  }
  await userEvent.type(screen.getByPlaceholderText('07XX XXX XXX'), phone)
  // Slotul e OBLIGATORIU (validare necondiționată); îl alegem după formă, nu
  // după textul exact — eticheta depinde de fusul orar al runner-ului.
  const slot = screen.getAllByRole('button').find((b) => /^\d{1,2}:\d{2}$/.test(b.textContent ?? ''))
  if (!slot) throw new Error('niciun slot randat')
  await userEvent.click(slot)
  await userEvent.click(screen.getByRole('button', { name: /trimite comanda/i }))
}

function sentKey(callIndex: number): string | undefined {
  const args = createOrderMock.mock.calls[callIndex]?.[0] as CreateOrderArgs | undefined
  return args?.idempotency_key
}

describe('PickupCheckoutSheet — idempotența comenzii pickup', () => {
  beforeEach(() => {
    sessionStorage.clear()
    createOrderMock.mockReset()
  })

  it('S1 submit trimite source=pickup, fără masă, cu cheia din sessionStorage', async () => {
    createOrderMock.mockResolvedValue({ id: 'o1', short_id: 'ABC123', status: 'new', total: 30 })
    renderSheet()
    const persisted = sessionStorage.getItem(STORAGE_KEY)
    expect(persisted).toBeTruthy()
    await fillAndSubmit()
    await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(1))
    const args = createOrderMock.mock.calls[0][0] as CreateOrderArgs
    expect(args.source).toBe('pickup')
    expect(args.table_id).toBeNull()
    expect(args.pickup_time).toBe('2026-09-07T10:00:00.000Z')
    expect(args.idempotency_key).toBe(persisted)
  })

  it('S2 eșec → eroare afișată, cheia NESCHIMBATĂ, retrimiterea refolosește aceeași cheie', async () => {
    createOrderMock
      .mockRejectedValueOnce(new Error('Failed to fetch'))
      .mockResolvedValueOnce({ id: 'o1', short_id: 'ABC123', status: 'new', total: 30 })
    const onSuccess = vi.fn()
    renderSheet(onSuccess)
    const before = sessionStorage.getItem(STORAGE_KEY)
    await fillAndSubmit()
    await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(1))
    expect(await screen.findByText(/comanda nu s-a trimis/i)).toBeInTheDocument()
    expect(sessionStorage.getItem(STORAGE_KEY)).toBe(before)
    expect(onSuccess).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: /trimite comanda/i }))
    await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(2))
    expect(sentKey(1)).toBe(sentKey(0))
  })

  it('S3 eșec → sheet închis și redeschis → aceeași cheie (miezul FC-01)', async () => {
    createOrderMock.mockRejectedValueOnce(new Error('Failed to fetch'))
    const first = renderSheet()
    await fillAndSubmit()
    await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(1))
    first.unmount()

    createOrderMock.mockResolvedValueOnce({ id: 'o1', short_id: 'ABC123', status: 'new', total: 30 })
    renderSheet()
    await fillAndSubmit()
    await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(2))
    expect(sentKey(1)).toBe(sentKey(0))
  })

  it('S4 succes → onSuccess o dată, cheia din storage e ROTITĂ (≠ cea trimisă)', async () => {
    createOrderMock.mockResolvedValue({ id: 'o1', short_id: 'ABC123', status: 'new', total: 30 })
    const onSuccess = vi.fn()
    renderSheet(onSuccess)
    await fillAndSubmit()
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(onSuccess).toHaveBeenCalledWith('ABC123', '2026-09-07T10:00:00.000Z', 30)
    const after = sessionStorage.getItem(STORAGE_KEY)
    expect(after).toBeTruthy()
    expect(after).not.toBe(sentKey(0))
  })
})

// Lotul C8b: confirmarea ridicării arăta totalul DINAINTEA Happy Hour-ului
// (create_order îl întoarce așa — contract mig 191, HH1), deci „Total de plată
// la ridicare” spunea 30 lei pe o comandă de 27. Mutațiile care pică: onSuccess
// cu `result.total` (SVT6); apel fără `null` ca sesiune sau repetat (SVT6);
// un eșec al citirii care blochează confirmarea în loc să cadă pe totalul
// întors (SVT7). Controlul pozitiv e S4 (fără payload → 30).
describe('PickupCheckoutSheet — totalul confirmat de server (lotul C8b)', () => {
  beforeEach(() => {
    sessionStorage.clear()
    createOrderMock.mockReset()
    createOrderMock.mockResolvedValue({ id: 'o1', short_id: 'ABC123', status: 'new', total: 30 })
  })

  it('SVT6 onSuccess primește totalul de server, dintr-un singur apel fără sesiune', async () => {
    statusMock.mockResolvedValue({
      id: 'o1',
      short_id: 'o1',
      status: 'new',
      total: 27,
      discount_amount: 3,
      created_at: '2026-09-07T09:00:00Z',
    })
    const onSuccess = vi.fn()
    renderSheet(onSuccess)
    await fillAndSubmit()
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(onSuccess).toHaveBeenCalledWith('ABC123', '2026-09-07T10:00:00.000Z', 27)
    expect(statusMock).toHaveBeenCalledTimes(1)
    expect(statusMock).toHaveBeenCalledWith('o1', null)
  })

  it('SVT7 citirea eșuează → confirmarea vine oricum, cu totalul întors', async () => {
    statusMock.mockRejectedValue(new TypeError('Failed to fetch'))
    const onSuccess = vi.fn()
    renderSheet(onSuccess)
    await fillAndSubmit()
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(onSuccess).toHaveBeenCalledWith('ABC123', '2026-09-07T10:00:00.000Z', 30)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

// PH-4: „comanda e gata” (SMS, mig 228) pleacă pe telefonul trimis aici. Forma
// națională a unui număr străin ajungea la un străin din RO; acum pleacă E.164.
describe('PickupCheckoutSheet — telefonul în E.164 (PH-4)', () => {
  const sentPhone = () =>
    (createOrderMock.mock.calls[0]?.[0] as CreateOrderArgs | undefined)?.customer_phone

  beforeEach(() => {
    sessionStorage.clear()
    createOrderMock.mockReset()
    createOrderMock.mockResolvedValue({ id: 'o1', short_id: 'ABC123', status: 'new', total: 30 })
  })

  it('S5 implicitul românesc: 0722000111 → +40722000111', async () => {
    renderSheet()
    await fillAndSubmit()
    await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(1))
    expect(sentPhone()).toBe('+40722000111')
  })

  it('S6 forma cu „00” e deja internațională', async () => {
    renderSheet()
    await fillAndSubmit('0041 79 123 45 67')
    await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(1))
    expect(sentPhone()).toBe('+41791234567')
  })

  it('S7 Italia își păstrează 0-ul', async () => {
    renderSheet()
    await fillAndSubmit('06 1234 5678', '39')
    await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(1))
    expect(sentPhone()).toBe('+390612345678')
  })

  it('S8 un număr inutilizabil nu ajunge la create_order', async () => {
    renderSheet()
    await fillAndSubmit('12345')
    await waitFor(() => {
      expect(screen.getAllByText(/verifică prefixul țării/i).length).toBeGreaterThan(0)
    })
    expect(createOrderMock).not.toHaveBeenCalled()
  })
})

// ux-guest-4 / a11y-guest-cta-white-on-accent: pe auriul implicit din Setări
// albul are 2,66:1. Mutația care pică: `color: '#fff'` readus pe CTA.
describe('PickupCheckoutSheet — text lizibil peste accent', () => {
  it('S9 CTA-ul activ folosește culoarea calculată, nu alb', async () => {
    renderSheet(vi.fn(), '#C8963C')
    const slot = screen.getAllByRole('button').find((b) => /\d{1,2}:\d{2}$/.test(b.textContent ?? ''))
    if (!slot) throw new Error('niciun slot randat')
    await userEvent.click(slot)
    const expected = readableTextOn('#C8963C', PUB.text)
    expect(expected).not.toBe('#FFFFFF')
    const cta = screen.getByRole('button', { name: /trimite comanda/i })
    expect(cta).toBeEnabled()
    expect(cta).toHaveStyle({ color: expected })
  })
})

// ux-guest-5 / a11y-autocomplete: sub 16px Safari pe iOS mărește pagina la
// fiecare focus; etichetele vizibile nu erau legate de câmpuri, iar numele n-avea
// autocomplete. Mutațiile care pică: `fontSize: 14`; `htmlFor` scos;
// `autoComplete` scos de pe nume.
describe('PickupCheckoutSheet — câmpurile formularului', () => {
  it('S10 etichetele numesc câmpurile, cu ≥16px și autocomplete', () => {
    const { container } = renderSheet()
    const name = screen.getByLabelText(/^Nume/)
    expect(name).toHaveAttribute('autocomplete', 'name')
    expect(screen.getByLabelText(/^Telefon/)).toHaveAttribute('autocomplete', 'tel')
    const controls = Array.from(container.querySelectorAll('input, textarea, select')) as HTMLElement[]
    expect(controls.length).toBeGreaterThanOrEqual(3)
    for (const el of controls) {
      expect(parseFloat(el.style.fontSize), el.outerHTML.slice(0, 80)).toBeGreaterThanOrEqual(16)
    }
  })
})

// a11y-reservation-chips-errors (ridicare): slotul ales se vedea doar prin
// culoare, iar eroarea nu era anunțată. Mutațiile care pică: `aria-pressed`
// scos; bifa scoasă; `role="alert"` scos.
describe('PickupCheckoutSheet — selecție și eroare accesibile', () => {
  beforeEach(() => {
    sessionStorage.clear()
    createOrderMock.mockReset()
  })

  it('S11 slotul ales are aria-pressed + bifă; eroarea e role=alert', async () => {
    renderSheet()
    const slots = screen
      .getAllByRole('button')
      .filter((b) => /\d{1,2}:\d{2}$/.test(b.textContent ?? ''))
    expect(slots.length).toBe(2)
    for (const s of slots) expect(s).toHaveAttribute('aria-pressed', 'false')
    await userEvent.click(slots[0]!)
    expect(slots[0]).toHaveAttribute('aria-pressed', 'true')
    expect(slots[0]?.textContent).toContain('✓')
    expect(slots[1]).toHaveAttribute('aria-pressed', 'false')
    // Fără nume → eroare locală, fără server.
    await userEvent.click(screen.getByRole('button', { name: /trimite comanda/i }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(createOrderMock).not.toHaveBeenCalled()
  })
})

// ux-guest-10 (pasul A): pe un local fără `pickup_orders` (Planul 1, downgrade)
// refuzul serverului (hint `plan_upgrade_required`, mig 290) apărea ca
// „Comanda nu s-a trimis. Încearcă din nou." cu butonul de trimitere activ —
// o retrimitere care nu poate reuși. Mutațiile care pică: fallback-ul vechi
// (describeGuestError fără PICKUP_ERROR_OPTS); CTA-ul lăsat după refuz.
describe('PickupCheckoutSheet — refuzul de plan spus pe față', () => {
  beforeEach(() => {
    sessionStorage.clear()
    createOrderMock.mockReset()
  })

  it('S12 refuzul de plan: mesaj de indisponibilitate și „Înapoi la meniu", fără „Trimite"', async () => {
    createOrderMock.mockRejectedValue(
      Object.assign(
        new Error(
          'Comenzile nu sunt disponibile pe planul curent al restaurantului. Funcția cere un plan superior.',
        ),
        { hint: 'plan_upgrade_required', code: '23514' },
      ),
    )
    const onClose = vi.fn()
    renderSheet(vi.fn(), '#c8102e', onClose)
    await fillAndSubmit()
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/ridicare nu sunt disponibile/i)
    expect(alert).not.toHaveTextContent(/încearcă din nou/i)
    expect(screen.queryByRole('button', { name: /trimite comanda/i })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /înapoi la meniu/i }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('S13 control: o eroare de rețea lasă „Trimite" (se poate reîncerca)', async () => {
    createOrderMock.mockRejectedValue(new TypeError('Failed to fetch'))
    renderSheet()
    await fillAndSubmit()
    await screen.findByRole('alert')
    expect(screen.getByRole('button', { name: /trimite comanda/i })).toBeEnabled()
    expect(screen.queryByRole('button', { name: /înapoi la meniu/i })).not.toBeInTheDocument()
  })
})

// Recenzia CodeRabbit pe #414: (1) cheia se rotea ÎNAINTE de citirea totalului
// de server, iar coșul salvat (#396) se golește abia în onSuccess — o
// reîncărcare în timpul citirii reînvia coșul trimis cu o cheie NOUĂ, deci
// retrimiterea crea o comandă DUBLĂ; (2) foaia se putea închide în timpul
// citirii, iar onSuccess-ul întârziat golea coșul umplut între timp.
//   PKW1 cât citirea e în zbor, cheia din storage e TOT cea trimisă; rotația
//        vine odată cu onSuccess. Mutația care pică: rotația mutată înapoi
//        înaintea lui `confirmedOrderTotal`. Control pozitiv: după răspuns
//        cheia e rotită (≠ cea trimisă) și onSuccess vine o dată.
//   PKW2 în timpul citirii, Escape și fundalul NU închid foaia. Mutația care
//        pică: `onClick={onClose}` / Escape necondiționat. Control pozitiv:
//        înainte de trimitere Escape și fundalul închid.
//   PKW3 foaia demontată de PĂRINTE cât create_order e în zbor: serverul a
//        acceptat comanda, deci succesul SE PROPAGĂ (onSuccess o dată, cu
//        totalul întors, fără citirea de server) și cheia se rotește. Mutația
//        care pică: `if (!mountedRef.current) return` după create_order
//        (confirmare pierdută tăcut, iar retrimiterea cu coșul editat era
//        dedup-uită pe comanda veche). Control pozitiv: înaintea răspunsului
//        onSuccess nu a venit.
//   PKW4 cât create_order e în zbor, Escape și fundalul NU închid foaia;
//        după un eșec, închiderea revine. Mutația care pică: blocarea pusă abia
//        DUPĂ create_order (sau fără `finalizingRef = false` în catch → al
//        doilea control). Control pozitiv: înainte de trimitere ambele închid.
//   PKW5 create_order care nu răspunde NICIODATĂ: la plafon (20 s) foaia arată
//        eroarea de REȚEA, închiderea revine, cheia NU se rotește, iar un
//        răspuns întârziat al cererii abandonate nu cheamă onSuccess și nu
//        rotește. Mutațiile care pică: fără plafon (nicio eroare, foaia
//        prizonieră), rotație pe depășire (cheia diferă), răspunsul întârziat
//        propagat (onSuccess), `finalizingRef` nerestabilit (Escape tace).
//        Control pozitiv: la 1 ms ÎNAINTEA plafonului nu e nicio eroare și
//        Escape încă nu închide.
describe('PickupCheckoutSheet — fereastra dintre creare și confirmare (recenzia #414)', () => {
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

  beforeEach(() => {
    sessionStorage.clear()
    createOrderMock.mockReset()
  })

  it('PKW1 cheia se rotește odată cu onSuccess, nu înaintea citirii totalului', async () => {
    createOrderMock.mockResolvedValue({ id: 'o1', short_id: 'ABC123', status: 'new', total: 30 })
    const lookup = deferred<null>()
    statusMock.mockReturnValueOnce(lookup.promise)
    const onSuccess = vi.fn()
    renderSheet(onSuccess)
    await fillAndSubmit()
    await waitFor(() => expect(statusMock).toHaveBeenCalledTimes(1))
    const sent = sentKey(0)
    expect(sent).toBeTruthy()
    // Comanda e creată, citirea e în zbor: o reîncărcare acum găsește coșul
    // salvat lângă cheia CU CARE a plecat.
    expect(sessionStorage.getItem(STORAGE_KEY)).toBe(sent)
    expect(onSuccess).not.toHaveBeenCalled()

    lookup.resolve(null)
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    const after = sessionStorage.getItem(STORAGE_KEY)
    expect(after).toBeTruthy()
    expect(after).not.toBe(sent)
  })

  it('PKW2 în timpul citirii foaia nu se închide; înainte de trimitere, da (control)', async () => {
    const onClose = vi.fn()
    const onSuccess = vi.fn()
    renderSheet(onSuccess, '#c8102e', onClose)
    const backdrop = screen.getByRole('dialog').parentElement
    if (!backdrop) throw new Error('fără fundal')
    // Control pozitiv: înainte de trimitere, ambele căi închid.
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.click(backdrop)
    expect(onClose).toHaveBeenCalledTimes(2)

    createOrderMock.mockResolvedValue({ id: 'o1', short_id: 'ABC123', status: 'new', total: 30 })
    const lookup = deferred<null>()
    statusMock.mockReturnValueOnce(lookup.promise)
    await fillAndSubmit()
    await waitFor(() => expect(statusMock).toHaveBeenCalledTimes(1))
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.click(backdrop)
    expect(onClose).toHaveBeenCalledTimes(2)

    lookup.resolve(null)
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
  })

  it('PKW3 foaia demontată de părinte cât create_order e în zbor → onSuccess tot vine, cheia se rotește', async () => {
    const created = deferred<{ id: string; short_id: string; status: string; total: number }>()
    createOrderMock.mockReturnValueOnce(created.promise)
    const onSuccess = vi.fn()
    const view = renderSheet(onSuccess)
    await fillAndSubmit()
    await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(1))
    const sent = sentKey(0)
    expect(sent).toBeTruthy()
    view.unmount()
    expect(onSuccess).not.toHaveBeenCalled()

    await act(async () => {
      created.resolve({ id: 'o1', short_id: 'ABC123', status: 'new', total: 30 })
      // Un macrotask: toate microtask-urile continuării au rulat.
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(onSuccess).toHaveBeenCalledTimes(1)
    expect(onSuccess.mock.calls[0]?.[0]).toBe('ABC123')
    expect(onSuccess.mock.calls[0]?.[2]).toBe(30)
    // Demontată: fără citirea totalului de server.
    expect(statusMock).not.toHaveBeenCalled()
    const after = sessionStorage.getItem(STORAGE_KEY)
    expect(after).toBeTruthy()
    expect(after).not.toBe(sent)
  })

  it('PKW4 cât create_order e în zbor foaia nu se închide; după eșec, da', async () => {
    const onClose = vi.fn()
    renderSheet(vi.fn(), '#c8102e', onClose)
    const backdrop = screen.getByRole('dialog').parentElement
    if (!backdrop) throw new Error('fără fundal')
    // Control pozitiv: înainte de trimitere, ambele căi închid.
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.click(backdrop)
    expect(onClose).toHaveBeenCalledTimes(2)

    const created = deferred<{ id: string; short_id: string; status: string; total: number }>()
    createOrderMock.mockReturnValueOnce(created.promise.then(() => Promise.reject(new Error('network down'))))
    await fillAndSubmit()
    await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(1))
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.click(backdrop)
    expect(onClose).toHaveBeenCalledTimes(2)

    await act(async () => {
      created.resolve({ id: 'o1', short_id: 'ABC123', status: 'new', total: 30 })
      await new Promise((r) => setTimeout(r, 0))
    })
    await screen.findByRole('alert')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  it('PKW5 create_order agățat → eroare de rețea la plafon, închiderea revine, cheia rămâne; răspunsul întârziat e ignorat', async () => {
    // Ceas fals DE LA randare: plafonul se armează sincron cu create_order.
    // Completarea cu fireEvent (sincron) — userEvent așteaptă pe timere.
    vi.useFakeTimers()
    try {
      const onClose = vi.fn()
      const onSuccess = vi.fn()
      const created = deferred<{ id: string; short_id: string; status: string; total: number }>()
      createOrderMock.mockReturnValueOnce(created.promise)
      renderSheet(onSuccess, '#c8102e', onClose)
      fireEvent.change(screen.getByPlaceholderText('Ion Popescu'), { target: { value: 'Ana Pop' } })
      fireEvent.change(screen.getByPlaceholderText('07XX XXX XXX'), { target: { value: '0722000111' } })
      const slot = screen.getAllByRole('button').find((b) => /^\d{1,2}:\d{2}$/.test(b.textContent ?? ''))
      if (!slot) throw new Error('niciun slot randat')
      fireEvent.click(slot)
      fireEvent.click(screen.getByRole('button', { name: /trimite comanda/i }))
      expect(createOrderMock).toHaveBeenCalledTimes(1)
      const sent = sentKey(0)
      expect(sent).toBeTruthy()

      // Control pozitiv: cu 1 ms înaintea plafonului cererea e încă „în zbor”.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(19_999)
      })
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      fireEvent.keyDown(window, { key: 'Escape' })
      expect(onClose).not.toHaveBeenCalled()

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
      })
      expect(screen.getByRole('alert')).toHaveTextContent(T('ro', 'err_order_not_sent_network'))
      expect(screen.getByRole('button', { name: /trimite comanda/i })).toBeEnabled()
      expect(sessionStorage.getItem(STORAGE_KEY)).toBe(sent)
      fireEvent.keyDown(window, { key: 'Escape' })
      expect(onClose).toHaveBeenCalledTimes(1)

      // Cererea abandonată ajunge totuși: nimic nu se propagă.
      await act(async () => {
        created.resolve({ id: 'o1', short_id: 'ABC123', status: 'new', total: 30 })
        await vi.advanceTimersByTimeAsync(10_000)
      })
      expect(onSuccess).not.toHaveBeenCalled()
      expect(statusMock).not.toHaveBeenCalled()
      expect(sessionStorage.getItem(STORAGE_KEY)).toBe(sent)
      expect(createOrderMock).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

