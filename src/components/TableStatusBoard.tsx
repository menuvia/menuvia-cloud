// =============================================================
// Menuvia — src/components/TableStatusBoard.tsx
// Panou „Stadiu mese" (Pro/Fiscalizare) — vezi starea FIECĂREI mese dintr-o
// privire: liberă / ocupată / de servit / cheamă ospătar, cu total pe toate
// rundele, de cât timp e deschisă, câte runde, și „+ Adaugă la masă" (rundă
// nouă pe aceeași masă — clientul mai vrea un desert / o băutură fără haos).
// Două moduri: Grilă (universal) și Hartă (colorează harta sălii desenată).
// Zero cod nou de infrastructură: agregă din comenzile deschise (useOrders,
// realtime) + apelurile de ospătar. Fără migrație.
// =============================================================

import { memo, useCallback, useEffect, useMemo, useState, type ReactNode, type CSSProperties } from 'react'
import { D } from '../lib/constants'
import { Icon } from './ui/Icon'
import { EmptyState } from './ui/EmptyState'
import type { IconName } from './ui/Icon'
import type { Order, WaiterCall } from '../lib/orders'
import type { FloorLayout } from '../lib/floorPlan'
import { compareTableNames } from '../lib/tableSort'
import TableStatusMap, { type MapTableState } from './TableStatusMap'
import { useT } from '../i18n/useT'
import { waiterNs } from '../i18n/ns/waiter'
import { commonNs } from '../i18n/ns/common'
import { tableStateLabel } from '../lib/statusLabels'
import type { Translator } from '../i18n/core'
import type waiterRo from '../i18n/ns/waiter/ro'
import { alpha } from '../lib/color'
// Lotul C2c: mesele din afara listei, rezervările, etajele hărții.
import {
  boardReservationsByTable,
  groupBoardOrders,
  initialFloorIndex,
  placedTableIds,
  type BoardReservation,
} from '../lib/tableBoard'
import { formatTimeInZone } from '../lib/dates'
import { useRestaurantModules } from '../hooks/useRestaurantModules'

type WaiterT = Translator<typeof waiterRo>

interface BoardTable {
  id: string
  name: string
  seats: number | null
}

type TableState = 'bill' | 'calling' | 'ready' | 'occupied' | 'reserved' | 'free'

interface TableStatusBoardProps {
  tables: BoardTable[]
  orders: Order[] // comenzile deschise (deja filtrate pe scope-ul ospătarului)
  waiterCalls: WaiterCall[] // apeluri pending
  onAddToTable: (tableId: string | null) => void
  renderOrderCard: (order: Order) => ReactNode
  floorLayout?: FloorLayout | null // harta sălii desenată (dacă există)
  // Rezervările zilei (lotul C2c). Se afișează doar cu modulul
  // `reservations` pornit (gate-ul de mai jos); lipsă/gol = panoul de dinainte.
  reservations?: readonly BoardReservation[]
  timeZone?: string // fusul localului, pentru ora rezervării
  // Restaurantul — pentru gate-ul pe modulul `reservations` (citit aici, ca
  // pagina să nu mai poarte încă un hook).
  restaurantId?: string | null
  // Lista meselor e CUNOSCUTĂ (încărcată fără eroare). `false` = încă se
  // încarcă / a picat / tocmai s-a schimbat restaurantul: o comandă pe o masă
  // din afara listei NU primește atunci nota „nu mai e activă” (ar fi falsă).
  // Lipsă = cunoscută (comportamentul de dinainte).
  tablesKnown?: boolean
}

// Meta per stare: culoare, etichetă, icon. Ordinea de mai jos = și prioritatea
// de sortare (worst-first): cere nota → cheamă → de servit → ocupată → liberă.
// NUMELE stării vine din sursa unică `lib/statusLabels` (lotul C2f): același
// nume ca pe harta sălii din editor.
const STATE_META: Record<
  TableState,
  { color: string; icon: IconName; priority: number }
> = {
  bill: { color: D.red, icon: 'receipt', priority: 0 },
  calling: { color: D.amber, icon: 'bell', priority: 1 },
  ready: { color: D.green, icon: 'check', priority: 2 },
  occupied: { color: D.gold, icon: 'utensils', priority: 3 },
  // Lotul C2c: masă fără comenzi, dar ținută de o rezervare (așezată sau care
  // începe în următoarele 2 ore) — nu e „Liberă” pentru un client nou.
  reserved: { color: D.info, icon: 'calendar', priority: 4 },
  free: { color: D.t3, icon: 'table', priority: 5 },
}

// „de 45 min" / „de 1h 20m" din cel mai vechi created_at al rundelor.
function openSince(oldestIso: string, now: number, t: WaiterT['t']): string {
  const mins = Math.max(0, Math.floor((now - new Date(oldestIso).getTime()) / 60000))
  if (mins < 60) return t('board_openMin', { n: mins })
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return m === 0 ? t('board_openH', { h }) : t('board_openHM', { h, m })
}

interface ComputedTable {
  key: string
  id: string | null
  name: string
  seats: number | null
  orders: Order[]
  state: TableState
  total: number
  rounds: number
  oldestIso: string | null
  reservation: BoardReservation | null
  // Masa nu e în lista panoului (dezactivată / lista necitită): cardul rămâne
  // pentru comenzile ei, dar fără „Adaugă la masă”.
  offList: boolean
  // Nota „nu mai e activă” se afișează doar când lista meselor e cunoscută.
  offListKnown: boolean
}

// Rândul rezervării de pe card: așezată, întârziată sau la ora ei.
function reservationLine(
  r: BoardReservation,
  now: number,
  timeZone: string | undefined,
  t: WaiterT['t'],
  tp: WaiterT['tp'],
): string {
  const time = formatTimeInZone(r.starts_at, timeZone)
  const name = r.customer_name
  const head =
    r.status === 'seated'
      ? t('board_resvSeated', { name })
      : Date.parse(r.starts_at) < now
        ? t('board_resvLate', { time, name })
        : t('board_resvAt', { time, name })
  return `${head} · ${tp('board_resvParty', r.party_size)}`
}

// Un card de masă — folosit de grilă ȘI de detaliul de sub hartă.
const BoardTableCard = memo(function BoardTableCard({
  c,
  now,
  timeZone,
  isOpen,
  onToggle,
  onAddToTable,
  renderOrderCard,
}: {
  c: ComputedTable
  now: number
  timeZone?: string
  isOpen: boolean
  onToggle: (key: string) => void
  onAddToTable: (tableId: string | null) => void
  renderOrderCard: (order: Order) => ReactNode
}) {
  const { t, tp, fmt } = useT(waiterNs)
  const tc = useT(commonNs)
  const meta = STATE_META[c.state]
  const occupied = c.rounds > 0
  return (
    <div
      style={{
        background: D.s2,
        border: `1px solid ${occupied ? alpha(meta.color, 33) : D.border}`,
        borderRadius: 14,
        padding: 16,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        boxShadow:
          c.state === 'bill' || c.state === 'calling' ? `inset 3px 0 0 ${meta.color}` : 'none',
      }}
    >
      {/* Antet: nume masă + locuri + pastilă de status */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
          <Icon name="table" size={16} color={occupied ? meta.color : D.t3} />
          <span
            style={{
              fontFamily: 'Fraunces, Georgia, serif',
              fontSize: 16,
              fontWeight: 700,
              color: D.t1,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {c.name}
          </span>
          {c.seats != null && (
            <span style={{ fontSize: 11, color: D.t3, flexShrink: 0 }}>{tp('seats', c.seats)}</span>
          )}
        </div>
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            background: alpha(meta.color, 12),
            color: meta.color,
            borderRadius: 20,
            padding: '2px 9px',
            fontSize: 11,
            fontWeight: 700,
            whiteSpace: 'nowrap',
            flexShrink: 0,
          }}
        >
          <Icon name={meta.icon} size={12} color={meta.color} />
          {tableStateLabel(tc, c.state)}
        </span>
      </div>

      {c.reservation != null && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 12,
            color: D.info,
            lineHeight: 1.4,
          }}
        >
          <Icon name="calendar" size={13} color={D.info} />
          <span>{reservationLine(c.reservation, now, timeZone, t, tp)}</span>
        </div>
      )}
      {c.offList && c.offListKnown && (
        <div style={{ fontSize: 12, color: D.amber, lineHeight: 1.4 }}>{t('board_offList')}</div>
      )}

      {occupied ? (
        <>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
            <span
              style={{
                fontFamily: 'Fraunces, Georgia, serif',
                fontSize: 22,
                fontWeight: 700,
                color: D.t1,
              }}
            >
              {fmt.money(c.total)}
            </span>
            <span style={{ fontSize: 12, color: D.t2 }}>
              {tp('board_rounds', c.rounds)}
              {c.oldestIso ? ` · ${openSince(c.oldestIso, now, t)}` : ''}
            </span>
          </div>

          <div
            style={{
              fontSize: 12,
              color: D.t2,
              lineHeight: 1.5,
              display: '-webkit-box',
              WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
            }}
          >
            {c.orders
              .flatMap((o) => o.order_items)
              .map((it) => `${it.product_name_snapshot} ×${it.quantity}`)
              .join(', ')}
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {/* Pe o masă din afara listei CUNOSCUTE nu se adaugă runde; cu lista
                necunoscută butonul rămâne (WaiterEntry cade pe fluxul normal
                dacă masa nu mai e activă). */}
            {(!c.offList || !c.offListKnown) && (
              <button onClick={() => onAddToTable(c.id)} style={primaryBtn}>
                <Icon name="plus" size={15} />
                {t('board_addToTable')}
              </button>
            )}
            <button onClick={() => onToggle(c.key)} aria-expanded={isOpen} style={ghostBtn}>
              {isOpen ? t('board_hide') : t('board_show', { n: c.rounds })}
              <Icon name={isOpen ? 'chevronDown' : 'chevronRight'} size={14} />
            </button>
          </div>

          {isOpen && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 2 }}>
              {c.orders.map((o) => (
                <div key={o.id}>{renderOrderCard(o)}</div>
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          <div style={{ fontSize: 12, color: D.t3 }}>{t('board_noOrders')}</div>
          {c.id != null && (
            <button onClick={() => onAddToTable(c.id)} style={ghostBtnWide}>
              <Icon name="plus" size={15} />
              {t('board_openOrder')}
            </button>
          )}
        </>
      )}
    </div>
  )
})

export default function TableStatusBoard({
  tables,
  orders,
  waiterCalls,
  onAddToTable,
  renderOrderCard,
  floorLayout,
  reservations,
  timeZone,
  restaurantId,
  tablesKnown = true,
}: TableStatusBoardProps) {
  const { t } = useT(waiterNs)
  const tc = useT(commonNs)
  // Rezervările apar pe mese DOAR cu modulul `reservations` pornit (default
  // OFF, mig 200). Modulele necitite (eroare de rețea) nu ascund informația:
  // rândurile vin oricum din RLS-ul personalului (mig 073) și sunt doar afișaj.
  const modules = useRestaurantModules(restaurantId)
  const reservationsOn = modules.isEnabled('reservations') || modules.loadError
  const boardReservations = reservationsOn ? reservations : undefined
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [mapMode, setMapMode] = useState<'grid' | 'map'>('grid')
  // Cheia cardului selectat sub hartă (id-ul mesei, sau '__none__' pentru
  // „Fără masă”): se poate alege și din lista meselor care nu sunt pe hartă.
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  // Etajul afișat pe hartă (lotul C2c: înainte doar primul etaj se vedea).
  const [floorPick, setFloorPick] = useState<number | null>(null)
  // OPT-9: `now` e stare cu tick de 30s — înainte era Date.now() la fiecare
  // render, ceea ce invalida orice memoizare a derivărilor de mai jos.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [])

  // OPT-9: TOATE derivările (grupări, stări, sortare, countere) se
  // recalculează doar când se schimbă datele — nu la fiecare render
  // (expand/collapse, selecție pe hartă). Tick-ul de 30 s intră și el din
  // lotul C2c: fereastra rezervărilor („următoarele 2 ore”) curge cu timpul.
  const derived = useMemo(() => {
  // Grupăm comenzile deschise pe masă. Comenzile pe o masă care nu e în listă
  // (dezactivată / lista necitită) NU se mai pierd: primesc card propriu.
  const groups = groupBoardOrders(new Set(tables.map((tb) => tb.id)), orders)
  // Mesele cu comenzi deschise (din listă sau nu): o rezervare așezată rămâne
  // afișată pe ele oricât; fără comenzi, doar imediat după așezare.
  const busyTableIds = new Set<string>(groups.byTable.keys())
  for (const off of groups.offList) busyTableIds.add(off.id)
  const resvByTable = boardReservationsByTable(boardReservations ?? [], now, busyTableIds)

  // Apeluri pending pe fiecare masă (bill = cere nota, prioritate peste chemarea simplă).
  const callByTable = new Map<string, 'bill' | 'waiter'>()
  for (const c of waiterCalls) {
    if (c.status !== 'pending' || !c.table_id) continue
    const kind = c.call_type === 'bill' ? 'bill' : 'waiter'
    const existing = callByTable.get(c.table_id)
    if (existing !== 'bill') callByTable.set(c.table_id, kind)
  }

  function computeState(
    tableId: string | null,
    tableOrders: Order[],
    reservation: BoardReservation | null,
  ): TableState {
    if (tableId) {
      const call = callByTable.get(tableId)
      if (call === 'bill') return 'bill'
      if (call === 'waiter') return 'calling'
    }
    if (tableOrders.some((o) => o.status === 'ready')) return 'ready'
    if (tableOrders.length > 0) return 'occupied'
    if (reservation != null) return 'reserved'
    return 'free'
  }

  function tableCard(
    id: string,
    name: string,
    seats: number | null,
    tableOrders: Order[],
    offList: boolean,
  ): ComputedTable {
    const total = tableOrders.reduce((s, o) => s + o.total, 0)
    const oldestIso =
      tableOrders.length > 0
        ? tableOrders.reduce(
            (min, o) => (o.created_at < min ? o.created_at : min),
            tableOrders[0]!.created_at,
          )
        : null
    const reservation = resvByTable.get(id) ?? null
    return {
      key: id,
      id,
      name,
      seats,
      orders: tableOrders,
      state: computeState(id, tableOrders, reservation),
      total,
      rounds: tableOrders.length,
      oldestIso,
      reservation,
      offList,
      offListKnown: tablesKnown,
    }
  }

  const computed: ComputedTable[] = tables.map((tb) =>
    tableCard(tb.id, tb.name, tb.seats, groups.byTable.get(tb.id) ?? [], false),
  )
  for (const off of groups.offList) {
    computed.push(tableCard(off.id, off.name ?? t('board_unknownTable'), null, off.orders, true))
  }

  // Comenzi fără masă (takeaway / manual „Fără masă") — pseudo-card separat.
  const noneOrders = groups.none
  if (noneOrders.length > 0) {
    const total = noneOrders.reduce((s, o) => s + o.total, 0)
    const oldestIso = noneOrders.reduce(
      (min, o) => (o.created_at < min ? o.created_at : min),
      noneOrders[0]!.created_at,
    )
    computed.push({
      key: '__none__',
      id: null,
      name: t('noTable'),
      seats: null,
      orders: noneOrders,
      state: 'occupied',
      total,
      rounds: noneOrders.length,
      oldestIso,
      reservation: null,
      offList: false,
      offListKnown: tablesKnown,
    })
  }

  // Sortare worst-first: prioritate de stare, apoi cele ocupate cu cea mai
  // veche comandă sus (așteaptă cel mai mult), iar cele libere alfabetic.
  computed.sort((a, b) => {
    const pa = STATE_META[a.state].priority
    const pb = STATE_META[b.state].priority
    if (pa !== pb) return pa - pb
    if (a.oldestIso && b.oldestIso) return a.oldestIso < b.oldestIso ? -1 : 1
    // Același comparator ca listele de mese (lib/tableSort.ts, lotul C5b).
    return compareTableNames(a, b)
  })

  const occupiedCount = computed.filter((c) => c.rounds > 0).length
  const freeCount = computed.filter((c) => c.state === 'free').length
  const reservedCount = computed.filter((c) => c.state === 'reserved').length
  const attentionCount = computed.filter(
    (c) => c.state === 'bill' || c.state === 'calling' || c.state === 'ready',
  ).length

  return { computed, occupiedCount, freeCount, reservedCount, attentionCount }
  }, [tables, orders, waiterCalls, boardReservations, now, tablesKnown, t])
  const { computed, occupiedCount, freeCount, reservedCount, attentionCount } = derived

  // ATENȚIE: toate hook-urile ÎNAINTE de orice early-return (Rules of Hooks).
  // `toggle` era declarat DUPĂ early-return-ul de „nicio masă" → la tranziția
  // gol→populat React vedea mai multe hook-uri decât la randarea precedentă
  // („Rendered more hooks than during the previous render") și panoul crăpa.
  const toggle = useCallback((key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  // Gol doar când nu există NICIUN card: nici mese, nici comenzi (cu masă
  // necunoscută sau fără masă) — înainte comenzile pe mese inactive erau
  // ascunse sub „Nicio masă configurată”.
  if (computed.length === 0) {
    return (
      <EmptyState
        icon="table"
        title={t('board_emptyTitle')}
        description={t('board_emptyDesc')}
      />
    )
  }

  // ── Pregătire pentru modul Hartă ──
  // Harta există dacă ORICE etaj are mese (înainte doar primul conta).
  const floors = floorLayout?.floors ?? []
  const hasMap = floors.some((f) => f.tables.length > 0)
  const floorIndex =
    floorPick != null && floorPick < floors.length ? floorPick : initialFloorIndex(floorLayout)
  const tablesByName = new Map<string, string>()
  for (const tb of tables) tablesByName.set(tb.name.trim().toLowerCase(), tb.id)
  // Cardurile care nu apar pe NICIUN etaj (mese nedesenate, mese inactive,
  // „Fără masă”) — pe hartă primesc o listă proprie, ca să nu dispară.
  const placed = placedTableIds(floorLayout, tablesByName)
  const offMap = computed.filter((c) => c.id == null || !placed.has(c.id))
  const stateById = new Map<string, MapTableState>()
  for (const c of computed) {
    if (c.id == null) continue
    const meta = STATE_META[c.state]
    stateById.set(c.id, {
      color: meta.color,
      label: tableStateLabel(tc, c.state),
      occupied: c.rounds > 0,
      total: c.total,
    })
  }
  const selected = selectedKey != null ? computed.find((c) => c.key === selectedKey) ?? null : null

  return (
    <div>
      {/* Rezumat rapid + comutator Grilă/Hartă (dacă există o hartă desenată) */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 8,
          marginBottom: 14,
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <SummaryPill label={t('board_attention')} value={attentionCount} color={D.amber} />
          <SummaryPill label={t('board_occupied')} value={occupiedCount} color={D.gold} />
          {reservedCount > 0 && (
            <SummaryPill label={t('board_reserved')} value={reservedCount} color={D.info} />
          )}
          <SummaryPill label={t('board_free')} value={freeCount} color={D.t3} />
        </div>
        {hasMap && (
          <div
            role="tablist"
            aria-label={t('board_modeAria')}
            style={{
              display: 'inline-flex',
              gap: 4,
              background: D.s2,
              border: `1px solid ${D.border}`,
              borderRadius: 10,
              padding: 3,
            }}
          >
            {(
              [
                ['grid', 'board_grid', 'menu'],
                ['map', 'board_map', 'table'],
              ] as const
            ).map(([m, labelKey, icon]) => {
              const active = mapMode === m
              return (
                <button
                  key={m}
                  role="tab"
                  aria-selected={active}
                  onClick={() => setMapMode(m)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    minHeight: 38,
                    padding: '0 12px',
                    borderRadius: 8,
                    border: 'none',
                    cursor: 'pointer',
                    fontFamily: 'DM Sans, sans-serif',
                    fontSize: 12,
                    fontWeight: 600,
                    background: active ? D.gold : 'transparent',
                    color: active ? D.bg : D.t2,
                    whiteSpace: 'nowrap',
                  }}
                >
                  <Icon name={icon} size={14} color={active ? D.bg : D.t2} />
                  {t(labelKey)}
                </button>
              )
            })}
          </div>
        )}
      </div>

      {mapMode === 'map' && hasMap && floorLayout != null ? (
        <div>
          {floors.length > 1 && (
            <div
              role="tablist"
              aria-label={t('board_floorAria')}
              style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}
            >
              {floors.map((f, i) => (
                <button
                  key={f.id}
                  role="tab"
                  aria-selected={i === floorIndex}
                  onClick={() => setFloorPick(i)}
                  style={{
                    ...ghostBtn,
                    minHeight: 38,
                    background: i === floorIndex ? D.gold : D.s3,
                    color: i === floorIndex ? D.bg : D.t1,
                  }}
                >
                  {f.name}
                </button>
              ))}
            </div>
          )}
          <TableStatusMap
            layout={floorLayout}
            floorIndex={floorIndex}
            stateById={stateById}
            tablesByName={tablesByName}
            selectedId={selected?.id ?? null}
            onSelectTable={setSelectedKey}
          />
          {offMap.length > 0 && (
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: 6,
                marginTop: 10,
              }}
            >
              <span style={{ fontSize: 12, color: D.t3 }}>{t('board_offMap')}</span>
              {offMap.map((c) => {
                const meta = STATE_META[c.state]
                const active = c.key === selectedKey
                return (
                  <button
                    key={c.key}
                    onClick={() => setSelectedKey(c.key)}
                    aria-pressed={active}
                    aria-label={`${c.name} — ${tableStateLabel(tc, c.state)}`}
                    style={{
                      ...ghostBtn,
                      minHeight: 38,
                      gap: 6,
                      border: `1px solid ${active ? meta.color : D.border}`,
                    }}
                  >
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: '50%',
                        background: meta.color,
                        flexShrink: 0,
                      }}
                    />
                    {c.name}
                  </button>
                )
              })}
            </div>
          )}
          <div style={{ marginTop: 12 }}>
            {selected != null ? (
              <BoardTableCard
                c={selected}
                now={now}
                timeZone={timeZone}
                isOpen={expanded.has(selected.key)}
                onToggle={toggle}
                onAddToTable={onAddToTable}
                renderOrderCard={renderOrderCard}
              />
            ) : (
              <div
                style={{
                  textAlign: 'center',
                  color: D.t3,
                  fontSize: 13,
                  padding: '12px 8px',
                }}
              >
                {t('board_tapHint')}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))',
            gap: 12,
            alignItems: 'start',
          }}
        >
          {computed.map((c) => (
            <BoardTableCard
              key={c.key}
              c={c}
              now={now}
              timeZone={timeZone}
              isOpen={expanded.has(c.key)}
              onToggle={toggle}
              onAddToTable={onAddToTable}
              renderOrderCard={renderOrderCard}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function SummaryPill({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        background: D.s2,
        border: `1px solid ${D.border}`,
        borderRadius: 20,
        padding: '5px 12px',
        fontSize: 12,
        color: D.t2,
      }}
    >
      <span style={{ width: 8, height: 8, borderRadius: '50%', background: color, flexShrink: 0 }} />
      <strong style={{ color: D.t1, fontVariantNumeric: 'tabular-nums' }}>{value}</strong>
      {label}
    </span>
  )
}

const primaryBtn: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 5,
  background: D.gold,
  color: D.bg,
  border: 'none',
  borderRadius: 9,
  padding: '0 14px',
  minHeight: 44,
  fontFamily: 'DM Sans, sans-serif',
  fontSize: 13,
  fontWeight: 700,
  cursor: 'pointer',
  flex: '1 1 auto',
  whiteSpace: 'nowrap',
}

const ghostBtn: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 4,
  background: D.s3,
  color: D.t1,
  border: `1px solid ${D.border}`,
  borderRadius: 9,
  padding: '0 12px',
  minHeight: 44,
  fontFamily: 'DM Sans, sans-serif',
  fontSize: 13,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const ghostBtnWide: CSSProperties = {
  ...ghostBtn,
  width: '100%',
}
