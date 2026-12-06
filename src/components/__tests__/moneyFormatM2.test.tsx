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
//         `lang` netransmis lui `splitPrice`/`fmtAmount`.
//   M2G2  prețul tăiat al Happy Hour (ProductCard) urmează și el limba:
//         „1.234,50” barat + „1.111” + „,05” în română.
import { Suspense, type ReactNode } from 'react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import CancelOrderDialog from '../CancelOrderDialog'
import ProductCard from '../menu/ProductCard'
import ProductGridCard from '../menu/ProductGridCard'
import ProductPhotoCard from '../menu/ProductPhotoCard'
import ProductMinimalRow from '../menu/ProductMinimalRow'
import { getTheme } from '../../lib/themes'
import { makeOrder, makeProduct, makeTable } from './fixtures'
import { preloadNamespace } from '../../i18n/core'
import { ordersNs } from '../../i18n/ns/orders'
import { commonNs } from '../../i18n/ns/common'
import { UiLangScope } from '../../i18n/UiLangContext'
import type { StaffLang } from '../../i18n/langs'

beforeAll(async () => {
  const langs: StaffLang[] = ['en', 'fr']
  await Promise.all(langs.flatMap((l) => [preloadNamespace(ordersNs, l), preloadNamespace(commonNs, l)]))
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
