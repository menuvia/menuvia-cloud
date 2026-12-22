// StaffReservationSheet — rezervare la telefon / walk-in introdusă de
// PERSONAL (lotul C2e, mig 340). Folosită din fila Rezervări (owner/manager)
// și din ecranul ospătarului. Se încarcă LENEȘ în ambele locuri (PhoneInput
// aduce `publicMenuStrings`, care nu are voie în chunk-ul de intrare).
//
// Telefonul e OPȚIONAL (decizie de fondator): gol → serverul scrie santinela
// fără cifre, deci nici SMS, nici recidivă. Când e dat, trece prin PhoneInput
// + `toE164` (PH-4: un „07…” național ar fi ghicit +40 pentru un turist).
// Totul se revalidează pe server; contractul e HINT-ul.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { D } from '../lib/constants'
import { supabase } from '../lib/supabase'
import { DEFAULT_CALLING_CODE } from '../lib/phone'
import { safeTimeZone, toZonedYMD, wallTimeInZone } from '../lib/dates'
import {
  buildStaffReservationArgs,
  type StaffReservationArgs,
  createStaffReservation,
  releaseStaffAttempt,
  settleStaffAttempt,
  takeStaffAttempt,
  type CreatedStaffReservation,
  type StaffFormError,
  type StaffReservationSource,
} from '../lib/staffReservation'
import { reservationStatusLabel } from '../lib/statusLabels'
import type { ReservationStatus } from '../hooks/useReservations'
import PhoneInput from './PhoneInput'
import { FocusTrap } from './ui/FocusTrap'
import { Icon } from './ui/Icon'
import { useToast } from './ui/useToast'
import { useT } from '../i18n/useT'
import { useUiLang } from '../i18n/UiLangContext'
import { describeStaffError } from '../i18n/staffErrors'
import { reservationsNs } from '../i18n/ns/reservations'
import { commonNs } from '../i18n/ns/common'

export interface StaffTableOption {
  id: string
  name: string
  seats: number | null
}

interface Props {
  restaurantId: string
  /** Fusul OPERAȚIONAL al localului: ziua/ora din formular sunt ale lui. */
  timeZone: string
  source: StaffReservationSource
  /** Mesele deja încărcate de ecran; lipsă → foaia le citește singură. */
  tables?: StaffTableOption[]
  onClose: () => void
  onCreated: (r: CreatedStaffReservation) => void
}

// Stările pe care sursa unică (`lib/statusLabels`, lotul C2f) le știe numi. RPC-ul
// întoarce `status` ca text: o stare necunoscută (bază mai nouă) se arată brută.
const KNOWN_STATUSES: readonly ReservationStatus[] = [
  'pending',
  'confirmed',
  'seated',
  'completed',
  'cancelled',
  'no_show',
  'expired',
]

/** Rândul întors de server cu `already` pe o trimitere VĂZUTĂ: încă nu e
 *  confirmat personalului — poate fi același grup sau unul NOU cu aceleași
 *  date (walk-in implicit). Cheia rămâne în așteptare până la decizie. */
interface PendingDuplicate {
  created: CreatedStaffReservation
  args: StaffReservationArgs
  key: string
}

const FORM_ERROR_KEY: Record<StaffFormError, 'form_err_name' | 'form_err_phone' | 'form_err_party' | 'form_err_when'> = {
  name: 'form_err_name',
  phone: 'form_err_phone',
  party: 'form_err_party',
  when: 'form_err_when',
}

/** Ziua de azi și următoarea jumătate de oră, în fusul localului. */
function defaultWhen(timeZone: string): { date: string; time: string } {
  const tz = safeTimeZone(timeZone)
  const now = Date.now()
  const next = Math.ceil((now + 60_000) / (30 * 60_000)) * 30 * 60_000
  const w = wallTimeInZone(next, tz)
  return {
    date: toZonedYMD(new Date(next), tz),
    time: `${String(w.hour).padStart(2, '0')}:${String(w.minute).padStart(2, '0')}`,
  }
}

export default function StaffReservationSheet({
  restaurantId,
  timeZone,
  source,
  tables: tablesProp,
  onClose,
  onCreated,
}: Props) {
  const rv = useT(reservationsNs)
  const tc = useT(commonNs)
  const toast = useToast()
  const { lang: uiLang } = useUiLang()
  const when = useMemo(() => defaultWhen(timeZone), [timeZone])
  const [name, setName] = useState<string>('')
  const [cc, setCc] = useState<string>(DEFAULT_CALLING_CODE)
  const [national, setNational] = useState<string>('')
  const [partySize, setPartySize] = useState<string>('2')
  const [date, setDate] = useState<string>(when.date)
  const [time, setTime] = useState<string>(when.time)
  const [tableId, setTableId] = useState<string>('')
  const [notes, setNotes] = useState<string>('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [dup, setDup] = useState<PendingDuplicate | null>(null)
  // Cheia încercării stă la nivel de MODUL (`takeStaffAttempt`): dublu-tap,
  // răspuns pierdut sau foaie închisă și redeschisă cu ACELEAȘI date → același
  // rând; datele modificate după un eșec → cheie NOUĂ pentru NOILE date
  // (amprenta veche își păstrează cheia sub TTL — vezi `takeStaffAttempt`).
  // Foaia demontată în timpul unei cereri nu mai anunță părintele: altfel
  // `onCreated` al cererii vechi ar închide o foaie redeschisă între timp.
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const [loadedTables, setLoadedTables] = useState<StaffTableOption[]>([])

  useEffect(() => {
    if (tablesProp) return
    let alive = true
    // Lista de mese e un plus: pe eroare formularul rămâne utilizabil „fără masă”.
    async function load() {
      try {
        const { data } = await supabase
          .from('tables')
          .select('id,name,seats')
          .eq('restaurant_id', restaurantId)
          .eq('is_active', true)
          .order('name', { ascending: true })
        if (alive && Array.isArray(data)) setLoadedTables(data as StaffTableOption[])
      } catch {
        if (alive) setLoadedTables([])
      }
    }
    void load()
    return () => {
      alive = false
    }
  }, [restaurantId, tablesProp])
  const tables = tablesProp ?? loadedTables

  const walkIn = source === 'walk_in'

  /** `fromDecision` = chemată din „Alt grup — adaugă”, singura cale care
   *  închide decizia `dup` și pleacă din nou (cu cheie NOUĂ). */
  async function submit(fromDecision = false) {
    if (busy) return
    // Cât decizia `dup` e deschisă, trimiterea obișnuită e BLOCATĂ (recenzie
    // #434): ar șterge decizia, iar după >10 min cheia eliberată ar fi expirat
    // → cheie nouă → al doilea rând pentru ACELAȘI grup, tăcut.
    if (dup && !fromDecision) return
    const built = buildStaffReservationArgs(
      restaurantId,
      { source, name, cc, national, partySize, date, time, tableId, notes },
      timeZone,
    )
    if (!built.ok) {
      setErr(rv.t(FORM_ERROR_KEY[built.error]))
      return
    }
    setBusy(true)
    setErr(null)
    setDup(null)
    // Cererea e ÎN ZBOR până la `finally`: cât n-a primit răspuns, cheia nu
    // expiră (o foaie redeschisă după 10 min o reia, nu inserează a doua oară).
    const attempt = takeStaffAttempt(built.args)
    try {
      const created = await createStaffReservation(built.args, attempt.key)
      // Succes NEVĂZUT (foaia închisă în zbor): încercarea RĂMÂNE, sub TTL
      // măsurat de la acest răspuns (`releaseStaffAttempt` din `finally`) —
      // o foaie redeschisă cu aceleași date retrimite ACEEAȘI cheie, serverul
      // întoarce rândul existent (`already`) și abia succesul VĂZUT o șterge.
      // Ștearsă aici, retrimiterea ar primi cheie nouă → a doua rezervare
      // (recenzie #434). Lista se actualizează oricum prin realtime.
      if (!mountedRef.current) return
      // `already` pe o trimitere VĂZUTĂ NU e un succes obișnuit: după un succes
      // nevăzut cheia rămâne 10 min de la răspuns, iar un walk-in implicit (fără nume / masă /
      // oră) are ACEEAȘI amprentă ca grupul următor — serverul ar întoarce
      // rândul primului grup și al doilea n-ar avea niciun rând, tăcut
      // (recenzie #434). Personalul decide: același grup sau alt grup.
      if (created.already) {
        setDup({ created, args: built.args, key: attempt.key })
        return
      }
      settleStaffAttempt(built.args, attempt.key)
      toast.success(walkIn ? rv.t('form_createdWalkIn') : rv.t('form_created'))
      onCreated(created)
    } catch (e) {
      if (!mountedRef.current) return
      setErr(
        describeStaffError(e, tc, {
          fallback: rv.t('form_err_create'),
          hints: {
            role_insufficient: rv.t('hint_role_insufficient'),
            module_disabled: rv.t('hint_module_disabled'),
            name_required: rv.t('form_err_name'),
            invalid_phone: rv.t('form_err_phone'),
            invalid_party_size: rv.t('form_err_party'),
            starts_out_of_range: rv.t('hint_starts_out_of_range'),
            table_invalid: rv.t('hint_table_invalid'),
            table_unavailable: rv.t('hint_table_unavailable'),
          },
        }),
      )
    } finally {
      // Și pe foaia demontată: altfel încercarea ar rămâne „în zbor” pe veci.
      releaseStaffAttempt(built.args, attempt.key)
      if (mountedRef.current) setBusy(false)
    }
  }

  /** Același grup: rândul existent E rezervarea lor — încercarea se încheie. */
  function confirmSameParty() {
    if (!dup) return
    settleStaffAttempt(dup.args, dup.key)
    setDup(null)
    toast.success(walkIn ? rv.t('form_createdWalkIn') : rv.t('form_created'))
    onCreated(dup.created)
  }

  /** Alt grup: cheia veche se eliberează, retrimiterea pleacă cu cheie NOUĂ. */
  function submitAsOtherParty() {
    if (!dup) return
    settleStaffAttempt(dup.args, dup.key)
    setDup(null)
    void submit(true)
  }

  // Foaia se închide ORICÂND, și cu o cerere în zbor: supabase-js n-are timeout,
  // deci o cerere agățată pe Wi-Fi slab ar ține ospătarul blocat în spatele unui
  // overlay pe tot ecranul (recenzie #434). Închiderea e sigură: cheia stă la
  // nivel de modul (redeschiderea cu aceleași date retrimite ACEEAȘI cheie, și
  // după un succes întârziat nevăzut — vezi `submit`), iar `mountedRef` oprește
  // un `onCreated` întârziat al foii demontate.
  function requestClose() {
    onClose()
  }

  function statusLabel(status: string): string {
    const known = KNOWN_STATUSES.find((s) => s === status)
    return known ? reservationStatusLabel(tc, known) : status
  }

  const title = walkIn ? rv.t('form_titleWalkIn') : rv.t('form_titlePhone')

  return (
    <div
      onClick={requestClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.75)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 220,
        padding: 16,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        style={{
          background: D.s2,
          border: `1px solid ${D.s3}`,
          borderRadius: 16,
          padding: 20,
          width: '100%',
          maxWidth: 440,
          maxHeight: '90vh',
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
          boxSizing: 'border-box',
        }}
      >
        <FocusTrap onEscape={requestClose} />
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ fontFamily: 'Fraunces, Georgia, serif', fontSize: 19, fontWeight: 700, color: D.t1 }}>
            {title}
          </div>
          <button
            onClick={requestClose}
            aria-label={tc.t('close')}
            style={{
              background: 'transparent',
              border: 'none',
              color: D.t2,
              cursor: 'pointer',
              minWidth: 44,
              minHeight: 44,
            }}
          >
            <Icon name="close" size={18} />
          </button>
        </div>

        {/* Cât decizia `dup` e deschisă, formularul e BLOCAT (recenzie #434):
            „Același grup — gata” raportează rândul existent, deci o valoare
            schimbată acum (2 → 6 persoane) s-ar pierde tăcut. Închiderea foii
            rămâne liberă; „Alt grup — adaugă” deblochează formularul. */}
        <fieldset
          disabled={dup !== null}
          style={{
            border: 'none',
            padding: 0,
            margin: 0,
            minWidth: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
          <Field label={rv.t('form_name')} htmlFor="staff-resv-name">
            <input
              id="staff-resv-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={120}
              autoComplete="off"
              style={inputStyle}
            />
            {walkIn && <Hint>{rv.t('form_nameWalkInHint')}</Hint>}
          </Field>

          <Field label={rv.t('form_phone')} htmlFor="staff-resv-phone">
            <PhoneInput
              cc={cc}
              national={national}
              onCcChange={setCc}
              onNationalChange={setNational}
              lang={uiLang}
              placeholder={rv.t('form_phonePlaceholder')}
              inputStyle={inputStyle}
              hintColor={D.t3}
              inputId="staff-resv-phone"
            />
            <Hint>{rv.t('form_phoneOptional')}</Hint>
          </Field>

          <div style={{ display: 'grid', gridTemplateColumns: walkIn ? '1fr' : '1fr 1fr 1fr', gap: 10 }}>
            <Field label={rv.t('form_party')} htmlFor="staff-resv-party">
              <input
                id="staff-resv-party"
                type="number"
                inputMode="numeric"
                min={1}
                max={100}
                value={partySize}
                onChange={(e) => setPartySize(e.target.value)}
                style={inputStyle}
              />
            </Field>
            {!walkIn && (
              <Field label={rv.t('form_date')} htmlFor="staff-resv-date">
                <input
                  id="staff-resv-date"
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  style={inputStyle}
                />
              </Field>
            )}
            {!walkIn && (
              <Field label={rv.t('form_time')} htmlFor="staff-resv-time">
                <input
                  id="staff-resv-time"
                  type="time"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                  style={inputStyle}
                />
              </Field>
            )}
          </div>
          {walkIn && <Hint>{rv.t('form_walkInNow')}</Hint>}

          <Field label={rv.t('form_table')} htmlFor="staff-resv-table">
            <select
              id="staff-resv-table"
              value={tableId}
              onChange={(e) => setTableId(e.target.value)}
              style={inputStyle}
            >
              <option value="">{rv.t('form_noTable')}</option>
              {tables.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.seats ? `${t.name} (${t.seats})` : t.name}
                </option>
              ))}
            </select>
          </Field>

          <Field label={rv.t('form_notes')} htmlFor="staff-resv-notes">
            <textarea
              id="staff-resv-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              maxLength={500}
              style={{ ...inputStyle, resize: 'vertical', minHeight: 60 }}
            />
          </Field>
        </fieldset>

        {err && (
          <div
            role="alert"
            style={{
              fontSize: 13,
              color: D.red,
              padding: '8px 10px',
              background: 'rgba(224,85,85,0.08)',
              borderRadius: 8,
            }}
          >
            {err}
          </div>
        )}

        {dup && (
          <div
            role="status"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              fontSize: 13,
              color: D.t1,
              padding: '10px 12px',
              background: 'rgba(212,168,67,0.10)',
              border: `1px solid ${D.gold}`,
              borderRadius: 8,
            }}
          >
            <div>{rv.t('form_dupExists', { status: statusLabel(dup.created.status) })}</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button onClick={confirmSameParty} disabled={busy} className="pressable" style={dupBtnStyle}>
                {rv.t('form_dupSame')}
              </button>
              <button
                onClick={submitAsOtherParty}
                disabled={busy}
                className="pressable"
                style={{ ...dupBtnStyle, background: D.gold, color: '#000', border: 'none' }}
              >
                {rv.t('form_dupOther')}
              </button>
            </div>
          </div>
        )}

        {!dup && (
          <button
            onClick={() => void submit()}
            disabled={busy}
            className="pressable"
            style={{
              minHeight: 48,
              background: D.gold,
              color: '#000',
              border: 'none',
              borderRadius: 10,
              fontSize: 14,
              fontWeight: 700,
              cursor: busy ? 'wait' : 'pointer',
              opacity: busy ? 0.7 : 1,
            }}
          >
            {busy ? rv.t('form_submitting') : walkIn ? rv.t('form_submitWalkIn') : rv.t('form_submit')}
          </button>
        )}
      </div>
    </div>
  )
}

const dupBtnStyle: CSSProperties = {
  flex: '1 1 140px',
  minHeight: 44,
  padding: '8px 10px',
  background: 'transparent',
  color: D.t1,
  border: `1px solid ${D.border}`,
  borderRadius: 8,
  fontSize: 13,
  fontWeight: 600,
  cursor: 'pointer',
}

const inputStyle: CSSProperties = {
  width: '100%',
  minHeight: 44,
  padding: '8px 10px',
  border: `1px solid ${D.border}`,
  borderRadius: 8,
  background: D.s3,
  color: D.t1,
  fontSize: 14,
  outline: 'none',
  boxSizing: 'border-box',
}

function Field({ label, htmlFor, children }: { label: string; htmlFor: string; children: ReactNode }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
      <label htmlFor={htmlFor} style={{ fontSize: 12, fontWeight: 600, color: D.t2 }}>
        {label}
      </label>
      {children}
    </div>
  )
}

function Hint({ children }: { children: string }) {
  return <div style={{ fontSize: 12, color: D.t3, lineHeight: 1.4 }}>{children}</div>
}
