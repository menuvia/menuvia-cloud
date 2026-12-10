// Acțiunile în LOT din fila Produse (lotul C4e), pe componenta reală.
//
//   BKU1  control pozitiv: fără nicio bifă bara arată doar „Selectează tot”, nu
//        și acțiunile; după două bife, „Activează” trimite EXACT cele două
//        id-uri și arată confirmarea; bifele se golesc după acțiune.
//   BKU2  ținta = ce e AFIȘAT: bifezi două produse, cauți un nume care o lasă
//        pe ecran doar pe una → „Dezactivează” trimite DOAR id-ul afișat.
//        [PICĂ: ținta = toată selecția (`[...selected]`)]
//   BKU3  ștergerea cere confirmare; „Anulează” → nicio cerere; „Șterge” →
//        cererea pleacă. [PICĂ: confirmDialog scos din handleBulkDelete]
//   BKU4  „Mută în categoria…” trimite id-urile bifate + categoria aleasă, iar
//        confirmarea poartă numele categoriei.
//   BKU5  lot aplicat parțial: mesajul spune „Doar 1 din 2” ȘI motivul în
//        română (refuzul de drepturi), nu un „gata” și nu textul brut.
//        [PICĂ: `toast(success(r.done))` pe orice rezultat]
//   BKU6  „Selectează tot” bifează toate rândurile afișate.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import type { Product, Category } from '../../hooks/useData'

type BulkRes = { done: number; requested: number; error: { message: string; code: string } | null }

const { data, ui, bulk } = vi.hoisted(() => ({
  data: { products: [] as Product[], categories: [] as Category[] },
  ui: { mobile: false, confirm: true, confirmCalls: 0 },
  bulk: {
    calls: [] as { op: string; ids: string[]; arg?: unknown }[],
    result: null as null | ((ids: string[]) => BulkRes),
  },
}))

function respond(op: string, ids: readonly string[], arg?: unknown): Promise<BulkRes> {
  bulk.calls.push({ op, ids: [...ids], arg })
  return Promise.resolve(
    bulk.result ? bulk.result([...ids]) : { done: ids.length, requested: ids.length, error: null },
  )
}

vi.mock('../ui/confirm', () => ({
  confirm: async () => {
    ui.confirmCalls += 1
    return ui.confirm
  },
}))
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => ui.mobile }))
vi.mock('../../hooks/useData', () => ({
  useProducts: () => ({
    products: data.products,
    loading: false,
    error: null,
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    toggleActive: vi.fn(),
    toggleSoldOut: vi.fn(),
    toggleDailySpecial: vi.fn(),
    refetch: vi.fn(),
    bulkSetActive: (ids: readonly string[], active: boolean) => respond('active', ids, active),
    bulkMove: (ids: readonly string[], cat: string) => respond('move', ids, cat),
    bulkRemove: (ids: readonly string[]) => respond('delete', ids),
  }),
  useCategories: () => ({
    categories: data.categories,
    error: null,
    refetch: vi.fn(),
    create: async () => ({ data: null, error: null }),
  }),
}))
vi.mock('../../hooks/usePlanLimits', () => ({
  usePlanLimits: () => ({
    limits: { plan: 'growth', max_products: 2000, max_restaurants: 1, max_tables: 500 },
    loading: false,
    canAddProduct: () => true,
  }),
}))
vi.mock('../../lib/vat', () => ({ fetchVatRates: async () => [] }))
vi.mock('../../lib/supabase', () => {
  const builder: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'neq', 'order']) builder[m] = () => builder
  builder.then = (resolve: (v: { data: unknown[]; error: null }) => unknown) =>
    Promise.resolve({ data: [], error: null }).then(resolve)
  return { supabase: { from: () => builder } }
})
vi.mock('../../lib/ai', () => ({
  generateNutrition: vi.fn(),
  generateProductImage: vi.fn(),
  aiTranslateBatch: vi.fn(),
  isAiConfigError: () => false,
  isAiQuotaError: () => false,
}))
vi.mock('../../lib/analytics', () => ({ track: vi.fn() }))
vi.mock('../../lib/stocks', () => ({
  fetchIngredients: vi.fn(),
  fetchRecipesForProduct: vi.fn(),
  setRecipeItem: vi.fn(),
  removeRecipeItem: vi.fn(),
}))

import ProductsTab from '../ProductsTab'
import { surfaceFor } from '../../lib/__tests__/planSurfaceFixtures'

function category(id: string, name: string, order: number): Category {
  return { id, restaurant_id: 'rest-1', name, emoji: '🍲', display_order: order, meta_text: null }
}

function product(over: Partial<Product> = {}): Product {
  return {
    id: 'p1',
    restaurant_id: 'rest-1',
    category_id: 'cat-a',
    name: 'Supă de roșii',
    description: null,
    price: 18,
    emoji: '🍅',
    image_url: null,
    is_active: true,
    is_daily_special: false,
    is_sold_out: false,
    is_draft: false,
    display_order: 0,
    allergens: [],
    dietary_tags: [],
    prep_time_minutes: null,
    portion_size: null,
    vat_group: 1,
    calories: null,
    protein_g: null,
    carbs_g: null,
    fat_g: null,
    ai_generated_fields: [],
    ...over,
  }
}

function tab() {
  return (
    <ProductsTab
      restaurantId="rest-1"
      plan="growth"
      onUpgrade={() => {}}
      userId="u1"
      canUseAi={false}
      canUseAiMenu={false}
      canManageRecipes={false}
      menuLanguages={[]}
      surface={surfaceFor('growth')}
    />
  )
}

const pick = (name: string) => fireEvent.click(screen.getByRole('checkbox', { name: `Selectează „${name}”` }))

beforeEach(() => {
  ui.mobile = false
  ui.confirm = true
  ui.confirmCalls = 0
  bulk.calls = []
  bulk.result = null
  data.categories = [category('cat-a', 'Ciorbe', 0), category('cat-b', 'Desert', 1)]
  data.products = [
    product({ id: 'p1', name: 'Supă de roșii' }),
    product({ id: 'p2', name: 'Ciorbă de burtă', display_order: 1 }),
    product({ id: 'p3', name: 'Papanași', category_id: 'cat-b', display_order: 2 }),
  ]
})

describe('ProductsTab — acțiuni în lot', () => {
  for (const mobile of [false, true]) {
    it(`BKU1 ${mobile ? 'mobil' : 'desktop'}: acțiunile apar după bife și trimit exact bifele`, async () => {
      ui.mobile = mobile
      render(tab())
      expect(screen.getByText('Selectează tot (3 afișate)')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Activează' })).toBeNull()
      pick('Supă de roșii')
      pick('Papanași')
      expect(screen.getByText('2 produse selectate')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Activează' }))
      await screen.findByText('✓ 2 produse activate')
      expect(bulk.calls).toEqual([{ op: 'active', ids: ['p1', 'p3'], arg: true }])
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Activează' })).toBeNull())
    })
  }

  it('BKU2 ținta = doar produsele afișate', async () => {
    render(tab())
    pick('Supă de roșii')
    pick('Papanași')
    fireEvent.change(screen.getByPlaceholderText('Caută...'), { target: { value: 'pap' } })
    expect(screen.getByText('1 produs selectat')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Dezactivează' }))
    await screen.findByText('✓ 1 produs dezactivat')
    expect(bulk.calls).toEqual([{ op: 'active', ids: ['p3'], arg: false }])
  })

  it('BKU3 ștergerea cere confirmare', async () => {
    render(tab())
    pick('Ciorbă de burtă')
    ui.confirm = false
    fireEvent.click(screen.getByRole('button', { name: 'Șterge' }))
    await waitFor(() => expect(ui.confirmCalls).toBe(1))
    expect(bulk.calls).toEqual([])
    ui.confirm = true
    fireEvent.click(screen.getByRole('button', { name: 'Șterge' }))
    await screen.findByText('✓ 1 produs șters')
    expect(ui.confirmCalls).toBe(2)
    expect(bulk.calls).toEqual([{ op: 'delete', ids: ['p2'], arg: undefined }])
  })

  it('BKU4 mutarea trimite categoria aleasă', async () => {
    render(tab())
    pick('Supă de roșii')
    pick('Ciorbă de burtă')
    fireEvent.change(screen.getByRole('combobox', { name: 'Mută în categoria…' }), {
      target: { value: 'cat-b' },
    })
    await screen.findByText('✓ 2 produse mutate în „Desert”')
    expect(bulk.calls).toEqual([{ op: 'move', ids: ['p1', 'p2'], arg: 'cat-b' }])
  })

  it('BKU5 lot parțial: „Doar 1 din 2” + motivul în română', async () => {
    bulk.result = (ids) => ({
      done: 1,
      requested: ids.length,
      error: { message: 'Nu ai drepturi pentru această acțiune.', code: '42501' },
    })
    render(tab())
    pick('Supă de roșii')
    pick('Ciorbă de burtă')
    fireEvent.click(screen.getByRole('button', { name: 'Activează' }))
    const msg = await screen.findByText(/Doar 1 din 2 produse au fost modificate\./)
    expect(msg.textContent).toMatch(/drept/i)
    expect(screen.queryByText('✓ 1 produs activat')).toBeNull()
  })

  it('BKU6 „Selectează tot” bifează rândurile afișate', () => {
    render(tab())
    fireEvent.click(screen.getByRole('checkbox', { name: 'Selectează tot (3 afișate)' }))
    expect(screen.getByText('3 produse selectate')).toBeInTheDocument()
    for (const n of ['Supă de roșii', 'Ciorbă de burtă', 'Papanași'])
      expect(screen.getByRole('checkbox', { name: `Selectează „${n}”` })).toBeChecked()
  })
})
