// Teste pe ReservationSheet — ramura „rând mort" (RESID-32).
//
// De ce există fișierul: `R12` din `reservations-idempotency.test.ts` testează
// funcția de DECIZIE (`isTerminalReservation`), iar comentariul ei consemnează
// exact golul rămas: *„cablajul din componentă (setError + return) nu are test
// de randare — call-site-ul e unul singur."* Adică decizia era acoperită, dar
// ramura care o FOLOSEȘTE putea fi ștearsă fără ca niciun test să pice.
//
// Ce apără: cu idempotență (mig 273), o retrimitere poate întoarce o rezervare
// ANULATĂ între timp — cheia rămâne legată de rândul ei. Ecranul de succes are
// doar două stări („confirmată" / „în așteptare"), deci ar prezenta un rând MORT
// drept rezervare primită. Iar cheia trebuie ROTITĂ înainte, altfel clientul
// rămâne blocat pe rândul mort: orice retrimitere ar întoarce tot pe el.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// TOT ce e folosit dintr-o fabrică `vi.mock` trebuie să fie HOISTED: `vi.mock`
// urcă deasupra importurilor, iar fabrica rulează la evaluarea lui
// `import ReservationSheet` — ADICĂ ÎNAINTE de orice `const` din corpul
// fișierului. O constantă obișnuită referită acolo ar pica în TDZ.
//
// Setările sunt DETERMINISTE, independente de ceasul runner-ului: local deschis
// non-stop, în toate zilele, fără preaviz — altfel o rulare de CI după ora 22
// n-ar avea niciun slot de ales și testul ar pica din motive de fus, nu de cod
// (aceeași capcană ca la sloturile PickupCheckoutSheet).
const h = vi.hoisted(() => ({
  createMock: vi.fn(),
  rotateMock: vi.fn(() => 'cheie-noua'),
  settings: {
    open_days: [1, 2, 3, 4, 5, 6, 7],
    open_time: '00:00',
    close_time: '24:00',
    slot_interval: 30,
    reservation_duration: 90,
    min_advance_hours: 0,
    max_advance_days: 30,
    max_party_size: 20,
  },
}))

vi.mock('../../lib/reservations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/reservations')>()
  return {
    ...actual, // isTerminalReservation rămâne REAL — testăm cablajul, nu un dublu
    createReservationPublic: h.createMock,
    getReservationIdempotencyKey: () => 'cheie-initiala',
    rotateReservationIdempotencyKey: h.rotateMock,
  }
})

// Harta de mese nu e subiectul: o scurtcircuităm ca efectul de disponibilitate
// să nu atingă rețeaua.
vi.mock('../../lib/qr', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/qr')>()
  return {
    ...actual,
    fetchPublicFloorPlan: vi.fn(async () => ({ floor_layout: null, tables: [] })),
    fetchTablesAvailability: vi.fn(async () => []),
  }
})

vi.mock('../../lib/supabase', () => {
  // Builder minimal: componenta lanțuiește .select().eq()...  și așteaptă fie
  // .maybeSingle() (setările), fie direct thenable-ul (zonele).
  function builder(rows: unknown) {
    const b: Record<string, unknown> = {}
    const self = () => b
    for (const m of ['select', 'eq', 'not', 'order', 'limit']) b[m] = self
    b.maybeSingle = async () => ({ data: rows, error: null })
    b.then = (resolve: (v: unknown) => unknown) => resolve({ data: rows, error: null })
    return b
  }
  // O COPIE nouă la fiecare citire, ca PostgREST (JSON proaspăt): cu același
  // obiect, React ar ignora un `setSettings` repetat și RSW1 n-ar mai vedea un
  // refetch al setărilor.
  return {
    supabase: {
      from: (table: string) =>
        builder(table === 'reservation_settings' ? { ...h.settings } : []),
    },
  }
})

import ReservationSheet from '../ReservationSheet'
import { getTheme } from '../../lib/themes'
import { makeRestaurant } from './fixtures'
import { legibleOn, readableTextOn } from '../../lib/themes'
import { T } from '../../lib/publicMenuStrings'
import { Tf } from '../../lib/guestI18n'
import { fetchPublicFloorPlan, fetchTablesAvailability } from '../../lib/qr'
import type { FloorLayout } from '../../lib/floorPlan'

const PUB = {
  bg: '#fff',
  surface: '#f6f6f6',
  text: '#111',
  text2: '#444',
  text3: '#777',
  border: '#ddd',
  borderStrong: '#bbb',
}

function renderSheet(lang = 'ro', accent = '#c8102e') {
  return render(
    <ReservationSheet
      restaurant={makeRestaurant({ slug: 'demo' })}
      theme={getTheme('cafe')}
      accent={accent}
      PUB={PUB}
      lang={lang}
      onClose={() => {}}
    />,
  )
}

function byText(role: string, re: RegExp): HTMLElement {
  const el = screen.getAllByRole(role).find((e) => re.test((e.textContent ?? '').trim()))
  if (!el) throw new Error(`niciun ${role} care sa se potriveasca cu ${re}`)
  return el
}

async function fillAndSubmit(phone = '0722000111', cc?: string): Promise<void> {
  // Ziua de MÂINE, nu „astăzi": cu program non-stop, sloturile de mâine sunt
  // toate cele 48, indiferent de ora la care rulează CI-ul. Pe „astăzi" o
  // rulare la 23:58 n-ar avea niciun slot de ales și testul ar pica din motive
  // de ceas, nu de cod.
  await userEvent.click(byText('button', /^Mâine$/))

  await userEvent.type(screen.getByPlaceholderText(/^Nume$/), 'Ana Pop')
  if (cc !== undefined) {
    await userEvent.selectOptions(screen.getByRole('combobox', { name: /prefixul țării/i }), cc)
  }
  await userEvent.type(screen.getByPlaceholderText(/^Telefon$/), phone)

  // Slotul se alege din RÂNDUL lui, nu după textul afișat: eticheta depinde de
  // fusul orar al runner-ului (precedentul PickupCheckoutSheet S1–S4).
  const row = await screen.findByTestId('time-slot-row')
  const slot = within(row).getAllByRole('button')[0]
  if (!slot) throw new Error('niciun slot randat')
  await userEvent.click(slot)

  // Text EXACT: „Rezervă" e și începutul titlului („Rezervă o masă"), deci un
  // /rezerv/i ar putea prinde alt element.
  await userEvent.click(byText('button', /^Rezervă$/))
}

function reservationRow(status: string) {
  return {
    reservation_id: 'r-1',
    confirmation_code: 'ABC123',
    status,
    table_name: 'Masa 1',
    starts_at: '2026-10-01T18:00:00.000Z',
    ends_at: '2026-10-01T19:30:00.000Z',
    requested_zone: null,
    party_size: 2,
  }
}

describe('ReservationSheet — rândul mort (RESID-32)', () => {
  beforeEach(() => {
    h.createMock.mockReset()
    h.rotateMock.mockClear()
    sessionStorage.clear()
  })

  it('RS-A: o rezervare ANULATĂ nu se prezintă ca primită — cere retrimiterea', async () => {
    h.createMock.mockResolvedValue(reservationRow('cancelled'))
    renderSheet()
    await fillAndSubmit()

    // Mesajul explicit, nu ecranul de succes.
    // `getAllByText`, nu `getByText`: regexul se potrivește și pe ANCESTORII
    // care conțin textul, iar `getByText` ar arunca „multiple elements".
    await waitFor(() => {
      expect(screen.getAllByText(/a fost anulat/i).length).toBeGreaterThan(0)
    })
    // Ecranul de confirmare NU trebuie să apară pentru un rând mort.
    expect(screen.queryAllByText(/ABC123/)).toHaveLength(0)
  })

  it('RS-B: cheia e ROTITĂ chiar și pe rândul mort (altfel clientul rămâne blocat)', async () => {
    h.createMock.mockResolvedValue(reservationRow('cancelled'))
    renderSheet()
    await fillAndSubmit()

    await waitFor(() => expect(screen.getAllByText(/a fost anulat/i).length).toBeGreaterThan(0))
    // Fără rotire, retrimiterea ar întoarce LA NESFÂRȘIT aceeași rezervare
    // anulată: cheia rămâne legată de rândul ei.
    expect(h.rotateMock).toHaveBeenCalled()
  })

  it('RS-C (control pozitiv): un rând VIU ajunge pe ecranul de confirmare', async () => {
    // Fără el, RS-A/RS-B ar trece și dacă submit-ul ar fi rupt de tot — „nu apare
    // ecranul de succes" e adevărat și când nu se întâmplă nimic.
    h.createMock.mockResolvedValue(reservationRow('confirmed'))
    renderSheet()
    await fillAndSubmit()

    await waitFor(() => {
      expect(screen.getAllByText(/ABC123/).length).toBeGreaterThan(0)
    })
    expect(screen.queryAllByText(/a fost anulat/i)).toHaveLength(0)
  })
})

// PH-4: telefonul pleacă în E.164, cu prefixul de țară VIZIBIL (implicit +40).
// Forma națională a unui număr străin (SE/CH/FR „07…”) era citită de server
// drept +407… (mig 228) — SMS-ul de confirmare ajungea la un străin din RO.
describe('ReservationSheet — telefonul în E.164 (PH-4)', () => {
  const sentPhone = () =>
    (h.createMock.mock.calls[0]?.[0] as { p_customer_phone?: string } | undefined)?.p_customer_phone

  beforeEach(() => {
    h.createMock.mockReset()
    h.createMock.mockResolvedValue(reservationRow('confirmed'))
    sessionStorage.clear()
  })
  afterEach(() => {
    Reflect.deleteProperty(window.navigator, 'language')
    Reflect.deleteProperty(window.navigator, 'languages')
  })

  it('RS-D: implicitul românesc — 0722000111 pleacă +40722000111', async () => {
    renderSheet()
    await fillAndSubmit()
    await waitFor(() => expect(h.createMock).toHaveBeenCalledTimes(1))
    expect(sentPhone()).toBe('+40722000111')
  })

  it('RS-E: numărul tastat cu „+” e deja internațional', async () => {
    renderSheet()
    await fillAndSubmit('+46 70 123 45 67')
    await waitFor(() => expect(h.createMock).toHaveBeenCalledTimes(1))
    expect(sentPhone()).toBe('+46701234567')
  })

  it('RS-F: țara aleasă + forma națională NU mai devine +40 (miezul bug-ului)', async () => {
    renderSheet()
    await fillAndSubmit('070 123 45 67', '46')
    await waitFor(() => expect(h.createMock).toHaveBeenCalledTimes(1))
    expect(sentPhone()).toBe('+46701234567')
  })

  it('RS-G: un număr inutilizabil nu pleacă la server', async () => {
    renderSheet()
    await fillAndSubmit('12345')
    await waitFor(() => {
      expect(screen.getAllByText(/verifică prefixul țării/i).length).toBeGreaterThan(0)
    })
    expect(h.createMock).not.toHaveBeenCalled()
  })

  it('RS-H: implicitul rămâne +40 și pe un browser în en-US (nu se ghicește din limbă)', () => {
    Object.defineProperty(window.navigator, 'language', { value: 'en-US', configurable: true })
    Object.defineProperty(window.navigator, 'languages', { value: ['en-US'], configurable: true })
    renderSheet('en')
    expect(screen.getByRole('combobox', { name: /country code/i })).toHaveValue('40')
  })
})

// ux-guest-4 / a11y-guest-cta-white-on-accent: pe auriul implicit din Setări
// albul are 2,66:1. Mutația care pică: `color: '#fff'` readus pe „Rezervă",
// pe chip-ul selectat sau pe bara de titlu.
describe('ReservationSheet — text lizibil peste accent', () => {
  it('RS-I „Rezervă", chip-ul ales și bara de titlu folosesc culoarea calculată', () => {
    renderSheet('ro', '#C8963C')
    const expected = readableTextOn('#C8963C', PUB.text)
    expect(expected).not.toBe('#FFFFFF')
    expect(byText('button', /^Rezervă$/)).toHaveStyle({ color: expected })
    // „Astăzi" e ales implicit — chip plin de accent.
    expect(byText('button', /Astăzi$/)).toHaveStyle({ color: expected })
    // Bara de titlu: numele restaurantului stă pe accent.
    const closeBtn = within(screen.getByRole('dialog')).getByRole('button', { name: /^Închide$/ })
    expect(closeBtn.parentElement).toHaveStyle({ color: expected })
  })
})

// ux-guest-5 / a11y-autocomplete: sub 16px Safari pe iOS mărește pagina la
// fiecare focus; numele și emailul n-aveau autocomplete. Mutațiile care pică:
// `fontSize: 14` în inputStyle; `autoComplete` scos de pe nume/email.
describe('ReservationSheet — câmpurile formularului', () => {
  it('RS-J toate câmpurile au ≥16px, iar nume/email/telefon au autocomplete', () => {
    const { container } = renderSheet()
    const controls = Array.from(
      container.querySelectorAll('input, textarea, select'),
    ) as HTMLElement[]
    // nume, prefix (select), telefon, email, note
    expect(controls.length).toBeGreaterThanOrEqual(5)
    for (const el of controls) {
      expect(parseFloat(el.style.fontSize), el.outerHTML.slice(0, 80)).toBeGreaterThanOrEqual(16)
    }
    expect(screen.getByPlaceholderText(/^Nume$/)).toHaveAttribute('autocomplete', 'name')
    expect(screen.getByPlaceholderText(/^Email/)).toHaveAttribute('autocomplete', 'email')
    expect(screen.getByPlaceholderText(/^Telefon$/)).toHaveAttribute('autocomplete', 'tel')
  })
})

// a11y-reservation-chips-errors: selecția (persoane, dată, zonă, oră) se vedea
// doar prin culoare, iar eroarea roșie (#E05555 pe roz, ~3:1) nu era anunțată.
// Mutațiile care pică: `aria-pressed` scos; bifa scoasă; `role="alert"` scos;
// culoarea veche a erorii.
describe('ReservationSheet — selecție și eroare accesibile', () => {
  it('RS-K chip-urile expun starea (aria-pressed) și o bifă, nu doar culoare', async () => {
    renderSheet()
    const party = within(screen.getByTestId('party-size-row'))
    const two = party.getByRole('button', { name: /^✓?\s*2$/ })
    const three = party.getByRole('button', { name: /^3$/ })
    expect(two).toHaveAttribute('aria-pressed', 'true')
    expect(two.textContent).toContain('✓')
    expect(three).toHaveAttribute('aria-pressed', 'false')
    expect(three.textContent).not.toContain('✓')
    await userEvent.click(three)
    expect(three).toHaveAttribute('aria-pressed', 'true')
    expect(three.textContent).toContain('✓')
    expect(two).toHaveAttribute('aria-pressed', 'false')
    // Rândul are nume: eticheta vizibilă de deasupra.
    expect(screen.getByRole('group', { name: /persoane/i })).toBeInTheDocument()
  })

  it('RS-L eroarea e anunțată (role=alert) și trece AA pe caseta ei', async () => {
    renderSheet()
    // Fără oră aleasă → eroare de validare locală, fără server.
    await userEvent.click(byText('button', /^Rezervă$/))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent?.trim().length).toBeGreaterThan(0)
    const theme = getTheme('cafe')
    expect(alert).toHaveStyle({ color: legibleOn(theme.colors.error, PUB.surface) })
    expect(alert).not.toHaveStyle({ color: '#E05555' })
  })
})

// Lotul G2c: „azi/mâine/min/max”, instantul trimis și confirmarea sunt pe fusul
// LOCALULUI (paritate cu `create_reservation_public`, mig 298), nu pe al
// telefonului oaspetelui. Ceasul e FALS doar pe `Date` (userEvent merge), iar
// fusul e al restaurantului (proiecția publică), dat ca date — un test pe
// `process.env.TZ` ar fi vacuu.
//   RS-M Auckland la 12:20Z pe 15 nov (01:20 pe 16): min 15 nov (ziua dinainte —
//        ultimele sloturi ale serviciului de peste miezul nopții), max 16 dec.
//   RS-N New York la 02:50Z pe 15 nov (21:50 pe 14): min 13 nov, max 14 dec.
//        RS-M + RS-N: o gazdă coincide cu cel mult unul dintre fusuri, deci
//        mutația „calendarul dispozitivului” pică pe ORICE gazdă.
//   RS-O Auckland, „Astăzi”, primul slot → 01:30 NZDT = 12:30Z trimis.
//   RS-P New York, „Astăzi”, primul slot → 22:00 EST = 03:00Z trimis.
//   RS-Q control RO (restaurant fără fus) la 10:20Z → 12:30 = 10:30Z trimis.
//   RS-R fus invalid: foaia se randează și confirmarea arată ora Bucureștiului
//        (înainte, Intl arunca RangeError la randare); confirmarea pe New York
//        arată ziua și ora LOCALULUI.
//   RS-S trecerea miezului nopții cu foaia deschisă golește ora aleasă (aceeași
//        etichetă ar fi alt instant); control: o randare în aceeași zi o păstrează.
//        Mutația care pică: efectul pe `bounds.today` scos (recenzia #380).
describe('ReservationSheet — fusul localului (G2c)', () => {
  const sentStartsAt = () =>
    (h.createMock.mock.calls[0]?.[0] as { p_starts_at?: string } | undefined)?.p_starts_at

  function renderIn(timezone: string | null) {
    return render(
      <ReservationSheet
        restaurant={makeRestaurant({ slug: 'demo', timezone })}
        theme={getTheme('cafe')}
        accent="#c8102e"
        PUB={PUB}
        lang="ro"
        onClose={() => {}}
      />,
    )
  }

  // „Astăzi” e alegerea implicită: completează și trimite pe primul slot oferit.
  async function submitToday(): Promise<void> {
    await userEvent.type(screen.getByPlaceholderText(/^Nume$/), 'Ana Pop')
    await userEvent.type(screen.getByPlaceholderText(/^Telefon$/), '0722000111')
    const row = await screen.findByTestId('time-slot-row')
    const slot = within(row).getAllByRole('button')[0]
    if (!slot) throw new Error('niciun slot randat')
    await userEvent.click(slot)
    await userEvent.click(byText('button', /^Rezervă$/))
  }

  async function dateInput(container: HTMLElement): Promise<HTMLInputElement> {
    await userEvent.click(byText('button', /Altă dată$/))
    const el = container.querySelector('input[type="date"]')
    if (!(el instanceof HTMLInputElement)) throw new Error('lipsește câmpul de dată')
    return el
  }

  beforeEach(() => {
    h.createMock.mockReset()
    h.createMock.mockResolvedValue(reservationRow('confirmed'))
    sessionStorage.clear()
    vi.useFakeTimers({ toFake: ['Date'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('RS-M Auckland: min/max pe ziua locală (deja 16 nov acolo)', async () => {
    vi.setSystemTime(new Date('2026-11-15T12:20:00Z'))
    const { container } = renderIn('Pacific/Auckland')
    const input = await dateInput(container)
    expect(input).toHaveAttribute('min', '2026-11-15')
    expect(input).toHaveAttribute('max', '2026-12-16')
  })

  it('RS-N New York: min/max pe ziua locală (încă 14 nov acolo)', async () => {
    vi.setSystemTime(new Date('2026-11-15T02:50:00Z'))
    const { container } = renderIn('America/New_York')
    const input = await dateInput(container)
    expect(input).toHaveAttribute('min', '2026-11-13')
    expect(input).toHaveAttribute('max', '2026-12-14')
  })

  it('RS-O Auckland: „Astăzi” trimite instantul serviciului de azi al localului', async () => {
    vi.setSystemTime(new Date('2026-11-15T12:20:00Z'))
    renderIn('Pacific/Auckland')
    await submitToday()
    await waitFor(() => expect(h.createMock).toHaveBeenCalledTimes(1))
    expect(sentStartsAt()).toBe('2026-11-15T12:30:00.000Z')
  })

  it('RS-P New York: „Astăzi” trimite 22:00 EST', async () => {
    vi.setSystemTime(new Date('2026-11-15T02:50:00Z'))
    renderIn('America/New_York')
    await submitToday()
    await waitFor(() => expect(h.createMock).toHaveBeenCalledTimes(1))
    expect(sentStartsAt()).toBe('2026-11-15T03:00:00.000Z')
  })

  it('RS-Q control RO: restaurant fără fus → București, ca înainte', async () => {
    vi.setSystemTime(new Date('2026-11-15T10:20:00Z'))
    renderIn(null)
    await submitToday()
    await waitFor(() => expect(h.createMock).toHaveBeenCalledTimes(1))
    expect(sentStartsAt()).toBe('2026-11-15T10:30:00.000Z')
  })

  it('RS-R fus invalid → foaia și confirmarea pe București; New York → ziua și ora localului', async () => {
    vi.setSystemTime(new Date('2026-11-15T10:20:00Z'))
    h.createMock.mockResolvedValue({ ...reservationRow('confirmed'), starts_at: '2026-11-16T17:00:00Z' })
    const bad = renderIn('Mars/Olympus')
    await submitToday()
    await waitFor(() => expect(screen.getAllByText(/16 noiembrie · 19:00/).length).toBeGreaterThan(0))
    bad.unmount()

    h.createMock.mockReset()
    h.createMock.mockResolvedValue({ ...reservationRow('confirmed'), starts_at: '2026-11-16T00:30:00Z' })
    renderIn('America/New_York')
    await submitToday()
    await waitFor(() => expect(screen.getAllByText(/15 noiembrie · 19:30/).length).toBeGreaterThan(0))
  })

  it('RS-S miezul nopții cu foaia deschisă golește ora aleasă; aceeași zi o păstrează', async () => {
    vi.setSystemTime(new Date('2026-11-15T10:20:00Z'))
    renderIn(null)
    const pressed = () =>
      within(screen.getByTestId('time-slot-row'))
        .getAllByRole('button')
        .filter((b) => b.getAttribute('aria-pressed') === 'true')
    const row = await screen.findByTestId('time-slot-row')
    const slot = within(row).getAllByRole('button')[0]
    if (!slot) throw new Error('niciun slot randat')
    await userEvent.click(slot)
    // Control: o randare nouă în ACEEAȘI zi păstrează alegerea.
    await userEvent.type(screen.getByPlaceholderText(/^Nume$/), 'A')
    expect(pressed()).toHaveLength(1)
    // A doua zi, la aceeași oră: eticheta există și în lista nouă, dar alegerea se golește.
    vi.setSystemTime(new Date('2026-11-16T10:20:00Z'))
    await userEvent.type(screen.getByPlaceholderText(/^Nume$/), 'B')
    await waitFor(() => expect(pressed()).toHaveLength(0))
  })
})

// Lotul L8b (mig 328): limba în care oaspetele a văzut formularul pleacă la
// server, ca SMS-ul și reminderul să fie în ea. Mutația care pică: al treilea
// argument scos din apelul `createReservationPublic` (sau fixat pe 'ro').
describe('ReservationSheet — limba oaspetelui (L8b)', () => {
  beforeEach(() => {
    h.createMock.mockReset()
    h.createMock.mockResolvedValue(reservationRow('confirmed'))
    sessionStorage.clear()
  })

  it('RS-T formularul în germană trimite limba „de”', async () => {
    renderSheet('de')
    await userEvent.click(byText('button', /^Morgen$/))
    await userEvent.type(screen.getByPlaceholderText(/^Name$/), 'Anna Berg')
    await userEvent.type(screen.getByPlaceholderText(/^Telefon$/), '0722000111')
    const row = await screen.findByTestId('time-slot-row')
    const slot = within(row).getAllByRole('button')[0]
    if (!slot) throw new Error('niciun slot randat')
    await userEvent.click(slot)
    await userEvent.click(byText('button', /^Reservieren$/))
    await waitFor(() => expect(h.createMock).toHaveBeenCalledTimes(1))
    expect(h.createMock.mock.calls[0]?.[2]).toBe('de')
  })

  it('RS-U control: formularul în română trimite „ro” (nu lasă limba nedefinită)', async () => {
    renderSheet('ro')
    await fillAndSubmit()
    await waitFor(() => expect(h.createMock).toHaveBeenCalledTimes(1))
    expect(h.createMock.mock.calls[0]?.[2]).toBe('ro')
  })
})

// Lotul C8e (RPL7–RPL8; RPL1–RPL6 în src/pages/__tests__/ReservePageLang.test.tsx):
// limba rezervării trece și în linkul de anulare, iar pe /rezervare/:slug
// selectorul de limbă stă în FOAIE — ea e deschisă din prima și acoperă pagina.
//   RPL7  linkul de anulare de pe ecranul de succes = `?cancel=COD&lang=<limba>`.
//         [PICĂ: linkul de dinainte, fără `&lang=` — pagina de anulare cădea pe
//         limba browserului]
//   RPL8  `langSwitch` se randează în dialog, DEASUPRA rândului de persoane;
//         control: fără prop, nimic în plus. [PICĂ: prop-ul ignorat]
describe('ReservationSheet — limba în linkul de anulare și selectorul (C8e)', () => {
  beforeEach(() => {
    h.createMock.mockReset()
    h.createMock.mockResolvedValue(reservationRow('confirmed'))
    sessionStorage.clear()
  })

  it('RPL7 linkul de anulare poartă limba formularului', async () => {
    renderSheet('ro')
    await fillAndSubmit()
    const link = await screen.findByRole('link', { name: T('ro', 'rs_cancel_online') })
    expect(link).toHaveAttribute('href', '/rezervare/demo?cancel=ABC123&lang=ro')
  })

  it('RPL8 selectorul primit stă în dialog, deasupra formularului', () => {
    const { unmount } = render(
      <ReservationSheet
        restaurant={makeRestaurant({ slug: 'demo' })}
        theme={getTheme('cafe')}
        accent="#c8102e"
        PUB={PUB}
        lang="ro"
        onClose={() => {}}
        langSwitch={<div data-testid="lang-slot" />}
      />,
    )
    const slot = within(screen.getByRole('dialog')).getByTestId('lang-slot')
    const party = screen.getByTestId('party-size-row')
    expect(slot.compareDocumentPosition(party) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    unmount()

    renderSheet()
    expect(screen.queryByTestId('lang-slot')).toBeNull()
  })
})

// Recenzia lotului C8e: pe /rezervare/:slug limba se schimbă cu foaia DESCHISĂ
// (`langSwitch`). Efectul de setări depindea și de `lang`, deci la schimbare
// recitea setările și le dădea o identitate NOUĂ → `slot` nou → efectul de
// disponibilitate deselecta masa aleasă pe hartă, iar rezervarea pleca pe
// alocare automată (`p_table_id = null`) — oaspetele putea primi altă masă.
//   RSW1  masa aleasă rămâne aleasă după schimbarea limbii, fără o nouă cerere
//         de disponibilitate, iar rezervarea pleacă cu ea (`p_table_id`).
//         [PICĂ: `lang` readus în dependențele efectului de setări]
//   RSW2  control pozitiv: o oră NOUĂ chiar recere disponibilitatea și
//         deselectează masa — fără el, RSW1 ar trece și pe un efect de
//         disponibilitate care nu mai reacționează la nimic.
describe('ReservationSheet — schimbarea limbii nu pierde masa aleasă (C8e)', () => {
  const LAYOUT: FloorLayout = {
    floors: [
      {
        id: 'f1',
        name: 'Parter',
        tables: [
          {
            id: 'ft7',
            x: 100,
            y: 100,
            w: 80,
            h: 80,
            shape: 'square',
            label: '7',
            seats: 4,
            rotation: 0,
            status: 'free',
            tableId: 't7',
          },
        ],
        walls: [],
        decos: [],
        zones: [],
      },
    ],
    version: 1,
    savedAt: '2026-11-01T00:00:00Z',
  }
  const restaurant = makeRestaurant({ slug: 'demo' })
  const sheet = (lang: string) => (
    <ReservationSheet
      restaurant={restaurant}
      theme={getTheme('cafe')}
      accent="#c8102e"
      PUB={PUB}
      lang={lang}
      onClose={() => {}}
    />
  )
  const mapTable = (lang: string) =>
    screen.findByRole('button', { name: Tf(lang, 'floor_table_free', { name: '7' }) })

  /** „Mâine” + primul slot + masa 7 de pe hartă. */
  async function pickTable(): Promise<void> {
    await userEvent.click(byText('button', /^Mâine$/))
    const row = await screen.findByTestId('time-slot-row')
    const slot = within(row).getAllByRole('button')[0]
    if (!slot) throw new Error('niciun slot randat')
    await userEvent.click(slot)
    await userEvent.click(await mapTable('ro'))
    expect(await mapTable('ro')).toHaveAttribute('aria-pressed', 'true')
  }

  beforeEach(() => {
    h.createMock.mockReset()
    h.createMock.mockResolvedValue(reservationRow('confirmed'))
    sessionStorage.clear()
    vi.mocked(fetchPublicFloorPlan).mockImplementation(async () => ({
      floor_layout: LAYOUT,
      tables: [{ id: 't7', name: '7', seats: 4, zone: null }],
    }))
    vi.mocked(fetchTablesAvailability).mockImplementation(async () => [
      { table_id: 't7', table_name: '7', seats: 4, zone: null, is_available: true },
    ])
    vi.mocked(fetchTablesAvailability).mockClear()
  })
  afterEach(() => {
    // Celelalte suite nu au hartă: implementarea implicită a mock-ului.
    vi.mocked(fetchPublicFloorPlan).mockImplementation(async () => ({ floor_layout: null, tables: [] }))
    vi.mocked(fetchTablesAvailability).mockImplementation(async () => [])
  })

  it('RSW1 limba schimbată cu foaia deschisă păstrează masa și o trimite', async () => {
    const { rerender } = render(sheet('ro'))
    await pickTable()
    expect(fetchTablesAvailability).toHaveBeenCalledTimes(1)

    rerender(sheet('de'))
    // Lăsăm să se termine orice reîncărcare pornită de schimbare (pe codul
    // vechi: setările recitite → slot nou → disponibilitate recerută).
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30))
    })

    expect(fetchTablesAvailability).toHaveBeenCalledTimes(1)
    expect(await mapTable('de')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: T('de', 'reserve_deselect_table') })).toBeInTheDocument()

    await userEvent.type(screen.getByPlaceholderText(/^Name$/), 'Anna Berg')
    await userEvent.type(screen.getByPlaceholderText(/^Telefon$/), '0722000111')
    await userEvent.click(byText('button', /^Reservieren$/))
    await waitFor(() => expect(h.createMock).toHaveBeenCalledTimes(1))
    const args = h.createMock.mock.calls[0]?.[0] as { p_table_id?: string | null } | undefined
    expect(args?.p_table_id).toBe('t7')
    expect(h.createMock.mock.calls[0]?.[2]).toBe('de')
  })

  it('RSW2 control: o oră nouă recere disponibilitatea și deselectează masa', async () => {
    render(sheet('ro'))
    await pickTable()

    const other = within(screen.getByTestId('time-slot-row')).getAllByRole('button')[1]
    if (!other) throw new Error('lipsește al doilea slot')
    await userEvent.click(other)

    await waitFor(() => expect(fetchTablesAvailability).toHaveBeenCalledTimes(2))
    expect(await mapTable('ro')).toHaveAttribute('aria-pressed', 'false')
  })
})

// Recenzia CodeRabbit pe #400: selectorul de limbă (C8e) schimbă `lang` cu
// alerta încă afișată. Eroarea se ține ca CHEIE și se traduce la randare, deci
// textul urmează limba CURENTĂ — inclusiv un refuz al serverului sosit DUPĂ
// schimbare. Prefixul RLE: verificat cu grep în src/, tests/, e2e/, supabase/,
// docs/ și CLAUDE.md.
//   RLE1 validare locală (fără oră) în română, apoi germană → alerta în germană.
//        [PICĂ: `setError(T(lang, 'rs_choose_time'))` — textul român rămâne]
//   RLE2 serverul refuză DUPĂ trecerea pe germană → alerta în germană, nu în
//        limba de la apăsarea butonului. [PICĂ: `describeGuestError(lang, …)`
//        în closure-ul lui `submit`, cu `lang` vechi]
//   RLE3 mesajul „masa X e ocupată” urmează limba curentă.
//        [PICĂ: `setOccupiedTable(Tf(lang, 'rs_table_taken', …))`]
// Control pozitiv: în fiecare test mesajul e ÎNTÂI verificat în română (altfel
// „textul german e în pagină” ar putea trece și dintr-un mesaj care lipsește),
// iar RLE2 revine pe română la final.
describe('ReservationSheet — erorile urmează limba curentă (recenzia #400)', () => {
  const restaurant = makeRestaurant({ slug: 'demo' })
  const sheet = (lang: string) => (
    <ReservationSheet
      restaurant={restaurant}
      theme={getTheme('cafe')}
      accent="#c8102e"
      PUB={PUB}
      lang={lang}
      onClose={() => {}}
    />
  )
  const BUSY_LAYOUT: FloorLayout = {
    floors: [
      {
        id: 'f1',
        name: 'Parter',
        tables: [
          {
            id: 'ft7',
            x: 100,
            y: 100,
            w: 80,
            h: 80,
            shape: 'square',
            label: '7',
            seats: 4,
            rotation: 0,
            status: 'free',
            tableId: 't7',
          },
        ],
        walls: [],
        decos: [],
        zones: [],
      },
    ],
    version: 1,
    savedAt: '2026-11-01T00:00:00Z',
  }

  beforeEach(() => {
    h.createMock.mockReset()
    sessionStorage.clear()
  })
  afterEach(() => {
    vi.mocked(fetchPublicFloorPlan).mockImplementation(async () => ({ floor_layout: null, tables: [] }))
    vi.mocked(fetchTablesAvailability).mockImplementation(async () => [])
  })

  it('RLE1 o eroare de validare afișată se traduce la schimbarea limbii', async () => {
    const { rerender } = render(sheet('ro'))
    // Implicit „Astăzi”, fără oră aleasă → prima regulă care cade e ora.
    await userEvent.click(byText('button', /^Rezervă$/))
    expect(await screen.findByRole('alert')).toHaveTextContent(T('ro', 'rs_choose_time'))

    rerender(sheet('de'))
    expect(screen.getByRole('alert')).toHaveTextContent(T('de', 'rs_choose_time'))
  })

  it('RLE2 un refuz al serverului sosit după schimbarea limbii e în limba nouă', async () => {
    let reject: (e: unknown) => void = () => {}
    h.createMock.mockImplementation(
      () =>
        new Promise((_resolve, rej) => {
          reject = rej
        }),
    )
    const { rerender } = render(sheet('ro'))
    await fillAndSubmit()
    await waitFor(() => expect(h.createMock).toHaveBeenCalledTimes(1))

    rerender(sheet('de'))
    await act(async () => {
      reject(new Error('boom'))
    })
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(T('de', 'err_reservation_failed'))
    expect(alert).not.toHaveTextContent(T('ro', 'err_reservation_failed'))

    // Control: înapoi pe română, aceeași eroare în română.
    rerender(sheet('ro'))
    expect(screen.getByRole('alert')).toHaveTextContent(T('ro', 'err_reservation_failed'))
  })

  it('RLE3 „masa e ocupată” urmează limba curentă', async () => {
    vi.mocked(fetchPublicFloorPlan).mockImplementation(async () => ({
      floor_layout: BUSY_LAYOUT,
      tables: [{ id: 't7', name: '7', seats: 4, zone: null }],
    }))
    vi.mocked(fetchTablesAvailability).mockImplementation(async () => [
      { table_id: 't7', table_name: '7', seats: 4, zone: null, is_available: false },
    ])
    const { rerender } = render(sheet('ro'))
    await userEvent.click(byText('button', /^Mâine$/))
    const row = await screen.findByTestId('time-slot-row')
    const slot = within(row).getAllByRole('button')[0]
    if (!slot) throw new Error('niciun slot randat')
    await userEvent.click(slot)
    await userEvent.click(
      await screen.findByRole('img', { name: Tf('ro', 'floor_table_busy', { name: '7' }) }),
    )
    expect(await screen.findByText(Tf('ro', 'rs_table_taken', { name: '7' }))).toBeInTheDocument()

    rerender(sheet('de'))
    expect(screen.getByText(Tf('de', 'rs_table_taken', { name: '7' }))).toBeInTheDocument()
  })
})
