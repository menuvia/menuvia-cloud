// Fila Echipă se REMONTEAZĂ la comutarea restaurantului (recenzie #399).
// (Prefixul TMK: verificat cu grep în src/, tests/, e2e/, supabase/, docs/ și
// CLAUDE.md, nefolosit înainte.)
//   TMK1 elementul `<TeamManager` din DashboardPage poartă `key={restaurant.id}`:
//        fără el, componenta rămâne montată când se schimbă restaurantul, iar un
//        `load` întârziat al restaurantului VECHI îi suprascrie membrii și
//        invitațiile — locurile din echipă amestecă echipa lui cu planul celui
//        nou și pot opri o invitație validă. Clichet STRUCTURAL (randarea
//        întregului panou cere zeci de mock-uri; tiparul MenuPreviewLang).
//        Control POZITIV: elementul e găsit exact o dată și are `restaurant=`
//        (altfel testul ar trece pe o sursă în care nu mai există fila).
//        Mutația care pică: `key={restaurant.id}` scos.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('DashboardPage: fila Echipă pe restaurant', () => {
  it('TMK1: <TeamManager> are key={restaurant.id}', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/pages/DashboardPage.tsx'), 'utf8')
    const elements = src.match(/<TeamManager\b[^>]*\/>/g) ?? []
    expect(elements).toHaveLength(1)
    const el = elements[0] ?? ''
    expect(el).toMatch(/\brestaurant=\{restaurant\}/)
    expect(el).toMatch(/\bkey=\{restaurant\.id\}/)
  })
})
