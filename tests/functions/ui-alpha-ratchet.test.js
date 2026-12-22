// tests/functions/ui-alpha-ratchet.test.js
// CLICHET: niciun sufix de alfa lipit de o culoare care poate fi `var(...)`
// (lotul V2, dec 2026).
//
// Tokenii `D` sunt `var(--color-gold, #C8963C)`, deci `${D.gold}44` dădea
// `var(--color-gold, #C8963C)44` — CSS INVALID: browserul arunca toată
// declarația și bordura/fundalul/umbra dispărea TĂCUT. Lotul V a plafonat
// tiparul (HX4, 81), dar regex-ul lui vedea doar `D.x` scris DIRECT: un alias
// (`const color = urgencyLevelColor(level)` → `${color}1F` în KitchenPage,
// fișier „migrat") sau o condiție (`${ok ? D.green : D.red}44`) îi scăpau.
// Lotul V2 a mutat cele 85 de locuri cu culori care pot fi `var(...)` pe `alpha(culoare, procent)` din
// src/lib/color.ts (`color-mix(in srgb, …, transparent)`), iar acest clichet
// scanează TOT `src/` după forma GENERALĂ.
//
//   AX0  CONTROL POZITIV pe surse SINTETICE: scannerul prinde `${D.gold}44`,
//        aliasul `${color}1F`, condiția `${a ? D.x : D.y}44`, imbricarea
//        `${c ? `${x}55` : y}`, concatenarea `meta.color + '55'` și
//        interpolarea scrisă pe MAI MULTE RÂNDURI (`${\n ok ? color : D.red\n}1F`,
//        recenzia CodeRabbit pe #436 — scannerul vechi tăia sursa pe rânduri
//        înaintea regex-ului, deci forma asta scăpa și de AX1, și de HX4;
//        mutația „înapoi la split('\n')" pică AX0), cu rândul corect raportat de
//        `alphaAnyAt`; NU prinde `${n}px`, `${D.gold}` simplu,
//        `alpha(D.gold, 27)` sau un comentariu. Controlul pozitiv pe forma
//        single-line rămâne în aceeași listă. Fără el, un regex stricat ar face
//        AX1 verde pe orice cod.
//   AX1  orice sufix de alfa din `src/` e în registrul EXEMPT (fișier + text
//        EXACT + număr de apariții). Mutația care îl pică: `${D.gold}44` (sau
//        `${color}1F` cu un alias) readus în orice fișier — verificat pe
//        KitchenPage.tsx, unde HX2 NU-l prindea.
//   AX2  registrul e ONEST: fiecare scutire chiar apare de exact atâtea ori
//        (o scutire care nu mai acoperă nimic pică), are motiv, și NICIO
//        scutire nu e pe un token `D.` (un token e mereu `var(...)`, deci
//        niciodată hex — scutirea lui ar fi o minciună).
//   AX3  `color-mix(` scris de mână apare DOAR în src/lib/color.ts — sursa
//        unică a mecanismului (HomeTab avea `tint`, KitchenPage un literal).
//   AX4  anti-vacuitate: `alpha` e importat din lib/color în ≥ 30 de fișiere —
//        un revert în masă la sufixe ar pica AX1, dar un revert la `color-mix`
//        literal ar pica AX3; asta e plasa pentru „helperul a dispărut".
//
// Scutirile sunt DOAR culori care sunt garantat HEX `#rrggbb` (unde sufixul de
// alfa e CSS valid, `#rrggbbaa`) și care stau pe suprafețe publice: meniul
// oaspetelui și marketingul. Acolo hex-alfa rămâne deliberat — merge și pe
// browserele vechi ale oaspeților (iOS < 16.2 nu are `color-mix`), iar
// valorile sunt hex prin construcție: `primary_color` are CHECK `^#[0-9a-fA-F]{6}$`
// (mig 056), `accent_override` trece prin `isValidHexColor` (themes.ts),
// paletele temelor/MKT/DIETARY_TAGS sunt literale hex. Singura excepție de
// suprafață e DIETARY_TAGS din editorul de produs (ProductsTab, panou): culoarea
// e tot literal hex `as const`, deci sufixul e valid, iar `color-mix` ar fi
// stins fundalul/chenarul tag-ului selectat pe iOS < 16.2 (recenzia #436).
//
// Rulează în jobul „Bridge tests" (`cd tests/functions && npm test`).
'use strict'

const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { ROOT, sourceFiles, read, alphaAny, alphaAnyAt, colorMixLiterals } = require('./helpers/uiSourceScan')

const GUEST_ACCENT =
  'accentul restaurantului: `primary_color` are CHECK #rrggbb (mig 056), `accent_override` trece prin isValidHexColor — hex garantat; meniul oaspetelui păstrează hex-alfa pentru browserele vechi'
const GUEST_THEME = 'culoare din paleta temei (themes.ts) — literale hex #rrggbb, meniul oaspetelui'
const DIETARY = 'DIETARY_TAGS (constants.ts) are culori literale hex #rrggbb'
const DIETARY_STAFF =
  'DIETARY_TAGS (constants.ts, `as const`) are culori literale hex #rrggbb — sufixul e valid, iar color-mix ar stinge tag-ul selectat pe iOS < 16.2 în editorul de produs'
const MARKETING = 'paleta de marketing (MKT / A / ACCENT) — literale hex #rrggbb, nu tokeni D'

// { file, match: textul EXACT întors de alphaAny, count, reason }
const EXEMPT = [
  { file: 'src/components/OrderTracker.tsx', match: "accent + '33'", count: 1, reason: GUEST_ACCENT },
  { file: 'src/components/OrderTracker.tsx', match: "accent + '22'", count: 1, reason: GUEST_ACCENT },
  { file: 'src/components/OrderTracker.tsx', match: '${accent}44', count: 1, reason: GUEST_ACCENT },
  { file: 'src/components/PickupCheckoutSheet.tsx', match: '${accent}55', count: 1, reason: GUEST_ACCENT },
  { file: 'src/components/ProductSheet.tsx', match: '${accent}14', count: 2, reason: GUEST_ACCENT },
  { file: 'src/components/ProductSheet.tsx', match: '${accent}59', count: 1, reason: GUEST_ACCENT },
  { file: 'src/components/ProductSheet.tsx', match: "tag.color + '22'", count: 1, reason: DIETARY },
  { file: 'src/components/ProductsTab.tsx', match: "tag.color + '22'", count: 1, reason: DIETARY_STAFF },
  { file: 'src/components/ProductsTab.tsx', match: "tag.color + '55'", count: 1, reason: DIETARY_STAFF },
  { file: 'src/components/ProductSheet.tsx', match: '${tag.color}44', count: 1, reason: DIETARY },
  { file: 'src/components/ReservationSheet.tsx', match: '${accent}55', count: 1, reason: GUEST_ACCENT },
  { file: 'src/components/auth/AgentCodeSection.tsx', match: '${MKT.accent}55', count: 1, reason: MARKETING },
  { file: 'src/components/menu/AllergenFilter.tsx', match: '${accent}1A', count: 1, reason: GUEST_ACCENT },
  { file: 'src/components/menu/CategoryTabs.tsx', match: "accent + '1A'", count: 1, reason: GUEST_ACCENT },
  { file: 'src/components/menu/CategoryTabs.tsx', match: "accent + '40'", count: 1, reason: GUEST_ACCENT },
  { file: 'src/components/menu/CategoryTabs.tsx', match: '${PUB.bg}00', count: 1, reason: GUEST_THEME },
  { file: 'src/components/menu/MenuHeader.tsx', match: '${accent}18', count: 1, reason: GUEST_ACCENT },
  { file: 'src/components/menu/MenuHeader.tsx', match: '${accent}44', count: 1, reason: GUEST_ACCENT },
  { file: 'src/components/menu/ProductCard.tsx', match: '${accent}55', count: 1, reason: GUEST_ACCENT },
  { file: 'src/components/menu/ProductCard.tsx', match: '${color}55', count: 1, reason: GUEST_THEME },
  { file: 'src/components/menu/ProductCard.tsx', match: '${tag.color}55', count: 1, reason: DIETARY },
  { file: 'src/components/menu/ProductGridCard.tsx', match: '${color}55', count: 1, reason: GUEST_THEME },
  { file: 'src/components/menu/ProductGridCard.tsx', match: '${tag.color}55', count: 1, reason: DIETARY },
  { file: 'src/components/menu/ProductMinimalRow.tsx', match: '${color}55', count: 1, reason: GUEST_THEME },
  { file: 'src/components/menu/ProductMinimalRow.tsx', match: '${tag.color}55', count: 1, reason: DIETARY },
  { file: 'src/lib/themes.ts', match: "accent + '22'", count: 1, reason: GUEST_ACCENT },
  { file: 'src/pages/AuthPage.tsx', match: '${A.accent}55', count: 1, reason: MARKETING },
  { file: 'src/pages/DemoPage.tsx', match: "ACCENT + '18'", count: 1, reason: MARKETING },
  { file: 'src/pages/DemoPage.tsx', match: '${ACCENT}44', count: 2, reason: MARKETING },
  { file: 'src/pages/LandingPage.tsx', match: '${MKT.accent}22', count: 1, reason: MARKETING },
  { file: 'src/pages/LandingPage.tsx', match: '${MKT.accent}0F', count: 2, reason: MARKETING },
  { file: 'src/pages/LandingPageEn.tsx', match: '${MKT.accent}22', count: 1, reason: MARKETING },
  { file: 'src/pages/PublicMenuPage.tsx', match: "accent + '15'", count: 1, reason: GUEST_ACCENT },
  { file: 'src/pages/PublicMenuPage.tsx', match: "accent + '12'", count: 1, reason: GUEST_ACCENT },
  { file: 'src/pages/PublicMenuPage.tsx', match: "accent + '18'", count: 1, reason: GUEST_ACCENT },
  { file: 'src/pages/PublicMenuPage.tsx', match: '${accent}33', count: 2, reason: GUEST_ACCENT },
  { file: 'src/pages/PublicMenuPage.tsx', match: '${accent}44', count: 1, reason: GUEST_ACCENT },
  { file: 'src/pages/PublicMenuPage.tsx', match: '${accent}55', count: 2, reason: GUEST_ACCENT },
  { file: 'src/pages/PublicMenuPage.tsx', match: "tag.color + '14'", count: 1, reason: DIETARY },
  { file: 'src/pages/QrMenuPage.tsx', match: '${accent}33', count: 1, reason: GUEST_ACCENT },
]

const COLOR_HELPER = 'src/lib/color.ts'
const key = (file, match) => `${file}\u0000${match}`

/** Numărul de apariții per (fișier, text) din tot `src/`. */
function scanAll() {
  const found = new Map()
  for (const f of sourceFiles('src')) {
    if (f === COLOR_HELPER) continue
    for (const m of alphaAny(read(f))) found.set(key(f, m), (found.get(key(f, m)) || 0) + 1)
  }
  return found
}

describe('clichet: niciun sufix de alfa lipit de o culoare var(...)', () => {
  it('AX0 control pozitiv: scannerul prinde toate formele și sare ce nu e sufix', () => {
    const caught = [
      'const a = `1px solid ${D.gold}44`',
      'const b = { background: `${color}1F` }',
      "const c = `1px solid ${ok ? D.green : D.red}44`",
      'const d = `1px solid ${calm ? D.border : `${color}55`}`',
      "const e = meta.color + '55'",
      'const f = D.red + "22"',
      'const g = {',
      '  background: `${',
      '    ok ? color : D.red',
      '  }1F`,',
      '}',
    ].join('\n')
    assert.deepEqual(alphaAny(caught), [
      '${D.gold}44',
      '${color}1F',
      '${ok ? D.green : D.red}44',
      '${color}55',
      "meta.color + '55'",
      'D.red + "22"',
      '${\n    ok ? color : D.red\n  }1F',
    ])
    // rândul raportat = rândul pe care ÎNCEPE potrivirea (calculat din offset)
    assert.deepEqual(
      alphaAnyAt(caught).map((m) => m.line),
      [1, 2, 3, 4, 5, 6, 8],
    )
    const ignored = [
      'const w = `${n}px`',
      'const x = `1px solid ${D.gold}`',
      'const y = `1px solid ${alpha(D.gold, 27)}`',
      '// vechiul `${D.gold}44` stătea aici',
      'const z = `${count}0`',
      "const q = total + 'ab cd'",
    ].join('\n')
    assert.deepEqual(alphaAny(ignored), [])
    assert.equal(colorMixLiterals('a = `color-mix(in srgb, ${c} 5%, transparent)`\n// color-mix( în comentariu').length, 1)
  })

  it('AX1 orice sufix de alfa din src/ e o scutire înregistrată (hex garantat)', () => {
    const found = scanAll()
    // Anti-vacuitate: scannerul chiar vede tiparul (scutirile oaspetelui).
    assert.ok(found.size >= 10, `scannerul a văzut doar ${found.size} sufixe — regex stricat?`)
    const allowed = new Map(EXEMPT.map((e) => [key(e.file, e.match), e.count]))
    const bad = []
    for (const [k, n] of found) {
      const [file, match] = k.split('\u0000')
      const max = allowed.get(k) || 0
      if (n > max) bad.push(`${file}: ${match} (×${n}, scutit ×${max})`)
    }
    assert.deepEqual(
      bad,
      [],
      'Sufix de alfa lipit de o culoare: pe un token `D` (= `var(...)`) e CSS INVALID și ' +
        'declarația dispare tăcut. Folosește `alpha(culoare, procent)` din src/lib/color.ts ' +
        '(44→27, 55→33, 22→13, 1F→12, 33→20, 88→53).',
    )
  })

  it('AX2 registrul de scutiri e onest', () => {
    const found = scanAll()
    const seen = new Set()
    for (const e of EXEMPT) {
      const k = key(e.file, e.match)
      assert.ok(!seen.has(k), `scutire dublată: ${e.file} ${e.match}`)
      seen.add(k)
      assert.ok(fs.existsSync(path.join(ROOT, e.file)), `scutirea ${e.file} nu mai există — scoate-o`)
      assert.ok(e.reason.length > 20, `scutirea ${e.file} ${e.match} n-are motiv`)
      assert.ok(!/\bD\./.test(e.match), `${e.file}: ${e.match} — un token D e var(...), nu poate fi scutit`)
      assert.equal(
        found.get(k) || 0,
        e.count,
        `scutirea ${e.file} ${e.match} acoperă ${found.get(k) || 0} apariții, nu ${e.count} — actualizeaz-o`,
      )
    }
  })

  it('AX3 color-mix scris de mână apare doar în src/lib/color.ts', () => {
    assert.ok(colorMixLiterals(read(COLOR_HELPER)).length >= 1, 'helperul alpha() nu mai folosește color-mix')
    const bad = sourceFiles('src')
      .filter((f) => f !== COLOR_HELPER)
      .filter((f) => colorMixLiterals(read(f)).length > 0)
    assert.deepEqual(bad, [], 'Folosește `alpha(culoare, procent)` din src/lib/color.ts, nu `color-mix(` direct.')
  })

  it('AX4 alpha() e folosit pe scară (anti-vacuitate a migrării)', () => {
    const users = sourceFiles('src').filter((f) =>
      /import \{[^}]*\balpha\b[^}]*\} from '(?:\.\.?\/)+(?:lib\/)?color'/.test(read(f)),
    )
    assert.ok(users.length >= 30, `doar ${users.length} fișiere importă alpha din lib/color`)
  })
})
