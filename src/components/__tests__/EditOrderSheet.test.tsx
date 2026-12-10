// Teste pe EditOrderSheet — editarea unei comenzi existente (flux de bani):
//   - payload-ul RPC: option_ids + baselineTotal (optimistic lock, mig 146+)
//   - refetch-ul la deschidere actualizează baseline-ul, dar NU suprascrie
//     un coș deja editat (dirtyRef)
//   - guard-uri: coș gol / produs orfan → save blocat, RPC neapelat
//   - EO1/EO2/EO3: deschiderea selectorului reface disponibilitatea (mig 313)
//   - ES1–ES3 (lotul O3b, mig 320): fiecare linie existentă pleacă cu
//     `source_item_id` și cu extra-urile EI (nu ghicite de server după produs);
//     o linie nouă cu extra_ids; unitățile adăugate se arată la prețul de azi
//   - CS1–CS5 (lotul C3d, mig 341): pe o comandă SERVITĂ nu se adaugă produse —
//     „+ Adaugă produs” devine „+ Rundă nouă la masă”, „+” nu trece de
//     cantitatea veche, scăderea se salvează, refuzul serverului e tradus
//   - CS6: comanda servită din SESIUNEA de masă (QR) e scutită, ca pe server —
//     runda de ospătar n-ar purta session_id și ar ieși din nota mesei
//   - CSO1/CSO2 (recenzia CodeRabbit pe #435): overlay-urile deschise se închid
//     când comanda devine servită; un refuz `product_sold_out` pe un produs
//     numit „Rundă nouă” NU trece foaia în modul servit
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const { updateOrderItemsMock, fetchOrderByIdMock, fetchMenuMock } = vi.hoisted(() => ({
  updateOrderItemsMock: vi.fn(),
  fetchOrderByIdMock: vi.fn(),
  fetchMenuMock: vi.fn(),
}))

vi.mock('../../lib/orders', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/orders')>()
  return {
    ...actual,
    updateOrderItems: updateOrderItemsMock,
    fetchOrderById: fetchOrderByIdMock,
  }
})
vi.mock('../../lib/qr', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/qr')>()
  return { ...actual, fetchMenuForRestaurant: fetchMenuMock }
})

import EditOrderSheet from '../EditOrderSheet'
import { makeOrder, makeOrderItem, makeCategory, makeProduct } from './fixtures'

const MENU = [
  makeCategory({ id: 'c1', name: 'Supe', products: [makeProduct({ id: 'p1', name: 'Ciorbă' })] }),
]

function baseOrder() {
  return makeOrder({
    id: 'o1',
    total: 20,
    order_items: [
      makeOrderItem({
        id: 'it1',
        product_id: 'p1',
        product_name_snapshot: 'Ciorbă',
        unit_price_snapshot: 10,
        quantity: 2,
        item_total: 20,
        selected_modifiers: [
          {
            group_id: 'g1',
            group_name: 'Pâine',
            option_id: 'op-paine',
            option_name: 'Cu pâine',
            price_delta: 0,
          },
        ],
      }),
    ],
  })
}

describe('EditOrderSheet — editarea comenzii (bani + optimistic lock)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fetchMenuMock.mockResolvedValue(MENU)
    // Default: refetch-ul întoarce exact aceeași stare (fără edit concurent).
    fetchOrderByIdMock.mockResolvedValue(baseOrder())
    updateOrderItemsMock.mockResolvedValue({
      id: 'o1',
      total: 30,
      discount_amount: 0,
      items_count: 1,
    })
  })

  it('salvarea trimite option_ids + baselineTotal către update_order_items', async () => {
    const user = userEvent.setup()
    const onSaved = vi.fn()

    render(<EditOrderSheet order={baseOrder()} onClose={vi.fn()} onSaved={onSaved} />)

    // +1 la cantitate, apoi salvează.
    await user.click(screen.getByRole('button', { name: '+' }))
    await user.click(screen.getByRole('button', { name: /salvează/i }))

    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
    expect(updateOrderItemsMock).toHaveBeenCalledTimes(1)
    const [orderId, items, baseline] = updateOrderItemsMock.mock.calls[0]
    expect(orderId).toBe('o1')
    // Lotul O3b: linia existentă pleacă cu sursa ei și cu extra-urile EI.
    expect(items).toEqual([
      {
        product_id: 'p1',
        quantity: 3,
        option_ids: ['op-paine'],
        notes: null,
        source_item_id: 'it1',
        extra_ids: [],
      },
    ])
    // Baseline-ul de optimistic lock = totalul pe care s-a bazat editarea.
    expect(baseline).toBe(20)
  })

  it('refetch-ul la deschidere actualizează baseline-ul când comanda s-a schimbat între timp', async () => {
    const user = userEvent.setup()
    // Alt ospătar a modificat comanda: total 25, qty 3 (utilizatorul nostru
    // n-a apucat să editeze → snapshot-ul proaspăt se aplică).
    const fresh = baseOrder()
    fresh.total = 25
    fresh.order_items[0].quantity = 3
    fetchOrderByIdMock.mockResolvedValue(fresh)

    render(<EditOrderSheet order={baseOrder()} onClose={vi.fn()} onSaved={vi.fn()} />)

    // Așteaptă aplicarea refetch-ului (qty 3 vizibil în stepper).
    await screen.findByText('3')
    await user.click(screen.getByRole('button', { name: /salvează/i }))

    await waitFor(() => expect(updateOrderItemsMock).toHaveBeenCalledTimes(1))
    const [, items, baseline] = updateOrderItemsMock.mock.calls[0]
    expect(items[0].quantity).toBe(3)
    expect(baseline).toBe(25)
  })

  it('coșul deja editat NU e suprascris de refetch (dirty guard)', async () => {
    const user = userEvent.setup()
    // Refetch-ul e ținut în aer până DUPĂ ce userul editează.
    let resolveFresh: (o: ReturnType<typeof baseOrder>) => void = () => {}
    fetchOrderByIdMock.mockReturnValue(
      new Promise((resolve) => {
        resolveFresh = resolve
      }),
    )

    render(<EditOrderSheet order={baseOrder()} onClose={vi.fn()} onSaved={vi.fn()} />)

    // Userul editează întâi (qty 2 → 3)...
    await user.click(screen.getByRole('button', { name: '+' }))
    expect(screen.getByText('3')).toBeInTheDocument()

    // ...apoi sosește refetch-ul cu qty 5 — trebuie IGNORAT (munca userului primează).
    const fresh = baseOrder()
    fresh.order_items[0].quantity = 5
    fresh.total = 50
    resolveFresh(fresh)
    // Lasă microtask-urile să curgă, apoi verifică că qty rămâne 3.
    await waitFor(() => expect(screen.getByText('3')).toBeInTheDocument())
    expect(screen.queryByText('5')).not.toBeInTheDocument()
  })

  it('produs orfan (șters din meniu) blochează salvarea cu mesaj explicit', async () => {
    const user = userEvent.setup()
    const orphanOrder = baseOrder()
    orphanOrder.order_items[0].product_id = null
    fetchOrderByIdMock.mockResolvedValue(orphanOrder)

    render(<EditOrderSheet order={orphanOrder} onClose={vi.fn()} onSaved={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: /salvează/i }))

    expect(await screen.findByText(/produse șterse din meniu/i)).toBeInTheDocument()
    // RPC-ul validează oricum, dar nu trebuie să ajungem la el.
    expect(updateOrderItemsMock).not.toHaveBeenCalled()
  })

  it('ES1 refuzul serverului ajunge în română, cu motivul real (nu „Eroare la salvare")', async () => {
    const user = userEvent.setup()
    // Forma PostgREST brută (nu `instanceof Error`) — exact ce arunca vechiul
    // updateOrderItems; sheet-ul arăta „Eroare la salvare". Mutație: revino la
    // `e instanceof Error ? e.message : 'Eroare la salvare'` → ES1 pică.
    updateOrderItemsMock.mockRejectedValueOnce({
      message:
        'update_order_items: comanda a fost modificată între timp (total 25, așteptat 20). Redeschide comanda și încearcă din nou.',
      code: '40001',
    })

    render(<EditOrderSheet order={baseOrder()} onClose={vi.fn()} onSaved={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: /salvează/i }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/modificată între timp de altcineva/i)
    expect(alert).not.toHaveTextContent(/eroare la salvare/i)
    expect(alert).not.toHaveTextContent(/update_order_items/)
  })

  it('ES2 căderea de rețea (iPhone: „Load failed") → mesaj de conexiune, nu textul brut', async () => {
    const user = userEvent.setup()
    updateOrderItemsMock.mockRejectedValueOnce(new Error('TypeError: Load failed'))

    render(<EditOrderSheet order={baseOrder()} onClose={vi.fn()} onSaved={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: /salvează/i }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/fără conexiune/i)
    expect(alert).not.toHaveTextContent(/load failed/i)
  })

  // mig 313 / recenzie CodeRabbit pe #338: deschiderea selectorului reface
  // disponibilitatea, fără să atingă coșul editat. Mutația care pică (EO1):
  // `onClick={() => setShowPicker(true)}` fără refetch → produsul deblocat
  // rămâne dezactivat; EO2 pică dacă refetch-ul resetează coșul.
  it('EO1 produs deblocat după deschiderea editorului devine selectabil; coșul editat rămâne', async () => {
    const user = userEvent.setup()
    const soldOut = makeProduct({ id: 'p2', name: 'Plăcintă', price: 8, is_sold_out: true })
    const unlocked = makeProduct({ id: 'p2', name: 'Plăcintă', price: 8, is_sold_out: false })
    const ciorba = makeProduct({ id: 'p1', name: 'Ciorbă' })
    fetchMenuMock
      .mockResolvedValueOnce([makeCategory({ id: 'c1', name: 'Supe', products: [ciorba, soldOut] })])
      .mockResolvedValue([makeCategory({ id: 'c1', name: 'Supe', products: [ciorba, unlocked] })])

    render(<EditOrderSheet order={baseOrder()} onClose={vi.fn()} onSaved={vi.fn()} />)
    // Așteaptă refetch-ul comenzii ÎNAINTE de editare (altfel dirty guard-ul
    // e cel care ar păstra coșul, nu selectorul).
    await waitFor(() => expect(fetchOrderByIdMock).toHaveBeenCalled())
    const addBtn = await screen.findByRole('button', { name: /adaugă produs/i })
    await waitFor(() => expect(addBtn).toBeEnabled())

    // Editare nesalvată: qty 2 → 3.
    await user.click(screen.getByRole('button', { name: '+' }))
    expect(screen.getByText('3')).toBeInTheDocument()

    await user.click(addBtn)
    const placinta = await screen.findByRole('button', { name: /plăcintă/i })
    await waitFor(() => expect(placinta).toBeEnabled())
    expect(fetchMenuMock).toHaveBeenCalledTimes(2)
    expect(screen.getByText('3')).toBeInTheDocument()
  })

  it('EO2 refetch-ul picat la deschiderea selectorului lasă catalogul vechi', async () => {
    const user = userEvent.setup()
    fetchMenuMock.mockResolvedValueOnce(MENU).mockRejectedValue(new Error('Load failed'))

    render(<EditOrderSheet order={baseOrder()} onClose={vi.fn()} onSaved={vi.fn()} />)
    const addBtn = await screen.findByRole('button', { name: /adaugă produs/i })
    await waitFor(() => expect(addBtn).toBeEnabled())
    await user.click(addBtn)

    await waitFor(() => expect(fetchMenuMock).toHaveBeenCalledTimes(2))
    expect(await screen.findByRole('button', { name: /ciorbă/i })).toBeEnabled()
    expect(screen.queryByText(/nu s-a putut încărca meniul/i)).not.toBeInTheDocument()
  })

  // Recenzie CodeRabbit pe #338: cât refetch-ul selectorului e în aer,
  // produsele nu se pot alege — altfel ospătarul deschidea un produs pe care
  // răspunsul îl marca apoi epuizat, iar serverul respingea toată salvarea.
  // Mutația care pică: `disabled={p.is_sold_out}` fără `|| catalogRefreshing`.
  it('EO3 produsele sunt blocate cât catalogul se reîncarcă; epuizatul rămâne blocat după', async () => {
    const user = userEvent.setup()
    const ciorba = makeProduct({ id: 'p1', name: 'Ciorbă' })
    const placinta = makeProduct({ id: 'p2', name: 'Plăcintă', price: 8 })
    let resolveRefresh: (c: ReturnType<typeof makeCategory>[]) => void = () => {}
    fetchMenuMock
      .mockResolvedValueOnce([makeCategory({ id: 'c1', name: 'Supe', products: [ciorba, placinta] })])
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveRefresh = resolve
        }),
      )

    render(<EditOrderSheet order={baseOrder()} onClose={vi.fn()} onSaved={vi.fn()} />)
    const addBtn = await screen.findByRole('button', { name: /adaugă produs/i })
    await waitFor(() => expect(addBtn).toBeEnabled())
    await user.click(addBtn)

    // Catalogul vechi e afișat, dar nimic nu se poate alege până vine răspunsul.
    const pending = await screen.findByRole('button', { name: /plăcintă/i })
    expect(pending).toBeDisabled()
    expect(screen.getByRole('button', { name: /ciorbă/i })).toBeDisabled()

    resolveRefresh([
      makeCategory({
        id: 'c1',
        name: 'Supe',
        products: [ciorba, { ...placinta, is_sold_out: true }],
      }),
    ])
    // Control pozitiv: produsul disponibil se deblochează...
    await waitFor(() => expect(screen.getByRole('button', { name: /ciorbă/i })).toBeEnabled())
    // ...iar cel epuizat în catalogul nou rămâne blocat.
    expect(screen.getByRole('button', { name: /plăcintă/i })).toBeDisabled()
  })

  it('coșul golit complet blochează salvarea (anularea are alt buton)', async () => {
    const user = userEvent.setup()

    render(<EditOrderSheet order={baseOrder()} onClose={vi.fn()} onSaved={vi.fn()} />)

    // Șterge singurul item, apoi încearcă să salvezi.
    await user.click(screen.getByRole('button', { name: /șterge/i }))
    await user.click(screen.getByRole('button', { name: /salvează/i }))

    expect(await screen.findByText(/cel puțin 1 produs/i)).toBeInTheDocument()
    expect(updateOrderItemsMock).not.toHaveBeenCalled()
  })
})

describe('EditOrderSheet — liniile își păstrează sursa (lotul O3b)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    updateOrderItemsMock.mockResolvedValue({ id: 'o2', total: 0, discount_amount: 0, items_count: 2 })
  })

  function twoBurgers() {
    return makeOrder({
      id: 'o2',
      total: 80,
      order_items: [
        makeOrderItem({
          id: 'l-bacon',
          product_id: 'pb',
          product_name_snapshot: 'Burger',
          unit_price_snapshot: 25,
          quantity: 1,
          item_total: 30,
          extras_added: [{ extra_id: 'e-bacon', extra_name: 'Bacon', price: 5 }],
        }),
        makeOrderItem({
          id: 'l-plain',
          product_id: 'pb',
          product_name_snapshot: 'Burger',
          unit_price_snapshot: 25,
          quantity: 2,
          item_total: 50,
        }),
      ],
    })
  }

  it('ES1 fiecare linie pleacă cu sursa și extra-urile ei', async () => {
    const user = userEvent.setup()
    // Meniul: burger-ul s-a scumpit la 27 între timp.
    fetchMenuMock.mockResolvedValue([
      makeCategory({ id: 'c1', products: [makeProduct({ id: 'pb', name: 'Burger', price: 27 })] }),
    ])
    fetchOrderByIdMock.mockResolvedValue(twoBurgers())
    render(<EditOrderSheet order={twoBurgers()} onClose={vi.fn()} onSaved={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: /salvează/i }))
    await waitFor(() => expect(updateOrderItemsMock).toHaveBeenCalledTimes(1))
    const [, items] = updateOrderItemsMock.mock.calls[0]
    expect(items).toEqual([
      expect.objectContaining({ source_item_id: 'l-bacon', extra_ids: ['e-bacon'], quantity: 1 }),
      expect.objectContaining({ source_item_id: 'l-plain', extra_ids: [], quantity: 2 }),
    ])
  })

  it('ES2 unitățile adăugate se arată la prețul de azi, cele vechi la prețul lor', async () => {
    const user = userEvent.setup()
    fetchMenuMock.mockResolvedValue([
      makeCategory({ id: 'c1', products: [makeProduct({ id: 'pb', name: 'Burger', price: 27 })] }),
    ])
    fetchOrderByIdMock.mockResolvedValue(twoBurgers())
    render(<EditOrderSheet order={twoBurgers()} onClose={vi.fn()} onSaved={vi.fn()} />)
    // Meniul încărcat, apoi + pe linia simplă (2 → 3): 2 × 25 + 1 × 27 = 77.
    await waitFor(() => expect(fetchMenuMock).toHaveBeenCalled())
    const plus = screen.getAllByRole('button', { name: '+' })
    await user.click(plus[1])
    expect(await screen.findByText('77.00 lei')).toBeInTheDocument()
  })
})

describe('EditOrderSheet — comanda servită primește doar rundă nouă (mig 341)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fetchMenuMock.mockResolvedValue(MENU)
    updateOrderItemsMock.mockResolvedValue({ id: 'o1', total: 10, discount_amount: 0, items_count: 1 })
  })

  function servedOrder() {
    const o = baseOrder()
    o.status = 'served'
    return o
  }

  it('CS1 comanda servită: fără „Adaugă produs”, cu nota și „+” blocat la cantitatea veche', async () => {
    fetchOrderByIdMock.mockResolvedValue(servedOrder())
    render(<EditOrderSheet order={servedOrder()} onClose={vi.fn()} onSaved={vi.fn()} onNewRound={vi.fn()} />)
    await waitFor(() => expect(fetchOrderByIdMock).toHaveBeenCalled())
    expect(screen.queryByRole('button', { name: /adaugă produs/i })).toBeNull()
    expect(screen.getByText(/pleacă la bucătărie ca rundă nouă/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '+' })).toBeDisabled()
    // Control POZITIV: „−” rămâne activ (2 → 1 e o corecție permisă).
    expect(screen.getByRole('button', { name: '−' })).toBeEnabled()
  })

  it('CS2 „Rundă nouă la masă” predă comanda paginii (fluxul „Adaugă la masă”)', async () => {
    const user = userEvent.setup()
    const onNewRound = vi.fn()
    fetchOrderByIdMock.mockResolvedValue(servedOrder())
    render(<EditOrderSheet order={servedOrder()} onClose={vi.fn()} onSaved={vi.fn()} onNewRound={onNewRound} />)
    await user.click(screen.getByRole('button', { name: /rundă nouă la masă/i }))
    expect(onNewRound).toHaveBeenCalledTimes(1)
    expect(onNewRound.mock.calls[0][0]).toMatchObject({ id: 'o1', status: 'served' })
    expect(updateOrderItemsMock).not.toHaveBeenCalled()
  })

  it('CS3 comanda devenită servită între timp (refetch) trece pe rundă nouă', async () => {
    fetchOrderByIdMock.mockResolvedValue(servedOrder())
    // Prop-ul încă e `new` (instantaneul de la tap).
    render(<EditOrderSheet order={baseOrder()} onClose={vi.fn()} onSaved={vi.fn()} onNewRound={vi.fn()} />)
    expect(await screen.findByRole('button', { name: /rundă nouă la masă/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /adaugă produs/i })).toBeNull()
  })

  it('CS4 refuzul `served_order_new_round` e tradus și deschide calea rundei noi', async () => {
    const user = userEvent.setup()
    fetchOrderByIdMock.mockResolvedValue(baseOrder())
    updateOrderItemsMock.mockRejectedValueOnce({
      message: 'update_order_items: comanda e servită — produsele noi se trimit ca rundă nouă la masă',
      hint: 'served_order_new_round',
      code: 'P0001',
    })
    render(<EditOrderSheet order={baseOrder()} onClose={vi.fn()} onSaved={vi.fn()} onNewRound={vi.fn()} />)
    // Control: înainte de refuz, comanda ne-servită are „Adaugă produs”.
    expect(screen.getByRole('button', { name: /adaugă produs/i })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '+' }))
    await user.click(screen.getByRole('button', { name: /salvează/i }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/deja servită/i)
    expect(alert).not.toHaveTextContent(/update_order_items/)
    expect(await screen.findByRole('button', { name: /rundă nouă la masă/i })).toBeInTheDocument()
  })

  it('CS6 comanda servită din sesiunea de masă rămâne editabilă (scutire, ca pe server)', async () => {
    const sessionOrder = () => {
      const o = servedOrder()
      o.session_id = 'sess-1'
      return o
    }
    fetchOrderByIdMock.mockResolvedValue(sessionOrder())
    render(<EditOrderSheet order={sessionOrder()} onClose={vi.fn()} onSaved={vi.fn()} onNewRound={vi.fn()} />)
    await waitFor(() => expect(fetchOrderByIdMock).toHaveBeenCalled())
    await waitFor(() => expect(fetchMenuMock).toHaveBeenCalled())
    expect(screen.getByRole('button', { name: /adaugă produs/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /rundă nouă la masă/i })).toBeNull()
    expect(screen.getByRole('button', { name: '+' })).toBeEnabled()
  })

  it('CS5 scăderea pe comanda servită se salvează cu sursa liniei', async () => {
    const user = userEvent.setup()
    const onSaved = vi.fn()
    fetchOrderByIdMock.mockResolvedValue(servedOrder())
    render(<EditOrderSheet order={servedOrder()} onClose={vi.fn()} onSaved={onSaved} />)
    await user.click(screen.getByRole('button', { name: '−' }))
    await user.click(screen.getByRole('button', { name: /salvează/i }))
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
    const [, items] = updateOrderItemsMock.mock.calls[0]
    expect(items).toEqual([expect.objectContaining({ source_item_id: 'it1', quantity: 1 })])
    // Fără `onNewRound`, foaia nu inventează un buton fără destinație.
    expect(screen.queryByRole('button', { name: /rundă nouă la masă/i })).toBeNull()
  })
  // Recenzia CodeRabbit pe #435: selectorul + foaia de opțiuni deschise ÎNAINTE
  // ca prop-ul viu (WaiterPage) să devină `served` rămâneau active, iar
  // ospătarul putea confirma o linie nouă pe care 341 o respinge la salvare.
  // Mutația care pică: efectul pe `isServed` scos (overlay-urile rămân).
  // Control pozitiv: înainte de tranziție foaia de opțiuni E deschisă.
  it('CSO1 comanda devenită servită închide selectorul și foaia de opțiuni', async () => {
    const user = userEvent.setup()
    fetchOrderByIdMock.mockResolvedValue(baseOrder())
    const onSaved = vi.fn()
    const view = render(
      <EditOrderSheet order={baseOrder()} onClose={vi.fn()} onSaved={onSaved} onNewRound={vi.fn()} />,
    )
    await waitFor(() => expect(fetchOrderByIdMock).toHaveBeenCalled())
    const addBtn = await screen.findByRole('button', { name: /adaugă produs/i })
    await waitFor(() => expect(addBtn).toBeEnabled())
    await user.click(addBtn)
    const ciorba = await screen.findByRole('button', { name: /ciorbă/i })
    await waitFor(() => expect(ciorba).toBeEnabled())
    await user.click(ciorba)
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    view.rerender(
      <EditOrderSheet order={servedOrder()} onClose={vi.fn()} onSaved={onSaved} onNewRound={vi.fn()} />,
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByRole('button', { name: /ciorbă/i })).toBeNull()
    expect(screen.getByRole('button', { name: /rundă nouă la masă/i })).toBeInTheDocument()

    // Salvarea pleacă doar cu linia veche — nicio linie fără sursă.
    await user.click(screen.getByRole('button', { name: /salvează/i }))
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
    const [, items] = updateOrderItemsMock.mock.calls[0]
    expect(items).toEqual([expect.objectContaining({ source_item_id: 'it1', quantity: 2 })])
  })

  // Mutația care pică: detecția pe subșirul „rundă nouă” din mesaj
  // (`/rundă nouă/i.test(message)`) — refuzul de produs epuizat ar seta
  // `servedSeen` și ar ascunde „Adaugă produs” pe o comandă ne-servită.
  // Control pozitiv: CS4 (hint-ul `served_order_new_round` chiar comută).
  it('CSO2 refuzul `product_sold_out` pe un produs numit „Rundă nouă” nu trece în modul servit', async () => {
    const user = userEvent.setup()
    fetchOrderByIdMock.mockResolvedValue(baseOrder())
    updateOrderItemsMock.mockRejectedValueOnce({
      message:
        'update_order_items: produsul "Rundă nouă" este epuizat — poți păstra cel mult cantitatea deja comandată (2)',
      hint: 'product_sold_out',
      code: 'P0001',
    })
    render(<EditOrderSheet order={baseOrder()} onClose={vi.fn()} onSaved={vi.fn()} onNewRound={vi.fn()} />)
    await waitFor(() => expect(fetchOrderByIdMock).toHaveBeenCalled())
    await user.click(screen.getByRole('button', { name: '+' }))
    await user.click(screen.getByRole('button', { name: /salvează/i }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/epuizat/i)
    expect(screen.getByRole('button', { name: /adaugă produs/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /rundă nouă la masă/i })).toBeNull()
    // Plafonul de comandă servită nu se aplică: „+” rămâne activ.
    expect(screen.getByRole('button', { name: '+' })).toBeEnabled()
  })
})
