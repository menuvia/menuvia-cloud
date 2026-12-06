// ─────────────────────────────────────────────────────────────
// BridgeTab — Management casă de marcat (FiscalNet integration)
//
// Permite:
//   • Înregistrare device bridge (generează device_secret)
//   • Vizualizare status device (online/offline/error + last seen)
//   • Listă bonuri pending/sent/success/error/cancelled cu retry/cancel
//   • Mapare grupe TVA → grupe FiscalNet (1-5)
//
// Bridge-ul local (Node.js + tray icon Windows) folosește device_secret
// ca să se autentifice la RPC-urile bridge_* din migration 030.
// ─────────────────────────────────────────────────────────────
import { useState, useEffect, useCallback, useRef } from 'react'
import { D } from '../lib/constants'
import { supabase } from '../lib/supabase'
import { confirm as confirmDialog } from './ui/confirm'
import { FISCAL_CONFIRM } from '../lib/fiscalScreens'
import { InlineSpinner } from './PageLoader'
import { Icon } from './ui/Icon'
import { EmptyState } from './ui/EmptyState'
import { receiptStatsForRomaniaDay } from '../lib/receiptStats'
import { usePollWhileVisible } from '../hooks/usePollWhileVisible'
import { toUserMessage, zeroRowsAsDenied } from '../lib/userMessages'
import {
  KITCHEN_TICKET_COLUMNS,
  KITCHEN_TICKET_COLUMNS_LEGACY,
  canRetryKitchenTicket,
  kitchenTicketRefusal,
} from '../lib/kitchenTickets'

// Coloanele EXPLICITE pe care ecranul le afișează (perf-staff-5). Înainte
// `select('*')` aducea, la fiecare 15 s, `device_secret` (cheia cu care
// bridge-ul se autentifică la RPC-urile bridge_* — nu are ce căuta în memoria
// unei file de browser care nu-l arată) și payload-urile FiscalNet / ESC-POS
// ale celor 100 de bonuri + 50 de tichete, pe care ecranul nu le randează.
// Secretul se vede O SINGURĂ dată, din răspunsul lui bridge_register.
const DEVICE_COLUMNS =
  'id,name,status,last_seen_at,fiscalnet_brand,fiscalnet_model,prints_kitchen_receipts'
const RECEIPT_COLUMNS =
  'id,order_id,status,bon_number,error_code,error_info,retry_count,total_snapshot,created_at'
const VAT_COLUMNS = 'vat_group,rate_percent,label,fiscalnet_group'
// Ritmul „live" (status casă, bonuri, tichete) — DOAR cu fila vizibilă.
const LIVE_POLL_MS = 15_000

interface BridgeDevice {
  id: string
  name: string
  status: 'online' | 'offline' | 'error'
  last_seen_at: string | null
  fiscalnet_brand: string | null
  fiscalnet_model: string | null
  prints_kitchen_receipts: boolean
}

interface PendingReceipt {
  id: string
  order_id: string
  status: 'pending' | 'sent' | 'success' | 'error' | 'cancelled'
  bon_number: string | null
  error_code: string | null
  error_info: string | null
  retry_count: number
  total_snapshot: number
  created_at: string
}

interface VatRateRow {
  vat_group: number
  rate_percent: number
  label: string
  fiscalnet_group: number
}

interface Props {
  restaurantId: string
  // false pe tier 2 (mig 227): secțiunile FISCALE (bonuri, mapare TVA, stats)
  // se ascund; rămân device-urile + tichetele de bucătărie.
  fiscalEnabled: boolean
}

// Tichet de bucătărie (mig 227) — oglinda lui PendingReceipt, fără câmpurile
// fiscale (bon_number/total_snapshot), plus is_reprint. Fără payload-ul ESC/POS:
// e treaba bridge-ului, ecranul nu-l afișează.
interface KitchenTicket {
  id: string
  order_id: string
  status: 'pending' | 'sent' | 'success' | 'error' | 'cancelled'
  error_code: string | null
  retry_count: number
  is_reprint: boolean
  created_at: string
  // mig 333: tichetul ANULAT + statusul comenzii (decid „Reîncearcă”).
  is_cancellation?: boolean | null
  order?: { status?: string | null } | null
}

// ── Style tokens ──────────────────────────────────────────────
const card: React.CSSProperties = {
  background: D.s1,
  border: `1px solid ${D.border}`,
  borderRadius: 12,
  padding: 20,
  marginBottom: 16,
}
const h2: React.CSSProperties = {
  fontSize: '1.05rem',
  fontWeight: 600,
  color: D.t1,
  margin: '0 0 14px',
  fontFamily: 'Fraunces,serif',
}
const inp: React.CSSProperties = {
  width: '100%',
  background: D.s3,
  border: `1px solid ${D.border}`,
  borderRadius: 9,
  padding: '10px 12px',
  fontSize: '0.88rem',
  color: D.t1,
  outline: 'none',
  height: 40,
  fontFamily: 'DM Sans,sans-serif',
  boxSizing: 'border-box',
}
const btn = (extra: React.CSSProperties = {}): React.CSSProperties => ({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  padding: '0 14px',
  height: 38,
  borderRadius: 9,
  fontSize: '0.85rem',
  fontWeight: 500,
  border: 'none',
  cursor: 'pointer',
  fontFamily: 'DM Sans,sans-serif',
  ...extra,
})
const lbl: React.CSSProperties = {
  fontSize: '0.72rem',
  color: D.t2,
  textTransform: 'uppercase',
  letterSpacing: '0.05em',
  marginBottom: 6,
  fontWeight: 500,
}

// ── Status helpers ────────────────────────────────────────────
const DEVICE_STATUS: Record<BridgeDevice['status'], { label: string; color: string; bg: string }> =
  {
    online: { label: '● Online', color: D.green, bg: D.greenA },
    offline: { label: '○ Offline', color: D.t2, bg: D.s3 },
    error: { label: '⚠ Eroare', color: D.red, bg: D.redA },
  }

const RECEIPT_STATUS: Record<
  PendingReceipt['status'],
  { label: string; color: string; bg: string }
> = {
  pending: { label: 'În așteptare', color: D.amber, bg: 'rgba(232,160,32,0.12)' },
  sent: { label: 'Trimis la casă', color: D.goldL, bg: D.goldA },
  success: { label: '✓ Tipărit', color: D.green, bg: D.greenA },
  error: { label: '✗ Eroare', color: D.red, bg: D.redA },
  cancelled: { label: 'Anulat', color: D.t3, bg: D.s2 },
}

function relativeTime(iso: string | null): string {
  if (!iso) return 'niciodată'
  const diff = Date.now() - new Date(iso).getTime()
  if (diff < 60_000) return 'acum'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} min`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} h`
  return `${Math.floor(diff / 86_400_000)} zile`
}

function ronFmt(n: number): string {
  return n.toFixed(2).replace('.', ',') + ' RON'
}

// ── Main component ────────────────────────────────────────────
export default function BridgeTab({ restaurantId, fiscalEnabled }: Props) {
  const [devices, setDevices] = useState<BridgeDevice[]>([])
  const [receipts, setReceipts] = useState<PendingReceipt[]>([])
  const [tickets, setTickets] = useState<KitchenTicket[]>([])
  const [vatRates, setVatRates] = useState<VatRateRow[]>([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState<string | null>(null)

  // Register modal
  const [showRegister, setShowRegister] = useState(false)
  // Numele implicit al device-ului urmează planul: casa de marcat pe planul cu
  // bon, PC-ul imprimantei din bucătărie altfel (lotul P).
  const defaultRegName = fiscalEnabled ? 'Casa de marcat principală' : 'PC bucătărie'
  const [regName, setRegName] = useState(defaultRegName)
  const [regBrand, setRegBrand] = useState('datecs')
  const [regModel, setRegModel] = useState('')
  const [regBusy, setRegBusy] = useState(false)
  const [newSecret, setNewSecret] = useState<{ deviceId: string; secret: string } | null>(null)
  const [copiedKey, setCopiedKey] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)

  // VAT mapping editor
  const [showVatMap, setShowVatMap] = useState(false)
  const [vatEdits, setVatEdits] = useState<Record<number, number>>({})
  const [vatBusy, setVatBusy] = useState(false)

  // Filter
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'error' | 'done'>('active')
  // mig 277: bon cu eșec AMBIGUU (POSIBIL DUPLICAT) pe care adminul l-a GĂSIT pe
  // bandă → înregistrează numărul (bridge_force_resolve_stuck pe error+marker).
  const [printedFor, setPrintedFor] = useState<PendingReceipt | null>(null)
  const [printedBon, setPrintedBon] = useState('')
  const [printedBusy, setPrintedBusy] = useState(false)
  const [printedErr, setPrintedErr] = useState<string | null>(null)

  // Guard de secvență: la schimbarea restaurantului, un răspuns vechi nu trebuie
  // să afișeze device-urile/bonurile altui restaurant.
  const loadSeqRef = useRef(0)
  // Maparea TVA cerută (montare / după salvare) și încă NEAPLICATĂ. Guard-ul de
  // secvență de mai sus ARUNCĂ răspunsul unei încărcări depășite — iar cea care
  // o depășește e, de regulă, una live (revenirea în filă chiar în timpul
  // încărcării inițiale, sau tick-ul de 15 s în timpul reîncărcării de după
  // salvare). Fără acest flag cotele nu se mai citeau până la remontare:
  // modalul „Mapare TVA" spunea fals „Nu ai cote TVA configurate încă" sau
  // arăta maparea DINAINTEA salvării. La fel după o citire de cote eșuată.
  // Cât e true, ORICE încărcare (și cea live) cere și cotele.
  const configPendingRef = useRef(true)
  // `withConfig` = și maparea TVA (configurare, nu stare live): se citește la
  // montare și după salvarea mapării, NU la fiecare 15 s. Pe tier 2 (fără
  // fiscal) bonurile și cotele nici nu se cer — secțiunile lor sunt ascunse.
  const load = useCallback(
    async (opts: { withConfig?: boolean } = {}) => {
      if (opts.withConfig === true) configPendingRef.current = true
      const withConfig = configPendingRef.current
      const seq = ++loadSeqRef.current
      setLoading(true)
      setErr(null)
      try {
        const [dRes, tRes, rRes, vRes] = await Promise.all([
          supabase
            .from('bridge_devices')
            .select(DEVICE_COLUMNS)
            .eq('restaurant_id', restaurantId)
            .order('created_at'),
          supabase
            .from('kitchen_tickets')
            .select(KITCHEN_TICKET_COLUMNS)
            .eq('restaurant_id', restaurantId)
            .order('created_at', { ascending: false })
            .limit(50),
          fiscalEnabled
            ? supabase
                .from('pending_receipts')
                .select(RECEIPT_COLUMNS)
                .eq('restaurant_id', restaurantId)
                .order('created_at', { ascending: false })
                .limit(100)
            : null,
          fiscalEnabled && withConfig
            ? supabase
                .from('vat_rates')
                .select(VAT_COLUMNS)
                .eq('restaurant_id', restaurantId)
                .order('vat_group')
            : null,
        ])
        if (seq !== loadSeqRef.current) return
        if (dRes.error) throw dRes.error
        if (rRes?.error) throw rRes.error
        if (vRes?.error) throw vRes.error
        // Tichetele sunt tolerante la absența migrației 227 (tabel inexistent
        // pe un DB vechi) — nu blocăm tab-ul fiscal pentru asta.
        setDevices((dRes.data || []) as BridgeDevice[])
        setReceipts(rRes ? ((rRes.data || []) as PendingReceipt[]) : [])
        if (vRes) {
          setVatRates((vRes.data || []) as VatRateRow[])
          configPendingRef.current = false
        }
        // Bază fără mig 333 (coloana is_cancellation lipsește) → lista veche,
        // nu o listă goală.
        let ticketRes: { data: unknown; error: unknown } = tRes
        if (tRes.error) {
          ticketRes = await supabase
            .from('kitchen_tickets')
            .select(KITCHEN_TICKET_COLUMNS_LEGACY)
            .eq('restaurant_id', restaurantId)
            .order('created_at', { ascending: false })
            .limit(50)
          if (seq !== loadSeqRef.current) return
        }
        setTickets(ticketRes.error ? [] : ((ticketRes.data || []) as KitchenTicket[]))
      } catch (e) {
        if (seq === loadSeqRef.current)
          setErr(toUserMessage(e, 'Eroare la încărcare'))
      } finally {
        if (seq === loadSeqRef.current) setLoading(false)
      }
    },
    [restaurantId, fiscalEnabled],
  )

  useEffect(() => {
    void load({ withConfig: true })
  }, [load])

  // Status live (casă, bonuri, tichete) la 15 s, DOAR cu fila vizibilă; la
  // revenirea în filă se citește imediat (usePollWhileVisible, perf-staff-6).
  usePollWhileVisible(() => void load(), LIVE_POLL_MS)

  async function handleRegister() {
    if (!regName.trim()) return
    setRegBusy(true)
    try {
      const { data, error } = await supabase.rpc('bridge_register', {
        p_restaurant_id: restaurantId,
        p_name: regName.trim(),
        // Pe tier 2 (fără fiscal) device-ul e doar pentru imprimanta de
        // bucătărie — câmpurile FiscalNet rămân goale.
        p_fiscalnet_brand: fiscalEnabled ? regBrand || null : null,
        p_fiscalnet_model: fiscalEnabled ? regModel.trim() || null : null,
      })
      if (error) throw error
      const row = Array.isArray(data) && data.length ? data[0] : null
      if (row) {
        setNewSecret({ deviceId: row.device_id, secret: row.device_secret })
        if (!fiscalEnabled) {
          // Pe tier 2 device-ul există DOAR pentru tichete de bucătărie —
          // activăm implicit tipărirea (best-effort, toggle-ul rămâne la vedere).
          await supabase
            .from('bridge_devices')
            .update({ prints_kitchen_receipts: true })
            .eq('id', row.device_id)
        }
      }
      await load()
    } catch (e) {
      setErr(toUserMessage(e, 'Eroare la înregistrare'))
    } finally {
      setRegBusy(false)
    }
  }

  async function handleDeleteDevice(id: string) {
    const ok = await confirmDialog({
      title: 'Ștergi acest dispozitiv?',
      description: fiscalEnabled
        ? 'Bridge-ul instalat nu va mai putea trimite bonuri.'
        : 'Bridge-ul instalat nu va mai putea tipări tichetele din bucătărie.',
      confirmLabel: 'Șterge dispozitivul',
      ...FISCAL_CONFIRM,
      destructive: true,
    })
    if (!ok) return
    try {
      // 0 rânduri șterse = refuz RLS tăcut; îl spunem, nu reîncărcăm „ca șters".
      const denied = zeroRowsAsDenied(
        await supabase.from('bridge_devices').delete().eq('id', id).select('id'),
      )
      if (denied) {
        setErr(toUserMessage(denied, 'Eroare la ștergere'))
        return
      }
      await load()
    } catch (e) {
      setErr(toUserMessage(e, 'Eroare la ștergere'))
    }
  }

  /** Retrimite un bon error/cancelled; pe marker AMBIGUU cere confirmarea benzii și trimite ack-ul serverului (mig 270). */
  async function handleRetry(id: string, errorInfo?: string | null) {
    // Eșec AMBIGUU (marker scris de bridge/lib/fiscalnet.js): bonul POATE fi
    // deja tipărit (timeout după predarea către driver / abort după POST).
    // Retrimiterea oarbă = bon fiscal DUBLU real (bandă + raport Z + ANAF) —
    // cerem verificarea umană a benzii, oglinda politicii Oblio din mig 218.
    // mig 270: gate-ul e și SERVER-side — RPC-ul respinge retry-ul peste marker
    // fără `p_ack_ambiguous: true` (hint ambiguous_receipt). Dialogul de aici
    // e confirmarea umană; ack-ul spune serverului că banda a fost verificată.
    // PREFIX, nu substring — exact predicatul serverului (`like 'POSIBIL DUPLICAT%'`).
    const ambiguous = Boolean(errorInfo && errorInfo.startsWith('POSIBIL DUPLICAT'))
    if (ambiguous) {
      const ok = await confirmDialog({
        title: 'Posibil bon deja tipărit!',
        description:
          'Confirmarea de la casă s-a pierdut DUPĂ trimitere — bonul poate fi deja pe bandă. ' +
          'Verifică fizic banda casei (sau raportul X) înainte de retrimitere: dacă bonul există, ' +
          'anulează-l pe acesta în loc să-l retrimiți, altfel emiți un bon fiscal DUBLU.',
        confirmLabel: 'Am verificat banda — retrimite',
        ...FISCAL_CONFIRM,
        destructive: true,
      })
      if (!ok) return
    }
    try {
      const { error } = await supabase.rpc(
        'bridge_retry_receipt',
        ambiguous ? { p_receipt_id: id, p_ack_ambiguous: true } : { p_receipt_id: id },
      )
      if (error) {
        if (error.hint === 'ambiguous_receipt') {
          throw new Error(
            'Serverul a refuzat retrimiterea: bonul are un eșec ambiguu și poate fi deja tipărit. Verifică banda casei și confirmă explicit.',
          )
        }
        throw new Error(error.message || 'Eroare la retrimitere')
      }
      await load()
    } catch (e) {
      setErr(toUserMessage(e, 'Eroare la retrimitere'))
    }
  }

  /** Deschide dialogul „Bonul a ieșit” pentru un bon cu marker ambiguu (mig 277). */
  function openPrinted(r: PendingReceipt) {
    setPrintedFor(r)
    setPrintedBon('')
    setPrintedErr(null)
  }

  /** Bon AMBIGUU găsit TIPĂRIT pe bandă: scrie numărul lui ca success (cu audit), fără să-l retrimită. */
  async function handleVerifiedPrinted() {
    if (!printedFor) return
    const bon = printedBon.trim()
    if (!bon) return
    setPrintedBusy(true)
    setPrintedErr(null)
    try {
      const { error } = await supabase.rpc('bridge_force_resolve_stuck', {
        p_receipt_id: printedFor.id,
        p_was_printed: true,
        p_bon_number: bon,
      })
      if (error) {
        // Refuzul serverului cu textul lui (already_resolved / not_resolvable / role_insufficient).
        setPrintedErr(toUserMessage(error, 'Eroare la înregistrarea bonului'))
        return
      }
      setPrintedFor(null)
      await load()
    } catch (e) {
      setPrintedErr(toUserMessage(e, 'Eroare la înregistrarea bonului'))
    } finally {
      setPrintedBusy(false)
    }
  }

  async function handleCancel(id: string) {
    const ok = await confirmDialog({
      title: 'Anulezi acest bon?',
      description: 'Nu va mai fi trimis la casă.',
      confirmLabel: 'Anulează bon',
      ...FISCAL_CONFIRM,
      destructive: true,
    })
    if (!ok) return
    try {
      const { error } = await supabase.rpc('bridge_cancel_receipt', { p_receipt_id: id })
      if (error) throw error
      await load()
    } catch (e) {
      setErr(toUserMessage(e, 'Eroare la anulare'))
    }
  }

  // ── Tichete bucătărie (mig 227) ─────────────────────────────
  async function toggleKitchenPrint(d: BridgeDevice) {
    try {
      const { error } = await supabase
        .from('bridge_devices')
        .update({ prints_kitchen_receipts: !d.prints_kitchen_receipts })
        .eq('id', d.id)
      if (error) throw error
      await load()
    } catch (e) {
      setErr(toUserMessage(e, 'Eroare la salvare'))
    }
  }

  async function handleTicketRetry(id: string) {
    try {
      const { data, error } = await supabase.rpc('kitchen_ticket_retry', { p_ticket_id: id })
      if (error) throw error
      // {ok:false} (ex. `order_cancelled`, mig 333) nu mai trece tăcut.
      const refusal = kitchenTicketRefusal(data)
      if (refusal) throw refusal
      await load()
    } catch (e) {
      setErr(toUserMessage(e, 'Eroare la retrimitere tichet'))
    }
  }

  async function handleTicketCancel(id: string) {
    const ok = await confirmDialog({
      title: 'Anulezi acest tichet?',
      description: 'Nu va mai fi tipărit în bucătărie.',
      confirmLabel: 'Anulează tichet',
      ...FISCAL_CONFIRM,
      destructive: true,
    })
    if (!ok) return
    try {
      const { error } = await supabase.rpc('kitchen_ticket_cancel', { p_ticket_id: id })
      if (error) throw error
      await load()
    } catch (e) {
      setErr(toUserMessage(e, 'Eroare la anulare tichet'))
    }
  }

  function openVatMap() {
    const map: Record<number, number> = {}
    vatRates.forEach((v) => {
      map[v.vat_group] = v.fiscalnet_group
    })
    setVatEdits(map)
    setShowVatMap(true)
  }

  async function handleSaveVatMap() {
    setVatBusy(true)
    try {
      for (const [vg, fg] of Object.entries(vatEdits)) {
        const { error } = await supabase
          .from('vat_rates')
          .update({ fiscalnet_group: fg })
          .eq('restaurant_id', restaurantId)
          .eq('vat_group', Number(vg))
        if (error) throw error
      }
      setShowVatMap(false)
      await load({ withConfig: true })
    } catch (e) {
      setErr(toUserMessage(e, 'Eroare la salvare mapare TVA'))
    } finally {
      setVatBusy(false)
    }
  }

  // Filtered receipts
  const filtered = receipts.filter((r) => {
    if (statusFilter === 'all') return true
    if (statusFilter === 'active') return r.status === 'pending' || r.status === 'sent'
    if (statusFilter === 'error') return r.status === 'error'
    if (statusFilter === 'done') return r.status === 'success' || r.status === 'cancelled'
    return true
  })

  // Stats „azi" — ziua României pe AMBELE părți ale comparației. Înainte „azi"
  // era în ora României, dar `created_at` (UTC, de la PostgREST) se compara ca
  // prefix de șir, deci bonurile dintre 00:00 și 02:00/03:00 nu intrau în „azi"
  // în NICIO zi. Logica e pură, în lib/receiptStats.ts (testată fără randare).
  const stats = receiptStatsForRomaniaDay(receipts, new Date())

  if (loading && devices.length === 0) {
    return (
      <InlineSpinner
        label={fiscalEnabled ? 'Se încarcă casa de marcat...' : 'Se încarcă imprimanta...'}
      />
    )
  }

  return (
    <div style={{ maxWidth: 1100 }}>
      {/* Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 18,
          flexWrap: 'wrap',
          gap: 10,
        }}
      >
        <div>
          <div style={{ fontSize: '0.82rem', color: D.t2, marginTop: 4 }}>
            {fiscalEnabled
              ? 'Integrare FiscalNet (Datecs / Activa / Tremol). Bonurile fiscale se tipăresc automat la plată.'
              : 'Comenzile noi se tipăresc automat în bucătărie, pe o imprimantă termică, prin Bridge-ul Menuvia.'}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {fiscalEnabled && (
            <button
              onClick={openVatMap}
              style={btn({ background: D.s2, color: D.t1, border: `1px solid ${D.border}` })}
            >
              <Icon name="percent" size={15} />
              Mapare TVA
            </button>
          )}
          <button
            onClick={() => setShowRegister(true)}
            style={btn({ background: D.gold, color: '#0a0a0a' })}
          >
            <Icon name="plus" size={15} />
            {fiscalEnabled ? 'Înregistrează casă' : 'Înregistrează dispozitiv'}
          </button>
        </div>
      </div>

      {err && (
        <div
          style={{
            ...card,
            borderColor: D.red,
            background: D.redA,
            color: D.red,
            marginBottom: 16,
          }}
        >
          {err}
          <button
            onClick={() => setErr(null)}
            aria-label="Închide eroarea"
            style={{
              float: 'right',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              minWidth: 44,
              minHeight: 44,
              background: 'transparent',
              border: 'none',
              color: D.red,
              cursor: 'pointer',
            }}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
      )}

      {/* Stats today (fiscal — doar Plan 3) */}
      {fiscalEnabled && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))',
            gap: 12,
            marginBottom: 16,
          }}
        >
          <StatCard label="În așteptare azi" value={stats.pending} color={D.amber} />
          <StatCard label="Tipărite azi" value={stats.success} color={D.green} />
          <StatCard
            label="Eșuate azi"
            value={stats.errors}
            color={stats.errors > 0 ? D.red : D.t2}
          />
        </div>
      )}

      {/* Devices */}
      <div style={card}>
        <h2 style={h2}>{fiscalEnabled ? 'Case de marcat înregistrate' : 'Dispozitive'}</h2>
        {devices.length === 0 ? (
          <EmptyState
            icon="receipt"
            title={
              fiscalEnabled
                ? 'Nu ai înregistrat nicio casă de marcat.'
                : 'Nu ai înregistrat niciun dispozitiv.'
            }
            description={
              fiscalEnabled
                ? 'Înregistrează prima casă ca să primești cheia de instalare pentru Bridge-ul Menuvia.'
                : 'Înregistrează un dispozitiv ca să primești cheia de instalare pentru Bridge-ul Menuvia (PC-ul conectat la imprimanta din bucătărie).'
            }
            action={
              <button
                onClick={() => setShowRegister(true)}
                style={btn({ background: D.gold, color: '#0a0a0a' })}
              >
                <Icon name="plus" size={15} />
                {fiscalEnabled ? 'Înregistrează casă' : 'Înregistrează dispozitiv'}
              </button>
            }
          />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {devices.map((d) => {
              const st = DEVICE_STATUS[d.status]
              return (
                <div
                  key={d.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 14,
                    padding: 14,
                    background: D.s2,
                    borderRadius: 10,
                    border: `1px solid ${D.border}`,
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                    <div style={{ fontSize: '0.95rem', color: D.t1, fontWeight: 500 }}>
                      {d.name}
                    </div>
                    <div style={{ fontSize: '0.78rem', color: D.t2, marginTop: 3 }}>
                      {/* Marca și modelul sunt ale CASEI de marcat (FiscalNet):
                          pe planul fără bon device-ul e doar PC-ul imprimantei din
                          bucătărie, deci fără „Brand nedefinit" (lotul P). */}
                      {fiscalEnabled && (
                        <>
                          {d.fiscalnet_brand ? d.fiscalnet_brand.toUpperCase() : 'Brand nedefinit'}
                          {d.fiscalnet_model ? ` · ${d.fiscalnet_model}` : ''}
                          {' · '}
                        </>
                      )}
                      {'Ultim semnal '}
                      {relativeTime(d.last_seen_at)}
                    </div>
                  </div>
                  <div
                    style={{
                      display: 'inline-flex',
                      padding: '5px 10px',
                      borderRadius: 6,
                      fontSize: '0.75rem',
                      fontWeight: 500,
                      color: st.color,
                      background: st.bg,
                    }}
                  >
                    {st.label}
                  </div>
                  <label
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 8,
                      fontSize: '0.78rem',
                      color: d.prints_kitchen_receipts ? D.goldL : D.t2,
                      cursor: 'pointer',
                      minHeight: 32,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={d.prints_kitchen_receipts}
                      onChange={() => void toggleKitchenPrint(d)}
                      style={{ accentColor: D.gold, width: 16, height: 16, cursor: 'pointer' }}
                    />
                    Tichete bucătărie
                  </label>
                  <button
                    onClick={() => handleDeleteDevice(d.id)}
                    style={btn({
                      background: 'transparent',
                      color: D.red,
                      border: `1px solid ${D.border}`,
                      height: 44,
                      fontSize: '0.78rem',
                    })}
                  >
                    Șterge
                  </button>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Pending receipts — doar Plan 3 (bani + bon fiscal). Pe Planul 2 nu
          mai apare nici upsell-ul compact „Bonuri fiscale automate" (lotul P:
          upsell-ul e unul, pe Acasă). */}
      {fiscalEnabled && (
      <div style={card}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 14,
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <h2 style={{ ...h2, margin: 0 }}>Bonuri fiscale</h2>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {(['active', 'error', 'done', 'all'] as const).map((s) => (
              <button
                key={s}
                onClick={() => setStatusFilter(s)}
                style={btn({
                  background: statusFilter === s ? D.goldA : D.s2,
                  color: statusFilter === s ? D.goldL : D.t2,
                  border: `1px solid ${statusFilter === s ? D.gold : D.border}`,
                  height: 44,
                  fontSize: '0.78rem',
                })}
              >
                {s === 'active'
                  ? 'Active'
                  : s === 'error'
                    ? 'Eșuate'
                    : s === 'done'
                      ? 'Finalizate'
                      : 'Toate'}
              </button>
            ))}
          </div>
        </div>

        {filtered.length === 0 ? (
          <div
            style={{ padding: '24px 16px', textAlign: 'center', color: D.t2, fontSize: '0.88rem' }}
          >
            {receipts.length === 0
              ? 'Niciun bon fiscal trimis încă. Când o comandă trece în "plătit" iar casa este conectată, bonul se generează automat.'
              : 'Niciun bon în categoria aleasă.'}
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.84rem' }}>
              <thead>
                <tr style={{ borderBottom: `1px solid ${D.border}`, color: D.t2 }}>
                  <th
                    style={{
                      textAlign: 'left',
                      padding: '10px 8px',
                      fontWeight: 500,
                      fontSize: '0.76rem',
                      textTransform: 'uppercase',
                      letterSpacing: '0.04em',
                    }}
                  >
                    Creat
                  </th>
                  <th
                    style={{
                      textAlign: 'left',
                      padding: '10px 8px',
                      fontWeight: 500,
                      fontSize: '0.76rem',
                      textTransform: 'uppercase',
                      letterSpacing: '0.04em',
                    }}
                  >
                    Total
                  </th>
                  <th
                    style={{
                      textAlign: 'left',
                      padding: '10px 8px',
                      fontWeight: 500,
                      fontSize: '0.76rem',
                      textTransform: 'uppercase',
                      letterSpacing: '0.04em',
                    }}
                  >
                    Status
                  </th>
                  <th
                    style={{
                      textAlign: 'left',
                      padding: '10px 8px',
                      fontWeight: 500,
                      fontSize: '0.76rem',
                      textTransform: 'uppercase',
                      letterSpacing: '0.04em',
                    }}
                  >
                    Bon #
                  </th>
                  <th
                    style={{
                      textAlign: 'left',
                      padding: '10px 8px',
                      fontWeight: 500,
                      fontSize: '0.76rem',
                      textTransform: 'uppercase',
                      letterSpacing: '0.04em',
                    }}
                  >
                    Detalii
                  </th>
                  <th
                    style={{
                      textAlign: 'right',
                      padding: '10px 8px',
                      fontWeight: 500,
                      fontSize: '0.76rem',
                      textTransform: 'uppercase',
                      letterSpacing: '0.04em',
                    }}
                  >
                    Acțiuni
                  </th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((r) => {
                  const st = RECEIPT_STATUS[r.status]
                  return (
                    <tr key={r.id} style={{ borderBottom: `1px solid ${D.border}` }}>
                      <td style={{ padding: '10px 8px', color: D.t2, whiteSpace: 'nowrap' }}>
                        {relativeTime(r.created_at)}
                      </td>
                      <td style={{ padding: '10px 8px', color: D.t1, fontWeight: 500 }}>
                        {ronFmt(r.total_snapshot)}
                      </td>
                      <td style={{ padding: '10px 8px' }}>
                        <span
                          style={{
                            display: 'inline-block',
                            padding: '3px 8px',
                            borderRadius: 5,
                            fontSize: '0.76rem',
                            color: st.color,
                            background: st.bg,
                          }}
                        >
                          {st.label}
                        </span>
                      </td>
                      <td
                        style={{
                          padding: '10px 8px',
                          color: D.t2,
                          fontFamily: 'monospace',
                          fontSize: '0.78rem',
                        }}
                      >
                        {r.bon_number || '—'}
                      </td>
                      <td
                        style={{
                          padding: '10px 8px',
                          color: D.t2,
                          fontSize: '0.76rem',
                          maxWidth: 220,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {r.error_info || (r.retry_count > 0 ? `${r.retry_count} încercări` : '')}
                      </td>
                      <td style={{ padding: '10px 8px', textAlign: 'right' }}>
                        {(r.status === 'error' || r.status === 'cancelled') && (
                          <button
                            onClick={() => handleRetry(r.id, r.error_info)}
                            style={btn({
                              background: 'transparent',
                              color: D.goldL,
                              border: `1px solid ${D.border}`,
                              height: 44,
                              fontSize: '0.74rem',
                              padding: '0 10px',
                            })}
                          >
                            Retrimite
                          </button>
                        )}
                        {r.status === 'error' && (r.error_info ?? '').startsWith('POSIBIL DUPLICAT') && (
                          <button
                            onClick={() => openPrinted(r)}
                            title="Bonul există fizic pe bandă — înregistrează numărul lui, fără retrimitere"
                            style={btn({
                              background: 'transparent',
                              color: D.goldL,
                              border: `1px solid ${D.border}`,
                              height: 44,
                              fontSize: '0.74rem',
                              padding: '0 10px',
                              marginLeft: 6,
                            })}
                          >
                            Bonul a ieșit
                          </button>
                        )}
                        {r.status === 'pending' && (
                          <button
                            onClick={() => handleCancel(r.id)}
                            style={btn({
                              background: 'transparent',
                              color: D.red,
                              border: `1px solid ${D.border}`,
                              height: 44,
                              fontSize: '0.74rem',
                              padding: '0 10px',
                            })}
                          >
                            Anulează
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      )}

      {/* Tichete bucătărie (mig 227) — NEfiscale, coadă separată de bonuri. */}
      <div style={card}>
        <h2 style={h2}>Tichete bucătărie</h2>
        <div style={{ fontSize: '0.8rem', color: D.t2, marginBottom: 12, lineHeight: 1.5 }}>
          Comenzile noi se tipăresc automat pe imprimanta termică din bucătărie, prin dispozitivele
          cu „Tichete bucătărie" activat.
          {/* Distincția față de bon are sens doar pe planul care emite bonuri. */}
          {fiscalEnabled && ' Tichetele NU sunt bonuri fiscale.'}
        </div>
        {tickets.length === 0 ? (
          <div
            style={{ padding: '20px 16px', textAlign: 'center', color: D.t2, fontSize: '0.88rem' }}
          >
            Niciun tichet încă. Activează „Tichete bucătărie" pe un dispozitiv de mai sus — comenzile
            noi vor apărea aici.
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.84rem' }}>
              <thead>
                <tr style={{ borderBottom: `1px solid ${D.border}`, color: D.t2 }}>
                  {['Creat', 'Comandă', 'Status', 'Detalii', 'Acțiuni'].map((h, i) => (
                    <th
                      key={h}
                      style={{
                        textAlign: i === 4 ? 'right' : 'left',
                        padding: '10px 8px',
                        fontWeight: 500,
                        fontSize: '0.76rem',
                        textTransform: 'uppercase',
                        letterSpacing: '0.04em',
                      }}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {tickets.map((t) => {
                  const st = RECEIPT_STATUS[t.status]
                  return (
                    <tr key={t.id} style={{ borderBottom: `1px solid ${D.border}` }}>
                      <td style={{ padding: '10px 8px', color: D.t2, whiteSpace: 'nowrap' }}>
                        {relativeTime(t.created_at)}
                      </td>
                      <td
                        style={{
                          padding: '10px 8px',
                          color: D.t2,
                          fontFamily: 'monospace',
                          fontSize: '0.78rem',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        #{t.order_id.slice(0, 8)}
                        {t.is_reprint && (
                          <span
                            style={{
                              marginLeft: 6,
                              padding: '2px 6px',
                              borderRadius: 5,
                              fontSize: '0.7rem',
                              color: D.goldL,
                              background: D.goldA,
                              fontFamily: 'DM Sans,sans-serif',
                            }}
                          >
                            Reprint
                          </span>
                        )}
                      </td>
                      <td style={{ padding: '10px 8px' }}>
                        <span
                          style={{
                            display: 'inline-block',
                            padding: '3px 8px',
                            borderRadius: 5,
                            fontSize: '0.76rem',
                            color: st.color,
                            background: st.bg,
                          }}
                        >
                          {t.status === 'sent' ? 'Trimis la imprimantă' : st.label}
                        </span>
                      </td>
                      <td
                        style={{
                          padding: '10px 8px',
                          color: D.t2,
                          fontSize: '0.76rem',
                          maxWidth: 220,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {t.error_code || (t.retry_count > 0 ? `${t.retry_count} încercări` : '')}
                      </td>
                      <td style={{ padding: '10px 8px', textAlign: 'right' }}>
                        {canRetryKitchenTicket(t) && (
                          <button
                            onClick={() => handleTicketRetry(t.id)}
                            style={btn({
                              background: 'transparent',
                              color: D.goldL,
                              border: `1px solid ${D.border}`,
                              height: 44,
                              fontSize: '0.74rem',
                              padding: '0 10px',
                            })}
                          >
                            Reîncearcă
                          </button>
                        )}
                        {t.status === 'pending' && (
                          <button
                            onClick={() => handleTicketCancel(t.id)}
                            style={btn({
                              background: 'transparent',
                              color: D.red,
                              border: `1px solid ${D.border}`,
                              height: 44,
                              fontSize: '0.74rem',
                              padding: '0 10px',
                            })}
                          >
                            Anulează
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ── Register Modal ─── */}
      {showRegister && !newSecret && (
        <Modal
          onClose={() => setShowRegister(false)}
          title={fiscalEnabled ? 'Înregistrează casă de marcat' : 'Înregistrează dispozitiv Bridge'}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div>
              <div style={lbl}>Nume *</div>
              <input
                value={regName}
                onChange={(e) => setRegName(e.target.value)}
                style={inp}
                placeholder={
                  fiscalEnabled ? 'ex: Casa de marcat principală' : 'ex: PC bucătărie'
                }
              />
            </div>
            {fiscalEnabled && (
              <>
                <div>
                  <div style={lbl}>Brand</div>
                  <select
                    value={regBrand}
                    onChange={(e) => setRegBrand(e.target.value)}
                    style={inp}
                  >
                    <option value="datecs">Datecs</option>
                    <option value="activa">Activa</option>
                    <option value="tremol">Tremol</option>
                    <option value="custom">Custom Q3X</option>
                    <option value="other">Alt brand</option>
                  </select>
                </div>
                <div>
                  <div style={lbl}>Model (opțional)</div>
                  <input
                    value={regModel}
                    onChange={(e) => setRegModel(e.target.value)}
                    style={inp}
                    placeholder="ex: DP-25, MP-55"
                  />
                </div>
              </>
            )}
            <div
              style={{
                fontSize: '0.78rem',
                color: D.t2,
                lineHeight: 1.5,
                background: D.s3,
                padding: 12,
                borderRadius: 8,
              }}
            >
              {fiscalEnabled
                ? 'După înregistrare vei primi o cheie unică de instalare. O folosești o singură dată la instalarea Bridge-ului pe PC-ul cu FiscalNet. Cheia poate fi recuperată mai târziu doar prin re-înregistrare.'
                : 'După înregistrare vei primi o cheie unică de instalare. O folosești o singură dată la instalarea Bridge-ului pe PC-ul conectat la imprimanta din bucătărie. Cheia poate fi recuperată mai târziu doar prin re-înregistrare.'}
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 6 }}>
              <button
                onClick={() => setShowRegister(false)}
                style={btn({ background: D.s2, color: D.t2, border: `1px solid ${D.border}` })}
              >
                Anulează
              </button>
              <button
                onClick={handleRegister}
                disabled={regBusy || !regName.trim()}
                style={btn({ background: D.gold, color: '#0a0a0a', opacity: regBusy ? 0.6 : 1 })}
              >
                {regBusy ? 'Se înregistrează...' : 'Înregistrează'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* ── New Secret Display ─── */}
      {printedFor && (
        <Modal
          onClose={() => {
            if (!printedBusy) setPrintedFor(null)
          }}
          title="Bonul a ieșit pe bandă"
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ fontSize: '0.82rem', color: D.t2, lineHeight: 1.5 }}>
              Confirmarea de la casă s-a pierdut, dar bonul <strong>există fizic pe bandă</strong>.
              Scrie numărul lui (NRBON de pe bon sau din raportul X): se înregistrează ca tipărit, cu
              urmă în audit, iar factura Oblio a comenzii (dacă e cerută) iese cu mențiunea lui.{' '}
              <strong>Nu retrimite</strong> — ar ieși un bon fiscal dublu.
            </div>
            <label style={{ fontSize: '0.78rem', color: D.t2 }}>
              Numărul bonului
              <input
                value={printedBon}
                onChange={(e) => setPrintedBon(e.target.value)}
                placeholder="Ex: 0042"
                inputMode="numeric"
                autoFocus
                disabled={printedBusy}
                style={{
                  display: 'block',
                  width: '100%',
                  boxSizing: 'border-box',
                  marginTop: 6,
                  height: 44,
                  padding: '0 12px',
                  borderRadius: 8,
                  border: `1px solid ${D.border}`,
                  background: D.s3,
                  color: D.t1,
                  fontSize: '0.95rem',
                  fontFamily: 'monospace',
                }}
              />
            </label>
            {printedErr && (
              <div role="alert" style={{ fontSize: '0.78rem', color: D.red }}>
                {printedErr}
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button
                onClick={() => setPrintedFor(null)}
                disabled={printedBusy}
                style={btn({
                  background: 'transparent',
                  color: D.t2,
                  border: `1px solid ${D.border}`,
                  height: 44,
                  padding: '0 14px',
                })}
              >
                Renunță
              </button>
              <button
                onClick={() => void handleVerifiedPrinted()}
                disabled={printedBusy || !printedBon.trim()}
                style={btn({ height: 44, padding: '0 14px' })}
              >
                {printedBusy ? 'Se înregistrează…' : 'Înregistrează bonul'}
              </button>
            </div>
          </div>
        </Modal>
      )}
      {newSecret && (
        <Modal
          // Cheia de instalare se afișează O SINGURĂ DATĂ („nu mai poate fi
          // recuperată") — un tap accidental pe fundal o pierdea definitiv.
          dismissable={false}
          onClose={() => {
            setNewSecret(null)
            setShowRegister(false)
            setRegName(defaultRegName)
            setRegModel('')
            setCopiedKey(false)
            setCopyFailed(false)
          }}
          title={fiscalEnabled ? 'Casă înregistrată' : 'Dispozitiv înregistrat'}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ fontSize: '0.88rem', color: D.t1, lineHeight: 1.55 }}>
              Cheia de instalare pentru Bridge:
            </div>
            <div
              style={{
                background: D.s3,
                padding: 14,
                borderRadius: 9,
                border: `1px solid ${D.gold}`,
                fontFamily: 'monospace',
                fontSize: '0.82rem',
                color: D.goldL,
                wordBreak: 'break-all',
              }}
            >
              {newSecret.secret}
            </div>
            <button
              onClick={() => {
                // Feedback la copiere — înainte eșecul era înghițit tăcut și
                // nu exista niciun semn că s-a copiat (cheie critică).
                if (!navigator.clipboard) {
                  setCopiedKey(false)
                  setCopyFailed(true)
                  return
                }
                navigator.clipboard
                  .writeText(newSecret.secret)
                  .then(() => {
                    setCopiedKey(true)
                    setCopyFailed(false)
                  })
                  .catch(() => {
                    setCopiedKey(false)
                    setCopyFailed(true)
                  })
              }}
              style={btn({ background: D.s2, color: D.t1, border: `1px solid ${D.border}` })}
            >
              <Icon name="copy" size={15} />
              {copiedKey ? 'Copiat ✓' : 'Copiază cheia'}
            </button>
            {copyFailed && (
              <div style={{ fontSize: '0.78rem', color: D.red, lineHeight: 1.5 }}>
                Nu s-a putut copia automat — selectează cheia de mai sus și copiaz-o manual.
              </div>
            )}
            <div
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 8,
                fontSize: '0.78rem',
                color: D.amber,
                background: 'rgba(232,160,32,0.08)',
                padding: 12,
                borderRadius: 8,
                lineHeight: 1.5,
              }}
            >
              <span style={{ flexShrink: 0, marginTop: 1 }}>
                <Icon name="alert" size={15} />
              </span>
              <span>
                Salvează cheia acum. După închiderea acestei ferestre nu mai poate fi recuperată.
                Dacă o pierzi, șterge dispozitivul și înregistrează unul nou.
              </span>
            </div>
            <button
              onClick={() => {
                setNewSecret(null)
                setShowRegister(false)
                setRegName(defaultRegName)
                setRegModel('')
                setCopiedKey(false)
                setCopyFailed(false)
              }}
              style={btn({ background: D.gold, color: '#0a0a0a', alignSelf: 'flex-end' })}
            >
              Am salvat cheia
            </button>
          </div>
        </Modal>
      )}

      {/* ── VAT Mapping Modal ─── */}
      {showVatMap && (
        <Modal onClose={() => setShowVatMap(false)} title="Mapare grupe TVA → FiscalNet">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ fontSize: '0.82rem', color: D.t2, lineHeight: 1.55 }}>
              La fiscalizare, instalatorul setează grupele TVA pe casă (1-5). Asigură-te că maparea
              de mai jos corespunde cu setarea reală a casei tale — altfel bonurile vor ieși cu TVA
              greșit.
            </div>
            {vatRates.length === 0 && (
              <div
                style={{
                  padding: '18px 14px',
                  textAlign: 'center',
                  color: D.t2,
                  fontSize: '0.84rem',
                  lineHeight: 1.55,
                  background: D.s2,
                  borderRadius: 8,
                  border: `1px solid ${D.border}`,
                }}
              >
                Nu ai cote TVA configurate încă. Adaugă întâi cotele de TVA în setările
                restaurantului, apoi revino aici ca să le mapezi pe grupele casei de marcat.
              </div>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {vatRates.map((v) => (
                <div
                  key={v.vat_group}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: 10,
                    background: D.s2,
                    borderRadius: 8,
                    border: `1px solid ${D.border}`,
                  }}
                >
                  <div style={{ flex: 1, fontSize: '0.85rem', color: D.t1 }}>
                    <div>
                      Grupa {v.vat_group} · <span style={{ color: D.goldL }}>{v.label}</span>
                    </div>
                    <div style={{ fontSize: '0.74rem', color: D.t2 }}>{v.rate_percent}% TVA</div>
                  </div>
                  <div style={{ fontSize: '0.78rem', color: D.t3 }}>→ FiscalNet</div>
                  <select
                    value={vatEdits[v.vat_group] ?? v.fiscalnet_group}
                    onChange={(e) =>
                      setVatEdits((s) => ({ ...s, [v.vat_group]: Number(e.target.value) }))
                    }
                    style={{ ...inp, width: 80, height: 34 }}
                  >
                    {[1, 2, 3, 4, 5].map((n) => (
                      <option key={n} value={n}>
                        Gr. {n}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button
                onClick={() => setShowVatMap(false)}
                style={btn({ background: D.s2, color: D.t2, border: `1px solid ${D.border}` })}
              >
                Anulează
              </button>
              <button
                onClick={handleSaveVatMap}
                disabled={vatBusy || vatRates.length === 0}
                style={btn({
                  background: D.gold,
                  color: '#0a0a0a',
                  opacity: vatBusy || vatRates.length === 0 ? 0.6 : 1,
                })}
              >
                {vatBusy ? 'Se salvează...' : 'Salvează maparea'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}

// ── Sub-components ────────────────────────────────────────────
function StatCard({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div
      style={{ background: D.s1, border: `1px solid ${D.border}`, borderRadius: 10, padding: 14 }}
    >
      <div
        style={{
          fontSize: '0.74rem',
          color: D.t2,
          textTransform: 'uppercase',
          letterSpacing: '0.04em',
        }}
      >
        {label}
      </div>
      <div
        style={{
          fontSize: '1.6rem',
          fontWeight: 600,
          color,
          marginTop: 6,
          fontFamily: 'Fraunces,serif',
        }}
      >
        {value}
      </div>
    </div>
  )
}

function Modal({
  title,
  onClose,
  children,
  dismissable = true,
}: {
  title: string
  onClose: () => void
  children: React.ReactNode
  /** false = nici backdrop-ul, nici X-ul NU închid (conținut critic, ex. cheia de instalare). */
  dismissable?: boolean
}) {
  return (
    <div
      onClick={dismissable ? onClose : undefined}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.7)',
        zIndex: 300,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: D.s1,
          border: `1px solid ${D.border}`,
          borderRadius: 14,
          padding: 22,
          maxWidth: 480,
          width: '100%',
          maxHeight: '90vh',
          overflow: 'auto',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 16,
          }}
        >
          <h2
            style={{
              fontSize: '1rem',
              fontWeight: 600,
              color: D.t1,
              margin: 0,
              fontFamily: 'Fraunces,serif',
            }}
          >
            {title}
          </h2>
          {dismissable && (
            <button
              onClick={onClose}
              aria-label="Închide"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                minWidth: 44,
                minHeight: 44,
                background: 'transparent',
                border: 'none',
                color: D.t2,
                cursor: 'pointer',
                lineHeight: 1,
                padding: 4,
                margin: -8,
              }}
            >
              <Icon name="close" size={18} />
            </button>
          )}
        </div>
        {children}
      </div>
    </div>
  )
}
