// Bucătăria, lotul C3b: ce s-a schimbat după ce comanda a ajuns în bucătărie.
//   • KitchenModifiedNote — insigna „MODIFICAT” + diferența (adăugat / scos /
//     cantitate), pe cardul comenzii, până la „Am văzut” (o atingere).
//   • KitchenCancelledCard — comanda anulată rămâne câteva minute pe tablou,
//     tăiată, cu „ANULAT” și motivul, în loc să dispară tăcut.
// Starea vine din hooks/useKitchenChanges (logica pură: lib/kitchenChanges).
// Textul e al personalului (namespace `kitchen`, patru limbi); numele
// produselor, opțiunile și motivul anulării sunt DATE, netraduse.
import { memo } from 'react'
import { D } from '../lib/constants'
import type { KitchenCancelledEntry, KitchenLineChange } from '../lib/kitchenChanges'
import { useT } from '../i18n/useT'
import { kitchenNs } from '../i18n/ns/kitchen'
import { ordersNs } from '../i18n/ns/orders'
import { commonNs } from '../i18n/ns/common'
import { orderStatusLabel } from '../lib/statusLabels'
import { Button } from './ui/Button'
import { Icon } from './ui/Icon'

const badgeStyle = (color: string, bg: string, border: string) =>
  ({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    background: bg,
    color,
    border: `1px solid ${border}`,
    borderRadius: 6,
    padding: '2px 8px',
    fontSize: 12,
    fontWeight: 800,
    letterSpacing: '0.06em',
    textTransform: 'uppercase',
  }) as const

function ChangeLine({ change }: { change: KitchenLineChange }) {
  const { t } = useT(kitchenNs)
  const removed = change.kind === 'removed'
  const color = removed ? D.redText : change.kind === 'added' ? D.greenText : D.amber
  const qty =
    change.kind === 'qty' ? `${change.from}× → ${change.to}×` : `${change.qty}×`
  const kindLabel =
    change.kind === 'added'
      ? t('change_added')
      : change.kind === 'removed'
        ? t('change_removed')
        : t('change_qty')
  return (
    <div data-testid="kitchen-change" data-kind={change.kind} style={{ fontSize: 14, color: D.t1 }}>
      <span style={{ color, fontWeight: 800, marginRight: 6 }}>
        {removed ? '−' : change.kind === 'added' ? '+' : '±'}
      </span>
      <span style={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums', marginRight: 6 }}>{qty}</span>
      <span style={{ textDecoration: removed ? 'line-through' : undefined, fontWeight: 600 }}>
        {change.name}
      </span>
      <span style={{ fontSize: 11, color, marginLeft: 6 }}>({kindLabel})</span>
      {change.detail !== '' && (
        <div
          style={{
            fontSize: 12,
            color: D.t2,
            paddingLeft: 18,
            textDecoration: removed ? 'line-through' : undefined,
          }}
        >
          {change.detail}
        </div>
      )}
    </div>
  )
}

interface KitchenModifiedNoteProps {
  orderId: string
  changes: readonly KitchenLineChange[]
  onAcknowledge: (orderId: string) => void
}

export const KitchenModifiedNote = memo(function KitchenModifiedNote({
  orderId,
  changes,
  onAcknowledge,
}: KitchenModifiedNoteProps) {
  const { t } = useT(kitchenNs)
  if (changes.length === 0) return null
  return (
    <div
      role="status"
      data-testid="kitchen-modified"
      style={{
        background: D.amberA,
        border: `1.5px solid ${D.amber}`,
        borderRadius: 10,
        padding: '10px 12px',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={badgeStyle(D.onSolid, D.warningSolid, D.amber)}>
          <Icon name="edit" size={13} />
          {t('modified_badge')}
        </span>
        <span style={{ fontSize: 12, color: D.t2 }}>{t('modified_hint')}</span>
      </div>
      {changes.map((c, i) => (
        <ChangeLine key={`${c.kind}-${i}`} change={c} />
      ))}
      <Button
        variant="secondary"
        size="sm"
        fullWidth
        icon={<Icon name="check" size={14} />}
        aria-label={t('modified_ackAria')}
        onClick={() => onAcknowledge(orderId)}
      >
        {t('modified_ack')}
      </Button>
    </div>
  )
})

interface KitchenCancelledCardProps {
  entry: KitchenCancelledEntry
  onDismiss: (orderId: string) => void
}

export const KitchenCancelledCard = memo(function KitchenCancelledCard({
  entry,
  onDismiss,
}: KitchenCancelledCardProps) {
  const { t } = useT(kitchenNs)
  const to = useT(ordersNs)
  const tc = useT(commonNs)
  const { order } = entry
  const reason = typeof order.cancel_reason === 'string' ? order.cancel_reason.trim() : ''
  return (
    <div
      data-testid="kitchen-cancelled"
      style={{
        background: D.redA,
        border: `1.5px solid ${D.red}`,
        borderRadius: 12,
        padding: 16,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
        <div style={{ minWidth: 0 }}>
          <div
            style={{
              fontFamily: D.fontDisplay,
              fontSize: 20,
              fontWeight: 700,
              color: D.t2,
              textDecoration: 'line-through',
            }}
          >
            {order.table?.name ?? to.t('noTable')}
          </div>
          <div style={{ fontSize: 12, color: D.t3, marginTop: 2 }}>
            #{order.id.slice(-6).toUpperCase()}
          </div>
        </div>
        <span style={badgeStyle(D.onSolid, D.dangerSolid, D.red)}>
          <Icon name="close" size={13} />
          {orderStatusLabel(tc, 'cancelled')}
        </span>
      </div>
      <div style={{ fontSize: 13, color: D.redText, fontWeight: 700 }}>{t('cancelled_hint')}</div>
      {reason !== '' && (
        <div style={{ fontSize: 12, color: D.t1, fontStyle: 'italic' }}>
          {t('cancelled_reason', { reason })}
        </div>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        {order.order_items.map((item) => (
          <div
            key={item.id}
            data-testid="kitchen-cancelled-line"
            style={{ fontSize: 14, color: D.t2, textDecoration: 'line-through' }}
          >
            {item.quantity}× {item.product_name_snapshot}
          </div>
        ))}
      </div>
      <Button
        variant="secondary"
        size="sm"
        fullWidth
        icon={<Icon name="check" size={14} />}
        aria-label={t('cancelled_ackAria')}
        onClick={() => onDismiss(order.id)}
      >
        {t('cancelled_ack')}
      </Button>
    </div>
  )
})
