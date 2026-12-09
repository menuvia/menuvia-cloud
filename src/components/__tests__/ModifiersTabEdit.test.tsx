// Meniu → Opțiuni: opțiunile se EDITEAZĂ pe loc și se REORDONEAZĂ (lotul C4c).
// Înainte o opțiune se putea doar adăuga, marca și șterge: un preț greșit cerea
// ștergerea și re-crearea (cu traducerile pierdute, la coada listei), iar
// ordinea văzută de oaspete (`display_order`) era ordinea creării.
// Mock-ul de supabase oglindește ModifiersTabLinks.test.tsx, cu UPDATE-uri
// înregistrate pe id și un rezultat comandat de test.
// (Prefixul C4C-M: verificat cu grep, nefolosit înainte.)
//
//   C4C-M1  „Editează” → nume + preț cu VIRGULĂ („4,50”) → UPDATE pe acea
//           opțiune cu `price_delta: 4.5`; rândul arată imediat valorile noi.
//           [PICĂ: fără buton de editare / `parseFloat('4,50')` = 4]
//           Control pozitiv: prețul gol pleacă 0 („Inclus”).
//   C4C-M2  un preț fără formă de număr e refuzat LÂNGĂ câmpuri, fără UPDATE,
//           editorul rămâne deschis. [PICĂ: validarea scoasă — „abc” pleca 0]
//   C4C-M3  refuzul serverului (UPDATE cu 0 rânduri = RLS) readuce valorile
//           vechi și arată eroarea în card. [PICĂ: fără rollback — lista
//           mințea cu un nume pe care serverul nu l-a salvat]
//   C4C-M4  „Mută mai sus” renumerotează și scrie DOAR pozițiile schimbate;
//           ordinea din listă se schimbă; butonul de sus e dezactivat pe prima
//           opțiune (control). [PICĂ: fără butoane de ordine]
//   C4C-M5  cât o reordonare e în aer, butoanele grupului sunt dezactivate
//           (fără dublu-submit); un refuz readuce ordinea veche și o spune.
//           [PICĂ: `busy={reorderingFor.has(g.id)}` scos — butonul rămânea
//           activ. NU prinde scoaterea gărzii `reorderBusy`: butonul e deja
//           dezactivat la al doilea click, deci acela nu mai pleacă — de asta M6]
//   C4C-M6  DOUĂ click-uri în același tick (înainte de orice randare, deci cu
//           butonul încă activ) scriu o singură reordonare. [PICĂ: garda
//           mutabilă `reorderBusy` scoasă — al doilea apel scria din nou]
//           Control pozitiv: după răspuns, un click nou scrie din nou.
//   C4C-M7  cât salvarea unei opțiuni e în aer, butonul ei de editare e
//           dezactivat (recenzia C4c: redeschiderea + a doua salvare, cu prima
//           refuzată, lăsa lista pe valorile vechi și baza pe cele noi).
//           [PICĂ: `disabled={optionPending.has(o.id)}` scos] Control pozitiv:
//           după răspuns butonul e din nou activ, iar celelalte opțiuni nu
//           sunt blocate în timpul salvării.
//   C4C-M8  o citire liniștită (bifa altei opțiuni) cât salvarea unui preț e în
//           aer NU readuce prețul vechi; după reușită rămâne cel nou (recenzia
//           CodeRabbit pe #421). [PICĂ: `load` fără `reconcilePending` — citirea
//           întoarce 3 lei și rândul rămâne pe 3 după reușită] Control pozitiv:
//           bifa a plecat și o citire chiar a avut loc.
//   C4C-M9  o citire liniștită ÎNTRE cele două scrieri ale unei reordonări nu
//           strică ordinea afișată; după reușită lista arată ordinea salvată.
//           [PICĂ: fără `pending.order` — lista revenea la ordinea citită]
//   C4C-M10 o reordonare a localului A refuzată DUPĂ ce s-a ales localul B nu
//           recitește lista lui A peste B. [PICĂ: fără garda `shownRestaurant`
//           — rândurile lui A apăreau sub B] Control pozitiv: în același local
//           refuzul recitește lista (C4C-M5).
//   C4C-M11 ordinea „citire pornită → salvare reușită → citire aplicată”: bifa
//           altei opțiuni pornește o citire care ia prețul VECHI și așteaptă
//           produsele; salvarea reușește între timp; răspunsul citirii vine
//           după. Prețul salvat rămâne (recenzia CodeRabbit pe #421, runda 2).
//           [PICĂ pe 9973ed73: reușita ștergea intrarea din `pending.fields`,
//           deci citirea întârziată readucea „+3 lei”] Control pozitiv: baza
//           are chiar prețul nou și citirea chiar a citit opțiunile înainte.
//   C4C-M12 aceeași ordine pentru o reordonare (citirea ia pozițiile pe
//           jumătate scrise); după reușită lista arată ordinea salvată, iar
//           mutarea următoare lasă baza FĂRĂ poziții dublate. [PICĂ pe
//           9973ed73: fără `settlePending` — lista revenea la Dulce, Picant,
//           Usturoi, iar mutarea următoare scria din poziții vechi]
//   C4C-M13 citire pornită (ia prețul 3) → salvarea lui 5 reușește → a doua
//           salvare, 7, e refuzată → răspunsul citirii vine după. Lista arată 5,
//           cât are baza (recenzia CodeRabbit pe #421, runda 3). [PICĂ pe
//           697d3180: a doua editare ÎNLOCUIA intrarea lui 5, iar refuzul o
//           ȘTERGEA — citirea întârziată readucea „+3 lei”] Control pozitiv:
//           baza are chiar 5, iar rollback-ul de după refuz arată 5.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

type Upd = { table: string; patch: Record<string, unknown>; id: unknown }

const h = vi.hoisted(() => ({
  tables: {} as Record<string, unknown[]>,
  updates: [] as Upd[],
  // 'ok' = un rând; 'zero' = refuz RLS (0 rânduri, fără eroare).
  updateResult: 'ok' as 'ok' | 'zero',
  // Un UPDATE care așteaptă (C4C-M5): rezolvat de test.
  gate: null as Promise<void> | null,
  // Așteptare DOAR pentru anumite UPDATE-uri (C4C-M8/M9); celelalte trec.
  gateIf: null as ((u: Upd) => Promise<void> | null) | null,
  // Grupurile pe local (C4C-M10); implicit `tables.modifier_groups`.
  groupsByRestaurant: null as Record<string, unknown[]> | null,
  selects: 0,
  // C4C-M11/M12: UPDATE-urile reușite se scriu în `tables` (baza „reală”), iar
  // citirea produselor (pasul de după opțiuni din `load`) poate fi ținută.
  applyUpdates: false,
  productsGate: null as Promise<void> | null,
  productCalls: 0,
}))

vi.mock('../../lib/supabase', () => {
  function builder(table: string) {
    let op = 'select'
    let patch: Record<string, unknown> = {}
    let id: unknown = null
    let rid: unknown = null
    let inIds: unknown[] | null = null
    let ordered = false
    const b: Record<string, unknown> = {}
    b.select = () => b
    b.order = () => {
      ordered = true
      return b
    }
    b.in = (_col: string, v: unknown[]) => {
      inIds = v
      return b
    }
    b.eq = (col: string, v: unknown) => {
      if (col === 'id') id = v
      if (col === 'restaurant_id') rid = v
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
        return wait.then(() => {
          if (h.updateResult === 'ok' && h.applyUpdates)
            h.tables[table] = (h.tables[table] ?? []).map((r) =>
              (r as { id: unknown }).id === id ? { ...(r as Record<string, unknown>), ...patch } : r,
            )
          return resolve({ data: h.updateResult === 'ok' ? [{ id }] : [], error: null })
        })
      }
      if (table === 'modifier_groups') h.selects += 1
      let rows = h.tables[table] ?? []
      if (table === 'modifier_groups' && h.groupsByRestaurant) rows = h.groupsByRestaurant[String(rid)] ?? []
      if (table === 'modifier_options' && inIds)
        rows = rows.filter((r) => (inIds ?? []).includes((r as { modifier_group_id: unknown }).modifier_group_id))
      // Instantaneu la momentul citirii (o scriere de după nu-l schimbă), sortat
      // ca `.order('display_order')` pe server.
      rows = rows.map((r) => ({ ...(r as Record<string, unknown>) }))
      if (ordered)
        rows = rows
          .map((r, i) => ({ r: r as { display_order?: number }, i }))
          .sort((x, y) => (x.r.display_order ?? 0) - (y.r.display_order ?? 0) || x.i - y.i)
          .map((x) => x.r)
      return Promise.resolve({ data: rows, error: null }).then(resolve)
    }
    return b
  }
  return { supabase: { from: (t: string) => builder(t) } }
})
vi.mock('../../lib/modifierLinks', () => ({
  fetchModifierGroupLinks: async () => [],
  fetchLinkableProducts: async () => {
    h.productCalls += 1
    if (h.productsGate) await h.productsGate
    return []
  },
  setModifierGroupProducts: async () => {},
}))
vi.mock('../ui/confirm', () => ({ confirm: vi.fn(async () => true) }))

import ModifiersTab from '../ModifiersTab'

beforeEach(() => {
  h.tables.modifier_groups = [
    { id: 'g-sos', name: 'Sos', selection_type: 'single', is_required: false, min_select: 0, max_select: null, display_order: 0 },
  ]
  h.tables.modifier_options = [
    { id: 'o-a', modifier_group_id: 'g-sos', name: 'Dulce', price_delta: 0, is_available: true, display_order: 0 },
    { id: 'o-b', modifier_group_id: 'g-sos', name: 'Picant', price_delta: 3, is_available: true, display_order: 1 },
    { id: 'o-c', modifier_group_id: 'g-sos', name: 'Usturoi', price_delta: 2, is_available: true, display_order: 2 },
  ]
  h.updates = []
  h.updateResult = 'ok'
  h.gate = null
  h.gateIf = null
  h.groupsByRestaurant = null
  h.selects = 0
  h.applyUpdates = false
  h.productsGate = null
  h.productCalls = 0
})

async function settle() {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
  }
}

function optionNames(): string[] {
  return screen
    .getAllByRole('button', { name: /^Editează opțiunea / })
    .map((b) => (b.getAttribute('aria-label') ?? '').replace('Editează opțiunea ', ''))
}

describe('ModifiersTab — opțiunile se editează pe loc (lotul C4c)', () => {
  it('C4C-M1 nume + preț cu virgulă pleacă pe acea opțiune; control: gol = Inclus', async () => {
    const user = userEvent.setup()
    render(<ModifiersTab restaurantId="r1" />)
    await user.click(await screen.findByRole('button', { name: 'Editează opțiunea Picant' }))
    const name = screen.getByRole('textbox', { name: 'Numele opțiunii' })
    const price = screen.getByRole('textbox', { name: /Preț suplimentar \(lei/ })
    expect(price).toHaveValue('3')
    await user.clear(name)
    await user.type(name, 'Foarte picant')
    await user.clear(price)
    await user.type(price, '4,50')
    await user.click(screen.getByRole('button', { name: 'Salvează' }))
    expect(h.updates).toEqual([
      { table: 'modifier_options', patch: { name: 'Foarte picant', price_delta: 4.5 }, id: 'o-b' },
    ])
    expect(await screen.findByText('Foarte picant')).toBeInTheDocument()
    expect(screen.getByText('+4,5 lei')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Editează opțiunea Usturoi' }))
    await user.clear(screen.getByRole('textbox', { name: /Preț suplimentar \(lei/ }))
    await user.click(screen.getByRole('button', { name: 'Salvează' }))
    expect(h.updates[1]).toEqual({ table: 'modifier_options', patch: { name: 'Usturoi', price_delta: 0 }, id: 'o-c' })
  })

  it('C4C-M2 prețul fără formă de număr e refuzat lângă câmpuri, fără UPDATE', async () => {
    const user = userEvent.setup()
    render(<ModifiersTab restaurantId="r1" />)
    await user.click(await screen.findByRole('button', { name: 'Editează opțiunea Picant' }))
    const price = screen.getByRole('textbox', { name: /Preț suplimentar \(lei/ })
    await user.clear(price)
    await user.type(price, 'abc')
    await user.click(screen.getByRole('button', { name: 'Salvează' }))
    expect(h.updates).toEqual([])
    expect(screen.getByRole('alert')).toHaveTextContent(/număr între -10000 și 10000/)
    expect(price).toHaveAttribute('aria-invalid', 'true')
    // Editorul rămâne deschis cu ce s-a tastat.
    expect(price).toHaveValue('abc')
  })

  it('C4C-M3 refuzul serverului readuce valorile vechi și arată eroarea', async () => {
    h.updateResult = 'zero'
    const user = userEvent.setup()
    render(<ModifiersTab restaurantId="r1" />)
    await user.click(await screen.findByRole('button', { name: 'Editează opțiunea Picant' }))
    const name = screen.getByRole('textbox', { name: 'Numele opțiunii' })
    await user.clear(name)
    await user.type(name, 'Alt nume')
    await user.click(screen.getByRole('button', { name: 'Salvează' }))
    expect(h.updates).toHaveLength(1)
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText('Alt nume')).toBeNull()
    expect(screen.getByText('Picant')).toBeInTheDocument()
  })
})

describe('ModifiersTab — ordinea opțiunilor (lotul C4c)', () => {
  it('C4C-M4 „mai sus” scrie doar pozițiile schimbate; control: prima nu urcă', async () => {
    const user = userEvent.setup()
    render(<ModifiersTab restaurantId="r1" />)
    await screen.findByRole('button', { name: 'Editează opțiunea Usturoi' })
    expect(screen.getByRole('button', { name: 'Mută „Dulce” mai sus' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Mută „Usturoi” mai jos' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Mută „Usturoi” mai sus' }))
    expect(h.updates).toEqual([
      { table: 'modifier_options', patch: { display_order: 1 }, id: 'o-c' },
      { table: 'modifier_options', patch: { display_order: 2 }, id: 'o-b' },
    ])
    expect(optionNames()).toEqual(['Dulce', 'Usturoi', 'Picant'])
  })

  it('C4C-M5 fără dublu-submit cât e în aer; refuzul readuce ordinea veche', async () => {
    let release: () => void = () => {}
    h.gate = new Promise<void>((r) => {
      release = r
    })
    h.updateResult = 'zero'
    const user = userEvent.setup()
    render(<ModifiersTab restaurantId="r1" />)
    await screen.findByRole('button', { name: 'Editează opțiunea Usturoi' })
    const selectsBefore = h.selects
    await user.click(screen.getByRole('button', { name: 'Mută „Usturoi” mai sus' }))
    // În aer: ordinea nouă e pe ecran, butoanele grupului sunt dezactivate.
    expect(optionNames()).toEqual(['Dulce', 'Usturoi', 'Picant'])
    expect(screen.getByRole('button', { name: 'Mută „Dulce” mai jos' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Mută „Dulce” mai jos' }))
    expect(h.updates).toHaveLength(1)
    release()
    // Refuz: ordinea veche revine, eroarea e în card, lista se recitește.
    expect(await screen.findByRole('alert')).toHaveTextContent(/.+/)
    await waitFor(() => expect(optionNames()).toEqual(['Dulce', 'Picant', 'Usturoi']))
    expect(h.updates).toHaveLength(1)
    await waitFor(() => expect(h.selects).toBeGreaterThan(selectsBefore))
  })

  it('C4C-M6 două click-uri în același tick scriu o singură reordonare', async () => {
    let release: () => void = () => {}
    h.gate = new Promise<void>((r) => {
      release = r
    })
    render(<ModifiersTab restaurantId="r1" />)
    await screen.findByRole('button', { name: 'Editează opțiunea Usturoi' })
    const up = screen.getByRole('button', { name: 'Mută „Usturoi” mai sus' })
    // Un singur `act`: React nu randează între cele două click-uri, deci
    // `disabled` din stare nu poate opri al doilea — doar garda mutabilă.
    await act(async () => {
      fireEvent.click(up)
      fireEvent.click(up)
    })
    await waitFor(() => expect(h.updates.length).toBeGreaterThan(0))
    expect(h.updates).toHaveLength(1)
    await act(async () => {
      release()
    })
    await waitFor(() => expect(h.updates).toHaveLength(2))
    expect(optionNames()).toEqual(['Dulce', 'Usturoi', 'Picant'])
    // Control pozitiv: garda se eliberează după răspuns.
    h.gate = null
    await waitFor(() => expect(screen.getByRole('button', { name: 'Mută „Picant” mai sus' })).toBeEnabled())
    await userEvent.setup().click(screen.getByRole('button', { name: 'Mută „Picant” mai sus' }))
    await waitFor(() => expect(h.updates).toHaveLength(4))
    expect(optionNames()).toEqual(['Dulce', 'Picant', 'Usturoi'])
  })
})

describe('ModifiersTab — o salvare în aer blochează redeschiderea (lotul C4c)', () => {
  it('C4C-M7 editarea e dezactivată cât salvarea opțiunii e în aer', async () => {
    let release: () => void = () => {}
    h.gate = new Promise<void>((r) => {
      release = r
    })
    const user = userEvent.setup()
    render(<ModifiersTab restaurantId="r1" />)
    await user.click(await screen.findByRole('button', { name: 'Editează opțiunea Picant' }))
    const name = screen.getByRole('textbox', { name: 'Numele opțiunii' })
    await user.clear(name)
    await user.type(name, 'A')
    await user.click(screen.getByRole('button', { name: 'Salvează' }))
    expect(h.updates).toHaveLength(1)
    // În aer: rândul arată valoarea nouă, dar nu se poate redeschide.
    expect(screen.getByRole('button', { name: 'Editează opțiunea A' })).toBeDisabled()
    // Control: celelalte opțiuni rămân editabile.
    expect(screen.getByRole('button', { name: 'Editează opțiunea Usturoi' })).toBeEnabled()
    await act(async () => {
      release()
    })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Editează opțiunea A' })).toBeEnabled())
  })
})

describe('ModifiersTab — citirile liniștite nu strică editările în aer (recenzia CodeRabbit pe #421)', () => {
  it('C4C-M8 prețul salvat rămâne după o citire făcută cât salvarea era în aer', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    h.gateIf = (u) => ('price_delta' in u.patch ? gate : null)
    const user = userEvent.setup()
    render(<ModifiersTab restaurantId="r1" />)
    await user.click(await screen.findByRole('button', { name: 'Editează opțiunea Picant' }))
    const price = screen.getByRole('textbox', { name: /Preț suplimentar \(lei/ })
    await user.clear(price)
    await user.type(price, '6')
    await user.click(screen.getByRole('button', { name: 'Salvează' }))
    expect(screen.getByText('+6 lei')).toBeInTheDocument()
    const selectsBefore = h.selects
    // Bifa altei opțiuni → UPDATE (trece) + citire liniștită cu prețul VECHI.
    await user.click(screen.getAllByRole('button', { name: 'Marchează indisponibil' })[0]!)
    await waitFor(() => expect(h.selects).toBeGreaterThan(selectsBefore))
    expect(h.updates.some((u) => 'is_available' in u.patch)).toBe(true)
    expect(screen.getByText('+6 lei')).toBeInTheDocument()
    expect(screen.queryByText('+3 lei')).toBeNull()
    await act(async () => {
      release()
    })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Editează opțiunea Picant' })).toBeEnabled())
    expect(screen.getByText('+6 lei')).toBeInTheDocument()
    expect(screen.queryByText('+3 lei')).toBeNull()
  })

  it('C4C-M9 o citire între scrierile reordonării nu schimbă ordinea afișată', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    // A doua scriere (o-b → 2) așteaptă; prima (o-c → 1) trece.
    h.gateIf = (u) => (u.id === 'o-b' && 'display_order' in u.patch ? gate : null)
    const user = userEvent.setup()
    render(<ModifiersTab restaurantId="r1" />)
    await screen.findByRole('button', { name: 'Editează opțiunea Usturoi' })
    await user.click(screen.getByRole('button', { name: 'Mută „Usturoi” mai sus' }))
    await waitFor(() => expect(h.updates).toHaveLength(2))
    const selectsBefore = h.selects
    // Între scrieri: o bifă pe „Dulce” recitește lista (ordinea veche din bază).
    await user.click(screen.getAllByRole('button', { name: 'Marchează indisponibil' })[0]!)
    await waitFor(() => expect(h.selects).toBeGreaterThan(selectsBefore))
    expect(optionNames()).toEqual(['Dulce', 'Usturoi', 'Picant'])
    await act(async () => {
      release()
    })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Mută „Dulce” mai jos' })).toBeEnabled())
    expect(optionNames()).toEqual(['Dulce', 'Usturoi', 'Picant'])
  })

  it('C4C-M10 refuzul unei reordonări din alt local nu recitește lista peste cel ales', async () => {
    h.groupsByRestaurant = {
      r1: h.tables.modifier_groups ?? [],
      r2: [{ id: 'g-ver', name: 'Garnitură', selection_type: 'single', is_required: false, min_select: 0, max_select: null, display_order: 0 }],
    }
    h.tables.modifier_options = [
      ...(h.tables.modifier_options ?? []),
      { id: 'o-x', modifier_group_id: 'g-ver', name: 'Verde', price_delta: 0, is_available: true, display_order: 0 },
    ]
    let release: () => void = () => {}
    h.gate = new Promise<void>((r) => {
      release = r
    })
    h.updateResult = 'zero'
    const user = userEvent.setup()
    const { rerender } = render(<ModifiersTab restaurantId="r1" />)
    await screen.findByRole('button', { name: 'Editează opțiunea Usturoi' })
    await user.click(screen.getByRole('button', { name: 'Mută „Usturoi” mai sus' }))
    expect(h.updates).toHaveLength(1)
    // Localul B e ales cât reordonarea lui A e în aer.
    rerender(<ModifiersTab restaurantId="r2" />)
    await screen.findByRole('button', { name: 'Editează opțiunea Verde' })
    const selectsBefore = h.selects
    await act(async () => {
      release()
    })
    // Lăsăm promisiunile să se așeze (refuzul + o eventuală recitire).
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0))
      })
    }
    expect(optionNames()).toEqual(['Verde'])
    expect(screen.queryByText('Dulce')).toBeNull()
    expect(h.selects).toBe(selectsBefore)
  })
})

describe('ModifiersTab — o scriere reușită cât o citire e în aer (recenzia CodeRabbit pe #421, runda 2)', () => {
  it('C4C-M11 citire pornită → salvare reușită → citire aplicată: prețul nou rămâne', async () => {
    h.applyUpdates = true
    let releasePrice: () => void = () => {}
    const priceGate = new Promise<void>((r) => {
      releasePrice = r
    })
    h.gateIf = (u) => ('price_delta' in u.patch ? priceGate : null)
    const user = userEvent.setup()
    render(<ModifiersTab restaurantId="r1" />)
    await user.click(await screen.findByRole('button', { name: 'Editează opțiunea Picant' }))
    const price = screen.getByRole('textbox', { name: /Preț suplimentar \(lei/ })
    await user.clear(price)
    await user.type(price, '6')
    await user.click(screen.getByRole('button', { name: 'Salvează' }))
    expect(screen.getByText('+6 lei')).toBeInTheDocument()
    // Citirea de după bifă va aștepta la produse — DUPĂ ce a luat opțiunile.
    let releaseProducts: () => void = () => {}
    h.productsGate = new Promise<void>((r) => {
      releaseProducts = r
    })
    const callsBefore = h.productCalls
    await user.click(screen.getAllByRole('button', { name: 'Marchează indisponibil' })[0]!)
    await waitFor(() => expect(h.productCalls).toBeGreaterThan(callsBefore))
    // Salvarea reușește cât citirea (cu prețul vechi) e în aer.
    await act(async () => {
      releasePrice()
    })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Editează opțiunea Picant' })).toBeEnabled())
    // Control pozitiv: baza are chiar prețul nou.
    expect((h.tables.modifier_options ?? []).find((o) => (o as { id: string }).id === 'o-b')).toMatchObject({ price_delta: 6 })
    await act(async () => {
      releaseProducts()
    })
    await settle()
    expect(screen.getByText('+6 lei')).toBeInTheDocument()
    expect(screen.queryByText('+3 lei')).toBeNull()
  })

  it('C4C-M12 citire pornită → reordonare reușită → citire aplicată: ordinea salvată, fără dubluri', async () => {
    h.applyUpdates = true
    let releaseOrder: () => void = () => {}
    const orderGate = new Promise<void>((r) => {
      releaseOrder = r
    })
    // A doua scriere (o-b → 2) așteaptă; prima (o-c → 1) trece și e în bază.
    h.gateIf = (u) => (u.id === 'o-b' && 'display_order' in u.patch ? orderGate : null)
    const user = userEvent.setup()
    render(<ModifiersTab restaurantId="r1" />)
    await screen.findByRole('button', { name: 'Editează opțiunea Usturoi' })
    await user.click(screen.getByRole('button', { name: 'Mută „Usturoi” mai sus' }))
    await waitFor(() => expect(h.updates).toHaveLength(2))
    let releaseProducts: () => void = () => {}
    h.productsGate = new Promise<void>((r) => {
      releaseProducts = r
    })
    const callsBefore = h.productCalls
    await user.click(screen.getAllByRole('button', { name: 'Marchează indisponibil' })[0]!)
    await waitFor(() => expect(h.productCalls).toBeGreaterThan(callsBefore))
    await act(async () => {
      releaseOrder()
    })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Mută „Dulce” mai jos' })).toBeEnabled())
    await act(async () => {
      releaseProducts()
    })
    await settle()
    expect(optionNames()).toEqual(['Dulce', 'Usturoi', 'Picant'])
    // Mutarea următoare, calculată din lista afișată, nu dublează nicio poziție.
    await user.click(screen.getByRole('button', { name: 'Mută „Picant” mai sus' }))
    await waitFor(() => expect(h.updates.filter((u) => 'display_order' in u.patch)).toHaveLength(4))
    await settle()
    expect(optionNames()).toEqual(['Dulce', 'Picant', 'Usturoi'])
    const positions = (h.tables.modifier_options ?? []).map((o) => (o as { display_order: number }).display_order)
    expect(new Set(positions).size).toBe(positions.length)
  })

  it('C4C-M13 citire pornită → 5 reușit → 7 refuzat → citire aplicată: rămâne 5', async () => {
    h.applyUpdates = true
    const user = userEvent.setup()
    render(<ModifiersTab restaurantId="r1" />)
    await screen.findByRole('button', { name: 'Editează opțiunea Picant' })
    // Citirea de după bifă ia prețul VECHI (3) și așteaptă la produse.
    let releaseProducts: () => void = () => {}
    h.productsGate = new Promise<void>((r) => {
      releaseProducts = r
    })
    const callsBefore = h.productCalls
    await user.click(screen.getAllByRole('button', { name: 'Marchează indisponibil' })[0]!)
    await waitFor(() => expect(h.productCalls).toBeGreaterThan(callsBefore))
    // Prima salvare (5) reușește cât citirea e în aer.
    await user.click(screen.getByRole('button', { name: 'Editează opțiunea Picant' }))
    let price = screen.getByRole('textbox', { name: /Preț suplimentar \(lei/ })
    await user.clear(price)
    await user.type(price, '5')
    await user.click(screen.getByRole('button', { name: 'Salvează' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Editează opțiunea Picant' })).toBeEnabled())
    expect(screen.getByText('+5 lei')).toBeInTheDocument()
    // A doua salvare (7) e refuzată: rollback la 5.
    h.updateResult = 'zero'
    await user.click(screen.getByRole('button', { name: 'Editează opțiunea Picant' }))
    price = screen.getByRole('textbox', { name: /Preț suplimentar \(lei/ })
    await user.clear(price)
    await user.type(price, '7')
    await user.click(screen.getByRole('button', { name: 'Salvează' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Editează opțiunea Picant' })).toBeEnabled())
    expect(screen.getByText('+5 lei')).toBeInTheDocument()
    // Control pozitiv: baza are 5 (7 a fost refuzat).
    expect((h.tables.modifier_options ?? []).find((o) => (o as { id: string }).id === 'o-b')).toMatchObject({ price_delta: 5 })
    await act(async () => {
      releaseProducts()
    })
    await settle()
    expect(screen.getByText('+5 lei')).toBeInTheDocument()
    expect(screen.queryByText('+3 lei')).toBeNull()
    expect(screen.queryByText('+7 lei')).toBeNull()
  })
})
