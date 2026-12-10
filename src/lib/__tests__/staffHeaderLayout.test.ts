// Antetul Ospătarului și al Bucătăriei pe telefon / tabletă în portret (lotul C7,
// lib/staffHeaderLayout.ts). Prefixul SHL (Staff Header Layout) — verificat cu
// grep, nefolosit înainte.
//   SHL1  grupul de acțiuni se poate MICȘORA până la lățimea rândului
//         (`flex` cu shrink ≥ 1, `minWidth: 0`, `maxWidth: '100%'`) și trece pe
//         rânduri noi (`flexWrap: 'wrap'`). Mutația care pică: `flexShrink: 0`
//         (codul de dinainte) — grupul rămânea lat cât toate butoanele pe un
//         rând, iar „Ieși din cont” ieșea din ecran la 360px.
//   SHL2  bara dă wrap, are înălțime MINIMĂ (nu fixă) și nu depășește ecranul;
//         blocul de titlu se poate micșora (ellipsis-ul titlului cere
//         `minWidth: 0` pe tot lanțul de flex).
//   SHL3  ambele ecrane folosesc cele trei stiluri pe elementul
//         `data-staff-header`, iar în antet nu mai există tiparul vechi
//         (`flexShrink: 0` + `flexWrap: 'wrap'` în același obiect de stil).
//         Control POZITIV: detectorul prinde tiparul pe codul de dinainte —
//         altfel „tiparul lipsește” ar trece și cu un detector stricat.
//   SHL4  țintele de atingere: selectoarele din antet au `minHeight: 44` și o
//         lățime maximă (un nume lung de restaurant nu lărgește rândul);
//         butoanele trec prin `.btn` (min-height `--tap-min` ≥ 40px), iar
//         comutatorul de limbă și „Ieși din cont” au `minHeight: 44`.
// Așezarea REALĂ (niciun control în afara ecranului la 360 / 820px) o verifică
// e2e/08-staff-header-mobile.spec.ts — jsdom nu calculează layout.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { CSSProperties } from 'react'
import { describe, expect, it } from 'vitest'
import {
  STAFF_HEADER_ACTIONS,
  STAFF_HEADER_BAR,
  STAFF_HEADER_LEAD,
  STAFF_HEADER_SELECT_MAX_WIDTH,
} from '../staffHeaderLayout'

const read = (f: string): string => readFileSync(resolve(process.cwd(), f), 'utf8')

/** Factorul de micșorare efectiv: `flexShrink` explicit, altfel al doilea termen din `flex`. */
function shrinkOf(s: CSSProperties): number {
  if (s.flexShrink !== undefined) return Number(s.flexShrink)
  if (typeof s.flex === 'string') {
    const parts = s.flex.trim().split(/\s+/)
    if (parts.length >= 2) return Number(parts[1])
    if (parts[0] === 'none') return 0
  }
  return 1 // implicitul CSS
}

/** Regiunea antetului: de la `data-staff-header="<id>"` până la butonul de ieșire. */
function headerRegion(src: string, id: string): string {
  const start = src.indexOf(`data-staff-header="${id}"`)
  expect(start, `ancora data-staff-header="${id}" lipsește`).toBeGreaterThan(-1)
  const end = src.indexOf('<SignOutButton', start)
  expect(end, 'ancora <SignOutButton lipsește după antet').toBeGreaterThan(start)
  return src.slice(start, end)
}

/** Tiparul vechi: un obiect de stil cu `flexShrink: 0` ȘI `flexWrap: 'wrap'`. */
function hasRigidWrapGroup(region: string): boolean {
  const objects = region.match(/style=\{\{[\s\S]*?\}\}/g) ?? []
  return objects.some((o) => /flexShrink:\s*0\b/.test(o) && /flexWrap:\s*'wrap'/.test(o))
}

const PAGES = [
  { file: 'src/pages/WaiterPage.tsx', id: 'waiter' },
  { file: 'src/pages/KitchenPage.tsx', id: 'kitchen' },
] as const

describe('staffHeaderLayout', () => {
  it('SHL1 grupul de acțiuni se micșorează până la rând și trece pe rânduri noi', () => {
    expect(shrinkOf(STAFF_HEADER_ACTIONS)).toBeGreaterThanOrEqual(1)
    expect(STAFF_HEADER_ACTIONS.minWidth).toBe(0)
    expect(STAFF_HEADER_ACTIONS.maxWidth).toBe('100%')
    expect(STAFF_HEADER_ACTIONS.flexWrap).toBe('wrap')
    expect(STAFF_HEADER_ACTIONS.display).toBe('flex')
  })

  it('SHL2 bara dă wrap cu înălțime minimă, iar titlul cedează primul', () => {
    expect(STAFF_HEADER_BAR.flexWrap).toBe('wrap')
    expect(STAFF_HEADER_BAR.height).toBeUndefined()
    expect(STAFF_HEADER_BAR.minHeight).toBe(56)
    expect(STAFF_HEADER_BAR.boxSizing).toBe('border-box')
    expect(STAFF_HEADER_BAR.maxWidth).toBe('100%')
    expect(STAFF_HEADER_BAR.position).toBe('sticky')
    expect(STAFF_HEADER_LEAD.minWidth).toBe(0)
    expect(shrinkOf(STAFF_HEADER_LEAD)).toBeGreaterThanOrEqual(1)
  })

  it('SHL3 control pozitiv: detectorul prinde tiparul vechi', () => {
    const before = `data-staff-header="x"
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            flexShrink: 0,
            flexWrap: 'wrap',
            justifyContent: 'flex-end',
          }}
        >`
    expect(hasRigidWrapGroup(before)).toBe(true)
    expect(hasRigidWrapGroup(`style={{ flexShrink: 0 }}`)).toBe(false)
  })

  it.each(PAGES)('SHL3 $id: antetul folosește stilurile comune, fără grup rigid', ({ file, id }) => {
    const region = headerRegion(read(file), id)
    expect(region).toContain('...STAFF_HEADER_BAR')
    expect(region).toContain('style={STAFF_HEADER_LEAD}')
    expect(region).toContain('style={STAFF_HEADER_ACTIONS}')
    expect(hasRigidWrapGroup(region)).toBe(false)
  })

  it('SHL4 țintele de atingere și lățimea selectoarelor', () => {
    expect(STAFF_HEADER_SELECT_MAX_WIDTH).toBeGreaterThan(0)
    expect(STAFF_HEADER_SELECT_MAX_WIDTH).toBeLessThanOrEqual(200)

    // Ospătar: selectorul e în antet.
    const waiter = headerRegion(read('src/pages/WaiterPage.tsx'), 'waiter')
    const wSelect = waiter.slice(waiter.indexOf('<select'), waiter.indexOf('</select>'))
    expect(wSelect).toMatch(/minHeight:\s*44/)
    expect(wSelect).toContain('maxWidth: STAFF_HEADER_SELECT_MAX_WIDTH')

    // Bucătărie: selectorul e componenta RestaurantSelector din aceeași pagină.
    const kitchen = read('src/pages/KitchenPage.tsx')
    const kFn = kitchen.slice(kitchen.indexOf('function RestaurantSelector'))
    const kSelect = kFn.slice(kFn.indexOf('<select'), kFn.indexOf('</select>'))
    expect(kSelect).toMatch(/minHeight:\s*44/)
    expect(kSelect).toContain('maxWidth: STAFF_HEADER_SELECT_MAX_WIDTH')

    // Butoanele: `.btn` are min-height --tap-min, care trebuie să fie ≥ 40px.
    expect(read('src/styles/components/button.css')).toMatch(/\.btn\s*\{[^}]*min-height:\s*var\(--tap-min\)/)
    const tap = /--tap-min:\s*(\d+)px/.exec(read('src/styles/tokens.css'))
    expect(tap).not.toBeNull()
    expect(Number(tap?.[1])).toBeGreaterThanOrEqual(40)

    // Controalele din antet care nu sunt <Button>.
    expect(read('src/components/UiLanguageSelect.tsx')).toMatch(/minHeight:\s*44/)
    expect(read('src/components/SignOutButton.tsx')).toMatch(/minHeight:\s*44/)
  })
})
