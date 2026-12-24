// ─────────────────────────────────────────────────────────────
// WaiterAssignments — Alocare mese pe ospătari
// Owner/Manager alocă mesele restaurantului pe ospătari activi.
// Fiecare ospătar vede pe telefon DOAR comenzile de la mesele lui.
// ─────────────────────────────────────────────────────────────
import { useState, useEffect, useCallback } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../contexts/AuthContext'
import { D } from '../lib/constants'
import { QueryError } from './PageLoader'
import { Icon } from './ui/Icon'
import { EmptyState } from './ui/EmptyState'
import { Skeleton } from './ui/Skeleton'
import { confirm } from './ui/confirm'
import { alpha } from '../lib/color'
import { sortTablesByName } from '../lib/tableSort'
// Lotul L4b: textele vin din namespace-ul `waiter`; erorile prin
// `describeStaffError` (în română exact `toUserMessage` de dinainte).
import { useT } from '../i18n/useT'
import { waiterNs } from '../i18n/ns/waiter'
import { commonNs } from '../i18n/ns/common'
import { describeStaffError } from '../i18n/staffErrors'
import { fillNodes } from '../i18n/fillNodes'
import type { StringKey } from '../i18n/core'
import type waiterRo from '../i18n/ns/waiter/ro'

interface Props {
  restaurantId: string
}

interface WaiterMember {
  user_id: string
  role: string
  profile: { full_name: string | null; email: string | null } | null
}
interface Table {
  id: string
  name: string
  seats: number | null
}

// Rolul intern (engleză) → cheia etichetei afișate, aliniat cu TeamManager /
// InviteAcceptPage. Fallback la valoarea brută pentru un rol necunoscut.
const ROLE_KEYS: Readonly<Record<string, StringKey<typeof waiterRo>>> = {
  owner: 'role_owner',
  manager: 'role_manager',
  waiter: 'role_waiter',
  kitchen: 'role_kitchen',
}

function roleLabel(t: (key: StringKey<typeof waiterRo>) => string, role: string): string {
  const key = Object.prototype.hasOwnProperty.call(ROLE_KEYS, role) ? ROLE_KEYS[role] : undefined
  return key ? t(key) : role
}

// ─── Shared styles ─────────────────────────────────────────────
const sLabel: React.CSSProperties = {
  fontSize: '0.7rem',
  fontWeight: 700,
  color: D.t2,
  textTransform: 'uppercase',
  letterSpacing: '0.08em',
  marginBottom: 8,
}
const sCard: React.CSSProperties = {
  background: D.s2,
  border: `1px solid ${D.border}`,
  borderRadius: 12,
  overflow: 'hidden',
}

function initials(name: string | null | undefined, email: string) {
  if (name)
    return name
      .split(' ')
      .map((w) => w[0])
      .join('')
      .toUpperCase()
      .slice(0, 2)
  return email.slice(0, 2).toUpperCase()
}

function displayName(m: WaiterMember) {
  return m.profile?.full_name || m.profile?.email || m.user_id.slice(0, 8)
}

export default function WaiterAssignments({ restaurantId }: Props) {
  const { user } = useAuth()
  const { t, tp } = useT(waiterNs)
  const tc = useT(commonNs)
  const [waiters, setWaiters] = useState<WaiterMember[]>([])
  const [tables, setTables] = useState<Table[]>([])
  // Map: user_id → Set<table_id>
  const [assignments, setAssignments] = useState<Map<string, Set<string>>>(new Map())
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState<string | null>(null) // user_id being saved
  // Eroarea brută (+ dacă e de încărcare, cu textul ei de rezervă): mesajul se
  // compune la randare, în limba curentă.
  const [error, setError] = useState<{ err: unknown; load: boolean } | null>(null)
  const [toast, setToast] = useState<string | null>(null)

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(null), 2500)
  }

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [membRes, tabRes, assignRes] = await Promise.all([
        // Membrii restaurantului cu nume/email — prin RPC SECURITY DEFINER
        // (mig 173). Interogarea directă `from('profiles')` eșua sub RLS
        // `profiles_self` (doar propriul profil), deci numele colegilor cădeau
        // pe user_id-ul brut („37853e71"). RPC-ul e read-only și autorizat
        // (apelantul trebuie să fie membru).
        supabase.rpc('get_restaurant_members', { p_restaurant_id: restaurantId }),
        // All active tables
        supabase
          .from('tables')
          .select('id, name, seats')
          .eq('restaurant_id', restaurantId)
          .eq('is_active', true)
          .order('name'),
        // Current assignments
        supabase
          .from('waiter_table_assignments')
          .select('user_id, table_id')
          .eq('restaurant_id', restaurantId),
      ])

      if (membRes.error) throw membRes.error
      if (tabRes.error) throw tabRes.error
      if (assignRes.error) throw assignRes.error

      // RPC-ul întoarce toți membrii; păstrăm doar waiter/manager pentru alocare.
      const allMembers = (membRes.data ?? []) as Array<{
        user_id: string
        role: string
        full_name: string | null
        email: string | null
      }>
      const memberRows = allMembers.filter(
        (m) => m.role === 'waiter' || m.role === 'manager',
      )

      const waiterList = memberRows.map((m) => ({
        user_id: m.user_id,
        role: m.role,
        profile: { full_name: m.full_name, email: m.email },
      }))
      setWaiters(waiterList)
      // Ordinea NATURALĂ (Masa 2 < Masa 10), nu cea de text a lui
      // `.order('name')` — lib/tableSort.ts (lotul C5b).
      setTables(sortTablesByName((tabRes.data ?? []) as Table[]))

      // Build assignment map
      const map = new Map<string, Set<string>>()
      for (const w of waiterList) map.set(w.user_id, new Set())
      for (const a of (assignRes.data ?? []) as { user_id: string; table_id: string }[]) {
        map.get(a.user_id)?.add(a.table_id)
      }
      setAssignments(map)
    } catch (e: unknown) {
      setError({ err: e, load: true })
    }
    setLoading(false)
  }, [restaurantId])

  useEffect(() => {
    void load()
  }, [load])

  // Toggle a table assignment for a waiter
  const toggle = async (waiterUserId: string, tableId: string) => {
    const current = assignments.get(waiterUserId) ?? new Set()
    const isAssigned = current.has(tableId)
    setSaving(waiterUserId)

    // Optimistic update
    const next = new Map(assignments)
    const newSet = new Set(current)
    if (isAssigned) newSet.delete(tableId)
    else newSet.add(tableId)
    next.set(waiterUserId, newSet)
    setAssignments(next)

    try {
      if (isAssigned) {
        // Remove
        const { error } = await supabase
          .from('waiter_table_assignments')
          .delete()
          .eq('user_id', waiterUserId)
          .eq('table_id', tableId)
          .eq('restaurant_id', restaurantId)
        if (error) throw error
      } else {
        // Add
        const { error } = await supabase.from('waiter_table_assignments').upsert(
          {
            user_id: waiterUserId,
            table_id: tableId,
            restaurant_id: restaurantId,
            assigned_by: user?.id ?? null,
          },
          { onConflict: 'user_id,table_id' },
        )
        if (error) throw error
      }
      showToast(isAssigned ? t('assign_tableRemoved') : t('assign_tableAssigned'))
    } catch (e: unknown) {
      // Rollback
      const rollback = new Map(assignments)
      rollback.set(waiterUserId, current)
      setAssignments(rollback)
      setError({ err: e, load: false })
    }
    setSaving(null)
  }

  // Clear ALL assignments for a waiter (show all orders)
  const clearWaiter = async (waiterUserId: string) => {
    // Fără alocări = ospătarul vede toate comenzile restaurantului — cerem
    // confirmare explicită înainte de a șterge, ca un click accidental să nu
    // schimbe brusc ce vede ospătarul pe telefon.
    const ok = await confirm({
      title: t('assign_clearTitle'),
      description: t('assign_clearDesc'),
      confirmLabel: t('assign_clearConfirm'),
      destructive: true,
    })
    if (!ok) return
    setSaving(waiterUserId)
    const prev = new Map(assignments)
    const next = new Map(assignments)
    next.set(waiterUserId, new Set())
    setAssignments(next)
    try {
      const { error } = await supabase
        .from('waiter_table_assignments')
        .delete()
        .eq('user_id', waiterUserId)
        .eq('restaurant_id', restaurantId)
      if (error) throw error
      showToast(t('assign_cleared'))
    } catch (e: unknown) {
      setAssignments(prev)
      setError({ err: e, load: false })
    }
    setSaving(null)
  }

  // Assign ALL tables to a waiter
  const assignAll = async (waiterUserId: string) => {
    setSaving(waiterUserId)
    const prev = new Map(assignments)
    const next = new Map(assignments)
    next.set(waiterUserId, new Set(tables.map((t) => t.id)))
    setAssignments(next)
    try {
      const rows = tables.map((t) => ({
        user_id: waiterUserId,
        table_id: t.id,
        restaurant_id: restaurantId,
        assigned_by: user?.id ?? null,
      }))
      const { error } = await supabase
        .from('waiter_table_assignments')
        .upsert(rows, { onConflict: 'user_id,table_id' })
      if (error) throw error
      showToast(t('assign_allAssigned'))
    } catch (e: unknown) {
      setAssignments(prev)
      setError({ err: e, load: false })
    }
    setSaving(null)
  }

  if (loading)
    return (
      <div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <Skeleton variant="card" count={2} />
        </div>
      </div>
    )

  if (error)
    return (
      <div>
        <QueryError
          message={describeStaffError(
            error.err,
            tc,
            error.load ? { fallback: t('assign_loadError') } : {},
          )}
          onRetry={load}
        />
      </div>
    )

  return (
    <div>
      {/* Header */}
      <div style={{ marginBottom: 20 }}>
        <p style={{ color: D.t3, fontSize: '0.78rem', marginTop: 3 }}>
          {t('assign_intro')}
        </p>
      </div>

      {/* Legend */}
      <div
        style={{
          background: D.s2,
          border: `1px solid ${D.border}`,
          borderRadius: 10,
          padding: '10px 14px',
          marginBottom: 20,
          display: 'flex',
          alignItems: 'flex-start',
          gap: 10,
        }}
      >
        <span style={{ flexShrink: 0, marginTop: 1, color: D.gold }}>
          <Icon name="info" size={16} />
        </span>
        <div style={{ fontSize: '0.78rem', color: D.t2, lineHeight: 1.7 }}>
          {fillNodes(t('assign_legendNone'), {
            label: <strong style={{ color: D.t1 }}>{t('assign_legendNoneLabel')}</strong>,
          })}
          <br />
          {fillNodes(t('assign_legendSome'), {
            label: <strong style={{ color: D.t1 }}>{t('assign_legendSomeLabel')}</strong>,
          })}
        </div>
      </div>

      {waiters.length === 0 ? (
        <EmptyState
          icon="users"
          title={t('assign_emptyTitle')}
          description={
            <>
              {fillNodes(t('assign_emptyDesc'), {
                where: <strong style={{ color: D.t1 }}>{t('assign_emptyWhere')}</strong>,
              })}
            </>
          }
        />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {waiters.map((waiter) => {
            const assigned = assignments.get(waiter.user_id) ?? new Set()
            const isSaving = saving === waiter.user_id
            const hasAssignments = assigned.size > 0
            const name = displayName(waiter)

            return (
              <div key={waiter.user_id} style={sCard}>
                {/* Waiter header */}
                <div
                  style={{
                    padding: '14px 18px',
                    borderBottom: `1px solid ${D.border}`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    {/* Avatar */}
                    <div
                      style={{
                        width: 40,
                        height: 40,
                        borderRadius: '50%',
                        background: D.goldA,
                        border: `1px solid ${alpha(D.gold, 27)}`,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontFamily: 'Fraunces,serif',
                        fontSize: '0.9rem',
                        fontWeight: 700,
                        color: D.gold,
                        flexShrink: 0,
                      }}
                    >
                      {initials(waiter.profile?.full_name, waiter.profile?.email ?? '')}
                    </div>
                    <div>
                      <div style={{ fontSize: '0.9rem', fontWeight: 600, color: D.t1 }}>{name}</div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2 }}>
                        <span
                          style={{
                            fontSize: '0.68rem',
                            background: D.s3,
                            color: D.t3,
                            padding: '1px 7px',
                            borderRadius: 4,
                            fontWeight: 500,
                            textTransform: 'uppercase',
                            letterSpacing: '0.05em',
                          }}
                        >
                          {roleLabel(t, waiter.role)}
                        </span>
                        {hasAssignments ? (
                          <span style={{ fontSize: '0.72rem', color: D.gold }}>
                            {tp('assign_count', assigned.size)}
                          </span>
                        ) : (
                          <span style={{ fontSize: '0.72rem', color: D.t3 }}>
                            {t('assign_all')}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Quick actions */}
                  <div style={{ display: 'flex', gap: 6 }}>
                    {hasAssignments && (
                      <button
                        onClick={() => void clearWaiter(waiter.user_id)}
                        disabled={isSaving}
                        style={{
                          minHeight: 44,
                          padding: '5px 12px',
                          fontSize: '0.75rem',
                          fontFamily: 'DM Sans,sans-serif',
                          borderRadius: 7,
                          border: `1px solid ${D.border}`,
                          background: 'transparent',
                          color: D.t3,
                          cursor: 'pointer',
                          opacity: isSaving ? 0.5 : 1,
                        }}
                      >
                        {t('assign_clearAll')}
                      </button>
                    )}
                    <button
                      onClick={() => void assignAll(waiter.user_id)}
                      disabled={isSaving || assigned.size === tables.length}
                      style={{
                        minHeight: 44,
                        padding: '5px 12px',
                        fontSize: '0.75rem',
                        fontFamily: 'DM Sans,sans-serif',
                        borderRadius: 7,
                        border: `1px solid ${alpha(D.gold, 27)}`,
                        background: D.goldA,
                        color: D.goldL,
                        cursor: 'pointer',
                        opacity: isSaving || assigned.size === tables.length ? 0.5 : 1,
                        fontWeight: 600,
                      }}
                    >
                      {t('assign_assignAll')}
                    </button>
                  </div>
                </div>

                {/* Tables grid */}
                <div style={{ padding: '12px 18px' }}>
                  <div style={sLabel}>{t('assign_hint')}</div>
                  {tables.length === 0 ? (
                    <div style={{ fontSize: '0.8rem', color: D.t3 }}>{t('assign_noTables')}</div>
                  ) : (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7 }}>
                      {tables.map((table) => {
                        const isAssigned = assigned.has(table.id)
                        return (
                          <button
                            key={table.id}
                            onClick={() => void toggle(waiter.user_id, table.id)}
                            disabled={isSaving}
                            title={`${table.name}${table.seats ? ` · ${tp('seats', table.seats)}` : ''}`}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 6,
                              minHeight: 44,
                              padding: '6px 12px',
                              borderRadius: 8,
                              cursor: isSaving ? 'wait' : 'pointer',
                              fontFamily: 'DM Sans,sans-serif',
                              fontSize: '0.82rem',
                              fontWeight: isAssigned ? 700 : 400,
                              border: `2px solid ${isAssigned ? D.gold : D.border}`,
                              background: isAssigned ? D.goldA : 'transparent',
                              color: isAssigned ? D.gold : D.t3,
                              transition: 'all .15s',
                              outline: 'none',
                              opacity: isSaving ? 0.6 : 1,
                            }}
                          >
                            <Icon name="table" size={14} />
                            {table.name}
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div
          style={{
            position: 'fixed',
            bottom: 80,
            right: 16,
            zIndex: 9999,
            background: D.s2,
            borderLeft: `3px solid ${D.green}`,
            borderRadius: 10,
            padding: '10px 16px',
            fontSize: '0.875rem',
            color: D.t1,
            boxShadow: '0 8px 32px rgba(0,0,0,.4)',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <Icon name="check" size={15} color={D.green} />
          {toast}
        </div>
      )}
    </div>
  )
}
