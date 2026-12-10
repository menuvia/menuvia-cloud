// =============================================================
// Menuvia — src/components/InvoicesTab.tsx
// Tab admin: configurare Oblio + listă facturi emise + status live.
// =============================================================
import { useEffect, useState, useCallback, useRef } from 'react'
import { D } from '../lib/constants'
import { useIsMobile } from '../hooks/useIsMobile'
import { useToast } from './ui/useToast'
import { confirm as confirmDialog } from './ui/confirm'
import { FISCAL_CONFIRM } from '../lib/fiscalScreens'
import { Skeleton } from './ui/Skeleton'
import { Icon } from './ui/Icon'
import { EmptyState } from './ui/EmptyState'
import { QueryError } from './PageLoader'
import { Button } from './ui/Button'
import {
  fetchOblioConfig,
  saveOblioConfig,
  deleteOblioConfig,
  listInvoices,
  cancelInvoice,
  type OblioConfig,
  type Invoice,
  invoiceStatusLabel,
  invoiceStatusColor,
} from '../lib/invoices'
import IssueInvoiceModal from './IssueInvoiceModal'
import { usePollWhileVisible } from '../hooks/usePollWhileVisible'
import { toUserMessage } from '../lib/userMessages'
import {
  INVOICE_LIST_COPY,
  fetchInvoicePrefix,
  filterInvoices,
} from '../lib/invoiceList'

const PALETTE = { green: D.green, gold: D.gold, red: D.red, t3: D.t3 }

interface Props {
  restaurantId: string
  restaurantName: string
}

export default function InvoicesTab({ restaurantId, restaurantName }: Props) {
  const [config, setConfig] = useState<OblioConfig | null>(null)
  const [invoices, setInvoices] = useState<Invoice[]>([])
  const [loading, setLoading] = useState(true)
  const [showConfig, setShowConfig] = useState(false)
  const [showIssue, setShowIssue] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  // Restaurantul ale cărui config + facturi sunt ACUM în stare (null = nimic
  // încă). Doar o încărcare FĂRĂ date pentru restaurantul curent ocupă tot
  // ecranul (schelet / eroare); reîmprospătările (poll la 10 s, revenirea în
  // filă, după emitere/anulare) păstrează lista ȘI modalele montate. Înainte,
  // fiecare poll trecea prin `if (loading) return <Skeleton/>`, iar modalele
  // (copii NE-portal ai arborelui principal) se demontau: formularul de factură
  // revenea la „Alege comanda" cu numele clientului șters, iar cel Oblio pierdea
  // secretul tastat. Cheia e restaurantul, nu un boolean: o schimbare de
  // restaurant contează tot ca primă încărcare (tiparul „schelet doar fără
  // date" din CashRegisterTab / BridgeTab / HappyHourTab).
  const [loadedFor, setLoadedFor] = useState<string | null>(null)
  // Câte pagini de facturi se văd (lotul C6b) — legate de restaurant: la
  // schimbarea lui, lista pornește iar de la prima pagină, fără un efect care
  // ar cere de două ori. Fiecare încărcare (și poll-ul) re-citește TOT prefixul
  // vizibil, deci o factură nouă nu dublează și nu sare rânduri între pagini.
  const [pageState, setPageState] = useState<{ rid: string; pages: number }>({ rid: restaurantId, pages: 1 })
  const pages = pageState.rid === restaurantId ? pageState.pages : 1
  const [hasMore, setHasMore] = useState(false)
  // Căutarea după număr, client sau CUI, pe facturile încărcate — tot legată
  // de restaurant: termenul căutat la altul nu ascunde lista acestuia.
  const [queryState, setQueryState] = useState<{ rid: string; q: string }>({ rid: restaurantId, q: '' })
  const query = queryState.rid === restaurantId ? queryState.q : ''
  // Starea stocată se RESETEAZĂ la orice schimbare de restaurant, nu doar se
  // ascunde (recenzie CodeRabbit pe #420): cu predicatele de mai sus singure,
  // r1→r2→r1 readucea pe r1 căutarea și paginile lăsate acolo (101 rânduri
  // cerute în loc de prima pagină). Ajustare în timpul randării (tiparul React
  // „starea derivată din props”), nu efect: valorile efective (`pages`,
  // `query`) sunt deja cele implicite în ACEEAȘI randare, deci `load` nu se
  // schimbă și nu pleacă o cerere în plus. Pe același restaurant (poll,
  // reîmprospătări) condiția e falsă și nimic nu se atinge.
  if (pageState.rid !== restaurantId) setPageState({ rid: restaurantId, pages: 1 })
  if (queryState.rid !== restaurantId) setQueryState({ rid: restaurantId, q: '' })

  // Guard de secvență: la schimbarea restaurantului, răspunsul unui load vechi nu
  // trebuie să suprascrie configul/facturile Oblio ale restaurantului curent.
  const loadSeqRef = useRef(0)
  // Există o încărcare în zbor? Ținut de ULTIMA încărcare pornită (doar ea îl
  // stinge, în `finally`). Poll-ul îl consultă ca să nu înlocuiască o citire
  // activă: prefixul e citit SECVENȚIAL, în mai multe cereri (lib/invoiceList),
  // deci la o listă mare o citire poate depăși cei 10 s ai poll-ului — iar dacă
  // fiecare poll o declara depășită, nicio încărcare nu se mai termina
  // (recenzie CodeRabbit pe #430). Schimbările EXPLICITE (pagină, restaurant,
  // acțiuni, Reîncearcă) cheamă `load` direct și o depășesc în continuare.
  const loadInFlightRef = useRef(false)
  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current
    loadInFlightRef.current = true
    setLoading(true)
    // `err` NU se șterge la pornire, ci doar la succes: banner-ul unei
    // reîmprospătări eșuate rămâne pe ecran cât timp următoarea e în zbor (nu
    // mai clipește la fiecare 10 s).
    try {
      // Prefixul vine în bucăți sub plafonul `max_rows` al PostgREST, citite
      // pe rând cu ancoră, ca toate să fie același instantaneu (vezi
      // lib/invoiceList.ts): bucățile în paralel puteau sări o factură.
      const [cfg, page] = await Promise.all([
        fetchOblioConfig(restaurantId),
        fetchInvoicePrefix((limit, offset) => listInvoices(restaurantId, limit, offset), pages),
      ])
      if (seq !== loadSeqRef.current) return
      setConfig(cfg)
      setInvoices(page.shown)
      setHasMore(page.hasMore)
      setErr(null)
      setLoadedFor(restaurantId)
    } catch (e) {
      if (seq === loadSeqRef.current) setErr(toUserMessage(e))
    } finally {
      if (seq === loadSeqRef.current) {
        loadInFlightRef.current = false
        setLoading(false)
      }
    }
  }, [restaurantId, pages])

  // Reîncărcare CU schelet: tranzițiile configului (salvat / șters) și
  // „Reîncearcă" de pe eroarea pe tot ecranul. Fără ea, prima salvare a
  // configului ar arăta un RTT empty-state-ul „Configurează Oblio →", adică ar
  // spune că Oblio nu e configurat exact după ce omul l-a configurat.
  const reload = useCallback(async () => {
    setLoadedFor(null)
    await load()
  }, [load])

  useEffect(() => {
    void load()
  }, [load])

  // Acțiunile pe rând (anulare, reîncercare) se termină ASINCRON: dacă între
  // timp omul a apăsat „Încarcă mai multe”, `load` prins la randarea rândului
  // ar fi cel al paginii vechi și ar micșora lista cu `pages` deja mărit
  // (recenzie CodeRabbit pe #430). Rândul cheamă deci `load`-ul CURENT, din
  // ref — același restaurant, paginile de acum; guard-ul de secvență rămâne.
  const loadRef = useRef(load)
  useEffect(() => {
    loadRef.current = load
  }, [load])
  const reloadCurrent = useCallback(() => void loadRef.current(), [])

  // Auto-refresh la 10s cât există facturi în lucru (queued/generating) și
  // DOAR cu fila vizibilă; la revenire se citește imediat (perf-staff-6).
  const hasPendingInvoices = invoices.some(
    (i) => i.status === 'queued' || i.status === 'generating',
  )
  // Un poll NU depășește o încărcare în zbor: o sare, iar următorul tick (sau
  // revenirea în filă) citește din nou după ce aceea s-a terminat.
  usePollWhileVisible(
    () => {
      if (!loadInFlightRef.current) void load()
    },
    10_000,
    hasPendingInvoices,
  )

  const hasData = loadedFor === restaurantId
  const visibleInvoices = filterInvoices(invoices, query)
  const searching = query.trim() !== ''
  // „Încarcă mai multe” — mărește prefixul cerut; încărcarea pornește din
  // efectul de mai sus (`load` depinde de `pages`), fără schelet: lista rămâne.
  const loadMore = () => setPageState({ rid: restaurantId, pages: pages + 1 })

  // Scheletul DOAR fără date pentru restaurantul curent. `!err` acoperă și
  // cadrul de după o schimbare de restaurant, înainte ca efectul să pornească
  // încărcarea (`loading` încă false): altfel s-ar randa o clipă lista și
  // modalele restaurantului anterior sub id-ul celui nou.
  if (!hasData && (loading || !err))
    return (
      <div style={{ padding: 24 }}>
        <Skeleton variant="table-row" count={4} />
      </div>
    )

  // Eroare pe tot ecranul (cu Reîncearcă) în două cazuri:
  //  - nimic încărcat încă pentru restaurantul curent: NU cădem pe empty-state-ul
  //    „configurează Oblio" (ar minți că fiscalizarea nu e configurată) și nici
  //    pe formularul de config cu `existing`-ul altui restaurant;
  //  - ultima stare cunoscută e „fără config" și formularul nu e deschis: același
  //    empty-state ar minți peste o reîmprospătare eșuată.
  // Altfel (date încărcate, config prezent sau formular deschis), eroarea unei
  // reîmprospătări e banner-ul de deasupra listei: lista ȘI modalele rămân.
  if (err && (!hasData || (!config && !showConfig)))
    return <QueryError message={err} onRetry={() => void reload()} />

  // Empty state — no config
  if (!config && !showConfig) {
    return (
      <div style={{ maxWidth: 720, margin: '40px auto', padding: 24 }}>
        <div style={{ textAlign: 'center', padding: 40 }}>
          <div
            style={{
              marginBottom: 16,
              color: D.gold,
              display: 'flex',
              justifyContent: 'center',
            }}
          >
            <Icon name="receipt" size={48} />
          </div>
          <h2
            style={{
              fontFamily: 'Fraunces,serif',
              fontSize: 28,
              color: D.t1,
              margin: '0 0 12px',
              letterSpacing: '-0.02em',
            }}
          >
            Emite facturi automate cu Oblio
          </h2>
          <p
            style={{
              color: D.t2,
              fontSize: 15,
              lineHeight: 1.6,
              maxWidth: 540,
              margin: '0 auto 24px',
            }}
          >
            Contul Oblio e gratuit de creat; abonamentul pentru emiterea facturilor pornește de
            la ~50 RON/lună (vezi oblio.eu). Conectează-l aici și emite facturi conform
            legislației române direct din Menuvia. Pentru B2B, e-Factura se trimite în SPV ANAF din
            contul Oblio (token ANAF conectat, trimitere automată) — Menuvia afișează ce întoarce
            Oblio la emitere.
          </p>
          <button
            onClick={() => setShowConfig(true)}
            style={{
              background: D.gold,
              color: '#000',
              border: 'none',
              borderRadius: 10,
              padding: '12px 24px',
              fontSize: 14,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Configurează Oblio →
          </button>
          <div style={{ marginTop: 24, fontSize: 12, color: D.t3 }}>
            Nu ai cont?{' '}
            <a
              href="https://www.oblio.eu"
              target="_blank"
              rel="noopener noreferrer"
              style={{ color: D.gold }}
            >
              Creează unul gratis pe oblio.eu
            </a>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div
      style={{ maxWidth: 980, margin: '0 auto', padding: 24, fontFamily: 'DM Sans, sans-serif' }}
    >
      {/* Header */}
      <div
        style={{
          marginBottom: 24,
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div>
          {/* Titlul paginii („Facturi") e al panoului (lotul R2); fostul
              supratitlu rămâne ca subtitlu. */}
          <div style={{ fontSize: 13, color: D.t2 }}>Facturile emise prin Oblio</div>
          {config && (
            <div style={{ fontSize: 13, color: D.t3, marginTop: 4 }}>
              Conectat ca {config.company_name} ({config.company_cif})
              {config.test_mode && (
                <span style={{ color: D.amber, marginLeft: 8 }}>· MOD TEST</span>
              )}
            </div>
          )}
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            onClick={() => setShowIssue(true)}
            style={{
              background: D.gold,
              color: '#000',
              border: 'none',
              borderRadius: 8,
              padding: '8px 14px',
              minHeight: 40,
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            + Factură nouă
          </button>
          <button
            onClick={() => setShowConfig(true)}
            style={{
              background: 'transparent',
              color: D.t1,
              border: `1px solid ${D.border}`,
              borderRadius: 8,
              padding: '8px 14px',
              minHeight: 40,
              fontSize: 13,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
            }}
          >
            <Icon name="settings" size={15} />
            Configurare
          </button>
        </div>
      </div>

      {/* Reîmprospătare eșuată: lista de mai jos e ultima versiune citită cu
          succes — o spunem explicit, ca o stare veche să nu pară proaspătă.
          „Reîncearcă" folosește încărcarea SILENȚIOASĂ: un modal deschis rămâne.
          Fără promisiuni de reîncercare automată: după emitere, fără facturi în
          lucru, nu mai citește nimic singur. */}
      {err && (
        <div
          role="alert"
          style={{
            background: D.redA,
            color: D.red,
            padding: 12,
            borderRadius: 8,
            marginBottom: 16,
            fontSize: 14,
          }}
        >
          Lista facturilor nu s-a putut actualiza — afișăm ultima versiune încărcată. {err}
          <Button
            variant="secondary"
            size="sm"
            loading={loading}
            onClick={() => void load()}
            style={{ marginLeft: 8 }}
          >
            Reîncearcă
          </Button>
        </div>
      )}

      {/* Invoices list */}
      {invoices.length === 0 ? (
        <EmptyState
          icon="receipt"
          title="Nicio factură emisă încă"
          description={
            'Apasă „+ Factură nouă" mai sus, sau mergi la o comandă plătită și apasă „Emite factură" în detalii.'
          }
          action={
            <button
              onClick={() => setShowIssue(true)}
              style={{
                background: D.gold,
                color: '#000',
                border: 'none',
                borderRadius: 8,
                padding: '8px 16px',
                minHeight: 40,
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
              }}
            >
              <Icon name="plus" size={15} />
              Factură nouă
            </button>
          }
        />
      ) : (
        <>
          {/* Căutare (lotul C6b): după număr, client sau CUI. */}
          <input
            type="search"
            value={query}
            onChange={(e) => setQueryState({ rid: restaurantId, q: e.target.value })}
            placeholder={INVOICE_LIST_COPY.search_placeholder}
            aria-label={INVOICE_LIST_COPY.search_label}
            style={{
              width: '100%',
              boxSizing: 'border-box',
              background: D.s2,
              border: `1px solid ${D.border}`,
              borderRadius: 8,
              padding: '10px 12px',
              minHeight: 40,
              fontSize: 14,
              color: D.t1,
              fontFamily: 'DM Sans, sans-serif',
              marginBottom: 12,
            }}
          />
          {searching && (
            <div role="status" style={{ fontSize: 12, color: D.t3, marginBottom: 10 }}>
              {visibleInvoices.length === 0
                ? INVOICE_LIST_COPY.no_match
                : INVOICE_LIST_COPY.matchCount(visibleInvoices.length, invoices.length)}
              {hasMore && <div style={{ marginTop: 4 }}>{INVOICE_LIST_COPY.partialSearch}</div>}
            </div>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {visibleInvoices.map((inv) => (
              <InvoiceRow key={inv.id} invoice={inv} onAfterAction={reloadCurrent} />
            ))}
          </div>
          {hasMore && (
            <div style={{ display: 'flex', justifyContent: 'center', marginTop: 16 }}>
              <Button variant="secondary" size="sm" loading={loading} onClick={loadMore}>
                {INVOICE_LIST_COPY.load_more}
              </Button>
            </div>
          )}
        </>
      )}

      {/* Config modal */}
      {showConfig && (
        <OblioConfigModal
          restaurantId={restaurantId}
          restaurantName={restaurantName}
          existing={config}
          onClose={() => setShowConfig(false)}
          onSaved={async () => {
            setShowConfig(false)
            await reload()
          }}
          onDeleted={async () => {
            setShowConfig(false)
            await reload()
          }}
        />
      )}

      {/* Issue invoice modal */}
      {showIssue && (
        <IssueInvoiceModal
          restaurantId={restaurantId}
          onClose={() => setShowIssue(false)}
          onIssued={async () => {
            setShowIssue(false)
            await load()
          }}
        />
      )}
    </div>
  )
}

// ── Invoice row ────────────────────────────────────────────────
function InvoiceRow({ invoice, onAfterAction }: { invoice: Invoice; onAfterAction: () => void }) {
  const toast = useToast()
  const [acting, setActing] = useState(false)
  const color = invoiceStatusColor(invoice.status, PALETTE)

  async function handleCancel() {
    const ok = await confirmDialog({
      title: `Anulezi factura ${invoice.oblio_series}-${invoice.oblio_number}?`,
      description: `Către ${invoice.customer_name}. Anularea în Menuvia nu emite automat factură de stornare la Oblio — discută cu contabilul tău.`,
      confirmLabel: 'Anulează factura',
      ...FISCAL_CONFIRM,
      destructive: true,
    })
    if (!ok) return
    setActing(true)
    try {
      await cancelInvoice(invoice.id)
      onAfterAction()
    } catch (e) {
      toast.error(toUserMessage(e))
    } finally {
      setActing(false)
    }
  }

  return (
    <div
      style={{
        background: D.s2,
        border: `1px solid ${D.border}`,
        borderLeft: `3px solid ${color}`,
        borderRadius: 8,
        padding: 14,
        display: 'grid',
        gridTemplateColumns: '1fr auto',
        gap: 12,
        alignItems: 'center',
      }}
    >
      <div style={{ minWidth: 0 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'baseline',
            gap: 10,
            marginBottom: 4,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ fontFamily: 'Fraunces,serif', fontSize: 16, fontWeight: 600, color: D.t1 }}>
            {invoice.customer_name}
            {invoice.is_b2b && (
              <span
                style={{
                  marginLeft: 6,
                  fontSize: 10,
                  padding: '2px 6px',
                  borderRadius: 4,
                  background: 'rgba(200,150,60,0.15)',
                  color: D.gold,
                  fontFamily: 'DM Sans, sans-serif',
                  fontWeight: 600,
                }}
              >
                B2B
              </span>
            )}
          </div>
          <div
            style={{ fontFamily: 'Fraunces,serif', fontSize: 15, color: D.gold, fontWeight: 600 }}
          >
            {invoice.total_with_vat.toFixed(2)} lei
          </div>
        </div>
        <div style={{ fontSize: 12, color: D.t3, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          {invoice.oblio_series && invoice.oblio_number ? (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Icon name="receipt" size={12} />
              {invoice.oblio_series}-{invoice.oblio_number}
            </span>
          ) : (
            <span style={{ color, fontWeight: 600 }}>{invoiceStatusLabel(invoice.status)}</span>
          )}
          {invoice.customer_cif && <span>CIF: {invoice.customer_cif}</span>}
          {/* e-Factura (mig 269). Semnalul e PREZENȚA XML-ului întors de Oblio la
              emitere — NU starea din SPV: Menuvia nu cere transmiterea și nu
              interoghează ANAF (audit v3 RES-19; transmiterea se face din contul
              Oblio). Absența pe o factură B2B emisă e un semnal de verificat în
              Oblio, nu o certitudine că nu s-a trimis — de aceea tonul e de
              avertisment, nu de eroare. Doar pe facturi EMISE. */}
          {invoice.status === 'issued' && invoice.is_b2b && (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                color: invoice.has_einvoice ? D.green : D.gold,
                fontWeight: 600,
              }}
              title={
                invoice.has_einvoice
                  ? 'Oblio a întors XML-ul e-Factura la emitere (starea din SPV se vede în Oblio)'
                  : 'Oblio nu a întors e-Factura la emitere — verifică trimiterea în SPV din contul Oblio'
              }
            >
              <Icon name={invoice.has_einvoice ? 'check' : 'alert'} size={12} />
              {invoice.has_einvoice ? 'e-Factura (Oblio)' : 'fără e-Factura la emitere'}
            </span>
          )}
          <span>
            {new Date(invoice.created_at).toLocaleString('ro-RO', {
              dateStyle: 'short',
              timeStyle: 'short',
            })}
          </span>
        </div>
        {invoice.last_error && invoice.status === 'failed' && (
          <div
            style={{
              marginTop: 6,
              padding: 8,
              background: 'rgba(224,85,85,0.06)',
              borderRadius: 6,
              fontSize: 12,
              color: D.red,
              fontFamily: 'monospace',
            }}
          >
            {invoice.last_error}
          </div>
        )}
      </div>

      <div style={{ display: 'flex', gap: 6 }}>
        {invoice.status === 'issued' && invoice.oblio_link && (
          <a
            href={invoice.oblio_link}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              background: D.gold,
              color: '#000',
              textDecoration: 'none',
              borderRadius: 6,
              padding: '6px 12px',
              minHeight: 40,
              fontSize: 12,
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            PDF →
          </a>
        )}
        {invoice.status === 'issued' && (
          <button
            onClick={handleCancel}
            disabled={acting}
            style={{
              background: 'transparent',
              color: D.t3,
              border: `1px solid ${D.border}`,
              borderRadius: 6,
              padding: '6px 10px',
              minHeight: 40,
              fontSize: 12,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            Anulează
          </button>
        )}
      </div>
    </div>
  )
}

// ── Config modal ───────────────────────────────────────────────
function OblioConfigModal({
  restaurantId,
  restaurantName,
  existing,
  onClose,
  onSaved,
  onDeleted,
}: {
  restaurantId: string
  restaurantName: string
  existing: OblioConfig | null
  onClose: () => void
  onSaved: () => void
  onDeleted: () => void
}) {
  const [form, setForm] = useState({
    api_email: existing?.api_email ?? '',
    // Secretul NU se mai citește din DB (mig 287): câmpul gol = nu-l schimba.
    api_secret: '',
    company_cif: existing?.company_cif ?? '',
    company_name: existing?.company_name ?? restaurantName,
    company_address: existing?.company_address ?? '',
    default_series: existing?.default_series ?? 'MENU',
    vat_included: existing?.vat_included ?? true,
    send_email: existing?.send_email ?? true,
    test_mode: existing?.test_mode ?? false,
    is_active: existing?.is_active ?? true,
  })
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const isMobile = useIsMobile()

  async function save() {
    if (!form.api_email || (!existing && !form.api_secret) || !form.company_cif || !form.company_name) {
      setErr('Toate câmpurile marcate cu * sunt obligatorii')
      return
    }
    setSaving(true)
    setErr(null)
    try {
      await saveOblioConfig(
        {
          restaurant_id: restaurantId,
          ...form,
          company_address: form.company_address || null,
          company_state: existing?.company_state ?? null,
          company_city: existing?.company_city ?? null,
          language: 'RO',
        },
        existing !== null,
      )
      onSaved()
    } catch (e) {
      setErr(toUserMessage(e))
    } finally {
      setSaving(false)
    }
  }

  async function remove() {
    const ok = await confirmDialog({
      title: 'Ștergi configurația Oblio?',
      description: 'Facturile existente rămân, dar nu vei mai putea emite altele noi.',
      confirmLabel: 'Șterge',
      ...FISCAL_CONFIRM,
      destructive: true,
    })
    if (!ok) return
    setSaving(true)
    try {
      await deleteOblioConfig(restaurantId)
      onDeleted()
    } catch (e) {
      setErr(toUserMessage(e))
      setSaving(false)
    }
  }

  const fieldStyle: React.CSSProperties = {
    width: '100%',
    background: D.s1,
    border: `1px solid ${D.border}`,
    borderRadius: 6,
    padding: '10px 12px',
    fontSize: 14,
    color: D.t1,
    fontFamily: 'DM Sans, sans-serif',
    boxSizing: 'border-box',
    outline: 'none',
  }
  const labelStyle: React.CSSProperties = {
    display: 'block',
    fontSize: 12,
    color: D.t2,
    marginBottom: 4,
    fontWeight: 500,
  }

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.7)',
        zIndex: 1000,
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
        padding: '40px 16px',
        overflow: 'auto',
      }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          maxWidth: 560,
          width: '100%',
          background: D.s2,
          border: `1px solid ${D.border}`,
          borderRadius: 14,
          padding: 24,
          fontFamily: 'DM Sans, sans-serif',
        }}
      >
        <h2
          style={{
            fontFamily: 'Fraunces,serif',
            fontSize: 22,
            color: D.t1,
            margin: '0 0 6px',
            letterSpacing: '-0.02em',
          }}
        >
          Configurare Oblio
        </h2>
        <p style={{ fontSize: 13, color: D.t2, margin: '0 0 20px' }}>
          Găsești API email + secret în Oblio → Setări → API → Generare cheie.
        </p>

        {err && (
          <div
            style={{
              background: 'rgba(224,85,85,0.1)',
              color: D.red,
              padding: 10,
              borderRadius: 6,
              marginBottom: 12,
              fontSize: 13,
            }}
          >
            {err}
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <label style={labelStyle}>API email (cont Oblio) *</label>
            <input
              type="email"
              style={fieldStyle}
              value={form.api_email}
              onChange={(e) => setForm({ ...form, api_email: e.target.value })}
            />
          </div>

          <div>
            <label style={labelStyle}>API secret {existing ? '(configurat)' : '*'}</label>
            <input
              type="password"
              style={fieldStyle}
              value={form.api_secret}
              onChange={(e) => setForm({ ...form, api_secret: e.target.value })}
              placeholder={existing ? 'Configurat — lasă gol ca să nu-l schimbi' : ''}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 12 }}>
            <div>
              <label style={labelStyle}>CIF firmă *</label>
              <input
                style={fieldStyle}
                value={form.company_cif}
                onChange={(e) => setForm({ ...form, company_cif: e.target.value })}
                placeholder="RO12345678"
              />
            </div>
            <div>
              <label style={labelStyle}>Seria documente *</label>
              <input
                style={fieldStyle}
                value={form.default_series}
                onChange={(e) => setForm({ ...form, default_series: e.target.value.toUpperCase() })}
                placeholder="MENU"
              />
            </div>
          </div>

          <div>
            <label style={labelStyle}>Denumire firmă *</label>
            <input
              style={fieldStyle}
              value={form.company_name}
              onChange={(e) => setForm({ ...form, company_name: e.target.value })}
            />
          </div>

          <div>
            <label style={labelStyle}>Adresă firmă</label>
            <input
              style={fieldStyle}
              value={form.company_address ?? ''}
              onChange={(e) => setForm({ ...form, company_address: e.target.value })}
            />
          </div>

          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              padding: 12,
              background: D.s1,
              borderRadius: 8,
            }}
          >
            <Toggle
              label="Prețurile produselor includ TVA"
              checked={form.vat_included}
              onChange={(v) => setForm({ ...form, vat_included: v })}
            />
            <Toggle
              label="Oblio trimite mail clientului cu factura"
              checked={form.send_email}
              onChange={(v) => setForm({ ...form, send_email: v })}
            />
            <Toggle
              label="Mod test (sandbox Oblio, nu emite documente reale)"
              checked={form.test_mode}
              onChange={(v) => setForm({ ...form, test_mode: v })}
              warning
            />
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, marginTop: 20, justifyContent: 'space-between' }}>
          {existing && (
            <button
              onClick={remove}
              disabled={saving}
              style={{
                background: 'transparent',
                color: D.red,
                border: `1px solid ${D.red}`,
                borderRadius: 8,
                padding: '10px 14px',
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              Șterge config
            </button>
          )}
          <div style={{ display: 'flex', gap: 8, marginLeft: 'auto' }}>
            <button
              onClick={onClose}
              style={{
                background: 'transparent',
                color: D.t2,
                border: `1px solid ${D.border}`,
                borderRadius: 8,
                padding: '10px 18px',
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              Anulează
            </button>
            <button
              onClick={save}
              disabled={saving}
              style={{
                background: D.gold,
                color: '#000',
                border: 'none',
                borderRadius: 8,
                padding: '10px 22px',
                fontSize: 13,
                fontWeight: 600,
                cursor: saving ? 'wait' : 'pointer',
                opacity: saving ? 0.6 : 1,
              }}
            >
              {saving ? 'Se salvează…' : 'Salvează'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

function Toggle({
  label,
  checked,
  onChange,
  warning,
}: {
  label: string
  checked: boolean
  onChange: (v: boolean) => void
  warning?: boolean
}) {
  return (
    <label
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        cursor: 'pointer',
        fontSize: 13,
        color: warning && checked ? D.amber : D.t1,
      }}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        style={{ accentColor: D.gold, width: 16, height: 16, cursor: 'pointer' }}
      />
      {label}
    </label>
  )
}
