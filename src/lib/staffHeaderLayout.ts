import type { CSSProperties } from 'react'

// Așezarea antetului ecranelor de personal (Ospătar / Bucătărie) pe telefon și
// pe tableta în portret (lotul C7, dec 2026). SURSA UNICĂ a celor trei stiluri:
// bara, blocul de titlu și grupul de acțiuni — ambele ecrane le folosesc, iar
// `staffHeaderLayout.test.ts` le îngheață.
//
// Defectul reparat: grupul de acțiuni avea `flexShrink: 0`. Un element flex
// care NU are voie să se micșoreze are lățimea `max-content` = TOATE butoanele
// pe un singur rând (~510px la Ospătar). Pe 360px grupul cobora corect pe
// rândul doi, dar acolo rămânea mai lat decât ecranul, iar `flexWrap: 'wrap'`
// din interiorul lui nu se declanșa NICIODATĂ (nimic nu-l obliga să fie mai
// îngust). Cum `body` are `overflow-x: hidden` (global.css), nu apărea nici
// măcar o bară de derulare: „Ieși din cont” și comutatorul de limbă ieșeau
// pur și simplu din ecran, de neatins.
//
// Regula: grupul se poate micșora (`flex: 1 1 auto`, `minWidth: 0`) dar nu
// depășește rândul (`maxWidth: '100%'`), deci butoanele trec pe rânduri noi
// ÎNĂUNTRUL lui. Pe desktop totul încape pe un rând și comportamentul e cel
// de dinainte (acțiunile rămân aliniate la dreapta). Fiecare control își
// păstrează ținta de atingere de 44px (`--tap-min`, button.css).

/** Bara lipicioasă: titlul pe primul rând, acțiunile sub el când nu încap. */
export const STAFF_HEADER_BAR: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  flexWrap: 'wrap',
  rowGap: 8,
  columnGap: 10,
  // minHeight, nu înălțime fixă: pe telefon bara are două (sau trei) rânduri.
  minHeight: 56,
  padding: '8px 16px',
  boxSizing: 'border-box',
  width: '100%',
  maxWidth: '100%',
  position: 'sticky',
  top: 0,
  zIndex: 100,
}

/** Blocul de titlu: ocupă primul rând și împinge acțiunile dedesubt la nevoie. */
export const STAFF_HEADER_LEAD: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  flex: '1 1 220px',
  minWidth: 0,
  maxWidth: '100%',
}

/** Grupul de acțiuni: se micșorează până la lățimea rândului și trece pe rânduri noi. */
export const STAFF_HEADER_ACTIONS: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'flex-end',
  flexWrap: 'wrap',
  gap: 8,
  flex: '1 1 auto',
  minWidth: 0,
  maxWidth: '100%',
}

/** Selectorul de restaurant din antet: un nume lung nu are voie să lărgească rândul. */
export const STAFF_HEADER_SELECT_MAX_WIDTH = 160
