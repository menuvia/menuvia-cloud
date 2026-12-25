// src/lib/__tests__/guestNoEmoji.test.ts
// Clichet pe SURSĂ: interfața oaspetelui nu are emoji — pictogramele vin din
// setul monocrom `components/ui/Icon`. Un emoji arată altfel pe fiecare telefon,
// nu urmează culoarea temei și e citit cu voce tare de cititoarele de ecran.
// (Prefixul NE există și în networkError.test.ts, pe alt subiect: citează fișierul.)
//   NE1  anti-vacuitate: fișierele există, scanerul vede textele, iar curățarea
//        de comentarii păstrează codul. Mutația care pică: `stripComments` care
//        întoarce '' sau `GUEST_TABLES` cu un fișier redenumit.
//   NE2  niciun emoji LITERAL în afara scutirilor: în fragmentele de text
//        (`extractFragments`, sare comentariile) și pe rândurile de cod fără
//        comentarii — lexerul nu ține drept text un emoji pus între două
//        expresii JSX. Mutația care pică: emoji-ul de calendar readus pe chip-ul
//        „Altă dată” din ReservationSheet.
//   NE3  niciun emoji scris ca escape sau entitate (`\u`, `\u{}`, `\x`, `&#…;`):
//        `extractFragments` aruncă backslash-ul, deci NE2 e orb la formele
//        astea. Mutația care pică: `WARNING_SIGN` readus în PageLoader.
//   NE4  registrul e onest: fiecare scutire e încă găsită și are motiv.
//   NE5  control POZITIV: fiecare formă a clasei e prinsă, iar glifele de text
//        (✓ ✕ → × • ▾ ★ ✦) și un emoji dintr-un comentariu nu.
//   NE6  emoji-urile venite prin DATE, la citire: niciun `emoji`/`flag` citit
//        (proprietate sau destructurare). NE2 e orb la `{tag.emoji}`: literalul
//        stă în tabel, nu în fișierul care îl afișează. Pe codul vechi pică pe
//        10 rânduri (AllergenIcons, cele patru carduri, ProductSheet de două ori,
//        PublicMenuPage, lib/allergens).
//   NE7  emoji-urile venite prin DATE, la sursă: tabelele de alergeni și
//        etichete dietetice n-au emoji în niciun câmp. Pe codul vechi pică pe
//        ambele (câmpul `emoji`).
// Randarea (carduri, foaia produsului, butoanele de filtru, cu toți alergenii și
// toate etichetele) e în components/__tests__/guestIcons.test.tsx (EG7, EG8).
// Ce NU vede clichetul: emoji-urile tastate de restaurant (nume, descrieri,
// mesaje). Rămân, fiindcă sunt ale lui.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect } from 'vitest'
import { ALLERGENS, DIETARY_TAGS } from '../constants'
import { extractFragments, GUEST_FILES, normalize } from './visibleTextScanner'

// Din process.cwd(), NU din import.meta.url (capcana din qr-scan.test.ts, #269).
const ROOT = process.cwd()

// Ce mai ajunge pe ecranul oaspetelui din afara GUEST_FILES: tabelele de texte,
// piesele comune, ecranul de eroare și bannerul de cookie-uri (montat în App.tsx
// pe orice rută, deci primul lucru văzut la prima scanare). Listă explicită, nu
// descoperire: lib/ ține și tabele ale personalului, unde emoji-urile sunt o altă
// decizie.
const GUEST_TABLES: readonly string[] = [
  'src/lib/guestStrings.ts',
  'src/lib/publicMenuStrings.ts',
  'src/lib/guestErrors.ts',
  'src/lib/guestI18n.ts',
  'src/lib/allergens.ts',
  'src/lib/qrPayLabel.ts',
  'src/lib/menuUi.ts',
  'src/lib/upsellMessage.ts',
  // Mesajul implicit al sugestiilor și recompensa implicită: le salvează
  // personalul, dar le citește oaspetele.
  'src/lib/settingsLang.ts',
  'src/i18n/chrome.ts',
  'src/components/PageLoader.tsx',
  'src/components/CookieBanner.tsx',
  'src/components/ui/Toast.tsx',
  'src/components/ui/Icon.tsx',
  'src/components/ui/BlurImage.tsx',
  'src/components/icons/MenuIcons.tsx',
]

const FILES: readonly string[] = [...GUEST_FILES, ...GUEST_TABLES]

// Registrul de scutiri: (fișier, text normalizat) + MOTIV.
const ALLOWED: ReadonlyArray<{ file: string; text: string; reason: string }> = [
  {
    file: 'src/lib/upsellMessage.ts',
    text: '🍰',
    reason: 'implicitul vechi din baza de date, comparat ca să NU fie afișat',
  },
]

// `Extended_Pictographic` prinde ✅ ⏳ ⚠ ℹ și toate emoji-urile propriu-zise, nu
// și glifele de text ✓ ✕ ★ ✦ → × • ▾. Steagurile sunt perechi de indicatori
// regionali; U+FE0F cere forma de emoji, U+20E3 e tasta din „1️⃣”.
const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u{FE0F}|\u{20E3}/u
// Un șir de escape-uri/entități alăturate se decodează împreună: un emoji în
// UTF-16 e o pereche de surogate, iar fiecare jumătate singură nu spune nimic.
const ESCAPE_RUN =
  /(?:\\u\{[0-9a-f]{1,6}\}|\\u[0-9a-f]{4}|\\x[0-9a-f]{2}|&#x[0-9a-f]{1,6};|&#\d{1,7};)+/gi
const LONE_SURROGATE = /\p{Surrogate}/u

function decodeRun(run: string): string {
  return Array.from(run.matchAll(/&#(\d+);|&#x([0-9a-f]+);|\\[ux]\{?([0-9a-f]+)\}?/gi), (m) => {
    const code = m[1] !== undefined ? parseInt(m[1], 10) : parseInt(m[2] ?? m[3] ?? '', 16)
    return code <= 0x10ffff ? String.fromCodePoint(code) : ''
  }).join('')
}

/** Sursa fără comentarii, cu aceeași numerotare a rândurilor. Șirurile se copiază
 *  întocmai (cu escape-uri), altfel `https://` dintr-un șir ar ascunde restul
 *  rândului. */
function stripComments(src: string): string {
  let out = ''
  let quote = ''
  let i = 0
  while (i < src.length) {
    const c = src[i]
    const two = src.slice(i, i + 2)
    if (quote !== '') {
      if (c === '\\') {
        out += two
        i += 2
        continue
      }
      // Un apostrof din textul JSX nu are pereche: șirul simplu se închide la
      // capătul rândului, ca să nu înghită ce urmează.
      if (c === quote || (c === '\n' && quote !== '`')) quote = ''
      out += c
      i++
      continue
    }
    if (two === '//') {
      while (i < src.length && src[i] !== '\n') i++
      continue
    }
    if (two === '/*') {
      const end = src.indexOf('*/', i + 2)
      const stop = end === -1 ? src.length : end + 2
      out += src.slice(i, stop).replace(/[^\n]/g, '')
      i = stop
      continue
    }
    if (c === "'" || c === '"' || c === '`') quote = c
    out += c
    i++
  }
  return out
}

interface EmojiHit {
  file: string
  text: string
  where: string
}

/** Emoji-urile literale din cod. Textul vine din `extractFragments`, rândul din
 *  sursa fără comentarii: lexerul nu numără exact rândurile după un text JSX pe
 *  mai multe rânduri și nu ține drept text ce stă între două expresii. */
function literalHits(file: string, src: string): EmojiHit[] {
  const texts = new Set(
    extractFragments(src)
      .filter((f) => EMOJI.test(f.text))
      .map((f) => normalize(f.text)),
  )
  const placed = new Set<string>()
  const hits: EmojiHit[] = []
  stripComments(src)
    .split('\n')
    .forEach((line, i) => {
      if (!EMOJI.test(line)) return
      const here = [...texts].filter((t) => line.includes(t))
      for (const text of here.length > 0 ? here : [line.trim()]) {
        placed.add(text)
        hits.push({ file, text, where: `${file}:${i + 1}` })
      }
    })
  // Un fragment pe care niciun rând nu-l arată întreg se raportează fără rând.
  for (const text of texts) if (!placed.has(text)) hits.push({ file, text, where: file })
  return hits
}

function escapeHits(file: string, src: string): EmojiHit[] {
  return stripComments(src)
    .split('\n')
    .flatMap((line, i) =>
      (line.match(ESCAPE_RUN) ?? [])
        .filter((run) => {
          const text = decodeRun(run)
          return EMOJI.test(text) || LONE_SURROGATE.test(text)
        })
        .map((run) => ({ file, text: run, where: `${file}:${i + 1}` })),
    )
}

/** Câmpurile care țin un emoji: `x.emoji`, `x?.flag`, `x['emoji']` sau
 *  `{ emoji }` / `{ flag: f }`. */
const DATA_READ = /(?:\.\s*|\[\s*['"`])(?:emoji|flag)\b|[{,]\s*(?:emoji|flag)\s*(?=[:,}=])/g

/** Se caută pe TOATĂ sursa, nu rând cu rând: o destructurare sau un acces rupt
 *  pe mai multe rânduri e aceeași citire. Rândul raportat e al câmpului. */
function dataReads(file: string, src: string): EmojiHit[] {
  const code = stripComments(src)
  const lines = code.split('\n')
  return [...code.matchAll(DATA_READ)].map((m) => {
    const at = m.index + m[0].search(/emoji|flag/)
    const row = code.slice(0, at).split('\n').length
    return { file, text: lines[row - 1].trim(), where: `${file}:${row}` }
  })
}

describe('clichet: interfața oaspetelui nu are emoji', () => {
  const sources = FILES.map((f) => ({ file: f, src: readFileSync(resolve(ROOT, f), 'utf8') }))
  const literal = sources.flatMap((s) => literalHits(s.file, s.src))
  const escaped = sources.flatMap((s) => escapeHits(s.file, s.src))
  const allowed = new Set(ALLOWED.map((a) => `${a.file}|${a.text}`))
  const unexpected = (hits: EmojiHit[]): string[] =>
    hits.filter((h) => !allowed.has(`${h.file}|${h.text}`)).map((h) => `${h.where} — ${h.text}`)

  it('NE1 anti-vacuitate: scanerul vede fișierele, textele și codul fără comentarii', () => {
    expect(new Set(FILES).size).toBe(FILES.length)
    expect(GUEST_FILES.length).toBeGreaterThanOrEqual(25)
    for (const s of sources) expect(extractFragments(s.src).length, s.file).toBeGreaterThan(0)
    const fragments = sources.reduce((n, s) => n + extractFragments(s.src).length, 0)
    expect(fragments).toBeGreaterThan(5000)
    for (const s of sources) {
      expect(stripComments(s.src).split('\n').length, s.file).toBe(s.src.split('\n').length)
    }
    const tCalls = sources.reduce(
      (n, s) => n + (stripComments(s.src).match(/\bTf?\(/g) ?? []).length,
      0,
    )
    expect(tCalls).toBeGreaterThan(200)
  })

  it('NE2 niciun emoji literal în afara scutirilor', () => {
    expect(unexpected(literal)).toEqual([])
  })

  it('NE3 niciun emoji scris ca escape sau entitate', () => {
    expect(unexpected(escaped)).toEqual([])
  })

  it('NE4 fiecare scutire e încă găsită și are motiv', () => {
    const found = new Set([...literal, ...escaped].map((h) => `${h.file}|${h.text}`))
    expect(ALLOWED.filter((a) => !found.has(`${a.file}|${a.text}`))).toEqual([])
    expect(ALLOWED.filter((a) => a.reason.trim().length < 20)).toEqual([])
  })

  it('NE5 control pozitiv: fiecare formă e prinsă, glifele de text și comentariile nu', () => {
    const bad = [
      'export const A = () => <div>🎉 Bravo</div>',
      "export const B = '🍽️'",
      'export const C = () => <button title="⏳ gata">x</button>',
      "export const D = { flag: '🇷🇴' }",
      "export const E = '👨‍🍳'",
      "export const F = 'x\u{FE0F}'",
      'export const G = () => <b>{a}📅 {b}</b>',
      'export const H = `🍰 ${text}`',
    ]
    for (const b of bad) expect(literalHits('x.tsx', b), b).toHaveLength(1)

    const badEscapes = [
      String.raw`export const A = '\u26a0\ufe0f'`,
      String.raw`export const B = '\u{1F527}'`,
      String.raw`export const C = '\ud83c\udf70'`,
      String.raw`export const D = '\ud83c' + rest`,
      'export const E = () => <div>&#x1f527;</div>',
      'export const F = () => <div>&#128295;</div>',
    ]
    for (const b of badEscapes) {
      expect(escapeHits('x.tsx', b), b).toHaveLength(1)
      // Dovada că NE3 nu e o dublură a lui NE2: pe formele astea NE2 e orb.
      expect(literalHits('x.tsx', b), b).toHaveLength(0)
    }

    const ok = [
      "export const A = '✓ ✕ → × • ▾ ★ ✦'",
      'export const B = () => <span>✓ {name} ✕</span>',
      '// 🎉 comentariu de rând',
      '/* 🎉 comentariu\n   de bloc ⚠️ */',
      'export const C = () => <div>{/* 🎉 comentariu JSX */}</div>',
      "export const D = 'https://menuvia.ro' // ✅ comentariu după un șir cu //",
      String.raw`export const E = '\u2713 \u00a0'`,
      'export const F = () => <span>&#x2717; &rarr; &nbsp;</span>',
    ]
    for (const o of ok) {
      expect(literalHits('x.tsx', o), o).toEqual([])
      expect(escapeHits('x.tsx', o), o).toEqual([])
    }
  })

  it('NE6 niciun câmp cu emoji citit din date', () => {
    expect(sources.flatMap((s) => dataReads(s.file, s.src)).map((h) => `${h.where} — ${h.text}`)).toEqual([])
    // Control pozitiv: formele citirii sunt prinse; comentariul și cuvintele care
    // doar le conțin, nu.
    for (const bad of [
      'const a = <b>{tag.emoji}</b>',
      'const b = meta?.flag',
      "const c = row['emoji']",
      'const { emoji } = tag',
      'const { id, flag: f } = lang',
      // Aceleași forme rupte pe mai multe rânduri (prettier le scrie așa).
      'const {\n  emoji,\n} = extra',
      'const {\n  id,\n  flag: f,\n} = lang',
      'const d = extra.\n  emoji',
      "const e = row[\n  'flag'\n]",
    ]) {
      expect(dataReads('x.tsx', bad), bad).toHaveLength(1)
    }
    // Rândul raportat e cel al câmpului, nu cel al acoladei.
    expect(dataReads('x.tsx', 'const {\n  id,\n  emoji,\n} = extra')[0]).toEqual({
      file: 'x.tsx',
      text: 'emoji,',
      where: 'x.tsx:3',
    })
    for (const ok of ['// {tag.emoji}', 'const emojiFree = x.flagged', "const t = 'fără emoji, da'"]) {
      expect(dataReads('x.tsx', ok), ok).toEqual([])
    }
  })

  it('NE7 tabelele de alergeni și etichete dietetice n-au emoji', () => {
    expect(ALLERGENS).toHaveLength(14)
    expect(DIETARY_TAGS).toHaveLength(8)
    for (const row of [...ALLERGENS, ...DIETARY_TAGS]) {
      expect(Object.keys(row), row.id).not.toContain('emoji')
      expect(JSON.stringify(row), row.id).not.toMatch(EMOJI)
    }
  })
})
