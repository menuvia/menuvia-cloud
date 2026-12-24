// Nuanța transparentă a unei culori — sursa UNICĂ (lotul V2, dec 2026).
//
// Tokenii `D` (lib/constants.ts) sunt `var(--color-gold, #C8963C)`, deci
// vechiul tipar `${D.gold}44` producea `var(--color-gold, #C8963C)44` — CSS
// INVALID: browserul arunca toată declarația și bordura/fundalul/umbra
// dispărea TĂCUT. `color-mix` funcționează pe orice culoare (var(), hex,
// rgba), pe ambele teme.
//
// Echivalențe pentru sufixele vechi de alfa (hex → procent, rotunjit):
// 11→7, 14→8, 18→9, 1F→12, 22→13, 33→20, 44→27, 55→33, 66→40, 77→47, 88→53.
//
// Clichet: tests/functions/ui-alpha-ratchet.test.js (AX0–AX4).
export function alpha(color: string, percent: number): string {
  const p = Math.min(100, Math.max(0, percent))
  return `color-mix(in srgb, ${color} ${p}%, transparent)`
}
