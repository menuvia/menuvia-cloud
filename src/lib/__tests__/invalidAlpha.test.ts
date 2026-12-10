// Clichet de CLASĂ: niciun sufix hex de opacitate lipit de un token `D.*`.
//
// Toți tokenii `D` (lib/constants.ts) sunt `var(--x, #fallback)`, deci un sufix
// de alfa lipit de ei — în template literal sau prin concatenare cu un șir de
// cifre hex — produce `var(--x, #abc)55`: CSS INVALID, iar browserul aruncă
// TĂCUT toată declarația (fundal / chenar / umbră). Au existat 74 de astfel de
// locuri în 27 de fișiere. Corect: tokenul dedicat rolului (`D.redA`,
// `D.redBorder`, `D.goldBorder`…) sau `alpha(D.x, procent)` din lib/alpha.ts.
//
// Comentariile se ELIMINĂ înainte de potrivire: explicațiile pot cita tiparul
// vechi fără să înroșească testul. Scutirile stau într-un registru CU MOTIV și
// fiecare trebuie încă găsită (registrul nu are voie să putrezească).
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { describe, it, expect } from 'vitest'
import { alpha } from '../alpha'
import { D } from '../constants'

// Din process.cwd(), NU din import.meta.url (capcana din qr-scan.test.ts, #269).
const ROOT = process.cwd()
const SRC = resolve(ROOT, 'src')

// Numele tokenilor pot conține cifre (`D.t1`, `D.s2`): `[A-Za-z]+` era ORB la ei.
const PATTERNS: ReadonlyArray<{ name: string; re: RegExp }> = [
  // `${D.gold}55`, `${ D.red }1A`, `${D.t1}04`, și orice interpolare care
  // CONȚINE un token: `${ok ? D.green : D.red}44`.
  {
    name: 'template',
    re: /\$\{[^{}`]*(?<![\w.$])D\.[A-Za-z][A-Za-z0-9_]*[^{}`]*\}[0-9a-fA-F]{2,8}(?!\w)/g,
  },
  // D.gold + '44', D.red+"0d", D.x + `55`, inclusiv rupt pe două linii.
  { name: 'concat', re: /(?<![\w.$])D\.[A-Za-z][A-Za-z0-9_]*\s*\+\s*(['"`])[0-9a-fA-F]{2,8}\1/g },
]

// Ideal gol. O intrare nouă cere un motiv real (ex. un token care NU e culoare).
const ALLOWED: ReadonlyArray<{ hit: string; reason: string }> = []

// Un `/` deschide un literal regex (nu o împărțire) după un operator, o
// paranteză/acoladă deschisă, o virgulă, un `;` sau un cuvânt-cheie de expresie.
// `<` NU e în listă: în JSX `</div>` ar fi citit drept regex.
function regexAllowed(before: string): boolean {
  const t = before.trimEnd()
  if (t === '') return true
  if (/[(,=:[!&|?{};+\-*%~^]$/.test(t)) return true
  return /(?:^|[^\w$.])(?:return|typeof|case|in|of|void|delete|throw|new)$/.test(t)
}

// Elimină comentariile `//` și `/* */`, păstrând șirurile și template
// literal-urile (inclusiv `${…}` imbricate). Liniile se păstrează, ca
// raportul să indice numărul corect.
function stripComments(src: string): string {
  let out = ''
  // Stivă de contexte: 'code' (cu adâncimea acoladelor, pentru `${…}`) sau 'tpl'.
  const stack: Array<{ kind: 'code'; depth: number } | { kind: 'tpl' }> = [{ kind: 'code', depth: 0 }]
  let i = 0
  while (i < src.length) {
    const top = stack[stack.length - 1]
    const c = src[i]
    const n = src[i + 1]
    if (top.kind === 'tpl') {
      if (c === '\\') {
        out += c + (n ?? '')
        i += 2
      } else if (c === '`') {
        out += c
        stack.pop()
        i++
      } else if (c === '$' && n === '{') {
        out += '${'
        stack.push({ kind: 'code', depth: 0 })
        i += 2
      } else {
        out += c
        i++
      }
      continue
    }
    if (c === '/' && n !== '/' && n !== '*' && regexAllowed(out)) {
      // Literal regex (`/^https?:\/\//`): `//` din el NU e comentariu.
      out += c
      i++
      let inClass = false
      while (i < src.length && src[i] !== '\n') {
        const ch = src[i]
        out += ch
        i++
        if (ch === '\\') {
          out += src[i] ?? ''
          i++
        } else if (ch === '[') inClass = true
        else if (ch === ']') inClass = false
        else if (ch === '/' && !inClass) break
      }
    } else if (c === '/' && n === '/') {
      while (i < src.length && src[i] !== '\n') i++
    } else if (c === '/' && n === '*') {
      i += 2
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n'
        i++
      }
      i += 2
    } else if (c === "'" || c === '"') {
      out += c
      i++
      while (i < src.length && src[i] !== c && src[i] !== '\n') {
        if (src[i] === '\\') {
          out += src[i]
          i++
        }
        out += src[i] ?? ''
        i++
      }
      out += src[i] ?? ''
      i++
    } else if (c === '`') {
      out += c
      stack.push({ kind: 'tpl' })
      i++
    } else if (c === '{') {
      top.depth++
      out += c
      i++
    } else if (c === '}') {
      if (top.depth === 0 && stack.length > 1) stack.pop()
      else top.depth--
      out += c
      i++
    } else {
      out += c
      i++
    }
  }
  return out
}

function findInvalidAlpha(src: string): Array<{ line: number; text: string }> {
  // Pe tot textul, nu pe linii: o concatenare ruptă (`D.red +\n '44'`) e prinsă.
  const hits: Array<{ line: number; text: string }> = []
  const text = stripComments(src)
  for (const p of PATTERNS) {
    for (const m of text.matchAll(p.re)) {
      const line = text.slice(0, m.index ?? 0).split('\n').length
      hits.push({ line, text: m[0].replace(/\s+/g, ' ') })
    }
  }
  return hits
}

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name !== '__tests__') out.push(...sourceFiles(p))
    } else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) {
      out.push(p)
    }
  }
  return out
}

describe('alpha(): nuanța transparentă a unei culori', () => {
  it('IA1 întoarce color-mix, valid și pe un var()', () => {
    expect(alpha(D.red, 27)).toBe(`color-mix(in srgb, ${D.red} 27%, transparent)`)
    expect(alpha('#C8963C', 50)).toBe('color-mix(in srgb, #C8963C 50%, transparent)')
  })
})

describe('clichet: niciun sufix hex lipit de un token D.*', () => {
  const files = sourceFiles(SRC)
  const hits = files.flatMap((file) => {
    const rel = relative(ROOT, file).split(sep).join('/')
    return findInvalidAlpha(readFileSync(file, 'utf8')).map((h) => ({
      key: `${rel} ${h.text}`,
      where: `${rel}:${h.line} ${h.text}`,
    }))
  })

  it('IA2 anti-vacuitate: scanarea chiar vede sursa', () => {
    expect(files.length).toBeGreaterThan(100)
    expect(files.some((f) => f.endsWith(`lib${sep}constants.ts`))).toBe(true)
  })

  it('IA3 control pozitiv: tiparul vechi e prins, formele corecte nu', () => {
    const bad = [
      'const a = `1px solid ${D.red}44`',
      'const b = `${ D.gold }1A`',
      "const c = D.red + '0d'",
      'const d = D.gold+"55"',
      'const e = `${x ? `${D.green}55` : D.border}`',
      'const f = `linear-gradient(${D.t1}04 1px, transparent 1px)`',
      "const g = D.s2 + '1F'",
      "const h = `1px solid ${ok ? D.green : D.red}44`",
      "const i = D.red +\n  '44'",
      "const j = /^https?:\\/\\//.test(u) ? `${D.red}44` : ''",
    ]
    for (const s of bad) expect(findInvalidAlpha(s), s).toHaveLength(1)
    const good = [
      'const a = `1px solid ${alpha(D.red, 27)}`',
      'const b = D.redA',
      'const c = `1px solid ${D.redBorder}`',
      'const d = `${D_RAW.gold}55`', // valoare brută hex: sufixul e valid
      '// explicație: `${D.red}44` era CSS invalid',
      '/* D.gold + \'44\' */ const e = D.goldBorder',
      "const f = 'https://x.ro' // ${D.red}11",
      'const g = `${alpha(D.t1, 2)} 1px`',
      'const h = `${a / b}px ${D.t1}`',
      'const i = `${D.radius}px`',
    ]
    for (const s of good) expect(findInvalidAlpha(s), s).toEqual([])
  })

  it('IA4 niciun loc în afara scutirilor', () => {
    const allowed = new Set(ALLOWED.map((a) => a.hit))
    expect(hits.filter((h) => !allowed.has(h.key)).map((h) => h.where)).toEqual([])
  })

  it('IA5 fiecare scutire e încă găsită (registrul nu putrezește)', () => {
    const found = new Set(hits.map((h) => h.key))
    expect(ALLOWED.filter((a) => !found.has(a.hit)).map((a) => `${a.hit} — ${a.reason}`)).toEqual([])
  })
})
