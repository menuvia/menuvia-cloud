// Monograma produselor fără poză: UN singur ajutor, prima literă sau cifră.
//   MNG1  nume care încep cu emoji, ghilimele sau spații, diacritice (și în
//         forma descompusă), cifre, alte alfabete; fără literă → „•”.
//         Mutația care pică: `name.trim().charAt(0)` (jumătate de pereche UTF-16
//         pe „🍕 Pizza”, ghilimeaua pe «Specialitate»).
//   MNG2  un singur semn, niciodată un surogat singur. Mutația care pică:
//         `.toUpperCase()` întors direct („ß” → „SS”).
//   MNG3  fișierele care desenează monograma folosesc ajutorul, iar niciunul nu
//         mai citește primul caracter al numelui. Mutația care pică:
//         `(product.name.trim().charAt(0) || '•')` readus pe oricare card.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect } from 'vitest'
import { monogramOf } from '../monogram'
import { GUEST_FILES } from './visibleTextScanner'

// Din process.cwd(), NU din import.meta.url (capcana din qr-scan.test.ts, #269).
const read = (f: string): string => readFileSync(resolve(process.cwd(), f), 'utf8')

describe('monogramOf', () => {
  it('MNG1 prima literă sau cifră a numelui, cu majusculă', () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['Pizza', 'P'],
      ['  espresso', 'E'],
      ['🍕 Pizza', 'P'],
      ['👨‍🍳 specialitatea casei', 'S'],
      ['«Specialitate»', 'S'],
      ['„Țuică” de prune', 'Ț'],
      ['Şarlotă', 'Ş'],
      ['S\u0327arlotă', 'Ş'],
      ['7 Up', '7'],
      ['1️⃣ meniul zilei', '1'],
      ['½ porție', 'P'],
      ['борщ', 'Б'],
      ['', '•'],
      ['🍕', '•'],
      ['«…»', '•'],
    ]
    for (const [name, expected] of cases) expect(monogramOf(name), name).toBe(expected)
  })

  it('MNG2 mereu un singur semn întreg', () => {
    for (const name of ['ßoße', 'ﬁle', '🍕🍕', '𝒳 drink', 'Apă']) {
      const m = monogramOf(name)
      expect(Array.from(m), name).toHaveLength(1)
      expect(m, name).not.toMatch(/\p{Surrogate}/u)
    }
  })

  it('MNG3 toate monogramele trec prin ajutor', () => {
    for (const file of [
      'src/components/menu/ProductCard.tsx',
      'src/components/menu/ProductGridCard.tsx',
      'src/components/QrCartSheet.tsx',
      'src/components/ui/BlurImage.tsx',
      'src/pages/QrMenuPage.tsx',
    ]) {
      expect(read(file), file).toContain('monogramOf(')
    }
    const own = [...GUEST_FILES, 'src/components/ui/BlurImage.tsx'].filter((f) =>
      /\.charAt\(0\)/.test(read(f)),
    )
    expect(own).toEqual([])
  })
})
