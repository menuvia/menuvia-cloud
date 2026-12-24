// Lotul V2 (dec 2026): `alpha()` înlocuiește sufixele de alfa lipite de tokeni.
import { describe, it, expect } from 'vitest'
import { alpha } from '../color'
import { D } from '../constants'

describe('alpha', () => {
  it('CO1 pe un token D produce color-mix valid, nu `var(...)44`', () => {
    const v = alpha(D.gold, 27)
    expect(v).toBe(`color-mix(in srgb, ${D.gold} 27%, transparent)`)
    // Controlul: vechiul tipar chiar producea un `var(...)` urmat de cifre hex.
    expect(`${D.gold}44`).toMatch(/\)[0-9a-fA-F]{2}$/)
    expect(v).not.toMatch(/\)[0-9a-fA-F]{2}$/)
  })

  it('CO2 funcționează și pe hex și plafonează procentul la [0, 100]', () => {
    expect(alpha('#C8963C', 33)).toBe('color-mix(in srgb, #C8963C 33%, transparent)')
    expect(alpha('#000', 140)).toBe('color-mix(in srgb, #000 100%, transparent)')
    expect(alpha('#000', -5)).toBe('color-mix(in srgb, #000 0%, transparent)')
  })
})
