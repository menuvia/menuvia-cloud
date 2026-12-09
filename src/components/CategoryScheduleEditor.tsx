// Programul categoriei în modalul din Meniu → Categorii (lotul C4b, mig 335).
// „Mic dejun” doar 07:00–11:00, eventual doar L–V: în afara ferestrei clienții
// nu văd categoria pe meniul QR / de ridicare și nu o pot comanda (serverul
// refuză cu `category_unavailable`); ospătarul o poate adăuga oricând.
import { D } from '../lib/constants'
import { Inp } from './_dashboard/sharedUI'
import { useT } from '../i18n/useT'
import { categoriesNs } from '../i18n/ns/categories'
import type { Translator } from '../i18n/core'
import type categoriesRo from '../i18n/ns/categories/ro'
import {
  scheduleDayRuns,
  scheduleDraftError,
  scheduleDraftToFields,
  type CategorySchedule,
  type ScheduleDraft,
} from '../lib/categorySchedule'

const DAY_KEYS = ['day_1', 'day_2', 'day_3', 'day_4', 'day_5', 'day_6', 'day_7'] as const
const DAY_ARIA_KEYS = [
  'dayAria_1',
  'dayAria_2',
  'dayAria_3',
  'dayAria_4',
  'dayAria_5',
  'dayAria_6',
  'dayAria_7',
] as const

type CategoriesT = Translator<typeof categoriesRo>['t']

/**
 * Rezumatul programului, în limba personalului: „Vizibilă 07:00–11:00, L–V”.
 * `null` = fără program (nimic de afișat pe rândul din listă).
 */
export function CategoryScheduleSummary({ schedule }: { schedule: CategorySchedule }) {
  const { t } = useT(categoriesNs)
  const text = scheduleSummaryText(schedule, t)
  if (!text) return null
  return <span>{text}</span>
}

function scheduleSummaryText(schedule: CategorySchedule, t: CategoriesT): string | null {
  const from = schedule.available_from ? schedule.available_from.slice(0, 5) : ''
  const until = schedule.available_until ? schedule.available_until.slice(0, 5) : ''
  const runs = scheduleDayRuns(schedule.available_days ?? [])
  const days = runs
    .map(([a, b]) =>
      a === b
        ? t(DAY_KEYS[a - 1])
        : b === a + 1
          ? `${t(DAY_KEYS[a - 1])}, ${t(DAY_KEYS[b - 1])}`
          : `${t(DAY_KEYS[a - 1])}–${t(DAY_KEYS[b - 1])}`,
    )
    .join(', ')
  if (from && until && days) return t('sched_sumWindowDays', { from, until, days })
  if (from && until) return t('sched_sumWindow', { from, until })
  if (days) return t('sched_sumDays', { days })
  return null
}

export function CategoryScheduleEditor({
  value,
  onChange,
}: {
  value: ScheduleDraft
  onChange: (d: ScheduleDraft) => void
}) {
  const { t } = useT(categoriesNs)
  const err = scheduleDraftError(value)
  // Eroarea se leagă DOAR de câmpurile care o produc (recenzia #423): orele
  // pentru o fereastră greșită, grupul de zile pentru „nicio zi”.
  const timeErr = err === 'both_times' || err === 'same_time'
  const daysErr = err === 'no_days'
  const summary = value.enabled ? scheduleSummaryText(scheduleDraftToFields(value), t) : null
  const overnight = value.enabled && value.from !== '' && value.until !== '' && value.until < value.from
  const toggleDay = (d: number) =>
    onChange({
      ...value,
      days: value.days.includes(d) ? value.days.filter((x) => x !== d) : [...value.days, d],
    })

  return (
    <div
      style={{
        borderTop: `1px solid ${D.border}`,
        paddingTop: 13,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div style={{ fontSize: '0.85rem', fontWeight: 600, color: D.t2 }}>{t('sched_title')}</div>
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.82rem', color: D.t1 }}>
        <input
          type="checkbox"
          checked={value.enabled}
          onChange={(e) => onChange({ ...value, enabled: e.target.checked })}
        />
        {t('sched_toggle')}
      </label>
      {!value.enabled ? (
        <div style={{ fontSize: '0.72rem', color: D.t3 }}>{t('sched_always')}</div>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 10 }}>
            <label style={{ flex: 1 }}>
              <span style={{ display: 'block', fontSize: '0.78rem', color: D.t2, marginBottom: 5 }}>
                {t('sched_from')}
              </span>
              <Inp
                type="time"
                label={t('sched_from')}
                value={value.from}
                onChange={(v) => onChange({ ...value, from: v })}
                invalid={timeErr}
                describedBy={timeErr ? 'cat-sched-err' : undefined}
              />
            </label>
            <label style={{ flex: 1 }}>
              <span style={{ display: 'block', fontSize: '0.78rem', color: D.t2, marginBottom: 5 }}>
                {t('sched_until')}
              </span>
              <Inp
                type="time"
                label={t('sched_until')}
                value={value.until}
                onChange={(v) => onChange({ ...value, until: v })}
                invalid={timeErr}
                describedBy={timeErr ? 'cat-sched-err' : undefined}
              />
            </label>
          </div>
          <div
            role="group"
            aria-label={t('sched_days')}
            aria-invalid={daysErr || undefined}
            aria-describedby={daysErr ? 'cat-sched-err' : undefined}
            style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}
          >
            {DAY_KEYS.map((key, i) => {
              const d = i + 1
              const on = value.days.includes(d)
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={on}
                  aria-label={t(DAY_ARIA_KEYS[i])}
                  onClick={() => toggleDay(d)}
                  style={{
                    minWidth: 44,
                    minHeight: 36,
                    borderRadius: 8,
                    border: `1px solid ${on ? D.gold : D.border}`,
                    background: on ? D.goldA : D.s3,
                    color: on ? D.t1 : D.t3,
                    fontSize: '0.78rem',
                    cursor: 'pointer',
                  }}
                >
                  {t(key)}
                </button>
              )
            })}
          </div>
          {overnight && <div style={{ fontSize: '0.72rem', color: D.t3 }}>{t('sched_overnight')}</div>}
          {err ? (
            <div id="cat-sched-err" role="alert" style={{ fontSize: '0.75rem', color: D.red }}>
              {t(err === 'both_times' ? 'sched_errBoth' : err === 'same_time' ? 'sched_errSame' : 'sched_errDays')}
            </div>
          ) : (
            <div style={{ fontSize: '0.78rem', color: D.t1 }}>{summary ?? t('sched_always')}</div>
          )}
          <div style={{ fontSize: '0.72rem', color: D.t3, lineHeight: 1.5 }}>{t('sched_hint')}</div>
        </>
      )}
    </div>
  )
}
