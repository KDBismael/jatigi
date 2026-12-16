'use client'

import { notifyBillingUsageChanged } from '@/lib/billing/usage-events'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { DeliveryDriverInput, DeliverySettlementInput } from '@/lib/schemas/delivery-driver.schema'
import type { DeliveryDriverSummary } from '@/types/delivery-driver'

export function useDeliveryDrivers(view: 'summary' | 'options' | 'balances' | 'active' | 'archived' = 'summary') {
  const [page, setPage] = useState(1)
  const [counts, setCounts] = useState<{ active: number; archived: number }>()
  const [totals, setTotals] = useState<{ active: number; delivered: number; due: number }>()
  const current = useRef<AbortController | null>(null)
  const paged = view === 'active' || view === 'archived'
  const query = paged ? `?page=${page}&archived=${view === 'archived'}` : view === 'summary' ? '' : '?view=' + view
  const [drivers, setDrivers] = useState<DeliveryDriverSummary[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    current.current?.abort()
    const controller = new AbortController()
    current.current = controller
    const { signal } = controller
    setIsLoading(true)
    try {
      const response = await fetch('/api/delivery-drivers' + query, { signal })
      const payload = await response.json()
      if (!response.ok) throw new Error(payload.error ?? 'Impossible de charger les livreurs')
      if (signal.aborted) return
      if (paged || view === 'balances') {
        setCounts(payload.counts)
        setTotals(payload.totals)
        if (paged && page > 1 && !payload.rows.length) {
          setPage(page - 1)
          return
        }
        setDrivers(payload.rows)
      } else setDrivers(payload)
      setError(null)
    } catch (caught) {
      if (!signal.aborted) setError(caught instanceof Error ? caught.message : 'Erreur inconnue')
    } finally {
      if (!signal.aborted) setIsLoading(false)
    }
  }, [view, page, paged, query])

  useEffect(() => {
    let active = true
    queueMicrotask(() => { if (active) void refresh() })
    return () => { active = false; current.current?.abort() }
  }, [refresh])

  async function create(input: DeliveryDriverInput) {
    const response = await fetch('/api/delivery-drivers', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    })
    if (!response.ok) throw new Error((await response.json()).error ?? 'Création impossible')
    notifyBillingUsageChanged()
    await refresh()
  }

  async function settle(driverId: string, input: DeliverySettlementInput) {
    const response = await fetch(`/api/delivery-drivers/${driverId}/settlements`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    })
    if (!response.ok) throw new Error((await response.json()).error ?? 'Reversement impossible')
    await refresh()
  }

  async function setActive(driverId: string, isActive: boolean) {
    const response = await fetch(`/api/delivery-drivers/${driverId}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ is_active: isActive }),
    })
    if (!response.ok) throw new Error((await response.json()).error ?? 'Modification impossible')
    notifyBillingUsageChanged()
    await refresh()
  }

  return { page, setPage, counts, totals, drivers, isLoading, error, create, settle, setActive, refresh }
}
