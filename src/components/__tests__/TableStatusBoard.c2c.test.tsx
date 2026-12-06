// Panoul „Stadiu mese” — mesele care dispăreau și rezervările (lotul C2c).
//   C2cS1  o comandă deschisă pe o masă care NU e în lista panoului (masă
//          dezactivată, sau lista meselor necitită) are card propriu, cu
//          numele din comandă și nota „nu mai e activă”, fără „Adaugă la
//          masă”; cu lista de mese GOALĂ panoul nu mai arată „Nicio masă
//          configurată” peste comenzi vii. Mutația care pică: gruparea de
//          dinainte (doar mesele din listă) / condiția de gol pe `tables`.
//   C2cS2  cu modulul `reservations` pornit, masa liberă rezervată peste 30 de
//          minute e „Rezervată”, cu ora, numele și persoanele, și numărată în
//          pastila „Rezervate”. Mutația care pică: `reservations` ignorat.
//   C2cS3  control pozitiv / gate: aceleași date cu modulul OPRIT → masa e
//          „Liberă” și niciun rând de rezervare. Mutația care pică: gate-ul
//          scos (rezervările afișate necondiționat).
//   C2cS5  lista meselor NECUNOSCUTĂ (se încarcă / a picat / alt local):
//          comanda de pe o masă din afara listei are card, dar FĂRĂ nota „nu
//          mai e activă” (ar fi falsă) și CU „Adaugă la masă”. Mutația care
//          pică: nota afișată indiferent de `tablesKnown`. Controlul pozitiv e
//          C2cS1 (lista cunoscută → nota apare, butonul nu).
//   C2cS6  o rezervare așezată de acum 2 ore, pe o masă fără comenzi deschise,
//          NU mai face masa „Rezervată”; aceeași rezervare pe o masă cu
//          comenzi rămâne afișată. Mutația care pică: `seated` fără limită.
//   C2cS4  harta pe etaje: implicit primul etaj CU mese, comutator de etaje,
//          iar masa nedesenată apare sub hartă („Nu sunt pe hartă:”) și se
//          poate selecta. Mutația care pică: harta randată doar pe
//          `floors[0]` / fără lista meselor din afara hărții.
import { Suspense, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const h = vi.hoisted(() => ({ reservationsOn: false }))

vi.mock('../../hooks/useRestaurantModules', () => ({
  useRestaurantModules: () => ({
    loadError: false,
    isEnabled: (k: string) => k === 'reservations' && h.reservationsOn,
  }),
}))

import TableStatusBoard from '../TableStatusBoard'
import { makeOrder } from './fixtures'
import type { Order, RestaurantTable } from '../../lib/orders'
import type { FloorLayout, FloorTable } from '../../lib/floorPlan'
import type { BoardReservation } from '../../lib/tableBoard'

beforeEach(() => {
  h.reservationsOn = false
})

const MIN = 60_000
const TABLES = [
  { id: 't1', name: '1', seats: 4 },
  { id: 't2', name: '2', seats: 2 },
]

function tbl(id: string, name: string): RestaurantTable {
  return {
    id,
    restaurant_id: 'r1',
    name,
    slug: id,
    seats: 4,
    is_active: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  }
}

function board(opts: {
  tables?: Array<{ id: string; name: string; seats: number | null }>
  orders?: Order[]
  reservations?: BoardReservation[]
  floorLayout?: FloorLayout | null
  tablesKnown?: boolean
}): ReactNode {
  return (
    <Suspense fallback={null}>
      <TableStatusBoard
        tables={opts.tables ?? TABLES}
        orders={opts.orders ?? []}
        waiterCalls={[]}
        floorLayout={opts.floorLayout ?? null}
        reservations={opts.reservations}
        timeZone="UTC"
        restaurantId="r1"
        tablesKnown={opts.tablesKnown}
        onAddToTable={vi.fn()}
        renderOrderCard={(o) => <div>card-{o.id}</div>}
      />
    </Suspense>
  )
}

describe('„Stadiu mese” — mesele care dispăreau', () => {
  it('C2cS1: comanda pe o masă inactivă are card propriu, fără „Adaugă la masă”', () => {
    const off = makeOrder({
      id: 'o-off',
      table_id: 't9',
      status: 'preparing',
      total: 30,
      created_at: new Date(Date.now() - 5 * MIN).toISOString(),
      table: tbl('t9', 'Terasa 9'),
    })
    const { unmount } = render(board({ orders: [off] }))
    expect(screen.getByText('Terasa 9')).toBeInTheDocument()
    expect(screen.getByText(/Masa nu mai e activă/)).toBeInTheDocument()
    expect(screen.getByText('30.00 lei')).toBeInTheDocument()
    // Nicio masă din listă nu are comenzi → singurul „Adaugă la masă” ar fi al
    // mesei inactive, care NU are voie să-l aibă.
    expect(screen.queryByRole('button', { name: 'Adaugă la masă' })).not.toBeInTheDocument()
    unmount()

    // Lista meselor goală (necitită): comanda tot se vede, nu „Nicio masă configurată”.
    render(board({ tables: [], orders: [off] }))
    expect(screen.getByText('Terasa 9')).toBeInTheDocument()
    expect(screen.queryByText('Nicio masă configurată')).not.toBeInTheDocument()
  })
})

describe('„Stadiu mese” — lista meselor necunoscută', () => {
  it('C2cS5: fără listă cunoscută, nicio afirmație „nu mai e activă”', () => {
    const off = makeOrder({
      id: 'o-off',
      table_id: 't9',
      status: 'preparing',
      total: 30,
      created_at: new Date(Date.now() - 5 * MIN).toISOString(),
      table: tbl('t9', 'Terasa 9'),
    })
    render(board({ tables: [], orders: [off], tablesKnown: false }))
    expect(screen.getByText('Terasa 9')).toBeInTheDocument()
    expect(screen.queryByText(/Masa nu mai e activă/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Adaugă la masă' })).toBeInTheDocument()
  })
})

describe('„Stadiu mese” — rezervările', () => {
  const soon = (): BoardReservation => ({
    id: 'res1',
    table_id: 't2',
    status: 'confirmed',
    starts_at: new Date(Date.now() + 30 * MIN).toISOString(),
    ends_at: new Date(Date.now() + 150 * MIN).toISOString(),
    customer_name: 'Ion Pop',
    party_size: 2,
  })

  it('C2cS2: modulul pornit → masa e „Rezervată”, cu ora și numele', () => {
    h.reservationsOn = true
    const { container } = render(board({ reservations: [soon()] }))
    expect(screen.getByText('Rezervată')).toBeInTheDocument()
    expect(container.textContent).toMatch(/Rezervare la \d{2}:\d{2} · Ion Pop · 2 persoane/)
    expect(screen.getByText('Rezervate')).toBeInTheDocument()
    // Masa 1 rămâne liberă.
    expect(screen.getByText('Liberă')).toBeInTheDocument()
  })

  it('C2cS6: așezata de acum 2 ore nu ține o masă eliberată; pe o masă ocupată rămâne', () => {
    h.reservationsOn = true
    const seated = (id: string, table: string): BoardReservation => ({
      id,
      table_id: table,
      status: 'seated',
      starts_at: new Date(Date.now() - 120 * MIN).toISOString(),
      ends_at: new Date(Date.now() + 30 * MIN).toISOString(),
      updated_at: new Date(Date.now() - 118 * MIN).toISOString(),
      customer_name: 'Ion Pop',
      party_size: 4,
    })
    const busy = makeOrder({
      id: 'o1',
      table_id: 't1',
      status: 'served',
      total: 40,
      created_at: new Date(Date.now() - 100 * MIN).toISOString(),
    })
    const { container } = render(
      board({ reservations: [seated('s1', 't1'), seated('s2', 't2')], orders: [busy] }),
    )
    // Masa 2 (fără comenzi) e liberă, nu „Rezervată”.
    expect(screen.queryByText('Rezervată')).not.toBeInTheDocument()
    expect(screen.queryByText('Rezervate')).not.toBeInTheDocument()
    expect(screen.getByText('Liberă')).toBeInTheDocument()
    // Masa 1 (cu comandă) păstrează rândul rezervării.
    expect(container.textContent?.match(/Așezați din rezervare · Ion Pop/g)).toHaveLength(1)
  })

  it('C2cS3: control — modulul oprit → nicio rezervare, ambele mese libere', () => {
    h.reservationsOn = false
    const { container } = render(board({ reservations: [soon()] }))
    expect(screen.queryByText('Rezervată')).not.toBeInTheDocument()
    expect(container.textContent).not.toMatch(/Ion Pop/)
    expect(screen.getAllByText('Liberă')).toHaveLength(2)
  })
})

describe('„Stadiu mese” — harta pe etaje', () => {
  const ft = (o: Partial<FloorTable> & { id: string; label: string }): FloorTable => ({
    x: 10,
    y: 10,
    w: 80,
    h: 80,
    shape: 'square',
    seats: 4,
    rotation: 0,
    status: 'free',
    ...o,
  })
  const layout: FloorLayout = {
    version: 1,
    savedAt: '2026-01-01T00:00:00Z',
    floors: [
      { id: 'f0', name: 'Pivniță', tables: [], walls: [], decos: [], zones: [] },
      { id: 'f1', name: 'Etaj 1', tables: [ft({ id: 'a', label: '1', tableId: 't1' })], walls: [], decos: [], zones: [] },
    ],
  }

  it('C2cS4: etajul cu mese implicit, comutator de etaje, masa nedesenată sub hartă', async () => {
    const user = userEvent.setup()
    render(board({ floorLayout: layout }))
    await user.click(screen.getByRole('tab', { name: 'Hartă' }))
    // Implicit: „Etaj 1” (primul etaj cu mese), nu „Pivniță” (gol).
    expect(screen.getByRole('tab', { name: 'Etaj 1' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('button', { name: '1 — Liberă' })).toBeInTheDocument()
    // Masa 2 nu e desenată pe niciun etaj → apare sub hartă și se selectează.
    expect(screen.getByText('Nu sunt pe hartă:')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '2 — Liberă' }))
    expect(screen.getByRole('button', { name: 'Deschide comandă' })).toBeInTheDocument()
    // Comutatorul: pe „Pivniță” masa 1 nu se mai randează.
    await user.click(screen.getByRole('tab', { name: 'Pivniță' }))
    expect(screen.queryByRole('button', { name: '1 — Liberă' })).not.toBeInTheDocument()
  })
})
