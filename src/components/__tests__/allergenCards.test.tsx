// Alergenii pe TOATE cardurile meniului oaspetelui (decizia fondatorului: toți,
// cu NUMELE lor scurte, nu pictograme și nu numere, niciodată ascunși) +
// imaginile cardurilor.
//
//   AL1  allergenEntries: deduplicare, ordinea canonică din ALLERGENS, id-ul
//        necunoscut păstrat (la final, cu numele brut), gol → []. Mutația care
//        pică: filtrarea id-urilor necunoscute („nu știu ce e → nu arăt”).
//   AL2  cele patru carduri (+ cardul-poză fără imagine, care cade pe rândul
//        minimal): rândul VIZIBIL e „Gluten · Milk · xyz” — numele în limba
//        aleasă, ordinea canonică, numele brut al unui id necunoscut. Mutația
//        care pică: <AllergenNames> scos de pe oricare card sau pictograma
//        readusă lângă nume.
//   AL3  toți cei 14 alergeni, în română și în germană → 14 nume, fără „+N”, și
//        pe produs EPUIZAT; nimic din rând nu e tăiat (fără overflow, elipsă
//        sau `nowrap`), la minimum 12px. Mutația care pică: `.slice(0, N)` pe
//        listă, `textOverflow: 'ellipsis'` sau `fontSize: 11`.
//   AL4  produs fără alergeni → nimic (control: nu randăm un rând gol).
//   AL5  imagini: grila folosește thumb-ul _t (cu originalul ca fallback),
//        cardul-poză originalul; ProductCard are width/height intrinseci.
//        Mutația care pică: `src={product.image_url}` pe grilă.
//   AL6  numele ACCESIBIL al butonului-card conține alergenii, pe toate patru.
//        Grid și Photo au `aria-label` pe buton, care înlocuiește conținutul
//        (rândul de nume nu ajunge la cititorul de ecran) — mutația care pică:
//        `allergenListLabel` scos din aria-label-ul lui Grid sau Photo. Lista
//        se citește O DATĂ: mutația `aria-hidden` scos de pe rândul vizibil pică.
//   AL7  foaia produsului arată aceeași listă ca cardul, inclusiv id-ul
//        necunoscut, doar text. Mutația care pică: `if (!a) return null` sau
//        `{e.emoji}` readus.
//   AL8  contrast AA (4,5:1) pe toate cele 8 teme, pe fundalul REAL: pagina
//        (Card, rândul minimal), suprafața (Grid, foaia) și o poză complet albă
//        sub panoul cardului-poză. Mutația care pică: `PUB.border` ca text,
//        panoul poate fi `rgba(0,0,0,0.45)`, `#6B4E10` readus în foaie (2:1 pe
//        tema închisă).
//   AL8b la fel pentru cele 8 etichete dietetice („Fără gluten” e tot un semnal
//        pentru cineva cu intoleranță, iar fără pictogramă e singurul), oriunde
//        apar: carduri, foaie (rândul de sus și lista) și butonul de filtru
//        activ. Mutația care pică: `color: tag.color` readus oriunde (2,0:1),
//        rândul de sus al foii fără `legibleOn` („Vegetarian”, 2,6:1).
//   AL9  cardul-poză CREȘTE cu textul: conținutul stă în flux într-o zonă cu
//        minimum 4:3, iar imaginea o umple. Ancorat absolut, 14 alergeni
//        depășeau poza pe un telefon de 320px, iar cardul (overflow hidden) le
//        tăia primele rânduri. Mutația care pică: `position: 'absolute'` readus
//        pe conținut.
//   AL10 cardul-poză EPUIZAT: pastila stă în flux, iar straturile absolute (poza,
//        gradientul, estomparea) sunt înaintea textului, deci se pictează sub el.
//        AL3 nu vedea asta: verifică stilul listei, nu ce stă peste ea. Mutația
//        care pică: pastila centrată într-un strat `inset: 0` după conținut
//        (acoperea până la 7 nume la 320px, iar butonul e dezactivat).
//   AL11 foaia: un nume brut foarte lung se rupe, ca pe card. Mutația care
//        pică: `overflowWrap` scos de pe un alergen (capătul tăiat la 320px).
//   AL12 „+” adaugă fără foaia produsului, deci și sugestiile din coș, și
//        ofertele de asociere au alergenii. Clichet pe sursă: fiecare buton
//        `add_named` are un <AllergenNames> în același fișier; fereastra de
//        asocieri se poate derula. Mutația care pică: <AllergenNames> scos din
//        QrCartSheet sau QrMenuPage.
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect, vi } from 'vitest'
import { render, screen, within, fireEvent } from '@testing-library/react'
import ProductCard from '../menu/ProductCard'
import ProductGridCard from '../menu/ProductGridCard'
import ProductPhotoCard from '../menu/ProductPhotoCard'
import ProductMinimalRow from '../menu/ProductMinimalRow'
import { allergenEntries } from '../../lib/allergens'
import ProductSheet from '../ProductSheet'
import QrCartSheet from '../QrCartSheet'
import { FilterChipsRow } from '../../pages/PublicMenuPage'
import { ALLERGENS, DIETARY_TAGS } from '../../lib/constants'
import { dietaryLabel } from '../../lib/guestI18n'
import { lineTotal } from '../../lib/orders'
import { T } from '../../lib/publicMenuStrings'
import { getTheme, resolveTheme, THEMES, type MenuTheme } from '../../lib/themes'
import { makeCartItem, makeCategory, makeProduct } from './fixtures'
import type { Product } from '../../lib/qr'

const PUB = {
  bg: '#fff',
  surface: '#f5f5f5',
  text: '#111',
  text2: '#444',
  text3: '#777',
  border: '#ddd',
  borderStrong: '#bbb',
}

const IMG = 'https://x.supabase.co/storage/v1/object/public/product-images/r1/abc.webp'

const CARDS = [
  ['ProductCard', ProductCard],
  ['ProductGridCard', ProductGridCard],
  ['ProductPhotoCard', ProductPhotoCard],
  ['ProductMinimalRow', ProductMinimalRow],
] as const

function renderCard(
  Card: (typeof CARDS)[number][1],
  product: Product,
  lang = 'en',
  theme: MenuTheme = getTheme('cafe'),
  colors: typeof PUB = PUB,
) {
  return render(
    <Card
      product={product}
      onOpen={vi.fn()}
      onQuickAdd={vi.fn()}
      canAdd
      accent="#C8963C"
      PUB={colors}
      theme={theme}
      lang={lang}
    />,
  )
}

function names(): HTMLElement[] {
  const group = screen.getByTestId('allergen-names')
  return Array.from(group.querySelectorAll<HTMLElement>('[data-allergen]'))
}

/** Rândul pe care îl vede oaspetele (fără textul cititorului de ecran), cu
 *  spațiul care nu se rupe citit ca spațiu. */
function visibleLine(): string {
  const line = screen.getByTestId('allergen-names').querySelector('[aria-hidden="true"]')
  return (line?.textContent ?? '').replace(/\u00a0/g, ' ')
}

// Oracolul de contrast e scris AICI, independent de lib/themes.
function rgba(color: string): [number, number, number, number] {
  if (color.startsWith('#')) {
    const h = color.length === 4 ? color.replace(/[0-9a-f]/gi, '$&$&') : color
    // `#rrggbbaa` (sufixul de alfa al fundalurilor) rămâne translucid.
    const a = h.length === 9 ? parseInt(h.slice(7, 9), 16) / 255 : 1
    return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)).concat(a) as [
      number,
      number,
      number,
      number,
    ]
  }
  const n = (color.match(/[\d.]+/g) ?? []).map(Number)
  if (n.length < 3) throw new Error(`culoare neparsabilă: ${color}`)
  return [n[0] ?? 0, n[1] ?? 0, n[2] ?? 0, n[3] ?? 1]
}

/** Contrastul WCAG al textului peste `layer`, așezat peste fundalul opac `under`. */
function contrast(text: string, layer: string, under: string): number {
  const luminance = (c: readonly number[]): number => {
    const [r = 0, g = 0, b = 0] = c.map((v) => {
      const x = v / 255
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const over = (top: string, bottom: readonly number[]): number[] => {
    const [r, g, b, a] = rgba(top)
    return [r, g, b].map((v, i) => v * a + (bottom[i] ?? 0) * (1 - a))
  }
  const bg = over(layer, rgba(under).slice(0, 3))
  const [x, y] = [luminance(over(text, bg)), luminance(bg)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

describe('alergenii pe cardurile oaspetelui', () => {
  it('AL1 allergenEntries: ordine canonică, fără duplicate, necunoscutul păstrat', () => {
    const e = allergenEntries(['lapte', ' gluten ', 'xyz', 'lapte', ''], 'en')
    expect(e.map((x) => x.id)).toEqual(['gluten', 'lapte', 'xyz'])
    expect(e.map((x) => x.label)).toEqual(['Gluten', 'Milk', 'xyz'])
    // Două necunoscute: după cele cunoscute, în ordinea în care au venit.
    expect(allergenEntries(['zzz', 'oua', 'aaa'], 'ro').map((x) => x.id)).toEqual(['oua', 'zzz', 'aaa'])
    expect(allergenEntries([], 'ro')).toEqual([])
    expect(allergenEntries(null, 'ro')).toEqual([])
  })

  it.each(CARDS)('AL2 %s: numele apar, în limba aleasă și în ordinea canonică', (_n, Card) => {
    renderCard(
      Card,
      makeProduct({ name: 'Plăcintă', image_url: IMG, allergens: ['xyz', 'lapte', 'gluten'] }),
    )
    expect(visibleLine()).toBe('Gluten · Milk · xyz')
    expect(names().map((c) => c.dataset.allergen)).toEqual(['gluten', 'lapte', 'xyz'])
  })

  it('AL2b cardul-poză FĂRĂ imagine (cade pe rândul minimal) le arată la fel', () => {
    renderCard(ProductPhotoCard, makeProduct({ image_url: null, allergens: ['lapte', 'oua'] }), 'ro')
    expect(visibleLine()).toBe('Ouă · Lapte')
  })

  it.each(CARDS)('AL3 %s: toți cei 14, întregi, și pe produs epuizat', (_n, Card) => {
    const all = ALLERGENS.map((a) => a.id)
    for (const lang of ['ro', 'de']) {
      const { unmount } = renderCard(
        Card,
        makeProduct({ image_url: IMG, allergens: [...all], is_sold_out: true }),
        lang,
      )
      expect(visibleLine(), lang).toBe(
        allergenEntries(all, lang)
          .map((e) => e.label)
          .join(' · '),
      )
      expect(names(), lang).toHaveLength(14)
      const group = screen.getByTestId('allergen-names')
      expect(within(group).queryByText(/^\+\d+$/)).toBeNull()
      expect(parseFloat(group.style.fontSize)).toBeGreaterThanOrEqual(12)
      const line = group.querySelector<HTMLElement>('[aria-hidden="true"]')
      for (const el of [group, line, ...names()]) {
        const s = el?.style
        expect([s?.overflow, s?.textOverflow, s?.whiteSpace, s?.maxHeight]).toEqual(['', '', '', ''])
      }
      unmount()
    }
  })

  it.each(CARDS)('AL4 %s: fără alergeni → niciun rând', (_n, Card) => {
    renderCard(Card, makeProduct({ image_url: IMG, allergens: [] }))
    expect(screen.queryByTestId('allergen-names')).toBeNull()
  })

  it('AL5 imagini: thumb pe grilă, original pe cardul-poză, dimensiuni intrinseci', () => {
    const p = makeProduct({ name: 'Supă', image_url: IMG })
    const grid = renderCard(ProductGridCard, p)
    const gridImg = grid.container.querySelector('img')
    expect(gridImg?.getAttribute('src')).toBe(IMG.replace('.webp', '_t.webp'))
    expect(gridImg?.getAttribute('width')).toBe('320')
    expect(gridImg?.getAttribute('height')).toBe('240')
    grid.unmount()

    const photo = renderCard(ProductPhotoCard, p)
    const photoImg = photo.container.querySelector('img')
    expect(photoImg?.getAttribute('src')).toBe(IMG)
    expect(photoImg?.getAttribute('width')).toBe('1200')
    photo.unmount()

    const card = renderCard(ProductCard, p)
    const cardImg = card.container.querySelector('img')
    expect(cardImg?.getAttribute('src')).toBe(IMG.replace('.webp', '_t.webp'))
    expect(cardImg?.getAttribute('width')).toBe('88')
    expect(cardImg?.getAttribute('height')).toBe('88')
  })

  // Recenzie CodeRabbit pe #340: AL5 verifica doar `src`-ul inițial. Mutația
  // care pică: `fallbackSrc` scos de pe GridThumbnail (imaginile fără `_t` ar
  // ajunge direct pe monogramă în loc de original).
  it('AL5b grilă: la eroarea thumb-ului, imaginea cade pe original', () => {
    const grid = renderCard(ProductGridCard, makeProduct({ image_url: IMG }))
    fireEvent.error(grid.container.querySelector('img') as HTMLImageElement)
    expect(grid.container.querySelector('img')?.getAttribute('src')).toBe(IMG)
  })

  it.each(CARDS)('AL6 %s: butonul-card își anunță alergenii cititorului de ecran', (_n, Card) => {
    renderCard(Card, makeProduct({ name: 'Plăcintă', image_url: IMG, allergens: ['lapte', 'gluten'] }))
    const card = screen.getByRole('button', { name: /Allergens: Gluten, Milk/ })
    // O singură dată: fie din eticheta butonului (care înlocuiește conținutul),
    // fie din textul ascuns vizual; rândul vizibil e scos din ce se citește.
    const inLabel = card.getAttribute('aria-label')?.match(/Gluten/g)?.length ?? 0
    const inContent = Array.from(card.querySelectorAll('.visually-hidden')).filter((el) =>
      el.textContent?.includes('Gluten'),
    ).length
    expect(card.hasAttribute('aria-label') ? inLabel : inContent).toBe(1)
    for (const name of names()) expect(name.closest('[aria-hidden="true"]')).not.toBeNull()
  })

  function openSheet(
    theme: MenuTheme,
    product = makeProduct({ name: 'Supă', allergens: ['xyz', 'lapte', 'gluten'] }),
    lang = 'en',
  ): { items: HTMLElement[]; unmount: () => void } {
    const { unmount } = render(
      <ProductSheet
        product={product}
        accent="#C8963C"
        theme={theme}
        onAdd={vi.fn()}
        onClose={vi.fn()}
        lang={lang}
      />,
    )
    const toggle = screen.getByRole('button', { name: T(lang, 'more_info') })
    if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle)
    const items = Array.from(document.querySelectorAll<HTMLElement>('[data-allergen]'))
    return { items, unmount }
  }

  it('AL7 foaia produsului: aceeași listă ca pe card, doar text, cu id-ul necunoscut', () => {
    const { items } = openSheet(resolveTheme(null))
    expect(items.map((el) => el.dataset.allergen)).toEqual(['gluten', 'lapte', 'xyz'])
    expect(items.map((el) => el.textContent)).toEqual(['Gluten', 'Milk', 'xyz'])
  })

  // Fundalul REAL de sub textul fiecărui card.
  const under: Record<(typeof CARDS)[number][0], (t: MenuTheme) => string> = {
    ProductCard: (t) => t.colors.bg,
    ProductMinimalRow: (t) => t.colors.bg,
    ProductGridCard: (t) => t.colors.surface,
    // Cel mai rău caz: o poză complet albă, fără ajutorul gradientului.
    ProductPhotoCard: () => '#FFFFFF',
  }

  /** Rândul „unde: raport” când textul elementului pică AA, altfel nimic. */
  function failsAA(where: string, el: HTMLElement, bg: string): string[] {
    // Culoarea poate sta pe părinte (rândul de sus al foii).
    let ink: HTMLElement | null = el
    while (ink && !ink.style.color) ink = ink.parentElement
    if (!ink) throw new Error(`${where}: text fără culoare`)
    const ratio = contrast(ink.style.color, ink.style.background || 'rgba(0,0,0,0)', bg)
    return ratio < 4.5 ? [`${where}: ${ratio.toFixed(2)}`] : []
  }

  it('AL8 contrast AA pe toate temele, pe fundalul real al fiecărui card și al foii', () => {
    const fails: string[] = []
    const check = (where: string, el: HTMLElement, bg: string): void => {
      fails.push(...failsAA(where, el, bg))
    }
    expect(THEMES.length).toBeGreaterThanOrEqual(8)
    for (const theme of THEMES) {
      for (const [name, Card] of CARDS) {
        const { unmount } = renderCard(
          Card,
          makeProduct({ image_url: IMG, allergens: ['gluten'] }),
          'ro',
          theme,
          theme.colors,
        )
        check(`${theme.id}/${name}`, screen.getByTestId('allergen-names'), under[name](theme))
        unmount()
      }
      const { items, unmount } = openSheet(theme)
      expect(items).toHaveLength(3)
      for (const el of items) check(`${theme.id}/ProductSheet`, el, theme.colors.surface)
      unmount()
    }
    expect(fails).toEqual([])
  })

  it('AL8b etichetele dietetice: contrast AA pe toate temele, oriunde apar', () => {
    const label = (tag: (typeof DIETARY_TAGS)[number]): string =>
      dietaryLabel('ro', tag.id, tag.label)
    const fails: string[] = []
    let checked = 0
    const check = (where: string, els: HTMLElement[], bg: string): void => {
      expect(els.length, where).toBeGreaterThan(0)
      checked += els.length
      for (const el of els) fails.push(...failsAA(where, el, bg))
    }
    for (const theme of THEMES) {
      const PUBT = theme.colors
      for (const [name, Card] of CARDS) {
        // Cardurile arată cel mult două etichete, deci perechi.
        for (let i = 0; i < DIETARY_TAGS.length; i += 2) {
          const pair = DIETARY_TAGS.slice(i, i + 2)
          const { unmount } = renderCard(
            Card,
            makeProduct({ image_url: IMG, dietary_tags: pair.map((t) => t.id) }),
            'ro',
            theme,
            PUBT,
          )
          for (const t of pair) {
            check(`${theme.id}/${name}/${t.id}`, screen.getAllByText(label(t)), under[name](theme))
          }
          unmount()
        }
      }
      // Foaia: lista completă, plus rândul de sus („Vegan” sau, fără el,
      // „Vegetarian”, și „Alergeni”).
      const all = [...DIETARY_TAGS]
      for (const tags of [all, all.filter((t) => t.id !== 'vegan')]) {
        const { unmount } = openSheet(
          theme,
          makeProduct({ dietary_tags: tags.map((t) => t.id), allergens: ['gluten'] }),
          'ro',
        )
        for (const t of tags) {
          check(`${theme.id}/ProductSheet/${t.id}`, screen.getAllByText(label(t)), PUBT.surface)
        }
        const title = screen.getAllByText(T('ro', 'allergens_title'))
        expect(title.length).toBe(2)
        check(`${theme.id}/ProductSheet/titlu`, title, PUBT.surface)
        unmount()
      }
      const chips = render(
        <FilterChipsRow
          activeFilters={new Set(DIETARY_TAGS.map((t) => t.id))}
          onToggle={vi.fn()}
          theme={theme}
          PUB={PUBT}
          lang="ro"
        />,
      )
      for (const t of DIETARY_TAGS) {
        check(`${theme.id}/filtru/${t.id}`, [screen.getByTestId(`filter-${t.id}`)], PUBT.bg)
      }
      chips.unmount()
    }
    // 8 etichete × (4 carduri + foaia + filtrul), pe fiecare temă, cel puțin.
    expect(checked).toBeGreaterThanOrEqual(THEMES.length * DIETARY_TAGS.length * 6)
    expect(fails).toEqual([])
  }, 20_000)

  it('AL9 cardul-poză crește cu lista: textul în flux, imaginea umple zona', () => {
    const { container } = renderCard(
      ProductPhotoCard,
      makeProduct({ image_url: IMG, allergens: ALLERGENS.map((a) => a.id) }),
    )
    const content = screen.getByTestId('allergen-names').parentElement
    const area = content?.parentElement
    expect(content?.style.position).toBe('relative')
    expect(area?.style.aspectRatio).toBe('4 / 3')
    expect(area?.style.height).toBe('')
    expect(area?.style.overflow).toBe('')
    expect(area?.contains(container.querySelector('img'))).toBe(true)
    expect(container.querySelector('img')?.style.position).toBe('absolute')
  })

  it('AL10 cardul-poză epuizat: nimic nu acoperă lista, pastila stă în flux', () => {
    renderCard(
      ProductPhotoCard,
      makeProduct({ image_url: IMG, allergens: ALLERGENS.map((a) => a.id), is_sold_out: true }),
      'ro',
    )
    const content = screen.getByTestId('allergen-names').parentElement
    const area = content?.parentElement
    if (!content || !area) throw new Error('zona pozei lipsește')
    const pill = screen.getByText(T('ro', 'sold_out'))
    expect(area.contains(pill)).toBe(true)
    for (let el: HTMLElement | null = pill; el && el !== area; el = el.parentElement) {
      expect(el.style.position).not.toBe('absolute')
    }
    const layers = Array.from(area.children).filter(
      (el): el is HTMLElement => el instanceof HTMLElement && el.style.position === 'absolute',
    )
    // Anti-vacuitate: poza, gradientul și estomparea chiar sunt straturi.
    expect(layers).toHaveLength(3)
    for (const layer of layers) {
      const follows = layer.compareDocumentPosition(content) & Node.DOCUMENT_POSITION_FOLLOWING
      expect(follows, layer.outerHTML.slice(0, 80)).not.toBe(0)
      expect(layer.style.zIndex).toBe('')
    }
  })

  it('AL11 foaia: numele brut foarte lung se rupe, nu e tăiat', () => {
    const raw = 'gluten,lapte,oua,peste,arahide,soia,nuci,mustar'
    const { items } = openSheet(resolveTheme(null), makeProduct({ allergens: ['gluten', raw] }))
    expect(items.map((el) => el.textContent)).toEqual(['Gluten', raw])
    for (const el of items) {
      expect(el.style.overflowWrap).toBe('anywhere')
      expect(el.style.whiteSpace).toBe('')
    }
  })

  it('AL12 și ofertele cu „+” au alergenii: sugestiile din coș și asocierile', () => {
    for (const theme of THEMES) {
      const inCart = makeProduct({ id: 'p-cart', name: 'Espresso', category_id: 'c1' })
      const offer = makeProduct({
        id: 'p-sug',
        name: 'Tort de casă',
        category_id: 'c2',
        allergens: ['xyz', 'lapte', 'gluten'],
      })
      const { unmount } = render(
        <QrCartSheet
          cart={[makeCartItem({ product_id: 'p-cart', product_name_snapshot: 'Espresso' })]}
          cartTotal={10}
          notes=""
          submitting={false}
          submitError={null}
          categories={[
            makeCategory({ id: 'c1', products: [inCart] }),
            makeCategory({ id: 'c2', products: [offer] }),
          ]}
          checkoutSuggestionSettings={{ enabled: true }}
          PUB={theme.colors}
          accent="#C8963C"
          accentGradient="#C8963C"
          onClose={vi.fn()}
          onNotesChange={vi.fn()}
          onUpdateQty={vi.fn()}
          onRemove={vi.fn()}
          onLineTotal={lineTotal}
          onSubmit={vi.fn()}
          onOpenProduct={vi.fn()}
          onAddToCart={vi.fn()}
          lang="en"
        />,
      )
      const tile = screen.getByTestId('checkout-suggestion')
      expect(tile.contains(screen.getByTestId('allergen-names'))).toBe(true)
      expect(visibleLine()).toBe('Gluten · Milk · xyz')
      expect(
        failsAA(`${theme.id}/sugestie`, screen.getByTestId('allergen-names'), theme.colors.surface),
      ).toEqual([])
      unmount()
    }

    const root = resolve(process.cwd(), 'src')
    const files = (readdirSync(root, { recursive: true }) as string[]).filter(
      (f) => f.endsWith('.tsx') && !f.includes('__tests__'),
    )
    const count = (src: string, re: RegExp): number => [...src.matchAll(re)].length
    const withPlus = files
      .map((f) => ({ file: f.replace(/\\/g, '/'), src: readFileSync(resolve(root, f), 'utf8') }))
      .filter(({ src }) => src.includes("'add_named'"))
    // Anti-vacuitate: cele patru carduri și cele două oferte.
    expect(withPlus.map(({ file }) => file)).toEqual(
      expect.arrayContaining(['components/QrCartSheet.tsx', 'pages/QrMenuPage.tsx']),
    )
    expect(withPlus.length).toBeGreaterThanOrEqual(6)
    for (const { file, src } of withPlus) {
      expect(count(src, /<AllergenNames\s/g), file).toBe(count(src, /'add_named'/g))
    }
    // Cu toți alergenii scriși, ofertele depășesc un telefon mic: foaia se derulează.
    const qr = readFileSync(resolve(root, 'pages/QrMenuPage.tsx'), 'utf8')
    const popup = qr.slice(qr.indexOf('{pairingPopup != null && ('), qr.indexOf('pairingPopup.pairings.map('))
    expect(popup).toMatch(/maxHeight: '88vh',\s*overflowY: 'auto'/)
  })
})
