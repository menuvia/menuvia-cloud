// Nuanța transparentă a unei culori — FĂRĂ importuri, ca să poată fi folosit
// oriunde fără să tragă cod în entry chunk.
//
// De ce nu sufix hex: toți tokenii `D.*` (lib/constants.ts) sunt
// `var(--x, #fallback)`, deci un sufix de opacitate lipit de ei dă un șir de
// forma `var(--x, #abc)55` — CSS INVALID, iar browserul aruncă TĂCUT toată
// declarația (fundal / chenar / umbră). `color-mix` funcționează pe orice
// culoare, inclusiv pe un `var(...)`. Pentru rolurile uzuale există tokeni
// dedicați (`D.redA`, `D.redBorder`, `D.goldBorder`…) — preferă-i pe aceia.
// Clichetul: src/lib/__tests__/invalidAlpha.test.ts.
export function alpha(color: string, percent: number): string {
  return `color-mix(in srgb, ${color} ${percent}%, transparent)`
}
