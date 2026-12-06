// Fișa produsului → „Extras & Pereche”: extra-urile se EDITEAZĂ pe loc, se
// marchează (in)disponibile și se REORDONEAZĂ (lotul C4c). Înainte se puteau
// doar adăuga și șterge: un preț greșit cerea ștergerea (cu traducerile lui) și
// re-crearea la coadă, `is_available` (filtrat de meniul oaspetelui) n-avea
// comutator, iar ordinea din meniu era cea a creării.
// Mock-urile oglindesc ProductsTabOptions.test.tsx, cu UPDATE-uri înregistrate.
// (Prefixul C4C-X: verificat cu grep, nefolosit înainte.)
//
//   C4C-X1  „Editează extra-ul” → nume, preț cu VIRGULĂ, emoji → UPDATE pe acel
//           extra cu `price: 5.5`; rândul arată valorile noi. [PICĂ: fără
//           editare / `parseFloat('5,50')` = 5]
//   C4C-X2  minusul și câmpul gol sunt refuzați lângă câmpuri, fără UPDATE
//           (CHECK `price >= 0`); Escape închide DOAR editorul, nu fișa.
//           [PICĂ: Escape fără `preventDefault` — fișa se închidea]
//           Control pozitiv: fișa rămâne deschisă, rândul revine neschimbat.
//   C4C-X3  comutatorul de disponibilitate trimite `is_available: false` și
//           marchează rândul; refuzul (0 rânduri) îl readuce. [PICĂ: fără
//           rollback — rândul rămânea „indisponibil” deși serverul refuzase]
//   C4C-X4  „Mută mai jos” scrie doar pozițiile schimbate și schimbă ordinea;
//           control: ultimul nu coboară. [PICĂ: fără butoane de ordine]
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Product, Category } from '../../hooks/useData'

type Upd = { table: string; patch: Record<string, unknown>; id: unknown }

const h = vi.hoisted(() => ({
  data: { products: [] as Product[], categories: [] as Category[] },
  rows: {} as Record<string, unknown[]>,
  updates: [] as Upd[],
  updateResult: 'ok' as 'ok' | 'zero',
}))

vi.mock('../ui/confirm', () => ({ confirm: async () => true }))
vi.mock('../../hooks/useData', () => ({
  useProducts: () => ({
    products: h.data.products,
    loading: false,
    error: null,
    create: async () => ({ data: null, error: null }),
    update: async () => ({ data: null, error: null }),
    remove: vi.fn(),
    toggleActive: vi.fn(),
    toggleSoldOut: vi.fn(),
    toggleDailySpecial: vi.fn(),
    refetch: vi.fn(),
  }),
  useCategories: () => ({
    categories: h.data.categories,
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
  function builder(table: string) {
    let op = 'select'
    let patch: Record<string, unknown> = {}
    let id: unknown = null
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'neq', 'order', 'in']) b[m] = () => b
    b.eq = (col: string, v: unknown) => {
      if (col === 'id') id = v
      return b
    }
    b.update = (p: Record<string, unknown>) => {
      op = 'update'
      patch = p
      return b
    }
    b.then = (resolve: (v: { data: unknown[]; error: null }) => unknown) => {
      if (op === 'update') {
        h.updates.push({ table, patch, id })
        return Promise.resolve({ data: h.updateResult === 'ok' ? [{ id }] : [], error: null }).then(resolve)
      }
      return Promise.resolve({ data: h.rows[table] ?? [], error: null }).then(resolve)
    }
    return b
  }
  return { supabase: { from: (t: string) => builder(t) } }
})
vi.mock('../../lib/modifierLinks', () => ({
  fetchProductGroupIds: async () => [],
  setProductModifierGroups: async () => {},
}))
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

function product(): Product {
  return {
    id: 'p1',
    restaurant_id: 'rest-1',
    category_id: 'cat-a',
    name: 'Pizza',
    description: null,
    price: 30,
    emoji: '🍕',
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
  }
}

beforeEach(() => {
  h.data.categories = [{ id: 'cat-a', restaurant_id: 'rest-1', name: 'Pizza', emoji: '🍕', display_order: 0, meta_text: null }]
  h.data.products = [product()]
  h.rows = {
    product_extras: [
      { id: 'e1', name: 'Bacon', price: 5, emoji: null, display_order: 0, is_available: true, translations: {} },
      { id: 'e2', name: 'Ou', price: 3, emoji: '🥚', display_order: 1, is_available: true, translations: {} },
    ],
  }
  h.updates = []
  h.updateResult = 'ok'
})

async function openExtras() {
  const user = userEvent.setup()
  render(
    <ProductsTab
      restaurantId="rest-1"
      plan="growth"
      onUpgrade={() => {}}
      userId="u1"
      canUseAi={false}
      canUseAiMenu={false}
      canManageRecipes={false}
      surface={surfaceFor('growth')}
    />,
  )
  await user.click(screen.getAllByRole('button', { name: 'Editează produsul' })[0])
  const dlg = await screen.findByRole('dialog', { name: 'Editează produs' })
  await user.click(within(dlg).getByRole('button', { name: /Extras & Pereche/ }))
  await within(dlg).findByRole('button', { name: 'Editează extra-ul Bacon' })
  return { user, dlg }
}

function extraNames(dlg: HTMLElement): string[] {
  return within(dlg)
    .getAllByRole('button', { name: /^Editează extra-ul / })
    .map((b) => (b.getAttribute('aria-label') ?? '').replace('Editează extra-ul ', ''))
}

describe('ProductsTab — extra-urile se editează pe loc (lotul C4c)', () => {
  it('C4C-X1 nume, preț cu virgulă și emoji pleacă pe acel extra', async () => {
    const { user, dlg } = await openExtras()
    await user.click(within(dlg).getByRole('button', { name: 'Editează extra-ul Bacon' }))
    const name = within(dlg).getByRole('textbox', { name: 'Numele extra-ului' })
    const price = within(dlg).getByRole('textbox', { name: 'Prețul extra-ului (lei)' })
    expect(price).toHaveValue('5')
    await user.clear(name)
    await user.type(name, 'Bacon crocant')
    await user.clear(price)
    await user.type(price, '5,50')
    await user.type(within(dlg).getByRole('textbox', { name: 'Emoji-ul extra-ului' }), 'B')
    await user.click(within(dlg).getAllByRole('button', { name: 'Salvează' })[0]!)
    expect(h.updates).toEqual([
      { table: 'product_extras', patch: { name: 'Bacon crocant', price: 5.5, emoji: 'B' }, id: 'e1' },
    ])
    expect(within(dlg).getByText('Bacon crocant')).toBeInTheDocument()
    expect(within(dlg).getByText('+5.50 lei')).toBeInTheDocument()
  })

  it('C4C-X2 minusul și golul refuzate; Escape închide doar editorul', async () => {
    const { user, dlg } = await openExtras()
    await user.click(within(dlg).getByRole('button', { name: 'Editează extra-ul Bacon' }))
    const price = within(dlg).getByRole('textbox', { name: 'Prețul extra-ului (lei)' })
    await user.clear(price)
    await user.type(price, '-5')
    await user.click(within(dlg).getAllByRole('button', { name: 'Salvează' })[0]!)
    expect(within(dlg).getByRole('alert')).toHaveTextContent(/de la 0 în sus/)
    await user.clear(price)
    await user.click(within(dlg).getAllByRole('button', { name: 'Salvează' })[0]!)
    expect(within(dlg).getByRole('alert')).toHaveTextContent(/de la 0 în sus/)
    expect(h.updates).toEqual([])
    await user.keyboard('{Escape}')
    expect(screen.getByRole('dialog', { name: 'Editează produs' })).toBeInTheDocument()
    expect(within(dlg).queryByRole('textbox', { name: 'Prețul extra-ului (lei)' })).toBeNull()
    expect(within(dlg).getByText('+5.00 lei')).toBeInTheDocument()
  })

  it('C4C-X3 disponibilitatea: trimisă, apoi readusă la refuz', async () => {
    const { user, dlg } = await openExtras()
    await user.click(within(dlg).getByRole('button', { name: 'Marchează extra-ul Ou indisponibil' }))
    expect(h.updates).toEqual([{ table: 'product_extras', patch: { is_available: false }, id: 'e2' }])
    expect(await within(dlg).findByRole('button', { name: 'Marchează extra-ul Ou disponibil' })).toBeInTheDocument()

    h.updateResult = 'zero'
    await user.click(within(dlg).getByRole('button', { name: 'Marchează extra-ul Bacon indisponibil' }))
    expect(h.updates).toHaveLength(2)
    expect(await within(dlg).findByRole('button', { name: 'Marchează extra-ul Bacon indisponibil' })).toBeInTheDocument()
  })

  it('C4C-X4 „mai jos” scrie doar pozițiile schimbate; control: ultimul nu coboară', async () => {
    const { user, dlg } = await openExtras()
    expect(within(dlg).getByRole('button', { name: 'Mută „Ou” mai jos' })).toBeDisabled()
    await user.click(within(dlg).getByRole('button', { name: 'Mută „Bacon” mai jos' }))
    expect(h.updates).toEqual([
      { table: 'product_extras', patch: { display_order: 0 }, id: 'e2' },
      { table: 'product_extras', patch: { display_order: 1 }, id: 'e1' },
    ])
    expect(extraNames(dlg)).toEqual(['Ou', 'Bacon'])
  })
})
