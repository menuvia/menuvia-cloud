// Teste pe QrCartSheet — coșul QR „Masa ta" (flux de bani):
//   - CTA-ul poartă totalul; blocat pe coș gol / în timpul trimiterii
//   - stepper-ele și eliminarea emit exact delta/cheia corecte
//   - recomandările la checkout: respectă enabled/max, exclud produsele din
//     coș + sold-out/draft; quick-add interzis pe produse cu grup obligatoriu
//     (paritate mig 191 — se deschide ProductSheet în loc)
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import QrCartSheet, { type QrCartSheetProps } from '../QrCartSheet'
import { lineTotal } from '../../lib/orders'
import type { CartItem } from '../../lib/orders'
import type { HappyHourRule } from '../../lib/qr'
import { makeCartItem, makeCategory, makeProduct, makeGroup, makeOption } from './fixtures'
import { readableTextOn } from '../../lib/themes'

const PUB = {
  bg: '#fff',
  surface: '#f5f5f5',
  text: '#111',
  text2: '#444',
  text3: '#777',
  border: '#ddd',
  borderStrong: '#bbb',
  error: '#C0392B',
}

// Produsul din coș al testelor de recomandări: e în meniu (lotul O4a — o linie
// al cărei produs lipsește din meniul de acum blochează trimiterea).
const ALT_CATEGORY = makeCategory({
  id: 'c-alt',
  products: [makeProduct({ id: 'p-alt', name: 'Espresso', category_id: 'c-alt' })],
})

function renderSheet(overrides: Partial<QrCartSheetProps> = {}) {
  const cart = overrides.cart ?? [makeCartItem({ product_name_snapshot: 'Cafea', unit_price_snapshot: 10 })]
  const props: QrCartSheetProps = {
    cart,
    cartTotal: cart.reduce((s, i) => s + lineTotal(i), 0),
    notes: '',
    submitting: false,
    submitError: null,
    categories: [],
    checkoutSuggestionSettings: null,
    PUB,
    accent: '#C8963C',
    accentGradient: 'linear-gradient(#C8963C,#C8963C)',
    onClose: vi.fn(),
    onNotesChange: vi.fn(),
    onUpdateQty: vi.fn(),
    onRemove: vi.fn(),
    onLineTotal: lineTotal,
    onSubmit: vi.fn(),
    onOpenProduct: vi.fn(),
    onAddToCart: vi.fn(),
    ...overrides,
  }
  render(<QrCartSheet {...props} />)
  return props
}

describe('QrCartSheet — coșul QR (bani + gating)', () => {
  it('CTA-ul afișează totalul și e activ cu produse în coș', () => {
    renderSheet({
      cart: [
        makeCartItem({ unit_price_snapshot: 10, quantity: 2 }),
        makeCartItem({
          unit_price_snapshot: 5,
          selected_modifiers: [
            { group_id: 'g', group_name: 'X', option_id: 'o', option_name: 'Y', price_delta: 1.5 },
          ],
        }),
      ],
      cartTotal: 26.5,
    })
    const cta = screen.getByRole('button', { name: /trimite comanda · 26,50 lei/i })
    expect(cta).toBeEnabled()
  })

  it('în timpul trimiterii CTA-ul e blocat (anti dublu-tap = anti comandă dublă)', () => {
    const props = renderSheet({ submitting: true })
    const cta = screen.getByRole('button', { name: /se trimite/i })
    expect(cta).toBeDisabled()
    expect(props.onSubmit).not.toHaveBeenCalled()
  })

  it('stepper-ele emit delta corect pe cheia liniei; eliminarea emite cheia', async () => {
    const user = userEvent.setup()
    const item = makeCartItem({ _key: 'linia-1', product_name_snapshot: 'Cafea' })
    const props = renderSheet({ cart: [item] })

    await user.click(screen.getByRole('button', { name: 'Crește cantitatea' }))
    expect(props.onUpdateQty).toHaveBeenCalledWith('linia-1', 1)
    await user.click(screen.getByRole('button', { name: 'Scade cantitatea' }))
    expect(props.onUpdateQty).toHaveBeenCalledWith('linia-1', -1)
    await user.click(screen.getByRole('button', { name: 'Elimină Cafea' }))
    expect(props.onRemove).toHaveBeenCalledWith('linia-1')
  })

  it('recomandările lipsesc când setarea e dezactivată', () => {
    const other = makeProduct({ id: 'sug-1', name: 'Limonadă' })
    renderSheet({
      categories: [makeCategory({ id: 'c2', products: [other] })],
      checkoutSuggestionSettings: { enabled: false },
    })
    expect(screen.queryByRole('button', { name: 'Adaugă Limonadă' })).not.toBeInTheDocument()
  })

  it('recomandările exclud produsele din coș + sold-out/draft și respectă max_suggestions', () => {
    const inCart = makeProduct({ id: 'p-cart', name: 'Cafea', category_id: 'c1' })
    const soldOut = makeProduct({ id: 'p-so', name: 'Fresh', is_sold_out: true, category_id: 'c2' })
    const draft = makeProduct({ id: 'p-dr', name: 'Smoothie', is_draft: true, category_id: 'c2' })
    const ok1 = makeProduct({ id: 'p-ok1', name: 'Limonadă', category_id: 'c2' })
    const ok2 = makeProduct({ id: 'p-ok2', name: 'Ceai', category_id: 'c2' })
    const ok3 = makeProduct({ id: 'p-ok3', name: 'Apă plată', category_id: 'c2' })

    renderSheet({
      cart: [makeCartItem({ product_id: 'p-cart' })],
      categories: [
        makeCategory({ id: 'c1', products: [inCart] }),
        makeCategory({ id: 'c2', products: [soldOut, draft, ok1, ok2, ok3] }),
      ],
      checkoutSuggestionSettings: { enabled: true, max_suggestions: 2 },
    })

    // Doar primele 2 candidate valide; sold-out/draft/în-coș nu apar.
    expect(screen.getByRole('button', { name: 'Adaugă Limonadă' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Adaugă Ceai' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Adaugă Apă plată' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Adaugă Fresh' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Adaugă Smoothie' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Adaugă Cafea' })).not.toBeInTheDocument()
  })

  it('quick-add pe recomandare simplă intră în coș cu upsell_source + preț de catalog', async () => {
    const user = userEvent.setup()
    const sugg = makeProduct({ id: 'p-sug', name: 'Limonadă', price: 12, category_id: 'c2' })
    const props = renderSheet({
      cart: [makeCartItem({ product_id: 'p-alt' })],
      categories: [ALT_CATEGORY, makeCategory({ id: 'c2', products: [sugg] })],
      checkoutSuggestionSettings: { enabled: true },
    })

    await user.click(screen.getByRole('button', { name: 'Adaugă Limonadă' }))
    expect(props.onAddToCart).toHaveBeenCalledTimes(1)
    const item = (props.onAddToCart as ReturnType<typeof vi.fn>).mock.calls[0][0] as CartItem
    expect(item).toMatchObject({
      product_id: 'p-sug',
      unit_price_snapshot: 12,
      quantity: 1,
      selected_modifiers: [],
      upsell_source: 'checkout_suggestion',
    })
  })

  it('recomandare cu grup OBLIGATORIU: nu intră direct în coș — se deschide ProductSheet', async () => {
    const user = userEvent.setup()
    const withRequired = makeProduct({
      id: 'p-req',
      name: 'Burger',
      category_id: 'c2',
      modifier_groups: [
        makeGroup({ is_required: true, modifier_options: [makeOption({ name: 'Mediu' })] }),
      ],
    })
    const props = renderSheet({
      cart: [makeCartItem({ product_id: 'p-alt' })],
      categories: [ALT_CATEGORY, makeCategory({ id: 'c2', products: [withRequired] })],
      checkoutSuggestionSettings: { enabled: true },
    })

    await user.click(screen.getByRole('button', { name: 'Adaugă Burger' }))
    // Paritate mig 191: fără opțiunile obligatorii serverul respinge comanda —
    // deci quick-add-ul e interzis; se închide coșul și se deschide produsul.
    expect(props.onAddToCart).not.toHaveBeenCalled()
    expect(props.onOpenProduct).toHaveBeenCalledWith(withRequired)
    expect(props.onClose).toHaveBeenCalled()
  })
})

// ux-guest-4 / a11y-guest-cta-white-on-accent: accentul implicit din Setări e
// auriul #C8963C, pe care albul are 2,66:1. Mutația care pică: `color: '#fff'`
// readus pe CTA sau pe quick-add.
describe('QrCartSheet — text lizibil peste accent', () => {
  it('CTA-ul și „+" de pe recomandare folosesc culoarea calculată, nu alb', () => {
    const sugg = makeProduct({ id: 'p-sug', name: 'Limonadă', category_id: 'c2' })
    renderSheet({
      cart: [makeCartItem({ product_id: 'p-alt' })],
      categories: [ALT_CATEGORY, makeCategory({ id: 'c2', products: [sugg] })],
      checkoutSuggestionSettings: { enabled: true },
    })
    const expected = readableTextOn('#C8963C', PUB.text)
    expect(expected).not.toBe('#FFFFFF')
    const cta = screen.getByRole('button', { name: /trimite comanda/i })
    expect(cta).toHaveStyle({ color: expected })
    expect(screen.getByRole('button', { name: 'Adaugă Limonadă' })).toHaveStyle({ color: expected })
  })
})

// ux-guest-5: sub 16px Safari pe iOS mărește pagina la focus pe nota pentru
// bucătărie. Mutația care pică: `fontSize: 14` pe textarea.
describe('QrCartSheet — nota pentru bucătărie', () => {
  it('textarea are ≥16px', () => {
    renderSheet()
    const note = screen.getByRole('textbox')
    expect(parseFloat(note.style.fontSize)).toBeGreaterThanOrEqual(16)
  })
})

// mig 313 / recenzie CodeRabbit pe #338: „Reîncearcă” din eroarea de trimitere
// trece prin ACEEAȘI gardă ca CTA-ul. Mutația care pică: `onClick={() =>
// onSubmit(localNotes)}` fără `disabled={!canSubmit}` pe reîncercare.
describe('QrCartSheet — reîncercarea respectă garda de trimitere', () => {
  it('RT1 cu produs epuizat în coș, „Reîncearcă” e dezactivat și nu trimite', async () => {
    const user = userEvent.setup()
    const soldOut = makeProduct({ id: 'p-so', name: 'Fresh', is_sold_out: true, category_id: 'c1' })
    const props = renderSheet({
      cart: [makeCartItem({ product_id: 'p-so', product_name_snapshot: 'Fresh' })],
      categories: [makeCategory({ id: 'c1', products: [soldOut] })],
      submitError: 'Un produs s-a epuizat.',
    })
    const retry = screen.getByRole('button', { name: 'Reîncearcă' })
    expect(retry).toBeDisabled()
    await user.click(retry)
    expect(props.onSubmit).not.toHaveBeenCalled()
  })

  it('RT2 control pozitiv: coș valid → „Reîncearcă” trimite', async () => {
    const user = userEvent.setup()
    const props = renderSheet({ submitError: 'Eroare de rețea.' })
    const retry = screen.getByRole('button', { name: 'Reîncearcă' })
    expect(retry).toBeEnabled()
    await user.click(retry)
    expect(props.onSubmit).toHaveBeenCalledTimes(1)
  })

  it('RT3 în timpul trimiterii „Reîncearcă” e dezactivat', () => {
    renderSheet({ submitError: 'Eroare de rețea.', submitting: true })
    expect(screen.getByRole('button', { name: 'Reîncearcă' })).toBeDisabled()
  })
})

// Lotul G2c: ora comenzilor deja trimise („La bucătărie”) e pe fusul LOCALULUI,
// adus brut de proiecția QR (mig 326) — nu pe fusul telefonului oaspetelui.
//   QCZ1 fusul New York → 09:10Z se afișează 05:10.
//   QCZ2 fără prop (bază fără 326) și cu fus invalid → București, 12:10.
// QCZ1 + QCZ2 sunt PERECHE: o gazdă coincide cu cel mult unul dintre cele două
// fusuri, deci mutația „`toLocaleTimeString` păstrat” pică pe ORICE gazdă.
describe('QrCartSheet — ora comenzilor trimise pe fusul localului (G2c)', () => {
  const sent = [{ id: 'o1', short_id: 'A1B2', status: 'new' as const, total: 10, created_at: '2026-07-20T09:10:00Z' }]

  it('QCZ1 fusul New York', () => {
    renderSheet({ sentOrders: sent, timeZone: 'America/New_York' })
    expect(screen.getByText(/#A1B2 · 05:10/)).toBeInTheDocument()
  })

  it('QCZ2 fără fus (bază fără mig 326) → București', () => {
    renderSheet({ sentOrders: sent })
    expect(screen.getByText(/#A1B2 · 12:10/)).toBeInTheDocument()
  })

  it('QCZ2b fus invalid → București, fără RangeError', () => {
    renderSheet({ sentOrders: sent, timeZone: 'Mars/Olympus' })
    expect(screen.getByText(/#A1B2 · 12:10/)).toBeInTheDocument()
  })
})

// Lotul C8b: totalul coșului e prețul ÎNTREG (reducerea o aplică serverul la
// COMMIT, mig 077 — nimic nu se recalculează în client), deci fără o notă
// oaspetele vede apoi pe ecranul de urmărire un total mai mic, fără explicație.
// Mutațiile care pică: nota scoasă (HHN1, HHN3); nota afișată pe orice regulă,
// fără potrivirea pe categorie (HHN2); nota legată doar de reducerile
// procentuale (HHN3 — suma fixă se aplică și ea la trimitere). HHN2 + HHN4 sunt
// controalele: altă categorie / fără reguli → fără notă. Totalul NU se schimbă.
describe('QrCartSheet — nota Happy Hour din coș (lotul C8b)', () => {
  const product = makeProduct({ id: 'p-hh', name: 'Bere', category_id: 'c-bar', price: 10 })
  const categories = [makeCategory({ id: 'c-bar', products: [product] })]
  const cart = [
    makeCartItem({ product_id: 'p-hh', product_name_snapshot: 'Bere', unit_price_snapshot: 10 }),
  ]
  function rule(overrides: Partial<HappyHourRule>): HappyHourRule {
    return {
      id: 'hh1',
      name: 'Seara',
      scope: 'category',
      category_id: 'c-bar',
      product_id: null,
      discount_type: 'percent',
      discount_value: 20,
      max_discount: null,
      ...overrides,
    }
  }

  it('HHN1 regulă pe categoria liniei → nota apare, totalul rămâne prețul întreg', () => {
    renderSheet({ cart, categories, happyHour: [rule({})] })
    expect(screen.getByTestId('qc-hh-note')).toHaveTextContent(/Happy Hour se aplică automat/i)
    expect(screen.getByRole('button', { name: /trimite comanda · 10,00 lei/i })).toBeEnabled()
  })

  it('HHN2 regulă pe altă categorie → fără notă', () => {
    renderSheet({ cart, categories, happyHour: [rule({ category_id: 'c-alt' })] })
    expect(screen.queryByTestId('qc-hh-note')).not.toBeInTheDocument()
  })

  it('HHN3 sumă fixă pe toată comanda → nota apare', () => {
    renderSheet({
      cart,
      categories,
      happyHour: [rule({ scope: 'all', category_id: null, discount_type: 'amount', discount_value: 5 })],
    })
    expect(screen.getByTestId('qc-hh-note')).toBeInTheDocument()
  })

  it('HHN4 fără reguli active → fără notă', () => {
    renderSheet({ cart, categories })
    expect(screen.queryByTestId('qc-hh-note')).not.toBeInTheDocument()
  })
})

// Recenzia pe #396: un meniu ÎNCĂRCAT gol nu mai e „meniu necunoscut”. Coșul
// rehidratat (lotul C8a) pe un local care a scos tot din meniu se trimitea
// și pica abia la server.
//   QCE1 `menuLoaded` + meniu gol → linia „Nu mai e în meniu”, CTA dezactivat,
//        clic fără trimitere. [PICĂ: steagul nedus din foaie la
//        `cartIssueCounts`/`cartLineIssue`, sau garda veche `menu.size === 0`]
//   QCE2 control pozitiv: fără steag (meniu încă necunoscut) coșul rămâne
//        trimisibil, ca înainte.
describe('QrCartSheet — meniul încărcat gol blochează coșul (recenzia pe #396)', () => {
  it('QCE1 meniu încărcat și gol → linia marcată, trimiterea blocată', async () => {
    const user = userEvent.setup()
    const props = renderSheet({ categories: [], menuLoaded: true })
    expect(screen.getByText('Nu mai e în meniu')).toBeInTheDocument()
    const cta = screen.getByRole('button', { name: /trimite comanda/i })
    expect(cta).toBeDisabled()
    await user.click(cta)
    expect(props.onSubmit).not.toHaveBeenCalled()
  })

  it('QCE2 fără steag (meniu necunoscut) nimic nu e inventat', () => {
    renderSheet({ categories: [] })
    expect(screen.queryByText('Nu mai e în meniu')).toBeNull()
    expect(screen.getByRole('button', { name: /trimite comanda/i })).toBeEnabled()
  })
})
