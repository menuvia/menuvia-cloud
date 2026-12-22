// Programul categoriei în Meniu → Categorii (lotul C4b, mig 335). Mock-urile
// oglindesc CategoriesTab.test.tsx (useCategories + numărătoarea de produse).
//
//   C4B-E1  programul ales pleacă la salvare (ore fără secunde, zile ISO), iar
//           rândul din listă arată rezumatul „Vizibilă 07:00–11:00, L–V”.
//           Mutația care pică: editorul nemontat în modal / câmpurile scoase din
//           payload (`sameScheduleFields` mereu true).
//   C4B-E2  o salvare care NU atinge programul nu trimite coloanele 335 (o bază
//           fără migrație ar respinge coloana necunoscută). Control pozitiv:
//           numele editat pleacă. Mutația: payload-ul cu programul mereu inclus.
//   C4B-E3  program invalid (o singură oră; nicio zi) → mesaj și „Salvează”
//           blocat, nimic trimis. Mutația: `schedInvalid` scos din `disabled`.
//   C4B-E4  dezactivarea programului scrie NULL pe toate trei coloanele.
//   C4B-E2b rândul citit dintr-o bază MIGRATĂ poartă coloanele 335 explicit
//           (null sau un program): o salvare doar de nume NU le retrimite —
//           altfel valorile citite la deschidere ar șterge un program pus între
//           timp de pe alt dispozitiv (recenzia #423). Mutația care pică: `base`
//           construit din `form` întreg (cu programul stocat). Control pozitiv:
//           numele editat pleacă.
//   C4B-E5  a11y: eroarea „nicio zi” e legată de GRUPUL de zile
//           (`aria-invalid` + `aria-describedby`), nu de orele valide; eroarea
//           de oră e legată de ore, nu de zile. Mutația care pică:
//           `describedBy={err ? …}` pe ore (vechiul cod) / grupul fără atribute.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Category } from '../../hooks/useData'

const h = vi.hoisted(() => ({
  update: vi.fn(),
  create: vi.fn(),
  categories: [] as Category[],
}))

vi.mock('../../hooks/useData', () => ({
  useCategories: () => ({
    categories: h.categories,
    loading: false,
    error: null,
    create: h.create,
    update: h.update,
    remove: vi.fn(async () => ({ error: null })),
    reorder: vi.fn(async () => ({ error: null })),
    refetch: vi.fn(),
  }),
}))

vi.mock('../../lib/supabase', () => {
  const builder: Record<string, unknown> = {}
  builder.select = () => builder
  builder.eq = () => builder
  builder.then = (resolve: (v: { data: unknown[]; error: null }) => unknown) =>
    Promise.resolve({ data: [], error: null }).then(resolve)
  return { supabase: { from: () => builder } }
})

import CategoriesTab from '../CategoriesTab'

function makeCategory(over: Partial<Category> = {}): Category {
  return {
    id: 'cat-1',
    restaurant_id: 'rest-1',
    name: 'Mic dejun',
    emoji: '🍳',
    display_order: 0,
    meta_text: null,
    translations: {},
    ...over,
  }
}

beforeEach(() => {
  h.update.mockReset()
  h.create.mockReset()
  h.update.mockResolvedValue({ data: makeCategory(), error: null })
  h.categories = [makeCategory()]
})

async function openEdit() {
  render(<CategoriesTab restaurantId="rest-1" menuLanguages={[]} />)
  await userEvent.click(screen.getByRole('button', { name: 'Editează categorie' }))
}

describe('CategoriesTab — programul categoriei', () => {
  it('C4B-E1 programul ales pleacă la salvare, iar lista arată rezumatul', async () => {
    await openEdit()
    // Fără program: „Vizibilă mereu”.
    expect(screen.getByText('Vizibilă mereu')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Doar în anumite ore sau zile' }))
    fireEvent.change(screen.getAllByLabelText('De la')[0], { target: { value: '07:00' } })
    fireEvent.change(screen.getAllByLabelText('Până la')[0], { target: { value: '11:00' } })
    // Sâmbăta și duminica scoase → L–V.
    await userEvent.click(screen.getByRole('button', { name: 'Sâmbătă' }))
    await userEvent.click(screen.getByRole('button', { name: 'Duminică' }))
    expect(screen.getByRole('button', { name: 'Sâmbătă' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByText('Vizibilă 07:00–11:00, L–V')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Salvează' }))
    await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1))
    const [, payload] = h.update.mock.calls[0] as [string, Partial<Category>]
    expect(payload).toMatchObject({
      available_from: '07:00',
      available_until: '11:00',
      available_days: [1, 2, 3, 4, 5],
    })
  })

  it('C4B-E1b rândul din listă afișează programul salvat (din baza de date, cu secunde)', () => {
    h.categories = [
      makeCategory({ available_from: '07:00:00', available_until: '11:00:00', available_days: [1, 2, 3, 4, 5] }),
      makeCategory({ id: 'cat-2', name: 'Băuturi' }),
    ]
    render(<CategoriesTab restaurantId="rest-1" menuLanguages={[]} />)
    expect(screen.getAllByText('Vizibilă 07:00–11:00, L–V')).toHaveLength(1)
  })

  it('C4B-E2 o salvare fără schimbare de program nu trimite coloanele 335', async () => {
    await openEdit()
    const name = screen.getByPlaceholderText('Feluri principale')
    await userEvent.clear(name)
    await userEvent.type(name, 'Mic dejun bun')
    await userEvent.click(screen.getByRole('button', { name: 'Salvează' }))
    await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1))
    const [, payload] = h.update.mock.calls[0] as [string, Partial<Category>]
    expect(payload.name).toBe('Mic dejun bun')
    expect(payload).not.toHaveProperty('available_from')
    expect(payload).not.toHaveProperty('available_until')
    expect(payload).not.toHaveProperty('available_days')
  })

  it.each([
    ['fără program (null explicit)', { available_from: null, available_until: null, available_days: null }],
    ['cu program', { available_from: '07:00:00', available_until: '11:00:00', available_days: [1, 2, 3, 4, 5] }],
  ])('C4B-E2b rând migrat %s: o salvare de nume nu retrimite programul citit', async (_label, sched) => {
    h.categories = [makeCategory(sched)]
    await openEdit()
    const name = screen.getByPlaceholderText('Feluri principale')
    await userEvent.clear(name)
    await userEvent.type(name, 'Mic dejun bun')
    await userEvent.click(screen.getByRole('button', { name: 'Salvează' }))
    await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1))
    const [, payload] = h.update.mock.calls[0] as [string, Partial<Category>]
    expect(payload.name).toBe('Mic dejun bun')
    expect(payload).not.toHaveProperty('available_from')
    expect(payload).not.toHaveProperty('available_until')
    expect(payload).not.toHaveProperty('available_days')
  })

  it('C4B-E5 eroarea „nicio zi” e pe grupul de zile, cea de oră pe ore', async () => {
    await openEdit()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Doar în anumite ore sau zile' }))
    const from = () => screen.getAllByLabelText('De la')[0]
    const until = () => screen.getAllByLabelText('Până la')[0]
    const group = () => screen.getByRole('group', { name: 'Zile' })
    // Eroare de oră: orele o poartă, grupul de zile nu.
    fireEvent.change(from(), { target: { value: '07:00' } })
    expect(from()).toHaveAttribute('aria-describedby', 'cat-sched-err')
    expect(group()).not.toHaveAttribute('aria-invalid')
    expect(group()).not.toHaveAttribute('aria-describedby')
    // Ore valide, nicio zi: grupul o poartă, orele nu.
    fireEvent.change(until(), { target: { value: '11:00' } })
    for (const d of ['Luni', 'Marți', 'Miercuri', 'Joi', 'Vineri', 'Sâmbătă', 'Duminică']) {
      await userEvent.click(screen.getByRole('button', { name: d }))
    }
    expect(screen.getByText('Alege cel puțin o zi.')).toBeInTheDocument()
    expect(group()).toHaveAttribute('aria-invalid', 'true')
    expect(group()).toHaveAttribute('aria-describedby', 'cat-sched-err')
    expect(from()).not.toHaveAttribute('aria-describedby')
    expect(until()).not.toHaveAttribute('aria-describedby')
  })

  it('C4B-E3 program invalid → mesaj și „Salvează” blocat', async () => {
    await openEdit()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Doar în anumite ore sau zile' }))
    fireEvent.change(screen.getAllByLabelText('De la')[0], { target: { value: '07:00' } })
    expect(screen.getByText('Completează ambele ore sau lasă-le goale pe amândouă.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Salvează' })).toBeDisabled()
    fireEvent.change(screen.getAllByLabelText('Până la')[0], { target: { value: '11:00' } })
    // Control pozitiv: cu ambele ore, butonul se deblochează.
    expect(screen.getByRole('button', { name: 'Salvează' })).toBeEnabled()
    for (const d of ['Luni', 'Marți', 'Miercuri', 'Joi', 'Vineri', 'Sâmbătă', 'Duminică']) {
      await userEvent.click(screen.getByRole('button', { name: d }))
    }
    expect(screen.getByText('Alege cel puțin o zi.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Salvează' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Salvează' }))
    expect(h.update).not.toHaveBeenCalled()
  })

  it('C4B-E4 dezactivarea programului scrie NULL pe toate trei coloanele', async () => {
    h.categories = [makeCategory({ available_from: '07:00:00', available_until: '11:00:00', available_days: [1] })]
    await openEdit()
    const toggle = screen.getByRole('checkbox', { name: 'Doar în anumite ore sau zile' })
    expect(toggle).toBeChecked()
    await userEvent.click(toggle)
    await userEvent.click(screen.getByRole('button', { name: 'Salvează' }))
    await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1))
    const [, payload] = h.update.mock.calls[0] as [string, Partial<Category>]
    expect(payload).toMatchObject({ available_from: null, available_until: null, available_days: null })
  })
})
