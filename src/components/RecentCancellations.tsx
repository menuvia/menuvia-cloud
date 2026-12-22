// =============================================================
// Menuvia — src/components/RecentCancellations.tsx
// „Anulate recent” pe ecranele personalului (Ospătar + Bucătărie), mig 342.
// Decizia fondatorului: ospătarul poate anula, bucătăria nu — dar bucătăriei îi
// dispare cardul de sub mâini, deci TOATĂ lumea trebuie să vadă CINE a anulat
// și de ce („Anulată de Ion · clientul a plecat”).
//
// TRISTATE, ca BridgeOfflineBanner: cât lista e necunoscută (se încarcă / RPC
// picat / bază fără 342) nu se randează NIMIC — un „0 anulări” fals ar minți.
// Se reîncarcă la `refreshKey` (lista de comenzi deschise s-a schimbat: o
// anulare scoate comanda din ea) și la fiecare minut.
// =============================================================

import { useEffect, useState, type CSSProperties } from 'react'
import { D } from '../lib/constants'
import { formatTimeInZone } from '../lib/dates'
import {
  describeCanceller,
  fetchRecentCancellations,
  type RecentCancellation,
} from '../lib/cancellations'
import { useT } from '../i18n/useT'
import { ordersNs } from '../i18n/ns/orders'

const REFRESH_MS = 60_000

interface Props {
  restaurantId: string
  /** Se schimbă când lista de comenzi deschise se schimbă → reîncărcare. */
  refreshKey?: string
  /** Fusul operațional al localului (ora anulării). */
  timeZone?: string
  /** Așezarea în pagină (marginile), peste stilul implicit. */
  style?: CSSProperties
}

/** Panoul „Anulate recent”: cine a anulat, când și de ce; nimic cât lista e necunoscută. */
export default function RecentCancellations({ restaurantId, refreshKey = '', timeZone, style }: Props) {
  const { t, fmt } = useT(ordersNs)
  const [rows, setRows] = useState<RecentCancellation[] | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    let alive = true
    // Poll-urile din setInterval se pot suprapune (o cerere lentă > 1 min):
    // fiecare primește un număr de ordine și se aplică DOAR dacă e mai nouă
    // decât ultima aplicată — altfel un răspuns vechi ar readuce o anulare
    // ieșită deja din fereastră. „Mai nouă decât ultima APLICATĂ”, nu „ultima
    // trimisă”: dacă cererea nouă pică, cea veche rămâne cea mai bună știre.
    let issued = 0
    let applied = 0
    const load = (): void => {
      const seq = ++issued
      fetchRecentCancellations(restaurantId)
        .then((r) => {
          if (!alive || seq < applied) return
          applied = seq
          setRows(r)
        })
        .catch(() => {
          // Necunoscut ≠ gol: păstrăm ultima listă cunoscută; la prima
          // încărcare rămâne null → panoul nu apare.
        })
    }
    load()
    const id = setInterval(load, REFRESH_MS)
    return () => {
      alive = false
      clearInterval(id)
    }
  }, [restaurantId, refreshKey])

  // La schimbarea localului lista veche nu aparține noului restaurant.
  useEffect(() => {
    setRows(null)
    setOpen(false)
  }, [restaurantId])

  if (rows == null || rows.length === 0) return null

  return (
    <section
      aria-label={t('recentCancel_title', { count: rows.length })}
      style={{
        // D.red e `var(--color-danger, …)`: un sufix hex lipit de el dă CSS
        // invalid (panoul își pierdea fundalul și conturul) → tokenii compleți.
        background: D.redA,
        border: `1px solid ${D.redBorder}`,
        borderRadius: 10,
        padding: '8px 12px',
        marginBottom: 12,
        ...style,
      }}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        style={{
          width: '100%',
          minHeight: 36,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          background: 'transparent',
          border: 'none',
          color: D.red,
          fontFamily: 'DM Sans, sans-serif',
          fontSize: 13,
          fontWeight: 700,
          cursor: 'pointer',
          padding: 0,
        }}
      >
        <span>{t('recentCancel_title', { count: rows.length })}</span>
        <span aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <ul style={{ listStyle: 'none', margin: '6px 0 0', padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {rows.map((r) => {
            const who = describeCanceller(r)
            const byText =
              who.kind === 'named'
                ? t('recentCancel_by', { name: who.name })
                : who.kind === 'auto'
                  ? t('recentCancel_byAuto')
                  : who.kind === 'unknown'
                    ? t('recentCancel_byUnknown')
                    : t('recentCancel_byUnnamed')
            const reason = (r.cancel_reason ?? '').trim()
            return (
              <li key={r.order_id} style={{ fontSize: 12, color: D.t2, lineHeight: 1.45 }}>
                <div style={{ color: D.t1, fontWeight: 600 }}>
                  {t('recentCancel_head', {
                    id: r.order_id.slice(-6).toUpperCase(),
                    table: r.table_name ? t('tableLabel', { table: r.table_name }) : t('noTable'),
                    amount: fmt.amount(r.total),
                    time: formatTimeInZone(r.cancelled_at, timeZone),
                  })}
                </div>
                <div data-testid="recent-cancel-by">
                  {reason ? t('recentCancel_byReason', { by: byText, reason }) : byText}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
