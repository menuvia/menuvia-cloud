// src/lib/monogram.ts — monograma unui produs fără poză: prima LITERĂ sau CIFRĂ
// din nume, cu majusculă.
//
// `name.charAt(0)` nu e destul: pe „🍕 Pizza” întoarce jumătate dintr-o pereche
// UTF-16 (un pătrat pe ecran), iar pe «Specialitate» ghilimeaua. Un nume fără
// nicio literă sau cifră primește punctul „•”.
export function monogramOf(name: string): string {
  // NFC: un „Ş” scris ca „S” + sedilă combinată rămâne Ş, nu devine S.
  const first = /[\p{L}\p{Nd}]/u.exec(name.normalize('NFC'))?.[0]
  if (first === undefined) return '•'
  // „ß” devine „SS” la majuscule: monograma e un singur semn.
  return Array.from(first.toUpperCase())[0] ?? '•'
}
