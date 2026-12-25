// Fișa produsului → „Extras & Pereche”: extra-urile se EDITEAZĂ pe loc, se
// marchează (in)disponibile și se REORDONEAZĂ (lotul C4c). Înainte se puteau
// doar adăuga și șterge: un preț greșit cerea ștergerea (cu traducerile lui) și
// re-crearea la coadă, `is_available` (filtrat de meniul oaspetelui) n-avea
// comutator, iar ordinea din meniu era cea a creării.
// Mock-urile oglindesc ProductsTabOptions.test.tsx, cu UPDATE-uri înregistrate.
// (Prefixul C4C-X: verificat cu grep, nefolosit înainte.)
//
//   C4C-X1  „Editează extra-ul” → nume, preț cu VIRGULĂ → UPDATE pe acel
//           extra cu `price: 5.5`; rândul arată valorile noi. [PICĂ: fără
//           editare / `parseFloat('5,50')` = 5]
//   C4C-X12 un extra cu emoji salvat demult: nu se afișează și nu are câmp, iar
//           salvarea trimite DOAR numele și prețul, deci coloana rămâne
//           neatinsă. [PICĂ: `emoji` readus în UPDATE (ar goli valoarea) sau pe
//           rând]
//   C4C-X2  minusul și câmpul gol sunt refuzați lângă câmpuri, fără UPDATE
//           (CHECK `price >= 0`); Escape închide DOAR editorul, nu fișa.
//           [PICĂ: Escape fără `preventDefault` — fișa se închidea]
//           Control pozitiv: fișa rămâne deschisă, rândul revine neschimbat.
//   C4C-X3  comutatorul de disponibilitate trimite `is_available: false` și
//           marchează rândul; refuzul (0 rânduri) îl readuce. [PICĂ: fără
//           rollback — rândul rămânea „indisponibil” deși serverul refuzase]
//   C4C-X4  „Mută mai jos” scrie doar pozițiile schimbate și schimbă ordinea;
//           control: ultimul nu coboară. [PICĂ: fără butoane de ordine]
//   C4C-X5  ciorna editorului deschis (preț tastat, fără „Salvează” al lui)
//           supraviețuiește strângerii secțiunii și cere confirmare la ✕
//           (recenzia C4c — aceeași clasă ca ciornele de traducere O6c).
//           [PICĂ: ciorna ținută doar în editor / `confirmDiscard` fără
//           `extraEditDirty`] Control pozitiv: editorul doar deschis, neatins,
//           nu întreabă — fișa se închide direct.
//   C4C-X6  „Salvează” al fișei cu un extra editat nesalvat întreabă; „Rămân”
//           nu salvează produsul, „Salvează fișa fără ea” da. [PICĂ: fără
//           întrebarea `extraEdit_title` în doSave]
//   C4C-X7  două click-uri pe „mai jos” în același tick (fără randare între
//           ele, deci butonul încă activ) scriu o singură reordonare.
//           [PICĂ: garda mutabilă `extraGuard.reordering` scoasă]
//   C4C-X8  trecerea la editorul ALTUI extra cu o ciornă modificată întreabă;
//           „Continui editarea” păstrează ciorna (recenzia CodeRabbit pe #421).
//           [PICĂ: `openExtraEditor` fără întrebarea pe `extraEditDirty` —
//           ciorna lui Bacon se pierdea tăcut] Control pozitiv: un editor
//           neatins comută imediat, fără întrebare.
//   C4C-X9  o reordonare refuzată NU șterge o disponibilitate schimbată în aer:
//           nici revenirea la ordinea veche, nici recitirea (care întoarce încă
//           valoarea veche) nu o readuc. [PICĂ: `reloadExtras` fără
//           `reconcilePending` — Ou apărea din nou disponibil] Control pozitiv:
//           ordinea veche chiar revine.
//   C4C-X10 ordinea „recitire pornită → disponibilitate salvată → recitire
//           aplicată”: recitirea de după o reordonare refuzată ia rândul VECHI
//           (Ou disponibil), comutatorul reușește între timp, iar răspunsul
//           recitirii vine după. Ou rămâne indisponibil (recenzia CodeRabbit pe
//           #421, runda 2). [PICĂ pe 9973ed73: reușita ștergea intrarea din
//           `extraPendingEdits`, deci recitirea întârziată readucea „disponibil”]
//           Control pozitiv: baza are chiar `is_available: false`, iar ordinea
//           veche (recitirea pentru pozițiile scrise parțial) revine.
//   C4C-X11 două editări succesive pe ACELAȘI extra cât recitirea e în aer:
//           prețul (4) reușește, apoi comutatorul de disponibilitate reușește,
//           apoi vine răspunsul recitirii (3 lei, disponibil). Rămân AMBELE
//           valori noi (recenzia CodeRabbit pe #421, runda 3). [PICĂ pe
//           697d3180: comutatorul ÎNLOCUIA intrarea cu doar `{is_available}`,
//           deci recitirea întârziată readucea „+3,00 lei”] Control pozitiv:
//           baza are chiar prețul 4 și `is_available: false`.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Product, Category } from '../../hooks/useData'

type Upd = { table: string; patch: Record<string, unknown>; id: unknown }

const h = vi.hoisted(() => ({
  data: { products: [] as Product[], categories: [] as Category[] },
  rows: {} as Record<string, unknown[]>,
  updates: [] as Upd[],
  updateResult: 'ok' as 'ok' | 'zero',
  // Un UPDATE care așteaptă (C4C-X7): rezolvat de test.
  gate: null as Promise<void> | null,
  // Așteptare / refuz DOAR pentru anumite UPDATE-uri (C4C-X9).
  gateIf: null as ((u: Upd) => Promise<void> | null) | null,
  zeroIf: null as ((u: Upd) => boolean) | null,
  // Titlurile întrebărilor puse și răspunsul (C4C-X5/X6).
  confirmTitles: [] as string[],
  confirmAnswer: true,
  productUpdates: [] as Partial<Product>[],
  // C4C-X10: UPDATE-urile reușite se scriu în `rows`, iar citirea extra-urilor
  // poate fi ținută (cu instantaneul luat la momentul cererii).
  applyUpdates: false,
  selectGate: null as Promise<void> | null,
  extraSelects: 0,
}))

vi.mock('../ui/confirm', () => ({
  confirm: async (o: { title: string }) => {
    h.confirmTitles.push(o.title)
    return h.confirmAnswer
  },
}))
vi.mock('../../hooks/useData', () => ({
  useProducts: () => ({
    products: h.data.products,
    loading: false,
    error: null,
    create: async () => ({ data: null, error: null }),
    update: async (_id: string, f: Partial<Product>) => {
      h.productUpdates.push(f)
      return { data: null, error: null }
    },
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
        const u = { table, patch, id }
        h.updates.push(u)
        const wait = h.gateIf?.(u) ?? h.gate ?? Promise.resolve()
        const zero = h.zeroIf ? h.zeroIf(u) : h.updateResult === 'zero'
        return wait.then(() => {
          if (!zero && h.applyUpdates)
            h.rows[table] = (h.rows[table] ?? []).map((r) =>
              (r as { id: unknown }).id === id ? { ...(r as Record<string, unknown>), ...patch } : r,
            )
          return resolve({ data: zero ? [] : [{ id }], error: null })
        })
      }
      const snapshot = (h.rows[table] ?? []).map((r) => ({ ...(r as Record<string, unknown>) }))
      if (table === 'product_extras') h.extraSelects += 1
      const hold = table === 'product_extras' && h.selectGate ? h.selectGate : Promise.resolve()
      return hold.then(() => resolve({ data: snapshot, error: null }))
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
  h.gate = null
  h.gateIf = null
  h.zeroIf = null
  h.confirmTitles = []
  h.confirmAnswer = true
  h.productUpdates = []
  h.applyUpdates = false
  h.selectGate = null
  h.extraSelects = 0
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
  it('C4C-X1 numele și prețul cu virgulă pleacă pe acel extra', async () => {
    const { user, dlg } = await openExtras()
    await user.click(within(dlg).getByRole('button', { name: 'Editează extra-ul Bacon' }))
    const name = within(dlg).getByRole('textbox', { name: 'Numele extra-ului' })
    const price = within(dlg).getByRole('textbox', { name: 'Prețul extra-ului (lei)' })
    expect(price).toHaveValue('5')
    await user.clear(name)
    await user.type(name, 'Bacon crocant')
    await user.clear(price)
    await user.type(price, '5,50')
    await user.click(within(dlg).getAllByRole('button', { name: 'Salvează' })[0]!)
    expect(h.updates).toEqual([
      { table: 'product_extras', patch: { name: 'Bacon crocant', price: 5.5 }, id: 'e1' },
    ])
    expect(within(dlg).getByText('Bacon crocant')).toBeInTheDocument()
    expect(within(dlg).getByText('+5,50 lei')).toBeInTheDocument()
  })

  it('C4C-X12 un emoji salvat demult nu apare și nu e atins la salvare', async () => {
    const { user, dlg } = await openExtras()
    // „Ou” are 🥚 în bază (fixtura).
    expect(dlg.textContent).not.toContain('🥚')
    await user.click(within(dlg).getByRole('button', { name: 'Editează extra-ul Ou' }))
    expect(within(dlg).queryByRole('textbox', { name: /emoji/i })).toBeNull()
    const price = within(dlg).getByRole('textbox', { name: 'Prețul extra-ului (lei)' })
    await user.clear(price)
    await user.type(price, '4')
    await user.click(within(dlg).getAllByRole('button', { name: 'Salvează' })[0]!)
    expect(h.updates).toEqual([{ table: 'product_extras', patch: { name: 'Ou', price: 4 }, id: 'e2' }])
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
    expect(within(dlg).getByText('+5,00 lei')).toBeInTheDocument()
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

describe('ProductsTab — ciorna extra-ului editat nu se pierde tăcut (lotul C4c)', () => {
  it('C4C-X5 ciorna rămâne după strângerea secțiunii și cere confirmare la ✕', async () => {
    h.confirmAnswer = false
    const { user, dlg } = await openExtras()
    const toggle = within(dlg).getByRole('button', { name: /Extras & Pereche/ })
    await user.click(within(dlg).getByRole('button', { name: 'Editează extra-ul Bacon' }))
    const price = within(dlg).getByRole('textbox', { name: 'Prețul extra-ului (lei)' })
    await user.clear(price)
    await user.type(price, '6,50')
    // Strâns și redeschis: editorul s-a demontat, ciorna e tot acolo.
    await user.click(toggle)
    expect(within(dlg).queryByRole('textbox', { name: 'Prețul extra-ului (lei)' })).toBeNull()
    await user.click(toggle)
    expect(await within(dlg).findByRole('textbox', { name: 'Prețul extra-ului (lei)' })).toHaveValue('6,50')
    await user.click(within(dlg).getByRole('button', { name: 'Închide' }))
    expect(h.confirmTitles).toEqual(['Renunți la modificări?'])
    expect(screen.getByRole('dialog', { name: 'Editează produs' })).toBeInTheDocument()
    expect(h.updates).toEqual([])
  })

  it('C4C-X5 control: editorul doar deschis, neatins, nu întreabă', async () => {
    const { user, dlg } = await openExtras()
    await user.click(within(dlg).getByRole('button', { name: 'Editează extra-ul Bacon' }))
    expect(within(dlg).getByRole('textbox', { name: 'Prețul extra-ului (lei)' })).toHaveValue('5')
    await user.click(within(dlg).getByRole('button', { name: 'Închide' }))
    expect(h.confirmTitles).toEqual([])
    expect(screen.queryByRole('dialog', { name: 'Editează produs' })).toBeNull()
  })

  it('C4C-X6 „Salvează” al fișei întreabă înainte să piardă extra-ul editat', async () => {
    h.confirmAnswer = false
    const { user, dlg } = await openExtras()
    await user.click(within(dlg).getByRole('button', { name: 'Editează extra-ul Bacon' }))
    const name = within(dlg).getByRole('textbox', { name: 'Numele extra-ului' })
    await user.clear(name)
    await user.type(name, 'Bacon crocant')
    const sheetSave = () => {
      const all = within(dlg).getAllByRole('button', { name: 'Salvează' })
      return all[all.length - 1]
    }
    await user.click(sheetSave())
    expect(h.confirmTitles).toEqual(['Modificarea extra-ului nu e salvată'])
    expect(h.productUpdates).toEqual([])
    expect(screen.getByRole('dialog', { name: 'Editează produs' })).toBeInTheDocument()

    h.confirmAnswer = true
    await user.click(sheetSave())
    expect(h.productUpdates).toHaveLength(1)
    // Extra-ul NU s-a scris: omul a ales să salveze fișa fără el.
    expect(h.updates).toEqual([])
  })
})

describe('ProductsTab — ordinea extra-urilor fără dublu-submit (lotul C4c)', () => {
  it('C4C-X7 două click-uri în același tick scriu o singură reordonare', async () => {
    const { dlg } = await openExtras()
    let release: () => void = () => {}
    h.gate = new Promise<void>((r) => {
      release = r
    })
    const down = within(dlg).getByRole('button', { name: 'Mută „Bacon” mai jos' })
    // Un singur `act`: React nu randează între click-uri, deci doar garda
    // mutabilă îl poate opri pe al doilea.
    await act(async () => {
      fireEvent.click(down)
      fireEvent.click(down)
    })
    await waitFor(() => expect(h.updates.length).toBeGreaterThan(0))
    expect(h.updates).toHaveLength(1)
    await act(async () => {
      release()
    })
    await waitFor(() => expect(h.updates).toHaveLength(2))
    expect(extraNames(dlg)).toEqual(['Ou', 'Bacon'])
  })
})

describe('ProductsTab — editările extra-urilor nu se pierd tăcut (recenzia CodeRabbit pe #421)', () => {
  it('C4C-X8 trecerea la alt extra cu o ciornă modificată întreabă', async () => {
    h.confirmAnswer = false
    const { user, dlg } = await openExtras()
    await user.click(within(dlg).getByRole('button', { name: 'Editează extra-ul Bacon' }))
    const price = within(dlg).getByRole('textbox', { name: 'Prețul extra-ului (lei)' })
    await user.clear(price)
    await user.type(price, '6,50')
    await user.click(within(dlg).getByRole('button', { name: 'Editează extra-ul Ou' }))
    expect(h.confirmTitles).toEqual(['Modificarea extra-ului nu e salvată'])
    // „Continui editarea”: ciorna lui Bacon e tot acolo.
    expect(within(dlg).getByRole('textbox', { name: 'Numele extra-ului' })).toHaveValue('Bacon')
    expect(within(dlg).getByRole('textbox', { name: 'Prețul extra-ului (lei)' })).toHaveValue('6,50')

    h.confirmAnswer = true
    await user.click(within(dlg).getByRole('button', { name: 'Editează extra-ul Ou' }))
    expect(await within(dlg).findByRole('textbox', { name: 'Numele extra-ului' })).toHaveValue('Ou')
    expect(h.updates).toEqual([])

    // Control pozitiv: editorul lui Ou e neatins → comutarea e imediată.
    await user.click(within(dlg).getByRole('button', { name: 'Editează extra-ul Bacon' }))
    expect(h.confirmTitles).toHaveLength(2)
    expect(await within(dlg).findByRole('textbox', { name: 'Numele extra-ului' })).toHaveValue('Bacon')
    expect(within(dlg).getByRole('textbox', { name: 'Prețul extra-ului (lei)' })).toHaveValue('5')
  })

  it('C4C-X9 reordonarea refuzată păstrează disponibilitatea schimbată în aer', async () => {
    const { user, dlg } = await openExtras()
    let releaseOrder: () => void = () => {}
    const orderGate = new Promise<void>((r) => {
      releaseOrder = r
    })
    let releaseAvail: () => void = () => {}
    const availGate = new Promise<void>((r) => {
      releaseAvail = r
    })
    h.gateIf = (u) => ('display_order' in u.patch ? orderGate : 'is_available' in u.patch ? availGate : null)
    h.zeroIf = (u) => 'display_order' in u.patch
    await act(async () => {
      fireEvent.click(within(dlg).getByRole('button', { name: 'Mută „Bacon” mai jos' }))
    })
    expect(extraNames(dlg)).toEqual(['Ou', 'Bacon'])
    await user.click(within(dlg).getByRole('button', { name: 'Marchează extra-ul Ou indisponibil' }))
    expect(within(dlg).getByRole('button', { name: 'Marchează extra-ul Ou disponibil' })).toBeInTheDocument()
    // Refuzul reordonării: ordinea veche + recitirea (Ou încă disponibil în bază).
    await act(async () => {
      releaseOrder()
    })
    await waitFor(() => expect(extraNames(dlg)).toEqual(['Bacon', 'Ou']))
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0))
      })
    }
    expect(within(dlg).getByRole('button', { name: 'Marchează extra-ul Ou disponibil' })).toBeInTheDocument()
    await act(async () => {
      releaseAvail()
    })
    await waitFor(() => expect(within(dlg).getByRole('button', { name: 'Marchează extra-ul Ou disponibil' })).toBeEnabled())
    expect(h.updates.filter((u) => 'is_available' in u.patch)).toEqual([
      { table: 'product_extras', patch: { is_available: false }, id: 'e2' },
    ])
  })
})

describe('ProductsTab — o salvare reușită cât recitirea extra-urilor e în aer (recenzia CodeRabbit pe #421, runda 2)', () => {
  it('C4C-X10 recitire pornită → disponibilitate salvată → recitire aplicată: rămâne indisponibil', async () => {
    const { user, dlg } = await openExtras()
    h.applyUpdates = true
    let releaseOrder: () => void = () => {}
    const orderGate = new Promise<void>((r) => {
      releaseOrder = r
    })
    let releaseAvail: () => void = () => {}
    const availGate = new Promise<void>((r) => {
      releaseAvail = r
    })
    h.gateIf = (u) => ('display_order' in u.patch ? orderGate : 'is_available' in u.patch ? availGate : null)
    h.zeroIf = (u) => 'display_order' in u.patch
    await act(async () => {
      fireEvent.click(within(dlg).getByRole('button', { name: 'Mută „Bacon” mai jos' }))
    })
    await user.click(within(dlg).getByRole('button', { name: 'Marchează extra-ul Ou indisponibil' }))
    // Recitirea de după refuz ia instantaneul ACUM (Ou încă disponibil în bază) și așteaptă.
    let releaseRead: () => void = () => {}
    h.selectGate = new Promise<void>((r) => {
      releaseRead = r
    })
    const selectsBefore = h.extraSelects
    await act(async () => {
      releaseOrder()
    })
    await waitFor(() => expect(h.extraSelects).toBeGreaterThan(selectsBefore))
    // Comutatorul reușește cât recitirea e în aer.
    await act(async () => {
      releaseAvail()
    })
    await waitFor(() => expect(within(dlg).getByRole('button', { name: 'Marchează extra-ul Ou disponibil' })).toBeEnabled())
    // Control pozitiv: baza are chiar valoarea nouă.
    expect((h.rows.product_extras ?? []).find((r) => (r as { id: string }).id === 'e2')).toMatchObject({ is_available: false })
    await act(async () => {
      releaseRead()
    })
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0))
      })
    }
    expect(within(dlg).getByRole('button', { name: 'Marchează extra-ul Ou disponibil' })).toBeInTheDocument()
    expect(within(dlg).queryByRole('button', { name: 'Marchează extra-ul Ou indisponibil' })).toBeNull()
    expect(extraNames(dlg)).toEqual(['Bacon', 'Ou'])
  })

  it('C4C-X11 recitire pornită → preț salvat → disponibilitate salvată → recitire aplicată: ambele rămân', async () => {
    const { user, dlg } = await openExtras()
    h.applyUpdates = true
    let releaseOrder: () => void = () => {}
    const orderGate = new Promise<void>((r) => {
      releaseOrder = r
    })
    h.gateIf = (u) => ('display_order' in u.patch ? orderGate : null)
    h.zeroIf = (u) => 'display_order' in u.patch
    await act(async () => {
      fireEvent.click(within(dlg).getByRole('button', { name: 'Mută „Bacon” mai jos' }))
    })
    // Recitirea de după refuz ia instantaneul ACUM (Ou: 3 lei, disponibil) și așteaptă.
    let releaseRead: () => void = () => {}
    h.selectGate = new Promise<void>((r) => {
      releaseRead = r
    })
    const selectsBefore = h.extraSelects
    await act(async () => {
      releaseOrder()
    })
    await waitFor(() => expect(h.extraSelects).toBeGreaterThan(selectsBefore))
    // Prețul nou reușește cât recitirea e în aer…
    await user.click(within(dlg).getByRole('button', { name: 'Editează extra-ul Ou' }))
    const price = within(dlg).getByRole('textbox', { name: 'Prețul extra-ului (lei)' })
    await user.clear(price)
    await user.type(price, '4')
    await user.click(within(dlg).getAllByRole('button', { name: 'Salvează' })[0]!)
    await waitFor(() => expect(within(dlg).getByRole('button', { name: 'Editează extra-ul Ou' })).toBeEnabled())
    expect(within(dlg).getByText('+4,00 lei')).toBeInTheDocument()
    // …apoi comutatorul, pe ACELAȘI extra.
    await user.click(within(dlg).getByRole('button', { name: 'Marchează extra-ul Ou indisponibil' }))
    await waitFor(() => expect(within(dlg).getByRole('button', { name: 'Marchează extra-ul Ou disponibil' })).toBeEnabled())
    // Control pozitiv: baza are ambele valori noi.
    expect((h.rows.product_extras ?? []).find((r) => (r as { id: string }).id === 'e2')).toMatchObject({
      price: 4,
      is_available: false,
    })
    await act(async () => {
      releaseRead()
    })
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0))
      })
    }
    expect(within(dlg).getByText('+4,00 lei')).toBeInTheDocument()
    expect(within(dlg).queryByText('+3,00 lei')).toBeNull()
    expect(within(dlg).getByRole('button', { name: 'Marchează extra-ul Ou disponibil' })).toBeInTheDocument()
  })
})
