'use client'

import { notifyBillingUsageChanged } from '@/lib/billing/usage-events'

import { useEffect, useState } from 'react'
import type { OrderFilter } from '@/stores/order-store'
import type { OrderInput } from '@/lib/schemas/order.schema'
import type { OrderStatus } from '@/lib/constants'
import type { Order } from '@/types/order'
import { responseError } from '@/lib/response-error'

export function useOrders({ list, live, fullDay }: { fullDay?: boolean; list?: boolean; live?: string } = {}) {
  const [filters, changeFilters] = useState<OrderFilter>({})
  const [page, setPage] = useState(1)
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState({ key: '', rows: [] as Order[], hasMore: false, error: '' })
  const [search, setSearch] = useState('["",""]')
  const typed = JSON.stringify([filters.search ?? '', filters.deliverySearch ?? ''])
  useEffect(() => {
    if (!list) return
    const timer = setTimeout(() => setSearch(typed), 300)
    return () => clearTimeout(timer)
  }, [typed, list])

  function setFilters(next: OrderFilter) {
    changeFilters(previous => ({ ...previous, ...next }))
    setPage(1)
  }

  const params = new URLSearchParams({ page: String(page) })
  for (const [name, value] of Object.entries(filters)) {
    if (value) params.set(name, value)
  }
  if (fullDay && filters.dateFrom === filters.dateTo) params.set('fullDay', '1')
  const pendingSearch = search !== typed
  const url = live ? '/api/orders?live=' + encodeURIComponent(live)
    : list && filters.dateFrom && !pendingSearch ? '/api/orders?' + params : ''
  const key = url + '#' + revision
  const isLoading = Boolean(list || live) && (!url || result.key !== key)
  const retry = () => setRevision(n => n + 1)

  useEffect(() => {
    if (!url) return
    const controller = new AbortController()
    const { signal } = controller
    fetch(url, { signal })
      .then(async response => {
        if (!response.ok) throw new Error()
        const rows: Order[] = await response.json()
        if (signal.aborted) return
        if (!rows.length && page > 1) {
          setPage(page - 1)
          return
        }
        setResult({ key, rows, hasMore: response.headers.get('X-Has-More') === 'true', error: '' })
      })
      .catch(() => {
        if (!signal.aborted) setResult({ key, rows: [], hasMore: false, error: 'Impossible de charger les commandes.' })
      })
    return () => controller.abort()
  }, [url, key, page])

  async function create(input: OrderInput) {
    const res = await fetch('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    })
    if (!res.ok) {
      const data = await res.json()
      throw new Error(typeof data.error === 'string' ? data.error : 'Vérifiez les informations de la commande.')
    }
    const order = await res.json()
    notifyBillingUsageChanged()
    if (live) setResult(previous => ({ ...previous, rows: [order, ...previous.rows.filter(row => row.id !== order.id)] }))
    return order
  }

  async function updateStatus(id: string, status: OrderStatus) {
    const res = await fetch(`/api/orders/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    })
    if (!res.ok) throw await responseError(res, 'Changement de statut impossible. Réessayez.')
    retry()
  }

  return { orders: result.rows, allOrders: result.rows, filters, isLoading, create, updateStatus, setFilters,
    page, setPage, hasMore: result.hasMore, error: isLoading ? '' : result.error, retry }
}
