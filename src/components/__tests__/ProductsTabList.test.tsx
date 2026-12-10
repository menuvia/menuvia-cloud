// Lista din fila Produse arată poza produsului (lotul C4d).
//
//   C4L1  desktop ȘI mobil: produsul cu poză are thumb-ul `_t.webp` leneș pe
//        rând; produsul fără poză păstrează emoji-ul (control pozitiv).
//        [PICĂ pe codul vechi: rândul randa doar `{p.emoji}`, nicio <img>]
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { Product, Category } from '../../hooks/useData'

const { data, ui } = vi.hoisted(() => ({
  data: { products: [] as Product[], categories: [] as Category[] },
  ui: { mobile: false },
}))

vi.mock('../ui/confirm', () => ({ confirm: async () => true }))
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
// Fișa unui produs EXISTENT pe growth își încarcă extra-urile și asocierile
// (supabase.from…): un mock `{}` ar arunca într-un async nesupravegheat, iar
// vitest pică rularea pe respingerea nefinalizată (recenzia #346).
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
    category_id: null,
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

const IMG = 'https://x.supabase.co/storage/v1/object/public/product-images/rest-1/abc'

beforeEach(() => {
  data.categories = [category('cat-a', 'Ciorbe', 0)]
  data.products = [
    product({ id: 'p1', name: 'Supă de roșii', category_id: 'cat-a', image_url: `${IMG}.webp` }),
    product({ id: 'p2', name: 'Ciorbă de burtă', category_id: 'cat-a', emoji: '🥣' }),
  ]
})

describe('ProductsTab — poza produsului în listă', () => {
  for (const mobile of [false, true]) {
    it(`C4L1 ${mobile ? 'mobil' : 'desktop'}: thumb leneș pe rândul cu poză, emoji fără poză`, () => {
      ui.mobile = mobile
      const { container } = render(tab())
      expect(screen.getByText('Supă de roșii')).toBeInTheDocument()
      const imgs = [...container.querySelectorAll('img')].filter((i) =>
        (i.getAttribute('src') ?? '').includes('/product-images/rest-1/'),
      )
      expect(imgs).toHaveLength(1)
      expect(imgs[0].getAttribute('src')).toBe(`${IMG}_t.webp`)
      expect(imgs[0].getAttribute('loading')).toBe('lazy')
      expect(screen.getByText('🥣')).toBeInTheDocument()
    })
  }
})
