// Editarea pe loc a unui rând de opțiune / extra și butoanele de ordine
// (lotul C4c). Folosite de Meniu → Opțiuni (ModifiersTab) și de secțiunea
// „Extras & Pereche” din fișa produsului (ProductsTab).
//
// Componentele NU au text propriu: etichetele vin traduse de la apelant (fiecare
// ecran are namespace-ul lui), deci aici nu intră niciun dicționar.
// Ordinea se schimbă cu butoane sus/jos, nu prin tragere: merge cu tastatura,
// cu cititorul de ecran și pe telefon, fără o dependență nouă.
import { useId, useState } from 'react'
import { D } from '../../lib/constants'
import { Inp } from './sharedUI'
import { Button } from '../ui/Button'
import type { ItemDraft } from '../../lib/optionEdit'

export type { ItemDraft }

export function InlineItemEditor({
  initial,
  labels,
  error,
  onSubmit,
  onCancel,
  onChange,
  withEmoji = false,
}: {
  initial: ItemDraft
  labels: { name: string; price: string; emoji?: string; save: string; cancel: string }
  /** Eroarea de validare, deja tradusă (null = nicio eroare). */
  error: string | null
  /** Întoarce după ce apelantul a hotărât (validare / scriere); cât timp
   *  promisiunea e în aer butonul „Salvează” e dezactivat (fără dublu-submit). */
  onSubmit: (draft: ItemDraft) => Promise<void>
  onCancel: () => void
  /** Fiecare tastă, ca apelantul să țină ciorna (și semnalul „nesalvat”)
   *  dincolo de viața editorului: o secțiune strânsă îl demontează. */
  onChange?: (draft: ItemDraft) => void
  withEmoji?: boolean
}) {
  const [draft, setDraftState] = useState<ItemDraft>(initial)
  function setDraft(update: (d: ItemDraft) => ItemDraft) {
    const next = update(draft)
    setDraftState(next)
    onChange?.(next)
  }
  const [busy, setBusy] = useState(false)
  const errId = useId()

  async function submit() {
    if (busy) return
    setBusy(true)
    try {
      await onSubmit(draft)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      onKeyDown={(e: React.KeyboardEvent<HTMLDivElement>) => {
        // Escape anulează DOAR editarea: `preventDefault` îl oprește să închidă
        // și fișa produsului din jur (FocusTrap ignoră un Escape deja tratat).
        if (e.key === 'Escape') {
          e.preventDefault()
          onCancel()
        }
        // Enter salvează DOAR dintr-un câmp: pe butonul „Anulează” Enter îl apasă pe el.
        else if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
          e.preventDefault()
          void submit()
        }
      }}
      style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }}
    >
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        {withEmoji && labels.emoji != null ? (
          <div style={{ width: 48 }}>
            <Inp label={labels.emoji} value={draft.emoji} onChange={(v) => setDraft((d) => ({ ...d, emoji: v }))} />
          </div>
        ) : null}
        <div style={{ flex: '1 1 120px' }}>
          <Inp
            label={labels.name}
            value={draft.name}
            onChange={(v) => setDraft((d) => ({ ...d, name: v }))}
            invalid={error != null}
            describedBy={error != null ? errId : undefined}
          />
        </div>
        <div style={{ width: 96 }}>
          <Inp
            label={labels.price}
            value={draft.price}
            inputMode="decimal"
            onChange={(v) => setDraft((d) => ({ ...d, price: v }))}
            invalid={error != null}
            describedBy={error != null ? errId : undefined}
          />
        </div>
        <Button size="sm" variant="primary" loading={busy} onClick={() => void submit()}>
          {labels.save}
        </Button>
        <Button size="sm" variant="secondary" disabled={busy} onClick={onCancel}>
          {labels.cancel}
        </Button>
      </div>
      {error != null ? (
        <div id={errId} role="alert" style={{ color: D.red, fontSize: '0.76rem' }}>
          {error}
        </div>
      ) : null}
    </div>
  )
}

/** Sus/jos pentru un rând; dezactivate la margine sau cât o salvare e în aer. */
export function ReorderButtons({
  upLabel,
  downLabel,
  canUp,
  canDown,
  busy,
  onMove,
}: {
  upLabel: string
  downLabel: string
  canUp: boolean
  canDown: boolean
  busy: boolean
  onMove: (dir: -1 | 1) => void
}) {
  return (
    <span style={{ display: 'inline-flex', gap: 2 }}>
      <Button variant="ghost" size="sm" aria-label={upLabel} title={upLabel} disabled={busy || !canUp} onClick={() => onMove(-1)}>
        ↑
      </Button>
      <Button
        variant="ghost"
        size="sm"
        aria-label={downLabel}
        title={downLabel}
        disabled={busy || !canDown}
        onClick={() => onMove(1)}
      >
        ↓
      </Button>
    </span>
  )
}
