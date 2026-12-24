// Sumele în limba cititorului, pe ecran (lotul M2): separatorul de mii și cel
// zecimal urmează limba PERSONALULUI (`useUiLang`, prin `fmt.money` /
// `fmt.amount`) pe ecranele staff și limba aleasă a MENIULUI pe cele ale
// oaspetelui; simbolul rămâne al monedei („lei”). Româna e implicită.
//   M2S1  dialogul de anulare (staff) cu 1.234,50 lei total și 1.000 lei
//         încasați: în română „1.234,50 lei”, „Comanda are 1.000,00 lei …”,
//         „1.000,00 lei · Numerar”; în engleză „1,234.50 lei” și „This order
//         has 1,000.00 lei …”; în franceză spațiul neîntrerupt îngust ca
//         separator de mii. Control POZITIV: forma engleză NU apare în română
//         și invers. Mutația care pică: revenirea la `amount.toFixed(2)` în
//         șabloane (dă „1234.50 lei” în toate limbile).
//   M2G1  cele patru carduri de produs (oaspete), preț 1.234,50: în română
//         textul are „1.234,50”, în engleză „1,234.50”, niciodată „1234.50”.
//         Mutația care pică: fracția lipită cu „.” fix (`.${priceFrac}`) sau
//         `lang` netransmis lui `splitPrice`/`fmtAmount`. Atenție: fără imagine
//         ProductPhotoCard se randează ca ProductMinimalRow — cazul acesta
//         rămâne (e o cale reală), dar NU acoperă prețul cardului cu poză.
//   M2G3  ProductPhotoCard CU imagine (recenzie CodeRabbit pe #425): prețul
//         din `splitPrice` urmează limba. Mutația care pică: `lang` scos din
//         apelul `splitPrice` al cardului (engleza ar arăta „1.234,50”; eticheta
//         aria nu intră în textContent, deci nu maschează). Control pozitiv:
//         imaginea chiar e randată (altfel testul ar măsura rândul minimal).
//   M2S2  ModifierSheet (ospătar): delta opțiunii și prețul extra-ului în forma
//         limbii personalului — „+3,00”/„−1,50”/„+5,00” în română, „+3.00”/
//         „−1.50”/„+5.00” în engleză; delta 0 nu afișează nimic. Mutația care
//         pică: `${Math.abs(opt.price_delta)}` / `${ex.price}` readuse (dau „+3”,
//         „−1.5”, „+5” în orice limbă).
//   M2S3  DiscountModal: previzualizarea pornește din valoarea pe care serverul
//         o PĂSTREAZĂ (`discount_value numeric(10,2)`, `_refresh_order_totals`
//         mig 031): sumă fixă 0,005 pe subtotal 10 → „− 0,01” și „Total nou:
//         9,99 lei” (nu 10,00); 12,345% pe 100 → „− 12,35” / „87,65” (nu
//         12,34 / 87,66); 0,004 se rotunjește la 0 → butonul e dezactivat (CHECK
//         `discount_value > 0` l-ar respinge). Control pozitiv: 5 lei → 5,00 /
//         „Aplică” activ. Mutația care pică: previzualizarea din `numValue`
//         nerotunjit (forma de dinainte).
//   M2S4  DiscountModal, procent: reducerea = `round(subtotal * procent / 100, 2)`
//         ZECIMAL, ca serverul (mig 031): 1,14 × 75% → „− 0,86” și „Total nou:
//         0,28 lei” (nu 0,85 / 0,29); 130,70 × 15% → „− 19,61” / „111,09”.
//         Control pozitiv: 100 × 10% → „− 10,00” / „90,00”. Mutația care pică:
//         produsul în virgulă mobilă `(subtotal * valoare) / 100` rotunjit după
//         (forma din c1d5640, recenzie CodeRabbit pe #425).
//   M2G2  prețul tăiat al Happy Hour (ProductCard) urmează și el limba:
//         „1.234,50” barat + „1.111” + „,05” în română.
import { Suspense, type ReactNode } from 'react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import CancelOrderDialog from '../CancelOrderDialog'
import ModifierSheet from '../ModifierSheet'
import DiscountModal from '../DiscountModal'
import ProductCard from '../menu/ProductCard'
import ProductGridCard from '../menu/ProductGridCard'
import ProductPhotoCard from '../menu/ProductPhotoCard'
import ProductMinimalRow from '../menu/ProductMinimalRow'
import { getTheme } from '../../lib/themes'
import { makeGroup, makeOption, makeOrder, makeOrderItem, makeProduct, makeTable } from './fixtures'
import { preloadNamespace } from '../../i18n/core'
import { ordersNs } from '../../i18n/ns/orders'
import { commonNs } from '../../i18n/ns/common'
import { paymentsNs } from '../../i18n/ns/payments'
import { UiLangScope } from '../../i18n/UiLangContext'
import type { StaffLang } from '../../i18n/langs'

beforeAll(async () => {
  const langs: StaffLang[] = ['en', 'fr']
  await Promise.all(
    langs.flatMap((l) => [preloadNamespace(ordersNs, l), preloadNamespace(commonNs, l), preloadNamespace(paymentsNs, l)]),
  )
})

function inLang(lang: StaffLang | null, node: ReactNode) {
  const tree = <Suspense fallback={null}>{node}</Suspense>
  return render(lang ? <UiLangScope lang={lang}>{tree}</UiLangScope> : tree)
}

const PAYMENTS = [{ id: 'pay-1', amount: 1000, method: 'cash', created_at: '2026-09-07T10:00:00Z' }]

function dialog() {
  return (
    <CancelOrderDialog
      order={makeOrder({ status: 'served', total: 1234.5, table: makeTable({ name: '7' }) })}
      payments={PAYMENTS}
      onConfirm={vi.fn()}
      onVoidAndCancel={vi.fn()}
      onClose={vi.fn()}
    />
  )
}

describe('sumele personalului în limba personalului (M2)', () => {
  it('M2S1 română implicită, engleză, franceză', () => {
    const ro = inLang(null, dialog())
    expect(ro.container.textContent).toContain('1.234,50 lei')
    expect(screen.getByRole('alert')).toHaveTextContent('Comanda are 1.000,00 lei plăți încasate')
    expect(screen.getByRole('alert')).toHaveTextContent('1.000,00 lei · Numerar')
    expect(ro.container.textContent).not.toContain('1,234.50')
    expect(ro.container.textContent).not.toContain('1234.50')
    ro.unmount()

    const en = inLang('en', dialog())
    expect(en.container.textContent).toContain('1,234.50 lei')
    expect(screen.getByRole('alert')).toHaveTextContent('This order has 1,000.00 lei in payments collected')
    expect(screen.getByRole('alert')).toHaveTextContent('1,000.00 lei · Cash')
    expect(en.container.textContent).not.toContain('1.234,50')
    en.unmount()

    const fr = inLang('fr', dialog())
    expect(fr.container.textContent).toContain('1 234,50 lei')
    expect(fr.container.textContent).toContain('1 000,00 lei · Espèces')
    fr.unmount()
  })
})

describe('ospătarul și reducerea: sumele în forma limbii (M2)', () => {
  function sheet() {
    const group = makeGroup({
      name: 'Lapte',
      selection_type: 'multiple',
      modifier_options: [
        makeOption({ name: 'Ovăz', price_delta: 3 }),
        makeOption({ name: 'Degresat', price_delta: -1.5 }),
        makeOption({ name: 'Integral', price_delta: 0 }),
      ],
    })
    const extras = [{ id: 'e1', name: 'Bacon', price: 5, emoji: null, display_order: 0, is_available: true }]
    const product = makeProduct({ name: 'Latte', price: 10, modifier_groups: [group], extras })
    return <ModifierSheet product={product} onAdd={vi.fn()} onClose={vi.fn()} allowExtras />
  }

  it('M2S2 delta opțiunii și prețul extra-ului, română și engleză', () => {
    const ro = inLang(null, sheet())
    expect(screen.getByRole('button', { name: /Ovăz/ })).toHaveTextContent(/^Ovăz \+3,00$/)
    expect(screen.getByRole('button', { name: /Degresat/ })).toHaveTextContent(/^Degresat −1,50$/)
    expect(screen.getByRole('button', { name: /Integral/ })).toHaveTextContent(/^Integral$/)
    expect(screen.getByRole('button', { name: /Bacon/ })).toHaveTextContent(/^Bacon \+5,00$/)
    ro.unmount()

    inLang('en', sheet())
    expect(screen.getByRole('button', { name: /Ovăz/ })).toHaveTextContent(/^Ovăz \+3\.00$/)
    expect(screen.getByRole('button', { name: /Degresat/ })).toHaveTextContent(/^Degresat −1\.50$/)
    expect(screen.getByRole('button', { name: /Bacon/ })).toHaveTextContent(/^Bacon \+5\.00$/)
  })

  function discount(subtotal: number) {
    const order = makeOrder({ status: 'served', total: subtotal, order_items: [makeOrderItem({ item_total: subtotal })] })
    return <DiscountModal order={order} onClose={vi.fn()} onApplied={vi.fn()} />
  }

  it('M2S3 previzualizarea reducerii = valoarea salvată de server (cenți)', async () => {
    const user = userEvent.setup()
    const fixed = inLang(null, discount(10))
    await user.click(screen.getByRole('button', { name: 'Sumă fixă (lei)' }))
    const input = screen.getByPlaceholderText('ex: 5.00')
    // fireEvent.change: un `type="number"` primește valoarea întreagă dintr-o
    // dată (tastarea „0.” intermediară nu e ce testăm aici).
    fireEvent.change(input, { target: { value: '5' } })
    expect(fixed.container.textContent).toContain('Reducere:− 5,00 lei')
    expect(fixed.container.textContent).toContain('Total nou:5,00 lei')
    expect(screen.getByRole('button', { name: 'Aplică' })).toBeEnabled()

    fireEvent.change(input, { target: { value: '0.005' } })
    expect(fixed.container.textContent).toContain('Reducere:− 0,01 lei')
    expect(fixed.container.textContent).toContain('Total nou:9,99 lei')
    expect(fixed.container.textContent).not.toContain('Total nou:10,00 lei')

    fireEvent.change(input, { target: { value: '0.004' } })
    expect(screen.getByRole('button', { name: 'Aplică' })).toBeDisabled()
    expect(fixed.container.textContent).toContain('Total nou:10,00 lei')
    fixed.unmount()

    const pct = inLang(null, discount(100))
    fireEvent.change(screen.getByPlaceholderText('ex: 10'), { target: { value: '12.345' } })
    expect(pct.container.textContent).toContain('Reducere:− 12,35 lei')
    expect(pct.container.textContent).toContain('Total nou:87,65 lei')
  })

  it('M2S4 procentul se rotunjește ca numeric-ul serverului, nu ca float-ul', () => {
    const cases: Array<[number, string, string, string]> = [
      [100, '10', 'Reducere:− 10,00 lei', 'Total nou:90,00 lei'],
      [1.14, '75', 'Reducere:− 0,86 lei', 'Total nou:0,28 lei'],
      [130.7, '15', 'Reducere:− 19,61 lei', 'Total nou:111,09 lei'],
    ]
    for (const [subtotal, pctText, disc, total] of cases) {
      const view = inLang(null, discount(subtotal))
      fireEvent.change(screen.getByPlaceholderText('ex: 10'), { target: { value: pctText } })
      expect(view.container.textContent).toContain(disc)
      expect(view.container.textContent).toContain(total)
      view.unmount()
    }
  })
})

const PUB = {
  bg: '#fff',
  surface: '#f5f5f5',
  text: '#111',
  text2: '#444',
  text3: '#777',
  border: '#ddd',
  borderStrong: '#bbb',
}

const CARDS = [
  ['ProductCard', ProductCard],
  ['ProductGridCard', ProductGridCard],
  ['ProductPhotoCard', ProductPhotoCard],
  ['ProductMinimalRow', ProductMinimalRow],
] as const

describe('prețurile oaspetelui în limba meniului (M2)', () => {
  it.each(CARDS)('M2G1 %s: „1.234,50” în română, „1,234.50” în engleză', (_name, Card) => {
    const product = makeProduct({ name: 'Platou', price: 1234.5 })
    const props = {
      product,
      onOpen: vi.fn(),
      onQuickAdd: vi.fn(),
      canAdd: true,
      accent: '#C8963C',
      PUB,
      theme: getTheme('cafe'),
    }
    const ro = render(<Card {...props} lang="ro" />)
    expect(ro.container.textContent).toContain('1.234,50')
    expect(ro.container.textContent).not.toContain('1234.50')
    ro.unmount()

    const en = render(<Card {...props} lang="en" />)
    expect(en.container.textContent).toContain('1,234.50')
    expect(en.container.textContent).not.toContain('1.234,50')
    en.unmount()

    // Fără limbă (apelanți vechi) → forma românească.
    const none = render(<Card {...props} />)
    expect(none.container.textContent).toContain('1.234,50')
    none.unmount()
  })

  it('M2G3 ProductPhotoCard cu imagine: prețul din splitPrice urmează limba', () => {
    const product = makeProduct({ name: 'Platou', price: 1234.5, image_url: 'https://example.test/platou.webp' })
    const props = {
      product,
      onOpen: vi.fn(),
      onQuickAdd: vi.fn(),
      canAdd: true,
      accent: '#C8963C',
      PUB,
      theme: getTheme('cafe'),
    }
    const ro = render(<ProductPhotoCard {...props} lang="ro" />)
    // Control pozitiv: e cardul cu poză, nu rândul minimal.
    expect(ro.container.querySelector('img')).not.toBeNull()
    expect(ro.container.textContent).toContain('1.234,50')
    expect(ro.container.textContent).not.toContain('1,234.50')
    ro.unmount()

    const en = render(<ProductPhotoCard {...props} lang="en" />)
    expect(en.container.querySelector('img')).not.toBeNull()
    expect(en.container.textContent).toContain('1,234.50')
    expect(en.container.textContent).not.toContain('1.234,50')
  })

  it('M2G2 prețul tăiat al Happy Hour urmează limba', () => {
    render(
      <ProductCard
        product={makeProduct({ name: 'Platou', price: 1234.5 })}
        onOpen={vi.fn()}
        onQuickAdd={vi.fn()}
        canAdd
        happyHourPct={10}
        accent="#C8963C"
        PUB={PUB}
        theme={getTheme('cafe')}
        lang="ro"
      />,
    )
    expect(screen.getByText('1.234,50')).toBeInTheDocument()
    expect(screen.getByText('1.111')).toBeInTheDocument()
    expect(screen.getByText(',05')).toBeInTheDocument()
  })
})
