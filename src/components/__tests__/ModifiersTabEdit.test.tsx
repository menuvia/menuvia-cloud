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
  selects: 0,
}))

vi.mock('../../lib/supabase', () => {
  function builder(table: string) {
    let op = 'select'
    let patch: Record<string, unknown> = {}
    let id: unknown = null
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'in', 'order']) b[m] = () => b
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
        const wait = h.gate ?? Promise.resolve()
        return wait.then(() => resolve({ data: h.updateResult === 'ok' ? [{ id }] : [], error: null }))
      }
      if (table === 'modifier_groups') h.selects += 1
      return Promise.resolve({ data: h.tables[table] ?? [], error: null }).then(resolve)
    }
    return b
  }
  return { supabase: { from: (t: string) => builder(t) } }
})
vi.mock('../../lib/modifierLinks', () => ({
  fetchModifierGroupLinks: async () => [],
  fetchLinkableProducts: async () => [],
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
  h.selects = 0
})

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
