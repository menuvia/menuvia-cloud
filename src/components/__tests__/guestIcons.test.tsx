// Interfața oaspetelui fără emoji — partea pe care clichetul de sursă
// (lib/__tests__/guestNoEmoji.test.ts) nu o vede: emoji-urile venite din DATE și
// sensul care stătea în pictogramă.
//   EG1  emoji-ul unui extra nu se afișează, nici în fișa de comandă, nici în
//        cea de citit; numele da. Mutația care pică: `{extra.emoji}` readus în
//        rândul extra-ului sau `${e.emoji} ${e.name}` în lista de citit.
//   EG2  implicitul vechi al sugestiilor (cu emoji) cade pe textul tradus, iar
//        mesajul scris de restaurant rămâne întocmai; implicitul românesc fără
//        emoji nu ajunge pe un meniu cu altă limbă de bază. Mutația care pică:
//        `checkoutSuggestionSettings?.message` afișat direct.
//   EG3  produsul fără poză din coș are monogramă: prima LITERĂ a numelui, și pe
//        un nume care începe cu emoji; ascunsă de cititorul de ecran. Mutația
//        care pică: `name.charAt(0)` (jumătate de caracter pe ecran).
//   EG4  „nu acceptăm comenzi acum” e role="alert", instrucțiunile localului
//        role="status"; pictograma e decorativă, deci fără roluri sensul „atenție”
//        s-ar pierde la citire. Mutația care pică: oricare rol scos.
//   EG5  comutatorul de limbă: codul pe pastilă, numele limbii în eticheta
//        accesibilă, fără steag. Mutația care pică: `{l.flag}` readus.
//   EG6  fiecare decor de pe harta sălii are pictograma LUI, iar un tip
//        necunoscut nu desenează nimic. Mutația care pică: două decoruri cu
//        aceeași pictogramă.
//   EG7  un produs cu TOȚI alergenii și fiecare etichetă dietetică, pe cele
//        patru carduri și în foaia produsului: niciun emoji, iar eticheta e
//        doar textul ei. Pe codul vechi pică: cardurile randau `{e.emoji}`
//        (14 pictograme) și `{tag.emoji}` lângă etichetă; `★`/`✦` nu sunt emoji
//        pentru regex, dar pică la egalitatea textului etichetei.
//   EG8  butoanele de filtru din /m/:slug: textul fiecăruia e exact eticheta.
//        Pe codul vechi pică: `<span>{tag.emoji}</span>` înaintea ei.
import { describe, it, expect } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import ProductSheet, { type ProductSheetMode } from '../ProductSheet'
import QrCartSheet from '../QrCartSheet'
import PickupCheckoutSheet from '../PickupCheckoutSheet'
import { LangSwitcher } from '../menu/MenuHeader'
import FloorPlanViewer from '../menu/FloorPlanViewer'
import ProductCard from '../menu/ProductCard'
import ProductGridCard from '../menu/ProductGridCard'
import ProductMinimalRow from '../menu/ProductMinimalRow'
import ProductPhotoCard from '../menu/ProductPhotoCard'
import { FilterChipsRow } from '../../pages/PublicMenuPage'
import { ALLERGENS, DIETARY_TAGS } from '../../lib/constants'
import { dietaryLabel } from '../../lib/guestI18n'
import { getTheme } from '../../lib/themes'
import { lineTotal } from '../../lib/orders'
import { T } from '../../lib/publicMenuStrings'
import type { DecoType, FloorDeco } from '../../lib/floorPlan'
import { makeCartItem, makeCategory, makeProduct, makeRestaurant } from './fixtures'

const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u{FE0F}/u
const ACCENT = '#C8963C'
const noop = (): void => {}
const THEME = getTheme('cafe')
const PUB = THEME.colors

function textOf(el: Element | null): string {
  if (el === null) throw new Error('elementul lipsește')
  return el.textContent ?? ''
}

describe('interfața oaspetelui fără emoji', () => {
  it('EG1 emoji-ul extra-ului nu ajunge la oaspete, numele da', () => {
    const product = makeProduct({
      name: 'Burger',
      extras: [
        { id: 'e1', name: 'Cașcaval', price: 3, emoji: '🧀', display_order: 0, is_available: true },
      ],
    })
    const modes: ProductSheetMode[] = ['order', 'view']
    for (const mode of modes) {
      const { container, unmount } = render(
        <ProductSheet
          product={product}
          accent={ACCENT}
          theme={THEME}
          onAdd={noop}
          onClose={noop}
          mode={mode}
        />,
      )
      expect(textOf(container), mode).toContain('Cașcaval')
      expect(textOf(container), mode).not.toMatch(EMOJI)
      unmount()
    }
  })

  function renderCart(message: string | undefined, lang = 'ro', baseLang = 'ro') {
    const suggested = makeProduct({ id: 'p-sug', name: '🍕 Quattro', category_id: 'c2' })
    const inCart = makeProduct({ id: 'p-cart', name: 'Espresso', category_id: 'c1' })
    return render(
      <QrCartSheet
        cart={[makeCartItem({ product_id: 'p-cart', product_name_snapshot: 'Espresso' })]}
        cartTotal={10}
        notes=""
        submitting={false}
        submitError={null}
        categories={[
          makeCategory({ id: 'c1', products: [inCart] }),
          makeCategory({ id: 'c2', products: [suggested] }),
        ]}
        checkoutSuggestionSettings={{
          enabled: true,
          ...(message === undefined ? {} : { message }),
        }}
        PUB={PUB}
        accent={ACCENT}
        accentGradient={ACCENT}
        onClose={noop}
        onNotesChange={noop}
        onUpdateQty={noop}
        onRemove={noop}
        onLineTotal={lineTotal}
        onSubmit={noop}
        onOpenProduct={noop}
        onAddToCart={noop}
        lang={lang}
        baseLang={baseLang}
      />,
    )
  }

  it('EG2 implicitul vechi al sugestiilor → textul tradus; mesajul restaurantului rămâne', () => {
    const legacy = '🍰 Înainte să trimiți... ai vrea ceva în plus?'
    const first = renderCart(legacy)
    expect(textOf(first.container)).toContain(T('ro', 'qc_upsell'))
    expect(textOf(first.container)).not.toContain('🍰')
    first.unmount()

    const own = '🍰 Tortul zilei: ciocolată'
    const second = renderCart(own)
    expect(textOf(second.container)).toContain(own)
    expect(textOf(second.container)).not.toContain(T('ro', 'qc_upsell'))
    second.unmount()

    // Implicitul românesc al coloanei (mig 345), pe un meniu în germană.
    const third = renderCart(legacy.replace('🍰 ', ''), 'de', 'de')
    expect(textOf(third.container)).toContain(T('de', 'qc_upsell'))
    expect(textOf(third.container)).not.toContain('Înainte să trimiți')
  })

  it('EG3 produsul fără poză are monogramă: prima literă, ascunsă de cititorul de ecran', () => {
    const { container } = renderCart(undefined)
    const tiles = Array.from(container.querySelectorAll('div[aria-hidden="true"]')).map(textOf)
    expect(tiles).toContain('E')
    expect(tiles).toContain('Q')
  })

  it('EG4 ridicarea: „închis” e alertă, instrucțiunile sunt status; textul localului întocmai', () => {
    const base = makeRestaurant()
    const pickup = base.pickup_settings
    if (!pickup) throw new Error('fixtura nu are ridicare')
    const instructions = 'Intrarea din curte 🚪'
    const { container } = render(
      <PickupCheckoutSheet
        // Interval 0 = niciun slot (buildPickupSlots e fail-closed) → banner-ul „închis”.
        restaurant={{
          ...base,
          pickup_settings: { ...pickup, slot_interval_minutes: 0, instructions },
        }}
        cart={[makeCartItem()]}
        cartTotal={10}
        theme={THEME}
        accent={ACCENT}
        PUB={PUB}
        onClose={noop}
        onSuccess={noop}
      />,
    )
    const alert = container.querySelector('[role="alert"]')
    expect(textOf(alert)).toBe(T('ro', 'pk_closed_banner'))
    expect(alert?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
    const status = container.querySelector('[role="status"]')
    expect(textOf(status)).toBe(instructions)
    expect(status?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
  })

  it('EG5 comutatorul de limbă: codul vizibil, numele în etichetă, fără steag', () => {
    const { container } = render(
      <LangSwitcher
        languages={['en', 'de']}
        activeLang="ro"
        onLangChange={noop}
        accent={ACCENT}
        PUB={PUB}
        labelStyle={{}}
      />,
    )
    const pills = Array.from(container.querySelectorAll('button'))
    expect(pills.map(textOf)).toEqual(['RO', 'EN', 'DE'])
    expect(pills.map((b) => b.getAttribute('aria-label'))).toEqual(['Română', 'English', 'Deutsch'])
  })

  it('EG6 harta sălii: fiecare decor are pictograma lui, un tip necunoscut niciuna', () => {
    const types: DecoType[] = ['plant', 'bar_counter', 'wc', 'stairs', 'kitchen_door', 'entrance']
    const deco = (type: DecoType, i: number): FloorDeco => ({
      id: `d${i}`,
      x: i * 60,
      y: 10,
      type,
      size: 42,
    })
    const glyphs = (decos: FloorDeco[]): string[] => {
      const { container, unmount } = render(
        <FloorPlanViewer
          layout={{
            version: 1,
            savedAt: '',
            floors: [{ id: 'f1', name: 'Parter', tables: [], walls: [], zones: [], decos }],
          }}
          availabilityByTableId={new Map()}
          tablesByName={new Map()}
          selectedTableId={null}
          onSelectTable={noop}
          accent={ACCENT}
          PUB={PUB}
          lang="ro"
        />,
      )
      expect(textOf(container)).not.toMatch(EMOJI)
      const out = Array.from(container.querySelectorAll('svg svg')).map((s) => s.innerHTML)
      unmount()
      return out
    }
    const drawn = glyphs(types.map(deco))
    expect(drawn).toHaveLength(types.length)
    expect(new Set(drawn).size).toBe(types.length)
    // Harta vine din jsonb: un tip pe care clientul nu-l cunoaște nu e o eroare.
    expect(glyphs([deco('fountain' as DecoType, 0)])).toEqual([])
  })
  const ALL_ALLERGENS = ALLERGENS.map((a) => a.id)
  const IMG = 'https://x.supabase.co/storage/v1/object/public/product-images/r1/abc.webp'

  /** Există un element al cărui text e EXACT eticheta (nimic lipit de ea)? */
  function hasExactText(container: Element, text: string): boolean {
    return Array.from(container.querySelectorAll('span')).some((el) => el.textContent === text)
  }

  it('EG7 toți alergenii și fiecare etichetă dietetică: niciun emoji pe carduri și în foaie', () => {
    const cards = [ProductCard, ProductGridCard, ProductMinimalRow, ProductPhotoCard]
    for (const tag of DIETARY_TAGS) {
      const product = makeProduct({
        name: 'Burger',
        image_url: IMG,
        allergens: ALL_ALLERGENS,
        dietary_tags: [tag.id],
      })
      const label = dietaryLabel('ro', tag.id, tag.label)
      for (const Card of cards) {
        const { container, unmount } = render(
          <Card
            product={product}
            onOpen={noop}
            onQuickAdd={noop}
            canAdd
            accent={ACCENT}
            PUB={PUB}
            theme={THEME}
            lang="ro"
          />,
        )
        // Control pozitiv: lista chiar e pe card.
        expect(container.querySelectorAll('[data-allergen]')).toHaveLength(ALLERGENS.length)
        expect(textOf(container), tag.id).not.toMatch(EMOJI)
        expect(hasExactText(container, label), tag.id).toBe(true)
        unmount()
      }
      const { container, unmount } = render(
        <ProductSheet
          product={product}
          accent={ACCENT}
          theme={THEME}
          onAdd={noop}
          onClose={noop}
          lang="ro"
        />,
      )
      const toggle = screen.getByRole('button', { name: T('ro', 'more_info') })
      if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle)
      expect(container.querySelectorAll('[data-allergen]')).toHaveLength(ALLERGENS.length)
      expect(textOf(container), tag.id).not.toMatch(EMOJI)
      expect(hasExactText(container, label), tag.id).toBe(true)
      unmount()
    }
  })

  it('EG8 butoanele de filtru din meniul public: doar eticheta', () => {
    const { container } = render(
      <FilterChipsRow
        activeFilters={new Set(['vegan'])}
        onToggle={noop}
        theme={THEME}
        PUB={PUB}
        lang="ro"
      />,
    )
    const chips = Array.from(container.querySelectorAll('button')).map(textOf)
    expect(chips).toEqual(DIETARY_TAGS.map((t) => dietaryLabel('ro', t.id, t.label)))
    expect(chips.join(' ')).not.toMatch(EMOJI)
  })
})
