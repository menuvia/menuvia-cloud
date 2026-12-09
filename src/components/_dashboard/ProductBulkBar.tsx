// Acțiunile în LOT din fila Produse (lotul C4e): bifezi produsele de pe
// ecran, apoi activezi / dezactivezi / muți în altă categorie / ștergi toate
// odată. Înainte, mutarea a 20 de produse dintr-o categorie greșit importată
// însemna 20 de fișe deschise și salvate pe rând.
//
// Componenta e doar UI: ținta reală a acțiunii (selecția ∩ ce e afișat), lotul
// trimis serverului și raportarea erorilor stau în ProductsTab + lib/productBulk
// + useProducts. Mutarea e doar în categorii REALE: „Fără categorie” ar scoate
// produsele din meniul clienților dintr-o singură apăsare.
import { D } from '../../lib/constants'
import { inp } from './sharedUI'
import { Button } from '../ui/Button'
import { useT } from '../../i18n/useT'
import { productsNs } from '../../i18n/ns/products'
import type { Category } from '../../hooks/useData'

/** Bifa de pe rândul unui produs. Ținta de atingere e eticheta (≥ 36px). */
export function ProductSelectBox({
  name,
  checked,
  disabled,
  onChange,
}: {
  name: string
  checked: boolean
  disabled?: boolean
  onChange: () => void
}) {
  const { t } = useT(productsNs)
  return (
    <label
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        minWidth: 36,
        minHeight: 36,
        margin: '-8px -4px -8px -8px',
        cursor: disabled ? 'default' : 'pointer',
        flexShrink: 0,
      }}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        aria-label={t('bulk_selectOne', { name })}
        style={{ width: 18, height: 18, accentColor: D.gold, cursor: 'inherit' }}
      />
    </label>
  )
}

export type BulkAction = 'activate' | 'deactivate' | 'move' | 'delete'

export function ProductBulkBar({
  visibleCount,
  selectedCount,
  allSelected,
  categories,
  busy,
  onToggleAll,
  onClear,
  onActivate,
  onDeactivate,
  onMove,
  onDelete,
}: {
  visibleCount: number
  /** Câte dintre produsele AFIȘATE sunt bifate (ținta acțiunilor). */
  selectedCount: number
  allSelected: boolean
  categories: readonly Category[]
  /** Acțiunea în zbor (butoanele stau blocate), sau null. */
  busy: BulkAction | null
  onToggleAll: () => void
  onClear: () => void
  onActivate: () => void
  onDeactivate: () => void
  onMove: (categoryId: string) => void
  onDelete: () => void
}) {
  const { t, tp } = useT(productsNs)
  if (visibleCount === 0) return null
  const any = selectedCount > 0
  const locked = busy !== null
  return (
    <div
      role="toolbar"
      aria-label={t('bulk_toolbar')}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        flexWrap: 'wrap',
        padding: '8px 12px',
        marginBottom: 10,
        background: any ? D.goldA : D.s2,
        border: `1px solid ${any ? D.goldBorder : D.border}`,
        borderRadius: 10,
        fontSize: '0.8rem',
        color: D.t2,
      }}
    >
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 36, cursor: 'pointer' }}>
        <input
          type="checkbox"
          checked={allSelected}
          disabled={locked}
          onChange={onToggleAll}
          style={{ width: 18, height: 18, accentColor: D.gold }}
        />
        <span>{any ? tp('bulk_selected', selectedCount) : t('bulk_selectAll', { n: visibleCount })}</span>
      </label>
      {any && (
        <>
          <Button
            variant="secondary"
            size="sm"
            loading={busy === 'activate'}
            disabled={locked}
            onClick={onActivate}
          >
            {t('bulk_activate')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            loading={busy === 'deactivate'}
            disabled={locked}
            onClick={onDeactivate}
          >
            {t('bulk_deactivate')}
          </Button>
          {categories.length > 0 && (
            <select
              aria-label={t('bulk_moveTo')}
              value=""
              disabled={locked}
              onChange={(e) => {
                if (e.target.value) onMove(e.target.value)
              }}
              style={{ ...inp, width: 'auto', maxWidth: 220, height: 36, fontSize: '0.8rem' }}
            >
              <option value="">{t('bulk_moveTo')}</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {[c.emoji, c.name].filter(Boolean).join(' ')}
                </option>
              ))}
            </select>
          )}
          <Button
            variant="danger"
            size="sm"
            loading={busy === 'delete'}
            disabled={locked}
            onClick={onDelete}
          >
            {t('bulk_delete')}
          </Button>
          <Button variant="ghost" size="sm" disabled={locked} onClick={onClear}>
            {t('bulk_clear')}
          </Button>
        </>
      )}
    </div>
  )
}
