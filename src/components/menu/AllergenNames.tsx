import { Fragment } from 'react'
import { allergenEntries, allergenListLabel } from '../../lib/allergens'

// ─────────────────────────────────────────────────────────────
// AllergenNames — alergenii produsului, cu NUMELE lor scurte în limba
// oaspetelui („Gluten · Lapte · Ouă”), oriunde un produs are „+” (decizia
// fondatorului: nume, nu pictograme și nu numere — cel mai sigur pentru un
// oaspete cu alergie): cele patru carduri din meniu, sugestiile din coș
// (QrCartSheet) și ofertele de asociere (QrMenuPage).
//
// Regulamentul UE 1169/2011 cere ca informația să fie disponibilă ÎNAINTE de
// comandă, iar „+” adaugă în coș fără să treacă prin foaia produsului. O
// suprafață nouă cu „+” montează componenta asta (clichet: AL12).
//
// Reguli:
//   - TOȚI alergenii, fără plafon, fără „+N” și fără trunchiere: textul trece
//     pe rândul următor (spre deosebire de etichetele dietetice, care sunt
//     marketing și au voie să fie tăiate);
//   - ordinea canonică din ALLERGENS (aceeași pe orice card), duplicatele o
//     singură dată;
//   - un id necunoscut (date vechi, import) NU se aruncă: apare cu numele brut;
//   - cititorul de ecran primește lista cu eticheta ei („Alergeni: Gluten,
//     Lapte”), o singură dată: textul vizibil e `aria-hidden`. Cardurile cu
//     `aria-label` pe buton (Grid, Photo) pun ACEEAȘI listă și în el
//     (`allergenListLabel`): acolo eticheta butonului înlocuiește conținutul;
//   - culoarea vine de la card, care știe fundalul (`legibleOn`); pe poză,
//     `backdrop` pune sub text un panou întunecat, iar nimic nu se așază
//     PESTE listă, nici pe produs epuizat (AL10);
//   - foaia produsului folosește aceeași listă (`allergenEntries`), deci un id
//     necunoscut nu apare pe card și dispare în foaie.
// ─────────────────────────────────────────────────────────────

export function AllergenNames({
  allergens,
  lang = 'ro',
  color,
  fontFamily,
  backdrop,
}: {
  allergens: readonly string[] | null | undefined
  lang?: string
  /** Culoarea textului, deja lizibilă pe fundalul cardului. */
  color: string
  fontFamily: string
  /** Fundalul de sub text, unde în spate e o poză. */
  backdrop?: string
}) {
  const entries = allergenEntries(allergens, lang)
  const label = allergenListLabel(allergens, lang)
  if (entries.length === 0 || !label) return null
  return (
    <span
      data-testid="allergen-names"
      style={{
        display: 'block',
        fontFamily,
        fontSize: 13,
        fontWeight: 500,
        lineHeight: 1.4,
        color,
        // Un nume brut foarte lung (date vechi) se rupe, nu iese din card.
        overflowWrap: 'anywhere',
        ...(backdrop
          ? { alignSelf: 'flex-start', background: backdrop, padding: '4px 8px', borderRadius: 8 }
          : null),
      }}
    >
      <span className="visually-hidden">{label}</span>
      <span aria-hidden title={label}>
        {entries.map((e, i) => (
          <Fragment key={e.id}>
            {/* Spațiu care nu se rupe înaintea punctului: un rând nou începe
                mereu cu un nume, nu cu separatorul. */}
            {i > 0 && '\u00a0· '}
            <span data-allergen={e.id}>{e.label}</span>
          </Fragment>
        ))}
      </span>
    </span>
  )
}
