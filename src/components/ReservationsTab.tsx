// Reservations admin tab — list, filter, status flow + settings card.
// Owner/manager only (RLS).
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import type { CSSProperties } from 'react'
import { D } from '../lib/constants'
import { supabase } from '../lib/supabase'
import {
  useReservations,
  useStaleReservations,
  useReservationSettings,
  useDateRange,
  type Reservation,
  type ReservationStatus,
  type ReservationSettings,
} from '../hooks/useReservations'
import { Skeleton } from './ui/Skeleton'
import { EmptyState } from './ui/EmptyState'
import { Icon } from './ui/Icon'
import { useToast } from './ui/useToast'
import { confirm as confirmDialog } from './ui/confirm'
import { useT } from '../i18n/useT'
import { useUiLang } from '../i18n/UiLangContext'
import { fillNodes } from '../i18n/fillNodes'
import { describeStaffError } from '../i18n/staffErrors'
import { reservationsNs } from '../i18n/ns/reservations'
import { commonNs } from '../i18n/ns/common'
import {
  formatReservationDay,
  formatReservationTime,
  publicReservationUrl,
  reservationCountT,
} from '../lib/reservationsLang'
import { reservationStatusLabel } from '../lib/statusLabels'
import { activeRangePreset } from '../lib/reservationRanges'
import { DEFAULT_RESTAURANT_TZ, isoToZonedYMD } from '../lib/dates'
import { isDialablePhone, isNoPhone, type StaffReservationSource } from '../lib/staffReservation'

// Formularul de rezervare al personalului (lotul C2e, mig 340): LENEȘ — aduce
// PhoneInput + publicMenuStrings, care nu trebuie să încarce fila de la început.
const StaffReservationSheet = lazy(() => import('./StaffReservationSheet'))

// Cheia de telefon pentru badge-ul de recidivist — ACEEAȘI normalizare ca
// get_reservation_no_show_counts (mig 234) și rate-limit-ul din mig 115/129:
// ultimele 9 cifre. NU hash-ul loyalty (capcana din CLAUDE.md).
function phoneKey(phone: string): string | null {
  const digits = (phone || '').replace(/\D/g, '')
  return digits.length >= 9 ? digits.slice(-9) : null
}

const STATUS_COLOR: Record<ReservationStatus, { bg: string; fg: string }> = {
  pending: { bg: 'rgba(232,160,32,0.14)', fg: D.amber },
  confirmed: { bg: 'rgba(200,150,60,0.12)', fg: D.gold },
  seated: { bg: 'rgba(76,175,110,0.14)', fg: D.green },
  // s3 (nu s2) — cardul are fundal s2, pastila trebuie să rămână vizibilă pe el.
  completed: { bg: D.s3, fg: D.t3 },
  cancelled: { bg: 'rgba(224,85,85,0.10)', fg: D.red },
  no_show: { bg: 'rgba(224,85,85,0.10)', fg: D.red },
  // Neutră, ca „finalizată": nu e o greșeală a clientului și nu e o anulare.
  expired: { bg: D.s3, fg: D.t3 },
}

// Data și ora: `formatReservationDay`/`formatReservationTime`
// (lib/reservationsLang.ts) — în română EXACT formatul „ro-RO” de dinainte.
// Formatele urmează limba UTILIZATORULUI (`useUiLang`), nu `rv.lang`: aceea e
// limba dicționarului servit, care cade pe română la o încărcare eșuată
// (recenzie CodeRabbit pe #373) — aceeași regulă ca `fmt` din `useT`.

// Cheia de zi = ziua în fusul LOCALULUI (lotul G2b), nu felia UTC din ISO și nu
// calendarul dispozitivului — o rezervare la 00:30 ora localului are data UTC din
// ziua precedentă și ar ateriza sub antetul greșit. Antetul formatează în
// ACELAȘI fus (`formatReservationDay(…, timeZone)`), deci cheia și antetul nu se
// pot contrazice.
function localDayKey(iso: string, timeZone: string): string {
  return isoToZonedYMD(iso, timeZone) ?? iso
}

// Pluralul românesc („1 rezervare", „2 rezervări", „21 de rezervări") e
// `reservationCountT` (lib/reservationsLang.ts): în română regula de dinainte.

function groupByDay(reservations: Reservation[], timeZone: string): Map<string, Reservation[]> {
  const map = new Map<string, Reservation[]>()
  for (const r of reservations) {
    const key = localDayKey(r.starts_at, timeZone)
    const list = map.get(key)
    if (list) list.push(r)
    else map.set(key, [r])
  }
  return map
}

interface Props {
  restaurantId: string
  // Fusul OPERAȚIONAL al localului (`restaurantTimeZone`, lotul G2b), calculat
  // în DashboardPage: zilele listei, antetele și orele se judecă în el —
  // aceeași zi în care serverul a validat rezervarea (mig 298). Implicit București.
  timeZone?: string
  // Vizita fondatorului (`isFounderVisit`): lista și setările se văd, dar
  // controalele de scriere dispar — serverul le-ar refuza pe toate (mig 339).
  readOnly?: boolean
}

export default function ReservationsTab({
  restaurantId,
  timeZone = DEFAULT_RESTAURANT_TZ,
  readOnly = false,
}: Props) {
  // Sus, înaintea oricărui return: ambele namespace-uri ale filei, ca nicio
  // subcomponentă montată mai târziu să nu suspende fila.
  const rv = useT(reservationsNs)
  const tc = useT(commonNs)
  const { lang: uiLang } = useUiLang()
  const { range, setToday, setTomorrow, setWeek, setSpecificDate } = useDateRange(timeZone)
  const [pendingOnly, setPendingOnly] = useState(false)
  const [addSource, setAddSource] = useState<StaffReservationSource | null>(null)
  const { reservations, loading, error, refetch, updateStatus } = useReservations(
    restaurantId,
    range,
  )
  const toast = useToast()
  // Secțiunea „Neconfirmate / expirate" (mig 289) — independentă de intervalul
  // listei; `expired` limitat la ultimele 7 zile (buildStaleReservationsFilter).
  const { rows: staleRows, refetch: refetchStale } = useStaleReservations(
    restaurantId,
    reservations,
  )
  const [staleOpen, setStaleOpen] = useState(false)

  // Istoric no-show per telefon (mig 234) — badge de risc pe rezervările
  // viitoare. Eșecul RPC-ului (ex. migrația neaplicată încă, PGRST202) lasă
  // tăcut badge-urile goale — informația e un plus, nu blochează tabul.
  const [noShowCounts, setNoShowCounts] = useState<Record<string, number>>({})
  useEffect(() => {
    let alive = true
    supabase
      .rpc('get_reservation_no_show_counts', { p_restaurant_id: restaurantId })
      .then(({ data, error: rpcErr }) => {
        if (!alive) return
        if (rpcErr || !Array.isArray(data)) return
        const map: Record<string, number> = {}
        for (const row of data as { phone_key: string; no_show_count: number }[]) {
          if (row.phone_key) map[row.phone_key] = Number(row.no_show_count) || 0
        }
        setNoShowCounts(map)
      })
    return () => {
      alive = false
    }
    // `reservations` e dependență intenționat: un no-show nou (manual sau din
    // cron, sosit pe realtime) reîmprospătează istoricul afișat.
  }, [restaurantId, reservations])

  // Care preset de interval e activ acum — ca să evidențiem chip-ul corect
  // (patronul trebuie să vadă ce filtru e aplicat, nu doar să apese orbește).
  // Presetările se compară în fusul localului (lib/reservationRanges).
  const activeRangeKey = useMemo(() => activeRangePreset(range, timeZone, new Date()), [range, timeZone])

  // Valoarea inputului de dată e legată de range: pe preseturi (Azi/Mâine/Săptămâna)
  // se golește, ca să nu sugereze vizual că două filtre de dată sunt active simultan.
  // Ziua aleasă e ziua LOCALULUI în care începe intervalul.
  const customDateValue = useMemo(() => {
    if (activeRangeKey !== 'custom') return ''
    return isoToZonedYMD(range.from, timeZone) ?? ''
  }, [activeRangeKey, range.from, timeZone])

  const filtered = useMemo(() => {
    if (!pendingOnly) return reservations
    return reservations.filter((r) => r.status === 'pending')
  }, [reservations, pendingOnly])

  const grouped = useMemo(() => groupByDay(filtered, timeZone), [filtered, timeZone])

  const handleStatus = useCallback(
    async (id: string, status: ReservationStatus, label: string) => {
      // cancelled/no_show sunt terminale (cardul nu mai oferă niciun buton după) —
      // un singur tap le executa fără confirmare și fără cale de revenire.
      if (status === 'cancelled' || status === 'no_show') {
        const ok = await confirmDialog({
          title: status === 'cancelled' ? rv.t('confirm_cancelTitle') : rv.t('confirm_noShowTitle'),
          description: rv.t('confirm_desc'),
          confirmLabel:
            status === 'cancelled' ? rv.t('confirm_cancelLabel') : rv.t('confirm_noShowLabel'),
          cancelLabel: tc.t('cancel'),
          destructive: true,
        })
        if (!ok) return
      }
      try {
        await updateStatus(id, status)
        toast.success(label)
      } catch (e) {
        toast.error(describeStaffError(e, tc, { fallback: rv.t('err_update') }))
      }
    },
    [updateStatus, toast, rv, tc],
  )

  // Același handler, dar și reîncărcarea secțiunii de nerezolvate (rândul
  // tratat trebuie să iasă de acolo, indiferent de intervalul listei principale).
  const handleStaleStatus = useCallback(
    async (id: string, status: ReservationStatus, label: string) => {
      await handleStatus(id, status, label)
      void refetchStale()
    },
    [handleStatus, refetchStale],
  )

  return (
    <div style={{ padding: 20, color: D.t1 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'baseline',
          justifyContent: 'space-between',
          marginBottom: 20,
          flexWrap: 'wrap',
          gap: 8,
        }}
      >
        <div style={{ fontSize: 13, color: D.t2 }}>
          {reservationCountT(rv, 'count_inRange', filtered.length)}
        </div>
        {/* Rezervare la telefon / walk-in introdusă de personal (lotul C2e). */}
        {readOnly ? (
          <div style={{ fontSize: 13, color: D.t2 }}>{tc.t('resv_readOnly')}</div>
        ) : (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <AddButton onClick={() => setAddSource('phone')}>{rv.t('add_phone')}</AddButton>
            <AddButton onClick={() => setAddSource('walk_in')}>{rv.t('add_walkIn')}</AddButton>
          </div>
        )}
      </div>

      {addSource && (
        <Suspense fallback={null}>
          <StaffReservationSheet
            restaurantId={restaurantId}
            timeZone={timeZone}
            source={addSource}
            onClose={() => setAddSource(null)}
            onCreated={() => {
              setAddSource(null)
              // Realtime aduce rândul nou; refetch-ul acoperă un canal căzut.
              void refetch()
            }}
          />
        </Suspense>
      )}

      <GoogleLinkCard restaurantId={restaurantId} />

      {staleRows.length > 0 && (
        <section
          aria-label={rv.t('stale_aria')}
          style={{
            marginBottom: 16,
            border: `1px solid ${D.border}`,
            borderRadius: 12,
            background: D.s2,
          }}
        >
          <button
            onClick={() => setStaleOpen((o) => !o)}
            aria-expanded={staleOpen}
            style={{
              width: '100%',
              minHeight: 44,
              padding: '10px 14px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              background: 'transparent',
              border: 'none',
              color: D.t1,
              cursor: 'pointer',
              fontSize: 13,
              fontWeight: 600,
              textAlign: 'left',
            }}
          >
            <span>{reservationCountT(rv, 'stale_title', staleRows.length)}</span>
            <span style={{ color: D.t3, fontWeight: 500 }}>
              {staleOpen ? rv.t('stale_hide') : rv.t('stale_show')}
            </span>
          </button>
          {staleOpen && (
            <div style={{ padding: '0 14px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 12, color: D.t3 }}>{rv.t('stale_desc')}</div>
              {staleRows.map((r) => (
                <ReservationCard
                  key={r.id}
                  r={r}
                  noShowCount={0}
                  showDate
                  timeZone={timeZone}
                  readOnly={readOnly}
                  onConfirm={() => handleStaleStatus(r.id, 'confirmed', rv.t('done_confirmed'))}
                  onSeated={() => handleStaleStatus(r.id, 'seated', rv.t('done_seated'))}
                  onCancel={() => handleStaleStatus(r.id, 'cancelled', rv.t('done_cancelled'))}
                  onNoShow={() => handleStaleStatus(r.id, 'no_show', rv.t('done_noShow'))}
                  onComplete={() => handleStaleStatus(r.id, 'completed', rv.t('done_completed'))}
                />
              ))}
            </div>
          )}
        </section>
      )}

      <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
        <FilterChip onClick={setToday} active={activeRangeKey === 'today'}>
          {rv.t('filter_today')}
        </FilterChip>
        <FilterChip onClick={setTomorrow} active={activeRangeKey === 'tomorrow'}>
          {rv.t('filter_tomorrow')}
        </FilterChip>
        <FilterChip onClick={setWeek} active={activeRangeKey === 'week'}>
          {rv.t('filter_week')}
        </FilterChip>
        <input
          type="date"
          aria-label={rv.t('filter_dateAria')}
          value={customDateValue}
          onChange={(e) => {
            // Inputul dă ziua ca șir YYYY-MM-DD: intervalul ei se ia în fusul
            // localului (nu miezul nopții pe calendarul dispozitivului).
            if (/^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) setSpecificDate(e.target.value)
          }}
          style={{
            // Țintă tactilă ≥44px, aliniat cu chip-urile și butoanele.
            minHeight: 44,
            padding: '8px 12px',
            border: `1px solid ${activeRangeKey === 'custom' ? D.gold : D.border}`,
            borderRadius: 8,
            background: D.s3,
            color: D.t1,
            fontSize: 13,
            outline: 'none',
          }}
        />
        <label
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            minHeight: 44,
            padding: '8px 12px',
            border: `1px solid ${D.border}`,
            borderRadius: 8,
            background: pendingOnly ? D.s2 : D.s3,
            cursor: 'pointer',
            fontSize: 13,
            color: D.t2,
          }}
        >
          <input
            type="checkbox"
            checked={pendingOnly}
            onChange={(e) => setPendingOnly(e.target.checked)}
            style={{ margin: 0 }}
          />
          {rv.t('filter_pendingOnly')}
        </label>
        <button
          onClick={() => void refetch()}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            minHeight: 44,
            padding: '8px 12px',
            border: `1px solid ${D.border}`,
            borderRadius: 8,
            background: D.s3,
            color: D.t2,
            cursor: 'pointer',
            fontSize: 13,
          }}
        >
          <Icon name="refresh" size={15} />
          {rv.t('refresh')}
        </button>
      </div>

      {/* Pe eroare NU randăm și empty state-ul „Nicio rezervare" — mesajele ar fi
          contradictorii (hook-ul golește lista la eșec). Doar mesaj RO + retry. */}
      {error ? (
        <div
          style={{
            padding: 14,
            borderRadius: 10,
            background: 'rgba(224,85,85,0.08)',
            border: '1px solid rgba(224,85,85,0.20)',
            color: D.red,
            marginBottom: 12,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 12,
          }}
        >
          <span>{rv.t('load_error')}</span>
          <button
            onClick={() => void refetch()}
            className="pressable"
            style={{
              background: D.gold,
              color: '#000',
              border: 'none',
              borderRadius: 9,
              padding: '10px 18px',
              fontSize: 13,
              fontWeight: 700,
              cursor: 'pointer',
              minHeight: 44,
            }}
          >
            {tc.t('retry')}
          </button>
        </div>
      ) : loading ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Skeleton variant="card" />
          <Skeleton variant="card" />
        </div>
      ) : filtered.length === 0 ? (
        pendingOnly && reservations.length > 0 ? (
          // Rezervări EXISTĂ în interval — doar filtrul de status le ascunde;
          // mesajul generic ar trimite utilizatorul spre data greșită.
          <EmptyState
            icon="calendar"
            title={rv.t('empty_pendingTitle')}
            description={rv.t('empty_pendingDesc')}
          />
        ) : (
          <EmptyState
            icon="calendar"
            title={rv.t('empty_title')}
            description={rv.t('empty_desc')}
          />
        )
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
          {[...grouped.entries()].map(([dayKey, list]) => (
            <div key={dayKey}>
              <h3
                style={{
                  fontSize: 13,
                  fontWeight: 600,
                  color: D.t2,
                  letterSpacing: '0.04em',
                  textTransform: 'uppercase',
                  margin: '0 0 10px',
                }}
              >
                {formatReservationDay(list[0]!.starts_at, uiLang, timeZone)}
              </h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {list.map((r) => (
                  <ReservationCard
                    key={r.id}
                    r={r}
                    noShowCount={(() => {
                      const k = phoneKey(r.customer_phone)
                      return k ? (noShowCounts[k] ?? 0) : 0
                    })()}
                    timeZone={timeZone}
                    readOnly={readOnly}
                    onConfirm={() => handleStatus(r.id, 'confirmed', rv.t('done_confirmed'))}
                    onSeated={() => handleStatus(r.id, 'seated', rv.t('done_seated'))}
                    onCancel={() => handleStatus(r.id, 'cancelled', rv.t('done_cancelled'))}
                    onNoShow={() => handleStatus(r.id, 'no_show', rv.t('done_noShow'))}
                    onComplete={() => handleStatus(r.id, 'completed', rv.t('done_completed'))}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      <SettingsSection restaurantId={restaurantId} readOnly={readOnly} />
    </div>
  )
}

function AddButton({ children, onClick }: { children: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="pressable"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        minHeight: 44,
        padding: '8px 14px',
        border: `1px solid ${D.gold}`,
        borderRadius: 10,
        background: D.s2,
        color: D.t1,
        cursor: 'pointer',
        fontSize: 13,
        fontWeight: 600,
      }}
    >
      <Icon name="plus" size={15} />
      {children}
    </button>
  )
}

function FilterChip({
  children,
  onClick,
  active = false,
}: {
  children: string
  onClick: () => void
  active?: boolean
}) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      style={{
        // Țintă tactilă ≥44px (aliniat cu ActionButton-urile din card).
        minHeight: 44,
        padding: '8px 14px',
        // Chip-ul activ e evidențiat clar (fundal + bordură + weight), ca patronul
        // să vadă ce interval e aplicat.
        border: `1px solid ${active ? D.gold : D.border}`,
        borderRadius: 100,
        background: active ? D.s2 : D.s3,
        color: active ? D.t1 : D.t2,
        cursor: 'pointer',
        fontSize: 13,
        fontWeight: active ? 600 : 500,
      }}
    >
      {children}
    </button>
  )
}

// ── „Butonul tău Google" — linkul public /r/:slug pentru Google Business ──
// Piesa wedge-ului „Menuvia Rezervări": patronul copiază linkul și îl pune în
// Google Business Profile (Profil → Editează → Rezervări) → cine îl caută pe
// Google rezervă direct. Slug-ul se citește o dată (SELECT pe restaurants,
// RLS de membru); pe eroare cardul tace (nu blochează tab-ul).
// Fost: dedesubt, un upsell „treci pe Rezervări Automate (99 lei/lună…)" pe
// planurile fără SMS — al doilea upsell al panoului, cu numele și prețul
// planului scrise de mână. Scos în lotul P: upsell-ul e unul, pe Acasă.
function GoogleLinkCard({ restaurantId }: { restaurantId: string }) {
  // Sus, înaintea return-ului timpuriu (fără slug → nimic).
  const rv = useT(reservationsNs)
  const [slug, setSlug] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [showSteps, setShowSteps] = useState(false)

  useEffect(() => {
    let cancelled = false
    // async/await, nu .then pe builder (capcana E5b din CLAUDE.md — builderul
    // supabase-js e doar PromiseLike; lanțurile .then pică typecheck pe CI).
    async function loadSlug() {
      const { data } = await supabase
        .from('restaurants')
        .select('slug')
        .eq('id', restaurantId)
        .maybeSingle()
      if (!cancelled && data?.slug) setSlug(data.slug)
    }
    void loadSlug()
    return () => {
      cancelled = true
    }
  }, [restaurantId])

  if (!slug) return null
  const url = publicReservationUrl(window.location.origin, slug)

  return (
    <div
      style={{
        border: `1px solid ${D.border}`,
        borderRadius: 12,
        background: D.s2,
        padding: '14px 16px',
        marginBottom: 16,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <Icon name="link" size={16} color={D.gold} />
        <div style={{ fontSize: 14, fontWeight: 600, color: D.t1 }}>{rv.t('google_title')}</div>
        <code
          style={{
            fontSize: 12,
            color: D.t2,
            background: D.s3,
            borderRadius: 6,
            padding: '4px 8px',
            overflowWrap: 'anywhere',
          }}
        >
          {url}
        </code>
        <button
          onClick={() => {
            void navigator.clipboard.writeText(url).then(() => {
              setCopied(true)
              setTimeout(() => setCopied(false), 2000)
            })
          }}
          style={{
            minHeight: 36,
            padding: '6px 12px',
            border: `1px solid ${D.border}`,
            borderRadius: 8,
            background: D.s3,
            color: copied ? D.green : D.t1,
            cursor: 'pointer',
            fontSize: 12,
            fontWeight: 600,
          }}
        >
          {copied ? rv.t('google_copied') : rv.t('google_copy')}
        </button>
        <button
          onClick={() => setShowSteps((s) => !s)}
          style={{
            minHeight: 36,
            padding: '6px 12px',
            border: 'none',
            borderRadius: 8,
            background: 'transparent',
            color: D.t2,
            cursor: 'pointer',
            fontSize: 12,
          }}
        >
          {showSteps ? rv.t('google_hideSteps') : rv.t('google_showSteps')}
        </button>
      </div>
      {showSteps && (
        <ol style={{ margin: '10px 0 0', paddingLeft: 20, fontSize: 13, color: D.t2, lineHeight: 1.8 }}>
          <li>{fillNodes(rv.t('google_step1'), { site: <b>{GOOGLE_BUSINESS_HOST}</b> })}</li>
          <li>
            {fillNodes(rv.t('google_step2'), {
              edit: <b>{rv.t('google_step2Edit')}</b>,
              section: <b>{rv.t('google_step2Section')}</b>,
            })}
          </li>
          <li>{fillNodes(rv.t('google_step3'), { doc: <code>{GOOGLE_RESERVATIONS_DOC}</code> })}</li>
        </ol>
      )}
    </div>
  )
}

// Adresa și calea documentației: identice în orice limbă (nu sunt text).
const GOOGLE_BUSINESS_HOST = 'business.google.com'
const GOOGLE_RESERVATIONS_DOC = 'docs/GOOGLE_REZERVARI.md'

interface CardProps {
  r: Reservation
  noShowCount: number
  /** Afișează și ziua (secțiunea de nerezolvate nu are antet pe zile). */
  showDate?: boolean
  /** Fusul operațional al localului — ora și ziua rezervării se afișează în el. */
  timeZone: string
  /** Vizita fondatorului: cardul fără acțiuni. */
  readOnly: boolean
  onConfirm: () => void
  onSeated: () => void
  onCancel: () => void
  onNoShow: () => void
  onComplete: () => void
}

function ReservationCard({
  r,
  noShowCount,
  showDate = false,
  timeZone,
  readOnly,
  onConfirm,
  onSeated,
  onCancel,
  onNoShow,
  onComplete,
}: CardProps) {
  // Namespace-ul filei (deja încărcat de ReservationsTab): nicio suspendare.
  const rv = useT(reservationsNs)
  const tc = useT(commonNs)
  const { lang: uiLang } = useUiLang()
  const status = STATUS_COLOR[r.status]
  return (
    <div
      style={{
        padding: 14,
        border: `1px solid ${D.border}`,
        borderRadius: 12,
        background: D.s2,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          marginBottom: 8,
          flexWrap: 'wrap',
        }}
      >
        <div
          style={{
            fontFamily: 'Fraunces, Georgia, serif',
            fontSize: 22,
            fontWeight: 600,
            color: D.t1,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {formatReservationTime(r.starts_at, uiLang, timeZone)}
        </div>
        {showDate && (
          <div style={{ fontSize: 12, color: D.t2 }}>{formatReservationDay(r.starts_at, uiLang, timeZone)}</div>
        )}
        <div style={{ fontSize: 14, color: D.t1, fontWeight: 500 }}>{r.customer_name}</div>
        {/* Badge de risc (mig 234): clientul are no-show-uri în istoric — staff-ul
            poate suna să reconfirme. Doar pe rezervările încă ne-terminale. */}
        {noShowCount > 0 && (r.status === 'pending' || r.status === 'confirmed') && (
          <span
            title={rv.tp('noShow_title', noShowCount)}
            style={{
              padding: '3px 8px',
              borderRadius: 100,
              background: 'rgba(224,85,85,0.10)',
              color: D.red,
              fontSize: 11,
              fontWeight: 600,
              whiteSpace: 'nowrap',
            }}
          >
            {rv.tp('noShow_badge', noShowCount)}
          </span>
        )}
        <div style={{ fontSize: 13, color: D.t2 }}>
          · {reservationCountT(rv, 'party', r.party_size)}
        </div>
        {r.table && (
          <div style={{ fontSize: 12, color: D.t2 }}>
            · {r.table.name}
            {r.table.zone ? ' (' + r.table.zone + ')' : ''}
          </div>
        )}
        {/* Preferința clientului din widgetul public — vizibilă cât timp nu e
            deja acoperită de zona mesei alocate, ca să nu fie așezat greșit. */}
        {r.requested_zone && r.table?.zone !== r.requested_zone && (
          <div style={{ fontSize: 12, color: D.t2 }}>
            · {rv.t('zone_requested', { zone: r.requested_zone })}
          </div>
        )}
        <div
          style={{
            marginLeft: 'auto',
            padding: '4px 10px',
            borderRadius: 100,
            background: status.bg,
            color: status.fg,
            fontSize: 11,
            fontWeight: 600,
            letterSpacing: '0.04em',
            textTransform: 'uppercase',
          }}
        >
          {reservationStatusLabel(tc, r.status)}
        </div>
      </div>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 14,
          fontSize: 12,
          color: D.t2,
          marginBottom: 10,
        }}
      >
        {/* Santinela „fără telefon” (mig 340) și pseudonimizarea (280) n-au
            cifre: nu se randează ca `tel:` (ar suna la „—”). */}
        {isDialablePhone(r.customer_phone) ? (
          <a
            href={'tel:' + r.customer_phone}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              color: D.t2,
              textDecoration: 'none',
              // flexWrap mută doar item-uri ÎNTREGI pe rândul următor; valorile
              // lungi neîntrerupte (email) au nevoie și de break la nivel de item.
              overflowWrap: 'anywhere',
              minWidth: 0,
            }}
          >
            <Icon name="phone" size={13} />
            {r.customer_phone}
          </a>
        ) : (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: D.t3 }}>
            <Icon name="phone" size={13} />
            {isNoPhone(r.customer_phone) ? rv.t('noPhone') : r.customer_phone}
          </span>
        )}
        {r.customer_email && (
          <a
            href={'mailto:' + r.customer_email}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              color: D.t2,
              textDecoration: 'none',
              overflowWrap: 'anywhere',
              minWidth: 0,
            }}
          >
            <Icon name="mail" size={13} />
            {r.customer_email}
          </a>
        )}
        <span style={{ color: D.t3, fontFamily: 'monospace' }}>{r.confirmation_code}</span>
      </div>
      {r.special_requests && (
        <div
          style={{
            fontSize: 13,
            color: D.t2,
            fontStyle: 'italic',
            padding: '8px 10px',
            background: D.s3,
            borderRadius: 8,
            marginBottom: 10,
          }}
        >
          {rv.t('special', { text: r.special_requests })}
        </div>
      )}
      {!readOnly && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {r.status === 'pending' && (
            <ActionButton onClick={onConfirm}>{rv.t('act_confirm')}</ActionButton>
          )}
          {(r.status === 'pending' || r.status === 'confirmed') && (
            <ActionButton onClick={onSeated}>{rv.t('act_seat')}</ActionButton>
          )}
          {r.status === 'seated' && (
            <ActionButton onClick={onComplete}>{rv.t('act_complete')}</ActionButton>
          )}
          {r.status === 'confirmed' && (
            <ActionButton onClick={onNoShow} danger>
              {rv.t('act_noShow')}
            </ActionButton>
          )}
          {r.status !== 'cancelled' &&
            r.status !== 'completed' &&
            r.status !== 'no_show' &&
            r.status !== 'expired' && (
            <ActionButton onClick={onCancel} danger>
              {rv.t('act_cancel')}
            </ActionButton>
          )}
        </div>
      )}
    </div>
  )
}

function ActionButton({
  children,
  onClick,
  danger,
}: {
  children: string
  onClick: () => void
  danger?: boolean
}) {
  return (
    <button
      onClick={onClick}
      className="pressable"
      style={{
        // Touch target ≥44px (butoanele de tranziție se apasă din picioare, pe telefon).
        padding: '10px 16px',
        minHeight: 44,
        border: `1px solid ${danger ? 'rgba(224,85,85,0.30)' : D.border}`,
        borderRadius: 10,
        background: danger ? 'rgba(224,85,85,0.08)' : D.s3,
        color: danger ? D.red : D.t1,
        cursor: 'pointer',
        fontSize: 13,
        fontWeight: 600,
      }}
    >
      {children}
    </button>
  )
}

// ── Settings section (collapsible) ───────────────────────────
function SettingsSection({ restaurantId, readOnly }: { restaurantId: string; readOnly: boolean }) {
  // Sus, înaintea return-urilor timpurii (încărcare / eroare).
  const rv = useT(reservationsNs)
  const tc = useT(commonNs)
  const { settings, loading, error, save, refetch } = useReservationSettings(restaurantId)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<Partial<ReservationSettings>>({})
  const [saving, setSaving] = useState(false)
  const toast = useToast()

  const merged: ReservationSettings | null = useMemo(() => {
    if (!settings) return null
    return { ...settings, ...draft }
  }, [settings, draft])

  const onSave = useCallback(async () => {
    if (!merged) return
    setSaving(true)
    try {
      await save(draft)
      setDraft({})
      toast.success(rv.t('settings_saved'))
    } catch (e) {
      toast.error(describeStaffError(e, tc, { fallback: rv.t('settings_saveError') }))
    } finally {
      setSaving(false)
    }
  }, [save, draft, merged, toast, rv, tc])

  if (loading) {
    return (
      <div style={{ marginTop: 32 }}>
        <Skeleton variant="card" />
      </div>
    )
  }
  // Fără această ramură, o eroare de fetch (RLS block / blip de rețea / rând lipsă
  // pe `.single()`) lăsa `merged=null` → skeleton la infinit, tăcut. Acum: mesaj + retry.
  if (error || !merged) {
    return (
      <div
        style={{
          marginTop: 32,
          padding: 20,
          border: `1px solid ${D.border}`,
          borderRadius: 12,
          background: D.s2,
          color: D.t2,
          textAlign: 'center',
        }}
      >
        <div style={{ marginBottom: 12 }}>{rv.t('settings_loadError')}</div>
        <button
          onClick={() => void refetch()}
          className="pressable"
          style={{
            background: D.gold,
            color: '#000',
            border: 'none',
            borderRadius: 9,
            padding: '10px 18px',
            fontSize: '0.82rem',
            fontWeight: 700,
            cursor: 'pointer',
            minHeight: 44,
          }}
        >
          {tc.t('retry')}
        </button>
      </div>
    )
  }

  return (
    <div
      style={{
        marginTop: 32,
        border: `1px solid ${D.border}`,
        borderRadius: 12,
        background: D.s2,
      }}
    >
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        style={{
          width: '100%',
          padding: '14px 16px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          background: 'transparent',
          border: 'none',
          color: D.t1,
          cursor: 'pointer',
          fontSize: 14,
          fontWeight: 600,
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <Icon name="settings" size={16} />
          {rv.t('settings_title')}
        </span>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={16} color={D.t2} />
      </button>
      {open && (
        <fieldset
          disabled={readOnly}
          style={{
            border: 'none',
            margin: 0,
            minWidth: 0,
            padding: '0 16px 18px',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: 14,
          }}
        >
          <SettingField label={rv.t('set_open')}>
            <input
              type="time"
              value={merged.open_time?.slice(0, 5) ?? ''}
              onChange={(e) => setDraft((d) => ({ ...d, open_time: e.target.value }))}
              style={settingsInputStyle}
            />
          </SettingField>
          <SettingField label={rv.t('set_close')}>
            <input
              type="time"
              value={merged.close_time?.slice(0, 5) ?? ''}
              onChange={(e) => setDraft((d) => ({ ...d, close_time: e.target.value }))}
              style={settingsInputStyle}
            />
          </SettingField>
          <SettingField label={rv.t('set_slot')}>
            <select
              value={merged.slot_interval}
              onChange={(e) => setDraft((d) => ({ ...d, slot_interval: Number(e.target.value) }))}
              style={settingsInputStyle}
            >
              <option value={15}>{rv.t('set_minutes', { n: 15 })}</option>
              <option value={30}>{rv.t('set_minutes', { n: 30 })}</option>
              <option value={60}>{rv.t('set_minutes', { n: 60 })}</option>
            </select>
          </SettingField>
          <SettingField label={rv.t('set_duration')}>
            <select
              value={merged.reservation_duration}
              onChange={(e) =>
                setDraft((d) => ({ ...d, reservation_duration: Number(e.target.value) }))
              }
              style={settingsInputStyle}
            >
              <option value={60}>60</option>
              <option value={90}>90</option>
              <option value={120}>120</option>
              <option value={180}>180</option>
            </select>
          </SettingField>
          <SettingField label={rv.t('set_minAdvance')}>
            <input
              type="number"
              min={0}
              max={72}
              value={merged.min_advance_hours}
              onChange={(e) =>
                setDraft((d) => ({ ...d, min_advance_hours: Number(e.target.value) }))
              }
              style={settingsInputStyle}
            />
          </SettingField>
          <SettingField label={rv.t('set_maxAdvance')}>
            <input
              type="number"
              min={1}
              max={90}
              value={merged.max_advance_days}
              onChange={(e) =>
                setDraft((d) => ({ ...d, max_advance_days: Number(e.target.value) }))
              }
              style={settingsInputStyle}
            />
          </SettingField>
          <SettingField label={rv.t('set_maxParty')}>
            <input
              type="number"
              min={1}
              max={50}
              value={merged.max_party_size}
              onChange={(e) => setDraft((d) => ({ ...d, max_party_size: Number(e.target.value) }))}
              style={settingsInputStyle}
            />
          </SettingField>
          <SettingField label={rv.t('set_reminder')}>
            <select
              value={merged.reminder_hours_before}
              onChange={(e) =>
                setDraft((d) => ({ ...d, reminder_hours_before: Number(e.target.value) }))
              }
              style={settingsInputStyle}
            >
              <option value={0}>{rv.t('set_reminderNone')}</option>
              <option value={6}>{rv.t('set_hours', { n: 6 })}</option>
              <option value={12}>{rv.t('set_hours', { n: 12 })}</option>
              <option value={24}>{rv.t('set_hours', { n: 24 })}</option>
              <option value={48}>{rv.t('set_hours', { n: 48 })}</option>
            </select>
          </SettingField>
          <SettingField label={rv.t('set_autoConfirm')}>
            <label
              style={{
                display: 'inline-flex',
                gap: 8,
                alignItems: 'center',
                color: D.t1,
                fontSize: 13,
              }}
            >
              <input
                type="checkbox"
                checked={merged.auto_confirm}
                onChange={(e) => setDraft((d) => ({ ...d, auto_confirm: e.target.checked }))}
              />
              {merged.auto_confirm ? rv.t('set_on') : rv.t('set_off')}
            </label>
          </SettingField>
          {!readOnly && (
            <div style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'flex-end' }}>
              <button
                onClick={() => void onSave()}
                disabled={saving || Object.keys(draft).length === 0}
                style={{
                  padding: '10px 18px',
                  // Țintă tactilă ≥44px, ca restul butoanelor din tab.
                  minHeight: 44,
                  background: D.gold,
                  color: '#000',
                  border: 'none',
                  borderRadius: 10,
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: saving ? 'wait' : 'pointer',
                  opacity: Object.keys(draft).length === 0 ? 0.5 : 1,
                }}
              >
                {saving ? rv.t('saving') : rv.t('save_settings')}
              </button>
            </div>
          )}
        </fieldset>
      )}
    </div>
  )
}

const settingsInputStyle: CSSProperties = {
  width: '100%',
  // Țintă tactilă ≥44px și pe inputurile/select-urile din setări.
  minHeight: 44,
  padding: '8px 10px',
  border: `1px solid ${D.border}`,
  borderRadius: 8,
  background: D.s3,
  color: D.t1,
  fontSize: 13,
  outline: 'none',
  boxSizing: 'border-box',
}

function SettingField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div
        style={{
          fontSize: 11,
          letterSpacing: '0.06em',
          fontWeight: 600,
          color: D.t2,
          marginBottom: 6,
          textTransform: 'uppercase',
        }}
      >
        {label}
      </div>
      {children}
    </div>
  )
}
