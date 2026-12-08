// Lista de ingrediente din Stocuri (lotul C4f): căutare, filtrul „sub minim”,
// numărul din antet și preferința păstrată per restaurant.
//
//   C4F7  căutarea „lapte” lasă doar laptele, iar antetul spune „1 din 3
//         ingrediente”. Mutația care pică: grila mapează `items` în loc de
//         lista filtrată, sau antetul rămâne pe totalul simplu.
//   C4F8  „Sub minim (1)” lasă doar ingredientul sub prag, filtrul supraviețuiește
//         remontării pe ACELAȘI restaurant, iar alt restaurant pornește pe
//         „Toate” (control pozitiv). Mutația care pică: `writeStockListPrefs`
//         scos (remontarea revine la „Toate”) sau cheia fără restaurant (r2
//         ar porni filtrat).
//   C4F9  „Arată toate” din starea goală resetează căutarea ȘI filtrul.
//         Mutația care pică: butonul golește doar căutarea.
//   C4F10 cu o căutare activă („faina”), „Arată doar acestea” din bannerul de
//         prag arată TOATE ingredientele numărate în el (Lapte) și golește
//         căutarea. Mutația care pică: onClick-ul bannerului fără `setQuery('')`
//         (lista rămâne goală). Control pozitiv: înainte de click, căutarea
//         chiar ascunde Laptele; după, filtrul „sub minim” e cel activ.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Ingredient } from '../../lib/stocks'

const { INGREDIENTS } = vi.hoisted(() => {
  const base = {
    restaurant_id: 'r1',
    cost_per_unit: 4,
    vat_group: 1,
    emoji: null,
    category: null,
    is_active: true,
    created_at: '2026-10-01T10:00:00Z',
    updated_at: '2026-10-01T10:00:00Z',
  } as const
  const list: Ingredient[] = [
    { ...base, id: 'i1', name: 'Făină', unit: 'kg', current_stock: 10, min_stock_alert: null },
    { ...base, id: 'i2', name: 'Lapte', unit: 'l', current_stock: 1, min_stock_alert: 5 },
    { ...base, id: 'i3', name: 'Zahăr', unit: 'kg', current_stock: 20, min_stock_alert: 2 },
  ]
  return { INGREDIENTS: list }
})

vi.mock('../../lib/stocks', () => ({
  fetchIngredients: async () => INGREDIENTS,
  createIngredient: vi.fn(),
  updateIngredient: vi.fn(),
  deleteIngredient: vi.fn(),
  adjustStockManual: vi.fn(),
  fetchSuppliers: async () => [],
  createSupplier: vi.fn(),
  fetchPurchaseOrders: async () => [],
  receivePurchaseOrder: vi.fn(),
  createPurchaseOrder: vi.fn(),
  fetchProductProfitability: async () => [],
  formatStock: (n: number, u: string) => `${n} ${u}`,
  formatStockT: (n: number, u: string) => `${n} ${u}`,
  unitSymbolT: (u: string) => u,
  MANUAL_ADJUST_NOTE: 'Ajustare manuală',
}))
vi.mock('../../lib/vat', () => ({
  fetchVatRates: async () => [],
  getVatLabel: () => '',
  getVatRate: () => 0,
}))

import StocksTab from '../StocksTab'

// Cardul unui ingredient: titlul e un div cu numele exact (bannerul de prag îl
// pomenește într-o listă „Lapte”, deci căutăm doar textul EXACT al cardului).
const card = (name: string) => screen.queryAllByText(name, { exact: true })

beforeEach(() => {
  localStorage.clear()
})

describe('StocksTab — lista de ingrediente (C4f)', () => {
  it('C4F7 căutarea fără diacritice restrânge grila și antetul', async () => {
    const user = userEvent.setup()
    render(<StocksTab restaurantId="r1" showVat={false} />)
    expect(await screen.findByText('Făină')).toBeInTheDocument()
    expect(screen.getByText('3 ingrediente active')).toBeInTheDocument()

    await user.type(screen.getByRole('searchbox', { name: 'Caută în ingrediente' }), 'ZAHAR')
    expect(card('Zahăr')).toHaveLength(1)
    expect(card('Făină')).toHaveLength(0)
    expect(screen.getByText('1 din 3 ingrediente')).toBeInTheDocument()
  })

  it('C4F8 filtrul „sub minim” se păstrează per restaurant', async () => {
    const user = userEvent.setup()
    const first = render(<StocksTab restaurantId="r1" showVat={false} />)
    expect(await screen.findByText('Făină')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Sub minim (1)' }))
    expect(card('Făină')).toHaveLength(0)
    expect(card('Zahăr')).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Sub minim (1)' })).toHaveAttribute('aria-pressed', 'true')
    first.unmount()

    // Aceeași montare din nou: filtrul a rămas.
    const again = render(<StocksTab restaurantId="r1" showVat={false} />)
    expect(await screen.findByRole('button', { name: 'Sub minim (1)' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(card('Făină')).toHaveLength(0)
    again.unmount()

    // Control pozitiv: alt restaurant pornește pe „Toate”.
    render(<StocksTab restaurantId="r2" showVat={false} />)
    expect(await screen.findByText('Făină')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Toate' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('C4F9 „Arată toate” resetează căutarea și filtrul', async () => {
    const user = userEvent.setup()
    render(<StocksTab restaurantId="r1" showVat={false} />)
    expect(await screen.findByText('Făină')).toBeInTheDocument()
    // Bannerul de prag duce direct la filtru.
    await user.click(screen.getByRole('button', { name: 'Arată doar acestea' }))
    await user.type(screen.getByRole('searchbox', { name: 'Caută în ingrediente' }), 'faina')
    const empty = await screen.findByText('Niciun ingredient găsit')
    expect(card('Făină')).toHaveLength(0)

    const box = empty.closest('.empty-state')
    expect(box).not.toBeNull()
    await user.click(within(box as HTMLElement).getByRole('button', { name: 'Arată toate' }))
    expect(screen.getByText('Făină')).toBeInTheDocument()
    expect(screen.getByText('Zahăr')).toBeInTheDocument()
    expect(screen.getByRole('searchbox', { name: 'Caută în ingrediente' })).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Toate' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('C4F10 bannerul de prag golește căutarea ca să arate toate ingredientele numărate', async () => {
    const user = userEvent.setup()
    render(<StocksTab restaurantId="r1" showVat={false} />)
    expect(await screen.findByText('Făină')).toBeInTheDocument()
    const search = screen.getByRole('searchbox', { name: 'Caută în ingrediente' })
    await user.type(search, 'faina')
    // Control pozitiv: căutarea chiar ascunde cardul ingredientului sub prag.
    // Bannerul îl numește și el („Lapte” exact, fiind singurul), deci numărăm
    // relativ la ce rămâne vizibil acum — doar bannerul.
    expect(card('Făină')).toHaveLength(1)
    const bannerOnly = card('Lapte').length

    await user.click(screen.getByRole('button', { name: 'Arată doar acestea' }))
    expect(card('Lapte')).toHaveLength(bannerOnly + 1)
    expect(card('Făină')).toHaveLength(0)
    expect(card('Zahăr')).toHaveLength(0)
    expect(screen.getByRole('searchbox', { name: 'Caută în ingrediente' })).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Sub minim (1)' })).toHaveAttribute('aria-pressed', 'true')
  })
})
