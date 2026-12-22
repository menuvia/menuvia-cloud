// Teste pe PickupCheckoutSheet — fluxul de bani al comenzii cu ridicare
// (audit v3 FC-01 / RES-24). Cheia de idempotență e SINGURA barieră contra
// comenzii pickup DUBLE la răspuns pierdut: trebuie să fie STABILĂ între
// retrimiteri (inclusiv după închiderea/redeschiderea sheet-ului) și ROTITĂ
// doar pe succes. Înainte de #237 stătea într-un useRef care murea cu sheet-ul.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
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
import { Tf } from '../../lib/guestI18n'
import { guestErrorKey, PICKUP_ERROR_OPTS } from '../../lib/guestErrors'
import { newPickupPendingRecord, resetPickupAttempts, writePickupPending } from '../../lib/pickupPending'

// Lotul C8b: după create_order reușit, sheet-ul cere O DATĂ totalul de server
// (Happy Hour se aplică la COMMIT). Implicit: payload indisponibil → fallback pe
// totalul întors, deci testele existente (S4 = 30) rămân controlul pozitiv.
beforeEach(() => {
  statusMock.mockReset()
  statusMock.mockResolvedValue(null)
})
// Cererile „în zbor” stau într-o hartă la nivel de MODUL (lib/pickupPending):
// un test care lasă create_order agățat ar face ne-finale refuzurile din
// testul următor pe același scope ('demo'). Reset în ambele capete — ordinea
// testelor nu are voie să conteze (recenzia #414, runda 3).
beforeEach(() => {
  resetPickupAttempts()
})
afterEach(() => {
  resetPickupAttempts()
})

const STORAGE_KEY = 'menuvia_idem_pickup:demo'
// Instantaneul trimis cu rezultat necunoscut (lib/pickupPending, recenzia #414).
const PENDING_KEY = 'menuvia_pickup_pending:demo'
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

/** Completarea SINCRONĂ (fireEvent) — sub ceas fals userEvent așteaptă pe timere. */
function fillSync(): void {
  fireEvent.change(screen.getByPlaceholderText('Ion Popescu'), { target: { value: 'Ana Pop' } })
  fireEvent.change(screen.getByPlaceholderText('07XX XXX XXX'), { target: { value: '0722000111' } })
  const slot = screen.getAllByRole('button').find((b) => /^\d{1,2}:\d{2}$/.test(b.textContent ?? ''))
  if (!slot) throw new Error('niciun slot randat')
  fireEvent.click(slot)
}

function sentArgs(callIndex: number): CreateOrderArgs | undefined {
  return createOrderMock.mock.calls[callIndex]?.[0] as CreateOrderArgs | undefined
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

  it('S2 refuz al serverului → eroare afișată, cheia NESCHIMBATĂ, retrimiterea refolosește aceeași cheie', async () => {
    createOrderMock
      .mockRejectedValueOnce(Object.assign(new Error('x'), { hint: 'pickup_time_too_soon', code: 'P0001' }))
      .mockResolvedValueOnce({ id: 'o1', short_id: 'ABC123', status: 'new', total: 30 })
    const onSuccess = vi.fn()
    renderSheet(onSuccess)
    const before = sessionStorage.getItem(STORAGE_KEY)
    await fillAndSubmit()
    await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(sessionStorage.getItem(STORAGE_KEY)).toBe(before)
    // Refuzul e FINAL (prima trimitere): instantaneul se șterge, cheia rămâne.
    expect(sessionStorage.getItem(PENDING_KEY)).toBeNull()
    expect(onSuccess).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: /trimite comanda/i }))
    await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(2))
    expect(sentKey(1)).toBe(sentKey(0))
  })

  it('S3 eșec de rețea → sheet închis și redeschis → „Încearcă din nou” cu aceeași cheie (miezul FC-01)', async () => {
    createOrderMock.mockRejectedValueOnce(new Error('Failed to fetch'))
    const first = renderSheet()
    await fillAndSubmit()
    await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(1))
    await screen.findByText(T('ro', 'pk_unconfirmed'))
    first.unmount()

    createOrderMock.mockResolvedValueOnce({ id: 'o1', short_id: 'ABC123', status: 'new', total: 30 })
    const onSuccess = vi.fn()
    renderSheet(onSuccess)
    // Redeschisă: instantaneul neconfirmat, nu formularul gol.
    expect(screen.getByText(T('ro', 'pk_unconfirmed'))).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: T('ro', 'pk_unconfirmed_retry') }))
    await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(2))
    expect(sentKey(1)).toBe(sentKey(0))
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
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

  it('S13 control: o eroare de rețea lasă o reîncercare (rezultat neconfirmat, nu refuz)', async () => {
    createOrderMock.mockRejectedValue(new TypeError('Failed to fetch'))
    renderSheet()
    await fillAndSubmit()
    await screen.findByRole('group')
    expect(screen.getByRole('button', { name: T('ro', 'pk_unconfirmed_retry') })).toBeEnabled()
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
//        rezultatul NECONFIRMAT (nu „nu s-a trimis” — poate exista), închiderea
//        revine, cheia și instantaneul rămân. Un răspuns întârziat DUPĂ ce
//        oaspetele a închis foaia NU cheamă onSuccess (coșul poate fi deja
//        editat) — doar se scrie în instantaneu (`resolved`); la redeschidere
//        comanda apare cu #id, FĂRĂ alt apel. Mutațiile care pică: fără plafon;
//        textul vechi de rețea; rotație la depășire; onSuccess după demontare;
//        `finalizingRef` nerestabilit. Control pozitiv: la 1 ms ÎNAINTEA
//        plafonului nu e nimic și Escape încă nu închide.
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
    // O eroare fără cod de server e un rezultat NECUNOSCUT (recenzia #414).
    await screen.findByRole('group')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  it('PKW5 create_order agățat → neconfirmat la plafon, închiderea revine; răspunsul întârziat după închidere ajunge în instantaneu, nu în onSuccess', async () => {
    // Ceas fals DE LA randare: plafonul se armează sincron cu create_order.
    // Completarea cu fireEvent (sincron) — userEvent așteaptă pe timere.
    vi.useFakeTimers()
    try {
      const onClose = vi.fn()
      const onSuccess = vi.fn()
      const created = deferred<{ id: string; short_id: string; status: string; total: number }>()
      createOrderMock.mockReturnValueOnce(created.promise)
      const view = renderSheet(onSuccess, '#c8102e', onClose)
      fillSync()
      fireEvent.click(screen.getByRole('button', { name: /trimite comanda/i }))
      expect(createOrderMock).toHaveBeenCalledTimes(1)
      const sent = sentKey(0)
      expect(sent).toBeTruthy()

      // Control pozitiv: cu 1 ms înaintea plafonului cererea e încă „în zbor”.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(19_999)
      })
      expect(screen.queryByText(T('ro', 'pk_unconfirmed'))).not.toBeInTheDocument()
      fireEvent.keyDown(window, { key: 'Escape' })
      expect(onClose).not.toHaveBeenCalled()

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
      })
      expect(screen.getByRole('group')).toHaveTextContent(T('ro', 'pk_unconfirmed'))
      expect(screen.queryByText(T('ro', 'err_order_not_sent_network'))).not.toBeInTheDocument()
      expect(sessionStorage.getItem(STORAGE_KEY)).toBe(sent)
      expect(sessionStorage.getItem(PENDING_KEY)).toBeTruthy()
      fireEvent.keyDown(window, { key: 'Escape' })
      expect(onClose).toHaveBeenCalledTimes(1)
      view.unmount()

      // Cererea abandonată ajunge totuși, cu foaia închisă: nimic nu se propagă.
      await act(async () => {
        created.resolve({ id: 'o1', short_id: 'ABC123', status: 'new', total: 30 })
        await vi.advanceTimersByTimeAsync(10_000)
      })
      expect(onSuccess).not.toHaveBeenCalled()
      expect(sessionStorage.getItem(STORAGE_KEY)).toBe(sent)
      const rec = JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? '{}') as { resolved?: { short_id: string } }
      expect(rec.resolved?.short_id).toBe('ABC123')

      // Redeschisă: comanda apare cu #id, fără alt apel; confirmarea e explicită.
      renderSheet(onSuccess, '#c8102e', onClose)
      expect(screen.getByRole('group')).toHaveTextContent(
        Tf('ro', 'pk_previous_placed', { id: 'ABC123' }),
      )
      expect(createOrderMock).toHaveBeenCalledTimes(1)
      fireEvent.click(screen.getByRole('button', { name: T('ro', 'pk_prev_ok') }))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50)
      })
      expect(onSuccess).toHaveBeenCalledTimes(1)
      expect(onSuccess.mock.calls[0]?.[0]).toBe('ABC123')
      // Ora din confirmare e cea TRIMISĂ (instantaneul), nu câmpul gol de acum.
      expect(onSuccess.mock.calls[0]?.[1]).toBe('2026-09-07T10:00:00.000Z')
      expect(sessionStorage.getItem(STORAGE_KEY)).not.toBe(sent)
      expect(sessionStorage.getItem(PENDING_KEY)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

// Recenzia #414, „retry-to-resolve” (lib/pickupPending). create_order caută
// cheia ÎNAINTEA validărilor și întoarce comanda existentă fără să compare
// conținutul, deci după un rezultat NECUNOSCUT (rețea/plafon) retrimiterea
// pleacă cu INSTANTANEUL și cheia lui, nu cu coșul viu. Mutațiile care pică
// sunt numite pe fiecare test.
describe('PickupCheckoutSheet — rezultatul neconfirmat se rezolvă, nu se ghicește (recenzia #414)', () => {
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
  type Created = { id: string; short_id: string; status: string; total: number }
  const ORDER: Created = { id: 'o1', short_id: 'ABC123', status: 'new', total: 30 }
  const netErr = () => new TypeError('Failed to fetch')
  const bizErr = (hint: string) => Object.assign(new Error('x'), { hint, code: 'P0001' })
  const retryButton = () => screen.getByRole('button', { name: T('ro', 'pk_unconfirmed_retry') })

  function renderWithCart(
    cart: ReturnType<typeof makeCartItem>[],
    onSuccess = vi.fn(),
    onClose: () => void = () => {},
    onStaleMenu?: () => void,
  ) {
    return render(
      <PickupCheckoutSheet
        restaurant={makeRestaurant({ slug: 'demo' })}
        cart={cart}
        cartTotal={30}
        theme={getTheme('cafe')}
        accent="#c8102e"
        PUB={PUB}
        onClose={onClose}
        onSuccess={onSuccess}
        onStaleMenu={onStaleMenu}
      />,
    )
  }

  beforeEach(() => {
    sessionStorage.clear()
    createOrderMock.mockReset()
  })

  // PKW10: un `Failed to fetch` ÎNAINTEA plafonului e la fel de necunoscut ca
  // plafonul (răspuns pierdut după POST). Mutația care pică: o eroare de rețea
  // clasificată ca refuz (textul „nu s-a trimis”, instantaneu șters).
  it('PKW10 eroare de rețea → neconfirmat, niciodată „nu s-a trimis”; închiderea e permisă', async () => {
    createOrderMock.mockRejectedValueOnce(netErr())
    const onClose = vi.fn()
    renderWithCart([makeCartItem()], vi.fn(), onClose)
    await fillAndSubmit()
    expect(await screen.findByRole('group')).toHaveTextContent(T('ro', 'pk_unconfirmed'))
    expect(screen.queryByText(T('ro', 'err_order_not_sent_network'))).not.toBeInTheDocument()
    expect(sessionStorage.getItem(PENDING_KEY)).toBeTruthy()
    expect(sessionStorage.getItem(STORAGE_KEY)).toBe(sentKey(0))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  // PKW12: instantaneul e în storage ÎNAINTE de apel (o reîncărcare în zbor
  // lasă un marcaj onest). Mutația care pică: scrierea după createOrder.
  it('PKW12 instantaneul e scris înaintea lui create_order, cu cheia trimisă', async () => {
    let atCall: string | null = null
    createOrderMock.mockImplementationOnce(async () => {
      atCall = sessionStorage.getItem(PENDING_KEY)
      return ORDER
    })
    renderSheet()
    await fillAndSubmit()
    await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(1))
    expect(atCall).toBeTruthy()
    const rec = JSON.parse(atCall ?? '{}') as { key?: string; sends?: number }
    expect(rec.key).toBe(sentKey(0))
    expect(rec.sends).toBe(1)
  })

  // PKW6: răspunsul întârziat cât foaia e încă deschisă pe ACEEAȘI trimitere
  // e o confirmare normală. Mutațiile care pică: răspunsul ignorat (onSuccess
  // 0); rotație dublă.
  it('PKW6 succes întârziat după plafon, foaia deschisă → onSuccess o dată, cheia rotită o dată', async () => {
    vi.useFakeTimers()
    try {
      const onSuccess = vi.fn()
      const created = deferred<Created>()
      createOrderMock.mockReturnValueOnce(created.promise)
      renderSheet(onSuccess)
      fillSync()
      fireEvent.click(screen.getByRole('button', { name: /trimite comanda/i }))
      const sent = sentKey(0)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000)
      })
      expect(screen.getByRole('group')).toHaveTextContent(T('ro', 'pk_unconfirmed'))
      await act(async () => {
        created.resolve(ORDER)
        await vi.advanceTimersByTimeAsync(50)
      })
      expect(onSuccess).toHaveBeenCalledTimes(1)
      expect(onSuccess.mock.calls[0]?.[0]).toBe('ABC123')
      const after = sessionStorage.getItem(STORAGE_KEY)
      expect(after).toBeTruthy()
      expect(after).not.toBe(sent)
      expect(sessionStorage.getItem(PENDING_KEY)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  // PKW8 (miezul constatării 1): foaia închisă după neconfirmat, coșul EDITAT,
  // redeschisă. „Încearcă din nou” trimite INSTANTANEUL VECHI cu cheia VECHE;
  // comanda găsită se arată cu #id și NU se face nimic automat — nici onSuccess
  // (ar goli coșul editat), nici o comandă nouă. „Păstrează coșul” rotește
  // cheia și abia „Trimite” pleacă, cu cheia NOUĂ și coșul NOU. Mutațiile care
  // pică: coșul viu trimis sub cheia veche; confirmarea automată pe coș
  // schimbat; coșul nou trimis cu cheia veche (rotația scoasă).
  it('PKW8 coș editat după neconfirmat → întâi se rezolvă comanda veche, apoi alegere explicită', async () => {
    createOrderMock.mockRejectedValueOnce(netErr())
    const first = renderWithCart([makeCartItem({ product_id: 'p1' })])
    await fillAndSubmit()
    await screen.findByRole('group')
    first.unmount()

    const lookup = deferred<Created>()
    createOrderMock.mockReturnValueOnce(lookup.promise)
    const onSuccess = vi.fn()
    const onClose = vi.fn()
    renderWithCart([makeCartItem({ product_id: 'p2', product_name_snapshot: 'Ceai' })], onSuccess, onClose)
    await userEvent.click(retryButton())
    await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(2))
    expect(sentKey(1)).toBe(sentKey(0))
    expect(sentArgs(1)?.cart.map((i) => i.product_id)).toEqual(['p1'])
    expect(sentArgs(1)?.customer_phone).toBe(sentArgs(0)?.customer_phone)
    expect(screen.getByRole('group')).toHaveTextContent(T('ro', 'pk_checking_previous'))
    // Fără capcană: închiderea e permisă cât se rezolvă.
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)

    await act(async () => {
      lookup.resolve(ORDER)
      await new Promise((r) => setTimeout(r, 0))
    })
    const panel = screen.getByRole('group')
    expect(panel).toHaveTextContent(Tf('ro', 'pk_previous_placed', { id: 'ABC123' }))
    expect(panel).toHaveTextContent(T('ro', 'pk_prev_question'))
    expect(onSuccess).not.toHaveBeenCalled()
    expect(createOrderMock).toHaveBeenCalledTimes(2)

    await userEvent.click(screen.getByRole('button', { name: T('ro', 'pk_prev_keep_cart') }))
    expect(createOrderMock).toHaveBeenCalledTimes(2)
    expect(onSuccess).not.toHaveBeenCalled()
    const rotated = sessionStorage.getItem(STORAGE_KEY)
    expect(rotated).not.toBe(sentKey(0))
    expect(sessionStorage.getItem(PENDING_KEY)).toBeNull()

    createOrderMock.mockResolvedValueOnce({ id: 'o2', short_id: 'NEW222', status: 'new', total: 12 })
    // Câmpurile sunt precompletate din instantaneu: fireEvent le ÎNLOCUIEȘTE.
    fillSync()
    await userEvent.click(screen.getByRole('button', { name: /trimite comanda/i }))
    await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(3))
    expect(sentKey(2)).toBe(rotated)
    expect(sentArgs(2)?.cart.map((i) => i.product_id)).toEqual(['p2'])
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(onSuccess.mock.calls[0]?.[0]).toBe('NEW222')
  })

  // PKW8b: „Atât — golește coșul” confirmă comanda găsită (o dată), iar cheia
  // se rotește o dată. Mutația care pică: butonul scos / onSuccess cu ora de acum.
  it('PKW8b coș editat, comanda veche plasată → „golește coșul” o confirmă o dată', async () => {
    createOrderMock.mockRejectedValueOnce(netErr())
    const first = renderWithCart([makeCartItem({ product_id: 'p1' })])
    await fillAndSubmit()
    await screen.findByRole('group')
    first.unmount()

    createOrderMock.mockResolvedValueOnce(ORDER)
    const onSuccess = vi.fn()
    renderWithCart([makeCartItem({ product_id: 'p2' })], onSuccess)
    await userEvent.click(retryButton())
    await screen.findByText(T('ro', 'pk_prev_question'))
    await userEvent.click(screen.getByRole('button', { name: T('ro', 'pk_prev_discard_cart') }))
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(onSuccess.mock.calls[0]?.[0]).toBe('ABC123')
    expect(onSuccess.mock.calls[0]?.[1]).toBe('2026-09-07T10:00:00.000Z')
    expect(createOrderMock).toHaveBeenCalledTimes(2)
    expect(sessionStorage.getItem(STORAGE_KEY)).not.toBe(sentKey(0))
  })

  // PKW9: instantaneul vechi e REFUZAT (hint), la peste 60 s de la trimiterea
  // lui → nimic nu s-a plasat sub cheie: instantaneul se șterge, cheia rămâne,
  // iar coșul nou pleacă cu ACEEAȘI cheie. Mutația care pică: rotație pe refuz.
  it('PKW9 instantaneul vechi refuzat definitiv → coșul nou pleacă cu aceeași cheie, fără rotație', async () => {
    vi.useFakeTimers()
    try {
      createOrderMock.mockRejectedValueOnce(netErr())
      const first = renderWithCart([makeCartItem({ product_id: 'p1' })])
      fillSync()
      fireEvent.click(screen.getByRole('button', { name: /trimite comanda/i }))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10)
      })
      expect(screen.getByRole('group')).toBeInTheDocument()
      first.unmount()
      // Dincolo de fereastra în care cererea originală mai poate comite.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(61_000)
      })

      createOrderMock.mockRejectedValueOnce(bizErr('pickup_time_too_soon'))
      renderWithCart([makeCartItem({ product_id: 'p2' })])
      fireEvent.click(retryButton())
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10)
      })
      expect(sessionStorage.getItem(PENDING_KEY)).toBeNull()
      expect(sessionStorage.getItem(STORAGE_KEY)).toBe(sentKey(0))
      expect(screen.getByRole('alert')).toHaveTextContent(T('ro', 'pk_prev_not_placed'))

      createOrderMock.mockResolvedValueOnce(ORDER)
      fillSync()
      fireEvent.click(screen.getByRole('button', { name: /trimite comanda/i }))
      expect(createOrderMock).toHaveBeenCalledTimes(3)
      expect(sentKey(2)).toBe(sentKey(0))
      expect(sentArgs(2)?.cart.map((i) => i.product_id)).toEqual(['p2'])
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50)
      })
    } finally {
      vi.useRealTimers()
    }
  })

  // PP5: refuzul unei RETRIMITERI în fereastra de 60 s (cererea originală
  // poate încă comite) NU e final. Mutația care pică: orice refuz tratat ca
  // final (instantaneu șters → coșul nou sub cheia veche → comanda veche).
  it('PP5 refuz la retrimitere în fereastra de grație → rămâne neconfirmat, instantaneul stă', async () => {
    createOrderMock.mockRejectedValueOnce(netErr()).mockRejectedValueOnce(bizErr('pickup_time_too_soon'))
    renderSheet()
    await fillAndSubmit()
    await screen.findByRole('group')
    await userEvent.click(retryButton())
    await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(retryButton()).toBeEnabled())
    expect(screen.getByRole('group')).toHaveTextContent(T('ro', 'pk_unconfirmed'))
    expect(sessionStorage.getItem(PENDING_KEY)).toBeTruthy()
  })

  // PKW13: cheia a produs o comandă ANULATĂ (janitor 288 / personal) → cheie
  // nouă, mesaj cu #id, înapoi la formular. Mutația care pică: fără rotație.
  it('PKW13 comanda veche anulată → cheie nouă și mesaj, formularul revine', async () => {
    createOrderMock
      .mockRejectedValueOnce(netErr())
      .mockResolvedValueOnce({ ...ORDER, status: 'cancelled' })
    const onSuccess = vi.fn()
    renderSheet(onSuccess)
    await fillAndSubmit()
    await screen.findByRole('group')
    await userEvent.click(retryButton())
    expect(await screen.findByRole('alert')).toHaveTextContent(Tf('ro', 'pk_prev_cancelled', { id: 'ABC123' }))
    expect(sessionStorage.getItem(STORAGE_KEY)).not.toBe(sentKey(0))
    expect(sessionStorage.getItem(PENDING_KEY)).toBeNull()
    expect(screen.getByRole('button', { name: /trimite comanda/i })).toBeInTheDocument()
    expect(onSuccess).not.toHaveBeenCalled()
  })

  // PKW14 (recenzia #414, runda 3): instantaneu NErezolvat mai vechi de 6 h
  // → NU se aruncă și cheia NU se rotește (o rotație oarbă lăsa coșul salvat
  // retrimisibil sub o cheie nouă = comandă DUBLĂ dacă prima ajunsese). Foaia
  // arată starea neconfirmată, iar „Încearcă din nou” întreabă SERVERUL cu
  // cheia veche — care găsește comanda. Mutațiile care pică: aruncarea la
  // expirare (formularul gol, cheie nouă); retrimiterea cu cheie nouă.
  it('PKW14 instantaneu vechi nerezolvat → neconfirmat, aceeași cheie, serverul rezolvă', async () => {
    vi.useFakeTimers()
    try {
      createOrderMock.mockRejectedValueOnce(netErr())
      const first = renderSheet()
      fillSync()
      fireEvent.click(screen.getByRole('button', { name: /trimite comanda/i }))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10)
      })
      first.unmount()
      vi.setSystemTime(Date.now() + 6 * 60 * 60 * 1000 + 1)
      const onSuccess = vi.fn()
      renderSheet(onSuccess)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(sessionStorage.getItem(PENDING_KEY)).toBeTruthy()
      expect(sessionStorage.getItem(STORAGE_KEY)).toBe(sentKey(0))
      expect(screen.getByRole('group')).toHaveTextContent(T('ro', 'pk_unconfirmed'))
      expect(screen.queryByRole('button', { name: /trimite comanda/i })).not.toBeInTheDocument()

      createOrderMock.mockResolvedValueOnce(ORDER)
      fireEvent.click(retryButton())
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50)
      })
      expect(sentKey(1)).toBe(sentKey(0))
      expect(onSuccess).toHaveBeenCalledTimes(1)
      expect(onSuccess.mock.calls[0]?.[0]).toBe('ABC123')
    } finally {
      vi.useRealTimers()
    }
  })

  // PKW14b: instantaneu vechi DEJA rezolvat (comanda găsită) → nu se aruncă:
  // foaia arată comanda cu #id și, fiind veche, oferă și o comandă NOUĂ cu
  // același coș (altfel oaspetele n-ar mai putea recomanda aceleași produse).
  // Mutațiile care pică: aruncarea la expirare (comanda tăcută + cheia
  // rotită orb); fără oferta de comandă nouă pe coș identic.
  it('PKW14b instantaneu vechi rezolvat → comanda găsită, cu alegere explicită', async () => {
    const cart = [makeCartItem({ quantity: 1 })]
    sessionStorage.setItem(STORAGE_KEY, 'k-old')
    const old = Date.now() - 7 * 60 * 60 * 1000
    writePickupPending('demo', {
      ...newPickupPendingRecord(
        'k-old',
        { cart, pickup_time: '2026-09-07T10:00:00.000Z', customer_name: 'Ana Pop', customer_phone: '+40722000111' },
        old,
      ),
      sends: 1,
      resolved: { id: 'o1', short_id: 'ABC123', status: 'new', total: 30 },
    })
    const onSuccess = vi.fn()
    renderWithCart(cart, onSuccess)
    expect(screen.getByRole('group')).toHaveTextContent(Tf('ro', 'pk_previous_placed', { id: 'ABC123' }))
    expect(sessionStorage.getItem(STORAGE_KEY)).toBe('k-old')
    expect(sessionStorage.getItem(PENDING_KEY)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: T('ro', 'pk_prev_keep_cart') }))
    expect(sessionStorage.getItem(STORAGE_KEY)).not.toBe('k-old')
    expect(sessionStorage.getItem(PENDING_KEY)).toBeNull()
    expect(screen.getByRole('button', { name: /trimite comanda/i })).toBeInTheDocument()
    expect(onSuccess).not.toHaveBeenCalled()
    expect(createOrderMock).not.toHaveBeenCalled()
  })

  // PKW20 (recenzia #414, runda 4): `resolved` e starea de ATUNCI. Comanda
  // găsită, redeschisă după 12 h+, a putut fi anulată de janitorul 288: la
  // montare starea de ACUM se citește (read-only, fără create_order) și
  // anularea înlocuiește „comanda #X a fost plasată”. Mutația care pică:
  // fără verificarea la montare (foaia arată „plasată”).
  function seedResolved(ageMs: number, cart = [makeCartItem({ quantity: 1 })]) {
    sessionStorage.setItem(STORAGE_KEY, 'k-old')
    writePickupPending('demo', {
      ...newPickupPendingRecord(
        'k-old',
        { cart, pickup_time: '2026-09-07T10:00:00.000Z', customer_name: 'Ana Pop', customer_phone: '+40722000111' },
        Date.now() - ageMs,
      ),
      sends: 1,
      resolved: { id: 'o1', short_id: 'ABC123', status: 'new', total: 30 },
    })
    return cart
  }
  const H = 60 * 60 * 1000

  it('PKW20 rezolvat vechi, anulat între timp → la montare: anulată, cheie nouă, fără onSuccess', async () => {
    const cart = seedResolved(13 * H)
    statusMock.mockResolvedValue({ id: 'o1', status: 'cancelled', total: 30, created_at: '' })
    const onSuccess = vi.fn()
    renderWithCart(cart, onSuccess)
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(Tf('ro', 'pk_prev_cancelled', { id: 'ABC123' })),
    )
    expect(statusMock).toHaveBeenCalledWith('o1', null)
    // Caseta comenzii găsite a dispărut, formularul a revenit. NU
    // `queryByRole('group')` gol: grila sloturilor e și ea un `group`
    // (S11) — aserția aceea pica exact când foaia se purta corect (CI pe
    // 0f85a059). Singurul grup rămas e cel al sloturilor.
    expect(screen.queryByText(Tf('ro', 'pk_previous_placed', { id: 'ABC123' }))).toBeNull()
    const groups = screen.getAllByRole('group')
    expect(groups).toHaveLength(1)
    expect(groups[0]?.querySelector('[aria-pressed]')).not.toBeNull()
    expect(sessionStorage.getItem(STORAGE_KEY)).not.toBe('k-old')
    expect(sessionStorage.getItem(PENDING_KEY)).toBeNull()
    expect(screen.getByRole('button', { name: /trimite comanda/i })).toBeInTheDocument()
    expect(onSuccess).not.toHaveBeenCalled()
    expect(createOrderMock).not.toHaveBeenCalled()
  })

  // PKW21: anularea ajunge DUPĂ montare (citirea de la montare a văzut-o
  // activă / a eșuat) — butonul de confirmare re-verifică și nu dă onSuccess.
  // Instantaneul e vechi, deci butonul principal e „golește coșul”.
  // Mutația care pică: butonul confirmă starea salvată.
  it('PKW21 „Vezi confirmarea” re-verifică: anulată acum → fără onSuccess, coșul rămâne', async () => {
    const cart = seedResolved(13 * H)
    statusMock.mockResolvedValueOnce({ id: 'o1', status: 'new', total: 30, created_at: '' })
    statusMock.mockResolvedValueOnce({ id: 'o1', status: 'cancelled', total: 30, created_at: '' })
    const onSuccess = vi.fn()
    renderWithCart(cart, onSuccess)
    await waitFor(() => expect(statusMock).toHaveBeenCalledTimes(1))
    await userEvent.click(screen.getByRole('button', { name: T('ro', 'pk_prev_discard_cart') }))
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(Tf('ro', 'pk_prev_cancelled', { id: 'ABC123' })),
    )
    expect(onSuccess).not.toHaveBeenCalled()
    expect(sessionStorage.getItem(STORAGE_KEY)).not.toBe('k-old')
    expect(sessionStorage.getItem(PENDING_KEY)).toBeNull()
    expect(createOrderMock).not.toHaveBeenCalled()
  })

  // PKW22: starea de acum NECUNOSCUTĂ pe un instantaneu vechi → nicio
  // confirmare oarbă, nimic rotit/șters, foaia se poate închide; când citirea
  // revine, confirmarea vine cu totalul de server. Control (PKW22b): pe un
  // instantaneu RECENT o citire eșuată confirmă ca înainte (PKW5).
  it('PKW22 rezolvat vechi, citirea eșuează → fără confirmare oarbă; reîncercat → confirmat', async () => {
    const cart = seedResolved(13 * H)
    const onSuccess = vi.fn()
    const onClose = vi.fn()
    renderWithCart(cart, onSuccess, onClose)
    await waitFor(() => expect(statusMock).toHaveBeenCalledTimes(1))
    await userEvent.click(screen.getByRole('button', { name: T('ro', 'pk_prev_discard_cart') }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(T('ro', 'err_network')))
    expect(onSuccess).not.toHaveBeenCalled()
    expect(sessionStorage.getItem(STORAGE_KEY)).toBe('k-old')
    expect(sessionStorage.getItem(PENDING_KEY)).toBeTruthy()
    expect(screen.getByRole('group')).toHaveTextContent(Tf('ro', 'pk_previous_placed', { id: 'ABC123' }))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)

    statusMock.mockResolvedValueOnce({ id: 'o1', status: 'ready', total: 27, created_at: '' })
    await userEvent.click(screen.getByRole('button', { name: T('ro', 'pk_prev_discard_cart') }))
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(onSuccess.mock.calls[0]?.[2]).toBe(27)
    expect(sessionStorage.getItem(STORAGE_KEY)).not.toBe('k-old')
    expect(sessionStorage.getItem(PENDING_KEY)).toBeNull()
    expect(createOrderMock).not.toHaveBeenCalled()
  })

  it('PKW22b control: rezolvat recent, citirea eșuează → confirmat cu totalul salvat', async () => {
    const cart = seedResolved(10 * 60 * 1000)
    const onSuccess = vi.fn()
    renderWithCart(cart, onSuccess)
    await userEvent.click(screen.getByRole('button', { name: T('ro', 'pk_prev_ok') }))
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(onSuccess.mock.calls[0]?.[0]).toBe('ABC123')
    expect(onSuccess.mock.calls[0]?.[2]).toBe(30)
  })

  // PKW15 (recenzia #414, runda 3): create_order AGĂȚAT, apoi un refuz al
  // retrimiterii. Cât originalul poate încă comite, refuzul e ne-final — dar
  // MOTIVUL serverului se spune; după fereastra de grație (marcajul „în zbor”
  // e plafonat) refuzul următor e final și formularul revine, cu aceeași cheie.
  // Mutațiile care pică: contorul în zbor neplafonat (bucla „neconfirmat” până
  // la reîncărcare); motivul serverului înghițit pe ramura ne-finală.
  it('PKW15 original agățat + refuz → motivul spus, apoi final după grație', async () => {
    vi.useFakeTimers()
    try {
      createOrderMock.mockReturnValueOnce(new Promise<Created>(() => undefined))
      renderSheet()
      fillSync()
      fireEvent.click(screen.getByRole('button', { name: /trimite comanda/i }))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000)
      })
      expect(screen.getByRole('group')).toHaveTextContent(T('ro', 'pk_unconfirmed'))

      const tooSoon = bizErr('pickup_time_too_soon')
      const reason = T('ro', guestErrorKey(tooSoon, PICKUP_ERROR_OPTS))
      createOrderMock.mockRejectedValueOnce(tooSoon)
      fireEvent.click(retryButton())
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10)
      })
      expect(screen.getByRole('group')).toHaveTextContent(T('ro', 'pk_unconfirmed'))
      expect(screen.getByRole('alert')).toHaveTextContent(reason)
      expect(sessionStorage.getItem(PENDING_KEY)).toBeTruthy()

      await act(async () => {
        await vi.advanceTimersByTimeAsync(61_000)
      })
      createOrderMock.mockRejectedValueOnce(bizErr('pickup_time_too_soon'))
      fireEvent.click(retryButton())
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10)
      })
      expect(createOrderMock).toHaveBeenCalledTimes(3)
      expect(sessionStorage.getItem(PENDING_KEY)).toBeNull()
      expect(sessionStorage.getItem(STORAGE_KEY)).toBe(sentKey(0))
      expect(screen.getByRole('button', { name: /trimite comanda/i })).toBeInTheDocument()
      expect(screen.getByRole('alert')).toHaveTextContent(reason)
    } finally {
      vi.useRealTimers()
    }
  })

  // PKW16: refuz NE-final cu hint de meniu vechi (produs epuizat) → meniul se
  // reîmprospătează și motivul se spune, iar instantaneul RĂMÂNE. Mutația care
  // pică: onStaleMenu chemat doar pe ramura finală (lotul O4a pierdut).
  it('PKW16 refuz ne-final de meniu vechi → onStaleMenu + motivul, instantaneul stă', async () => {
    const soldOut = bizErr('product_sold_out')
    createOrderMock.mockRejectedValueOnce(netErr()).mockRejectedValueOnce(soldOut)
    const onStaleMenu = vi.fn()
    renderWithCart([makeCartItem()], vi.fn(), () => {}, onStaleMenu)
    await fillAndSubmit()
    await screen.findByRole('group')
    await userEvent.click(retryButton())
    await waitFor(() => expect(onStaleMenu).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('alert')).toHaveTextContent(T('ro', guestErrorKey(soldOut, PICKUP_ERROR_OPTS)))
    expect(screen.getByRole('group')).toHaveTextContent(T('ro', 'pk_unconfirmed'))
    expect(sessionStorage.getItem(PENDING_KEY)).toBeTruthy()
  })

  // PKW17: retrimiterea instantaneului NESCHIMBAT în zbor spune „confirmăm”,
  // nu „încearcă din nou” (cu butonul deja inactiv). Mutația care pică:
  // mesajul vechi pe faza `resolving` cu coș neschimbat.
  it('PKW17 retrimiterea în zbor, coș neschimbat → „confirmăm comanda”', async () => {
    const lookup = deferred<Created>()
    createOrderMock.mockRejectedValueOnce(netErr()).mockReturnValueOnce(lookup.promise)
    renderSheet()
    await fillAndSubmit()
    await screen.findByRole('group')
    await userEvent.click(retryButton())
    await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(2))
    const panel = screen.getByRole('group')
    expect(panel).toHaveTextContent(T('ro', 'pk_confirming'))
    expect(panel).not.toHaveTextContent(T('ro', 'pk_unconfirmed'))
    await act(async () => {
      lookup.resolve(ORDER)
      await new Promise((r) => setTimeout(r, 0))
    })
  })

  // PKW18: caseta neconfirmată NU arată un „Total” — suma din telefon e
  // dinaintea Happy Hour (aplicat la COMMIT) și comanda nu e confirmată.
  // Mutația care pică: linia de total readusă.
  it('PKW18 caseta neconfirmată nu arată totalul din telefon', async () => {
    createOrderMock.mockRejectedValueOnce(netErr())
    renderSheet()
    await fillAndSubmit()
    const panel = await screen.findByRole('group')
    expect(panel).toHaveTextContent('Cafea')
    expect(panel).not.toHaveTextContent(T('ro', 'total'))
  })

  // PKW19 (a11y): focusul intră în casetă când apare și la fiecare schimbare a
  // ei (butonul apăsat dispare/devine inactiv — altfel focusul cădea pe body).
  // Mutația care pică: efectul de focus scos.
  it('PKW19 focusul intră în casetă la fiecare schimbare', async () => {
    const lookup = deferred<Created>()
    createOrderMock.mockRejectedValueOnce(netErr()).mockReturnValueOnce(lookup.promise)
    renderWithCart([makeCartItem({ product_id: 'p1' })])
    await fillAndSubmit()
    const panel = await screen.findByRole('group')
    await waitFor(() => expect(document.activeElement).toBe(panel))
    await userEvent.click(retryButton())
    await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('group')))
    await act(async () => {
      lookup.resolve(ORDER)
      await new Promise((r) => setTimeout(r, 0))
    })
  })

  // PKW11: plafonul nu supraviețuiește foii. Se urmărește EXACT timerul de
  // 20 s (nu numărul total de timere: React și alte efecte își programează
  // propriile timere, iar `getTimerCount() === 0` pica fără legătură cu
  // plafonul — CI pe d7bc7dc8). Mutația care pică: cleanup-ul fără
  // clearTimeout (timerul plafonului rămâne armat după demontare).
  it('PKW11 demontarea curăță plafonul', async () => {
    vi.useFakeTimers()
    const setSpy = vi.spyOn(globalThis, 'setTimeout')
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout')
    try {
      const created = deferred<Created>()
      createOrderMock.mockReturnValueOnce(created.promise)
      const view = renderSheet()
      fillSync()
      fireEvent.click(screen.getByRole('button', { name: /trimite comanda/i }))
      const idx = setSpy.mock.calls.findIndex((c) => c[1] === 20_000)
      expect(idx).toBeGreaterThanOrEqual(0)
      const ceilingId: unknown = setSpy.mock.results[idx]?.value
      expect(clearSpy.mock.calls.some((c) => c[0] === ceilingId)).toBe(false)
      view.unmount()
      expect(clearSpy.mock.calls.some((c) => c[0] === ceilingId)).toBe(true)
      await act(async () => {
        created.resolve(ORDER)
        await vi.advanceTimersByTimeAsync(0)
      })
    } finally {
      setSpy.mockRestore()
      clearSpy.mockRestore()
      vi.useRealTimers()
    }
  })

  // PKW7 (recenzia #414, runda 5): o RETRIMITERE pornită de oaspete ține
  // închiderea blocată ca prima trimitere. Înainte închiderea era permisă, iar
  // comanda găsită după închidere ajungea doar în store — oaspetele n-o mai
  // vedea, cu coșul încă plin. Demontată de PĂRINTE în timpul retrimiterii,
  // succesul se propagă (calea PKW3). Mutația care pică: retryPending fără
  // `finalizingRef.current = true` (Escape/fundalul închid; fără onSuccess).
  it('PKW7 retrimiterea blochează închiderea; demontată de părinte → succesul se propagă', async () => {
    const lookup = deferred<Created>()
    createOrderMock.mockRejectedValueOnce(netErr()).mockReturnValueOnce(lookup.promise)
    const onSuccess = vi.fn()
    const onClose = vi.fn()
    const view = renderSheet(onSuccess, '#c8102e', onClose)
    await fillAndSubmit()
    await screen.findByRole('group')
    // Control pozitiv: în starea neconfirmată închiderea e permisă.
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    await userEvent.click(retryButton())
    await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(2))
    const backdrop = screen.getByRole('dialog').parentElement
    if (!backdrop) throw new Error('fără fundal')
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.click(backdrop)
    expect(onClose).toHaveBeenCalledTimes(1)
    view.unmount()
    await act(async () => {
      lookup.resolve(ORDER)
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(onSuccess).toHaveBeenCalledTimes(1)
    expect(onSuccess.mock.calls[0]?.[0]).toBe('ABC123')
    expect(sessionStorage.getItem(STORAGE_KEY)).not.toBe(sentKey(0))
    expect(sessionStorage.getItem(PENDING_KEY)).toBeNull()
  })

  // PKW7b: blocarea e mărginită de ACELAȘI plafon ca prima trimitere — o
  // retrimitere agățată nu ține oaspetele captiv. Mutațiile care pică: fără
  // blocare (Escape închide la 19 s); blocarea fără ieșire la plafon.
  it('PKW7b retrimiterea agățată → închiderea revine la plafon', async () => {
    vi.useFakeTimers()
    try {
      createOrderMock
        .mockRejectedValueOnce(netErr())
        .mockReturnValueOnce(new Promise<Created>(() => undefined))
      const onClose = vi.fn()
      renderSheet(vi.fn(), '#c8102e', onClose)
      fillSync()
      fireEvent.click(screen.getByRole('button', { name: /trimite comanda/i }))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10)
      })
      fireEvent.click(retryButton())
      expect(createOrderMock).toHaveBeenCalledTimes(2)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(19_000)
      })
      fireEvent.keyDown(window, { key: 'Escape' })
      expect(onClose).not.toHaveBeenCalled()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000)
      })
      expect(screen.getByRole('group')).toHaveTextContent(T('ro', 'pk_unconfirmed'))
      fireEvent.keyDown(window, { key: 'Escape' })
      expect(onClose).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  // PKW23 (recenzia #414, runda 5): grația unui refuz se măsoară de la ultima
  // trimitere FĂRĂ răspuns de server, nu de la ultima trimitere. Aici prima
  // (t0) e agățată, a doua (t0+20 s) primește un refuz; a treia, la t0+61 s,
  // e refuzată FINAL — a doua nu mai poate comite. Mutațiile care pică:
  // liniștea de la `lastSentAt` (a doua prelungea grația până la t0+80 s);
  // fără markPickupAttemptAnswered.
  it('PKW23 o retrimitere refuzată nu prelungește fereastra de grație', async () => {
    vi.useFakeTimers()
    try {
      createOrderMock.mockReturnValueOnce(new Promise<Created>(() => undefined))
      renderSheet()
      fillSync()
      fireEvent.click(screen.getByRole('button', { name: /trimite comanda/i }))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000)
      })
      expect(screen.getByRole('group')).toHaveTextContent(T('ro', 'pk_unconfirmed'))

      createOrderMock.mockRejectedValueOnce(bizErr('pickup_time_too_soon'))
      fireEvent.click(retryButton())
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10)
      })
      // Control: prima e încă în fereastră → refuzul nu e final.
      expect(screen.getByRole('group')).toHaveTextContent(T('ro', 'pk_unconfirmed'))
      expect(sessionStorage.getItem(PENDING_KEY)).toBeTruthy()

      await act(async () => {
        await vi.advanceTimersByTimeAsync(41_000)
      })
      createOrderMock.mockRejectedValueOnce(bizErr('pickup_time_too_soon'))
      fireEvent.click(retryButton())
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10)
      })
      expect(createOrderMock).toHaveBeenCalledTimes(3)
      expect(sessionStorage.getItem(PENDING_KEY)).toBeNull()
      expect(sessionStorage.getItem(STORAGE_KEY)).toBe(sentKey(0))
      expect(screen.getByRole('button', { name: /trimite comanda/i })).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  // PKW3b (recenzia #414, runda 3): demontată de PĂRINTE în timpul primei
  // trimiteri, răspunsul vine DUPĂ plafon (21 s+) → succesul tot se propagă
  // (onSuccess o dată, cheia rotită, instantaneul șters). Termenul de
  // dinainte lăsa comanda plasată TĂCUT, cu coșul retrimisibil, iar cu
  // ridicarea stinsă foaia nici nu se mai putea redeschide. Mutația care
  // pică: termenul `Date.now() <= deadline` readus.
  it('PKW3b demontată de părinte, răspuns după plafon → onSuccess tot vine', async () => {
    vi.useFakeTimers()
    try {
      const created = deferred<Created>()
      createOrderMock.mockReturnValueOnce(created.promise)
      const onSuccess = vi.fn()
      const view = renderSheet(onSuccess)
      fillSync()
      fireEvent.click(screen.getByRole('button', { name: /trimite comanda/i }))
      view.unmount()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(25_000)
      })
      expect(onSuccess).not.toHaveBeenCalled()
      await act(async () => {
        created.resolve(ORDER)
        await vi.advanceTimersByTimeAsync(10)
      })
      expect(onSuccess).toHaveBeenCalledTimes(1)
      expect(onSuccess.mock.calls[0]?.[0]).toBe('ABC123')
      expect(sessionStorage.getItem(STORAGE_KEY)).not.toBe(sentKey(0))
      expect(sessionStorage.getItem(PENDING_KEY)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  // PKA6: control pozitiv pentru PKW8 — fără instantaneu, un coș oarecare
  // pleacă direct (altfel PKW8 ar trece și pe un submit stricat).
  it('PKA6 fără instantaneu, trimiterea pleacă direct cu coșul de acum', async () => {
    createOrderMock.mockResolvedValueOnce(ORDER)
    const onSuccess = vi.fn()
    renderWithCart([makeCartItem({ product_id: 'p9' })], onSuccess)
    await fillAndSubmit()
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(createOrderMock).toHaveBeenCalledTimes(1)
    expect(sentArgs(0)?.cart.map((i) => i.product_id)).toEqual(['p9'])
  })

  // PKP1: prefixele de storage sunt CONTRACT (o schimbare orfanează cheile
  // clienților aflați în mijlocul unei comenzi → retrimitere cu cheie nouă =
  // comandă DUBLĂ; tiparul Q10). Mutația care pică: orice prefix nou.
  it('PKP1 prefixele rămân exact menuvia_idem_pickup: și menuvia_pickup_pending:', async () => {
    createOrderMock.mockRejectedValueOnce(netErr())
    renderSheet()
    await fillAndSubmit()
    await screen.findByRole('group')
    const keys: string[] = []
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i)
      if (k != null) keys.push(k)
    }
    keys.sort()
    expect(keys).toEqual(['menuvia_idem_pickup:demo', 'menuvia_pickup_pending:demo'])
  })
})
