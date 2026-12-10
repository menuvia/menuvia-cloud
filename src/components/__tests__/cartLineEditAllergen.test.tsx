// Lotul C8d — editarea liniei din coș + filtrul de alergeni, la nivel de UI.
//
//   PE1  ProductSheet cu `editLine`: pornește cu opțiunea, extra-ul, cantitatea
//        și mențiunea liniei; CTA-ul e „Actualizează”; `onAdd` primește linia cu
//        ACEEAȘI `_key` (apelantul o înlocuiește pe loc).
//        [PICĂ: `_key: crypto.randomUUID()` readus; starea pornită goală]
//   PE2  opțiunea liniei devenită indisponibilă NU se re-alege tăcut: grupul
//        obligatoriu cere din nou o alegere.
//   PE3  control: fără `editLine` fișa rămâne „Adaugă în coș”, cu cheie nouă.
//   QE1  coșul QR: „Modifică <produs>” închide foaia (persistă nota) și cere
//        editarea exact a liniei atinse.
//   QE2  fără `onEditLine` (comenzi oprite) sau pe produs epuizat → niciun
//        „Modifică”; control pozitiv în același test.
//   AF1  bara de filtru, în germană: panoul are cei 14 alergeni traduși,
//        comutarea emite id-ul; „ascunde” e dezactivat fără niciun alergen.
//   AF2  marcajul pe card: conflict → „Enthält: Gluten, Milch” + înveliș
//        marcat; fără conflict → cardul neatins (fără înveliș).
//   AMK1 pe „doar marchează” se estompează DOAR imaginea (regula
//        `[data-allergen-conflict='true'] img` din global.css); textul cardului
//        nu primește nicio opacitate — o opacitate pe tot cardul cobora
//        descrierea sub AA (~1,96:1 pe tema cafe). Control: avertismentul și
//        marcajul rămân.
//        [PICĂ: `opacity: 0.45` readus pe învelișul copiilor; regula CSS ștearsă]
//        Regula trebuie să CÂȘTIGE peste blur-up din animations.css (importat
//        după global.css): `!important` + selectori pe `img.blur-up` și
//        `img.blur-up.is-loaded` — altfel `.blur-up.is-loaded { filter: blur(0) }`
//        și reduced-motion (`opacity: 1 !important; filter: none !important`)
//        o anulau pe cardurile cu poză. jsdom nu calculează cascada, deci e
//        clichet pe textul CSS; control: selectorul simplu `img` rămâne.
//        [PICĂ pe d965a2ce: regula fără `!important` / fără selectorii blur-up]
//   AMK3 fără imagine (rândul minimal), conflictul are semnal ne-bazat pe
//        opacitate: conturul învelișului în culoarea avertismentului; control:
//        fără conflict nu există înveliș, deci nici contur.
//        [PICĂ: `outline` scos din stilul lui AllergenMark]
//   AMK2 culoarea avertismentului vine din tokenul `error` al TEMEI (PUB.error),
//        prin `legibleOn` pe PUB.bg — nu dintr-un hex local. Control: același
//        calcul pe un `error` diferit dă altă culoare.
//        [PICĂ: `legibleOn('#C0392B', PUB.bg)` readus]
//   EDG1 /q: „Modifică” NU se oferă cât `createOrder` e în zbor (`!submitting`
//        în prop ȘI gardă în `editCartLine`), iar sesiunea de editare
//        (editingLine + activeProduct) se închide la trimiterea reușită și la
//        reset — altfel editorul reapărea după confirmare și salvarea re-adăuga
//        linia deja trimisă; /m: paritate la `onSuccess` al ridicării.
//        Control: editarea în sine rămâne cablată (`setEditingLine(item)`).
//        [PICĂ: `onEditLine={orderingAllowed ? editCartLine : undefined}` readus;
//        garda `if (submitting) return` scoasă; curățarea scoasă din succes]
//   AU1  sugestiile din coș urmează filtrul: pe „ascunde” produsul cu conflict
//        NU e oferit (următorul candidat îi ia locul), altfel apare marcat
//        „Conține: …”; control: fără filtru, oferit nemarcat.
//        [PICĂ: `allergenBlocksOffer` scos din `tryPush`]
//   WR2  fereastra de asocieri pe /q trece prin `allergenOffers` ÎNAINTE de
//        plafonul de 3 și marchează tile-urile; coșul primește filtrul.
//        [PICĂ: `allergenOffers(` scos sau `allergenFilter=` nepasat]
//   WR1  cablajul pe /q și /m: lista randată e cea FILTRATĂ, linia editată trece
//        prin `replaceCartLine`, iar /m are cantitate în coș.
//        [PICĂ: `activeProducts.map(` readus pe /q — filtrul n-ar ascunde nimic]
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ProductSheet from '../ProductSheet'
import QrCartSheet, { type QrCartSheetProps } from '../QrCartSheet'
import { AllergenFilterBar, AllergenMark } from '../menu/AllergenFilter'
import { ALLERGENS } from '../../lib/constants'
import { lineTotal, type CartItem } from '../../lib/orders'
import { resolveTheme } from '../../lib/themes'
import { makeCartItem, makeCategory, makeGroup, makeOption, makeProduct } from './fixtures'

const read = (f: string): string => readFileSync(resolve(process.cwd(), f), 'utf8')
const theme = resolveTheme(null)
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

function pizza(pufAvailable = true) {
  return makeProduct({
    id: 'p-pizza',
    name: 'Pizza',
    price: 30,
    modifier_groups: [
      makeGroup({
        id: 'g-blat',
        name: 'Blat',
        is_required: true,
        modifier_options: [
          makeOption({ id: 'o-sub', name: 'Subțire', modifier_group_id: 'g-blat' }),
          makeOption({
            id: 'o-puf',
            name: 'Pufos',
            price_delta: 2,
            modifier_group_id: 'g-blat',
            is_available: pufAvailable,
          }),
        ],
      }),
    ],
    extras: [{ id: 'e-bacon', name: 'Bacon', price: 5, emoji: null, display_order: 0, is_available: true }],
  })
}

const editLine: CartItem = makeCartItem({
  _key: 'linia-pizza',
  product_id: 'p-pizza',
  product_name_snapshot: 'Pizza',
  unit_price_snapshot: 30,
  quantity: 3,
  selected_modifiers: [
    { group_id: 'g-blat', group_name: 'Blat', option_id: 'o-puf', option_name: 'Pufos', price_delta: 2 },
  ],
  selected_extras: [{ id: 'e-bacon', name: 'Bacon', price: 5 }],
  notes: 'fără ceapă',
})

function renderSheet(product = pizza(), line?: CartItem) {
  const onAdd = vi.fn<(item: CartItem) => void>()
  const onClose = vi.fn()
  render(
    <ProductSheet
      product={product}
      accent="#C8963C"
      theme={theme}
      onAdd={onAdd}
      onClose={onClose}
      {...(line ? { editLine: line } : {})}
    />,
  )
  return { onAdd, onClose }
}

describe('ProductSheet — editarea unei linii din coș', () => {
  it('PE1 pornește din linie, „Actualizează”, aceeași cheie', async () => {
    const user = userEvent.setup()
    const { onAdd, onClose } = renderSheet(pizza(), editLine)

    expect(screen.getByRole('radio', { name: /Pufos/ })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('radio', { name: /Subțire/ })).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByRole('textbox')).toHaveValue('fără ceapă')

    // Oaspetele schimbă blatul și scade o bucată.
    await user.click(screen.getByRole('radio', { name: /Subțire/ }))
    await user.click(screen.getByRole('button', { name: 'Scade cantitatea' }))
    await user.click(screen.getByRole('button', { name: /actualizează/i }))

    expect(onAdd).toHaveBeenCalledTimes(1)
    const item = onAdd.mock.calls[0][0]
    expect(item._key).toBe('linia-pizza')
    expect(item.quantity).toBe(2)
    expect(item.selected_modifiers.map((m) => m.option_id)).toEqual(['o-sub'])
    expect(item.selected_extras?.map((e) => e.id)).toEqual(['e-bacon'])
    expect(item.notes).toBe('fără ceapă')
    expect(onClose).toHaveBeenCalled()
  })

  it('PE2 opțiunea devenită indisponibilă nu se re-alege tăcut', () => {
    renderSheet(pizza(false), editLine)
    expect(screen.getByRole('radio', { name: /Subțire/ })).toHaveAttribute('aria-checked', 'false')
    expect(screen.queryByRole('button', { name: /actualizează/i })).toBeNull()
    expect(screen.getByRole('button', { name: /alege: blat/i })).toBeDisabled()
  })

  it('PE3 control: fără linie — „Adaugă în coș”, cheie nouă, cantitate 1', async () => {
    const user = userEvent.setup()
    const { onAdd } = renderSheet(pizza())
    expect(screen.queryByRole('button', { name: /actualizează/i })).toBeNull()
    await user.click(screen.getByRole('radio', { name: /Subțire/ }))
    await user.click(screen.getByRole('button', { name: /adaugă în coș/i }))
    const item = onAdd.mock.calls[0][0]
    expect(item._key).not.toBe('linia-pizza')
    expect(item.quantity).toBe(1)
    expect(item.notes).toBeNull()
  })
})

function renderCart(overrides: Partial<QrCartSheetProps> = {}) {
  const cart = overrides.cart ?? [makeCartItem({ _key: 'l1', product_id: 'p1', product_name_snapshot: 'Cafea' })]
  const props: QrCartSheetProps = {
    cart,
    cartTotal: cart.reduce((s, i) => s + lineTotal(i), 0),
    notes: '',
    submitting: false,
    submitError: null,
    categories: [makeCategory({ id: 'c1', products: [makeProduct({ id: 'p1', name: 'Cafea' })] })],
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

describe('QrCartSheet — „Modifică” pe linie', () => {
  it('QE1 închide foaia și cere editarea liniei atinse', async () => {
    const user = userEvent.setup()
    const onEditLine = vi.fn<(item: CartItem) => void>()
    const props = renderCart({ onEditLine })
    await user.click(screen.getByRole('button', { name: 'Modifică Cafea' }))
    expect(onEditLine).toHaveBeenCalledTimes(1)
    expect(onEditLine.mock.calls[0][0]._key).toBe('l1')
    expect(props.onClose).toHaveBeenCalled()
    expect(props.onNotesChange).toHaveBeenCalled()
  })

  it('QE2 fără callback (comenzi oprite) → fără „Modifică”', () => {
    renderCart()
    expect(screen.queryByRole('button', { name: /^Modifică/ })).toBeNull()
  })

  it('QE2b produs epuizat → fără „Modifică”; linia vecină validă îl are', () => {
    renderCart({
      onEditLine: vi.fn(),
      cart: [
        makeCartItem({ _key: 'a', product_id: 'p-epuizat', product_name_snapshot: 'Supă' }),
        makeCartItem({ _key: 'b', product_id: 'p1', product_name_snapshot: 'Cafea' }),
      ],
      categories: [
        makeCategory({
          id: 'c1',
          products: [
            makeProduct({ id: 'p1', name: 'Cafea' }),
            makeProduct({ id: 'p-epuizat', name: 'Supă', is_sold_out: true }),
          ],
        }),
      ],
    })
    expect(screen.queryByRole('button', { name: 'Modifică Supă' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Modifică Cafea' })).toBeInTheDocument()
  })
})

describe('Filtrul de alergeni — bara și marcajul', () => {
  const barProps = {
    onSetHide: vi.fn(),
    onClear: vi.fn(),
    accent: '#C8963C',
    PUB,
    fontFamily: 'sans-serif',
  }

  it('AF1 panoul în germană: 14 alergeni traduși, comutarea emite id-ul', async () => {
    const user = userEvent.setup()
    const onToggle = vi.fn<(id: string) => void>()
    const { rerender } = render(
      <AllergenFilterBar
        {...barProps}
        filter={{ avoid: [], hide: false }}
        onToggle={onToggle}
        hiddenCount={0}
        lang="de"
      />,
    )
    await user.click(screen.getByRole('button', { name: /Allergene meiden/ }))
    const chips = document.querySelectorAll('[data-allergen]')
    expect(chips).toHaveLength(ALLERGENS.length)
    await user.click(screen.getByRole('button', { name: /Milch/ }))
    expect(onToggle).toHaveBeenCalledWith('lapte')
    expect(screen.getByRole('checkbox', { name: /Gerichte damit ausblenden/ })).toBeDisabled()

    // Cu un alergen ales: buton apăsat, „ascunde” activ, numărătoarea afișată.
    rerender(
      <AllergenFilterBar
        {...barProps}
        filter={{ avoid: ['lapte'], hide: true }}
        onToggle={onToggle}
        hiddenCount={4}
        lang="de"
      />,
    )
    expect(screen.getByRole('button', { name: /Milch/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('checkbox', { name: /Gerichte damit ausblenden/ })).toBeEnabled()
    expect(screen.getByText('Ausgeblendete Gerichte: 4')).toBeInTheDocument()
  })

  it('AF2 conflict → „Enthält: …” + estompat; fără conflict → cardul neatins', () => {
    const { container, rerender } = render(
      <AllergenMark conflicts={['gluten', 'lapte']} lang="de" PUB={PUB}>
        <span>Brot</span>
      </AllergenMark>,
    )
    expect(screen.getByText('Enthält: Gluten, Milch')).toBeInTheDocument()
    expect(container.querySelector('[data-allergen-conflict="true"]')).not.toBeNull()

    rerender(
      <AllergenMark conflicts={[]} lang="de" PUB={PUB}>
        <span>Brot</span>
      </AllergenMark>,
    )
    expect(container.querySelector('[data-allergen-conflict]')).toBeNull()
    expect(screen.queryByText(/Enthält/)).toBeNull()
  })

  it('AMK1 se estompează doar imaginea; textul cardului rămâne opac', () => {
    const { container } = render(
      <AllergenMark conflicts={['gluten']} lang="ro" PUB={PUB}>
        <article>
          <img src="x.webp" alt="" />
          <p>Pâine cu maia</p>
          <strong>12 lei</strong>
        </article>
      </AllergenMark>,
    )
    // Control: marcajul și avertismentul rămân.
    expect(container.querySelector('[data-allergen-conflict="true"]')).not.toBeNull()
    expect(screen.getByText('Conține: Gluten')).toBeInTheDocument()
    // Niciun strămoș al textului din înveliș nu are opacitate.
    let el: HTMLElement | null = screen.getByText('Pâine cu maia')
    while (el && el !== container) {
      expect(el.style.opacity).toBe('')
      el = el.parentElement
    }
    // Estomparea e pe IMAGINE, prin regula globală (jsdom nu încarcă CSS-ul).
    const css = read('src/styles/global.css')
    // Blocul regulii: de la primul selector până la `}`.
    const start = css.indexOf("[data-allergen-conflict='true'] img")
    expect(start).toBeGreaterThan(-1)
    const rule = css.slice(start, css.indexOf('}', start) + 1)
    const selectors = rule.slice(0, rule.indexOf('{')).split(',').map((x) => x.trim())
    // Control pozitiv: selectorul simplu (imaginile fără blur-up) rămâne.
    expect(selectors).toContain("[data-allergen-conflict='true'] img")
    expect(selectors).toContain("[data-allergen-conflict='true'] img.blur-up")
    expect(selectors).toContain("[data-allergen-conflict='true'] img.blur-up.is-loaded")
    expect(rule).toMatch(/opacity: 0\.45 !important/)
    expect(rule).toMatch(/filter: grayscale\(0\.6\) !important/)
    // Regula reduced-motion din animations.css e cea pe care o bate.
    expect(read('src/styles/animations.css')).toMatch(/\.blur-up \{[^}]*filter: none !important/)
  })

  it('AMK3 fără imagine, conflictul are contur (semnal ne-bazat pe opacitate)', () => {
    const { container, rerender } = render(
      <AllergenMark conflicts={['gluten']} lang="ro" PUB={PUB}>
        <p>Supă cremă</p>
      </AllergenMark>,
    )
    const wrap = container.querySelector<HTMLElement>('[data-allergen-conflict="true"]')
    expect(wrap).not.toBeNull()
    expect(wrap?.getAttribute('style') ?? '').toMatch(/outline:\s*2px solid/)
    // Textul rămâne opac (conturul nu e opacitate).
    expect(screen.getByText('Supă cremă').style.opacity).toBe('')
    rerender(
      <AllergenMark conflicts={[]} lang="ro" PUB={PUB}>
        <p>Supă cremă</p>
      </AllergenMark>,
    )
    expect(container.querySelector('[style*="outline"]')).toBeNull()
  })

  // AMK4 — raza conturului urmează cardul învelit. Mutația care pică: raza
  // fixă `borderRadius: 10` (ignoră prop-ul `radius`) → 10px în loc de 18px,
  // deci pe o temă cu rază mare apare o pană între contur și colțul cardului.
  // Control pozitiv: fără prop, raza rămâne 10px (comportamentul vechi), iar
  // raza 0 (temă pătrată) ajunge ca atare, nu e înlocuită de implicit.
  it('AMK4 conturul folosește raza cardului învelit (implicit 10px)', () => {
    const radiusOf = (radius?: number): string => {
      const { container } = render(
        <AllergenMark conflicts={['gluten']} lang="ro" PUB={PUB} radius={radius}>
          <p>Pizza</p>
        </AllergenMark>,
      )
      const wrap = container.querySelector<HTMLElement>('[data-allergen-conflict="true"]')
      const r = wrap?.style.borderRadius ?? ''
      cleanup()
      return r
    }
    expect(radiusOf(18)).toBe('18px')
    expect(radiusOf(0)).toMatch(/^0(px)?$/)
    expect(radiusOf()).toBe('10px')
  })

  it('AMK2 avertismentul folosește tokenul `error` al temei', () => {
    const ink = (error: string): string => {
      render(
        <AllergenMark conflicts={['lapte']} lang="ro" PUB={{ bg: '#FFFFFF', error }}>
          <span>Tort</span>
        </AllergenMark>,
      )
      const color = screen.getByText('Conține: Lapte').style.color
      cleanup()
      return color
    }
    // #1A7F37 are deja ≥4,5:1 pe alb → `legibleOn` îl lasă neschimbat.
    expect(ink('#1A7F37')).toBe('rgb(26, 127, 55)')
    // Control: alt token → altă culoare (nu un hex fix în componentă).
    expect(ink('#0B5CAD')).toBe('rgb(11, 92, 173)')
  })
})

describe('QrCartSheet — sugestiile urmează filtrul de alergeni', () => {
  function suggestionCart(allergenFilter?: { avoid: string[]; hide: boolean }) {
    return renderCart({
      cart: [makeCartItem({ _key: 'l1', product_id: 'p1', product_name_snapshot: 'Cafea' })],
      checkoutSuggestionSettings: { enabled: true, max_suggestions: 1 },
      categories: [
        makeCategory({ id: 'c1', products: [makeProduct({ id: 'p1', name: 'Cafea', category_id: 'c1' })] }),
        makeCategory({
          id: 'c2',
          products: [
            makeProduct({ id: 'p-paine', name: 'Pâine', category_id: 'c2', allergens: ['gluten'] }),
            makeProduct({ id: 'p-salata', name: 'Salată', category_id: 'c2', allergens: [] }),
          ],
        }),
      ],
      ...(allergenFilter ? { allergenFilter } : {}),
    })
  }
  const offered = (): string[] =>
    Array.from(document.querySelectorAll('[data-testid="checkout-suggestion"]')).map(
      (el) => el.getAttribute('data-product-id') ?? '',
    )

  it('AU1 „ascunde” → produsul cu conflict nu e oferit; altfel e marcat', () => {
    // Control: fără filtru, primul candidat (Pâine) e oferit nemarcat.
    suggestionCart()
    expect(offered()).toEqual(['p-paine'])
    expect(document.querySelector('[data-allergen-conflict]')).toBeNull()
    cleanup()

    // Doar marcare: tot Pâine, dar estompată cu „Conține: Gluten”.
    suggestionCart({ avoid: ['gluten'], hide: false })
    expect(offered()).toEqual(['p-paine'])
    expect(screen.getByText('Conține: Gluten')).toBeInTheDocument()
    cleanup()

    // Ascunde: Pâine NU se oferă, Salata îi ia locul (plafonul de 1 rămâne plin).
    suggestionCart({ avoid: ['gluten'], hide: true })
    expect(offered()).toEqual(['p-salata'])
    expect(screen.queryByRole('button', { name: 'Adaugă Pâine' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Adaugă Salată' })).toBeInTheDocument()
  })
})

describe('cablajul pe /q și /m', () => {
  it('WR2 asocierile filtrate înainte de plafon, tile marcat, coșul primește filtrul', () => {
    const qr = read('src/pages/QrMenuPage.tsx')
    expect(qr).toMatch(
      /allergenOffers\(candidates, allergenFilter\.filter\)\s*\.map\(\(o\) => o\.product\)\s*\.slice\(0, 3\)/,
    )
    expect(qr).toMatch(/pairingPopup\.pairings\.map\(\(p\) => \(\s*<AllergenMark/)
    expect(qr).toMatch(/allergenFilter=\{allergenFilter\.filter\}/)
  })

  it('WR1 lista filtrată, înlocuirea pe loc, cantitatea pe /m', () => {
    const qr = read('src/pages/QrMenuPage.tsx')
    expect(qr).toMatch(/applyAllergenFilter\(activeProducts, allergenFilter\.filter\)/)
    expect(qr).not.toMatch(/activeProducts\.map\(/)
    expect((qr.match(/visibleProducts\.map\(\(product\) => \(\s*<AllergenMark/g) ?? []).length).toBe(4)
    expect(qr).toMatch(/replaceCartLine\(p, key, item\)/)
    expect(qr).toMatch(/onEditLine=\{orderingAllowed && !submitting \? editCartLine : undefined\}/)

    const pub = read('src/pages/PublicMenuPage.tsx')
    expect(pub).toMatch(/applyAllergenFilter\(matched, allergenFilter\.filter\)/)
    expect((pub.match(/products\.map\(\(product\) => \(\s*<AllergenMark/g) ?? []).length).toBe(4)
    expect(pub).toMatch(/replaceCartLine\(prev, editingLine\._key, item\)/)
    expect(pub).toMatch(/changeCartLineQty\(prev, key, delta\)/)
  })

  it('EDG1 editarea liniei e blocată cât comanda e în zbor; sesiunea se închide la succes', () => {
    const qr = read('src/pages/QrMenuPage.tsx')
    // Control: editarea rămâne cablată.
    expect(qr).toMatch(/setEditingLine\(item\)/)
    expect(qr).toMatch(/onEditLine=\{orderingAllowed && !submitting \? editCartLine : undefined\}/)
    const edit = qr.slice(qr.indexOf('function editCartLine('), qr.indexOf('function removeFromCart('))
    expect(edit).toMatch(/if \(submitting\) return/)
    // Succesul trimiterii ȘI reset-ul închid sesiunea de editare, lângă golirea coșului.
    const closes = qr.match(/setCart\(\[\]\)\s*setEditingLine\(null\)\s*setActiveProduct\(null\)/g) ?? []
    expect(closes.length).toBe(2)
    const submit = qr.slice(qr.indexOf('async function handleSubmit('), qr.indexOf('async function handleCallWaiter('))
    expect(submit).toMatch(/setCart\(\[\]\)\s*setEditingLine\(null\)\s*setActiveProduct\(null\)\s*setConfirmation\(result\)/)

    const pub = read('src/pages/PublicMenuPage.tsx')
    expect(pub).toMatch(/setCart\(\[\]\)\s*\/\/[^\n]*\n(?:\s*\/\/[^\n]*\n)*\s*setEditingLine\(null\)\s*setActiveProduct\(null\)\s*setConfirmation\(\{/)
  })
})
