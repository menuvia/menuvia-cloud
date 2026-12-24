// Teste pe logica PURĂ a accesului de partener (mig 286).
//
// Regulile pe care le păzesc:
//  - partenerul vede în dashboard DOAR tab-urile acoperite de politicile lui din
//    DB (meniu + mese/QR) — un tab nou adăugat în listă fără politică în DB ar
//    reface exact interfața de manager goală și plină de erori;
//  - rolul „partner" se alege din my_role(): non-null = fondator (manager
//    virtual), null = partener; pe eroare de RPC cădem pe „partner" (fail-closed);
//  - `isFounderVisit` (rezervări read-only, mig 339): DOAR vizita confirmată a
//    fondatorului; necunoscutul și membership-ul real păstrează butoanele.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect } from 'vitest'
import {
  PARTNER_TAB_IDS,
  isFounderVisit,
  isPartnerTab,
  resolveVisitRole,
  describePartnerState,
} from '../partnerAccess'

describe('PARTNER_TAB_IDS / isPartnerTab', () => {
  it('conține EXACT suprafața acoperită în DB: meniu + mese/QR', () => {
    // „traduceri” (lotul O6c) scrie doar tabelele de meniu din mig 286.
    expect([...PARTNER_TAB_IDS].sort()).toEqual([
      'categories',
      'mese',
      'modificatori',
      'products',
      'traduceri',
    ])
  })

  it('tab-urile sensibile NU sunt ale partenerului', () => {
    for (const id of [
      'home',
      'comenzi',
      'raport',
      'analytics',
      'echipa',
      'settings',
      'invoices',
      'casa-marcat',
      'casa-tura',
      'tva',
      'reservations',
      'ai',
      'ai-founder',
      'gestiune',
      'ture',
      'happy-hour',
      'arhitectura',
    ]) {
      expect(isPartnerTab(id), id).toBe(false)
    }
  })

  it('tab-urile de meniu și mese sunt ale partenerului', () => {
    for (const id of ['products', 'categories', 'modificatori', 'traduceri', 'mese']) {
      expect(isPartnerTab(id), id).toBe(true)
    }
  })
})

describe('resolveVisitRole', () => {
  it('my_role non-null (fondator, manager virtual) → manager', () => {
    expect(resolveVisitRole('manager', false)).toBe('manager')
  })

  it('my_role null (partener — nu are rol în DB) → partner', () => {
    expect(resolveVisitRole(null, false)).toBe('partner')
    expect(resolveVisitRole(undefined, false)).toBe('partner')
  })

  it('eroare de RPC (necunoscut) → partner, fail-closed pe UI', () => {
    expect(resolveVisitRole('manager', true)).toBe('partner')
    expect(resolveVisitRole(null, true)).toBe('partner')
  })
})

describe('isFounderVisit', () => {
  it('vizita fondatorului pe restaurantul activ → true', () => {
    expect(isFounderVisit({ founderViewId: 'r1', activeId: 'r1', activeRole: 'manager' })).toBe(true)
  })

  it('membership real (fără vizită) → false, inclusiv pentru manager', () => {
    expect(isFounderVisit({ founderViewId: null, activeId: 'r1', activeRole: 'manager' })).toBe(false)
    expect(isFounderVisit({ founderViewId: null, activeId: 'r1', activeRole: 'owner' })).toBe(false)
    // vizitează r2, dar lucrează pe r1, unde e membru
    expect(isFounderVisit({ founderViewId: 'r2', activeId: 'r1', activeRole: 'manager' })).toBe(false)
  })

  it('necunoscut (rol necitit, partener, nimic încărcat) → false: serverul decide', () => {
    expect(isFounderVisit({ founderViewId: 'r1', activeId: 'r1', activeRole: 'partner' })).toBe(false)
    expect(isFounderVisit({ founderViewId: 'r1', activeId: 'r1', activeRole: null })).toBe(false)
    expect(isFounderVisit({ founderViewId: null, activeId: null, activeRole: null })).toBe(false)
  })

  // Clichet STRUCTURAL (randarea panoului cere zeci de mock-uri, tiparul TMK1):
  // fila Rezervări primește `readOnly` din aceeași regulă ca ecranul ospătarului.
  it('DashboardPage dă filei Rezervări readOnly={isFounderVisit(…)}', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/pages/DashboardPage.tsx'), 'utf8')
    const elements = src.match(/<ReservationsTab\b[^>]*\/>/g) ?? []
    expect(elements).toHaveLength(1)
    expect(elements[0]).toMatch(/\breadOnly=\{isFounderVisit\(\{ founderViewId, activeId, activeRole \}\)\}/)
  })
})

describe('describePartnerState', () => {
  it('etichete pe fiecare stare', () => {
    expect(describePartnerState('granted')).toEqual({ label: 'Acces acordat', tone: 'ok' })
    expect(describePartnerState('requested')).toEqual({ label: 'Cerere trimisă', tone: 'wait' })
    expect(describePartnerState('revoked')).toEqual({ label: 'Acces revocat', tone: 'bad' })
    expect(describePartnerState('none')).toEqual({ label: 'Fără acces', tone: 'neutral' })
  })
})
