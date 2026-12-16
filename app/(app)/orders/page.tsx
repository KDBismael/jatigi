'use client'

import { useState, useEffect, useRef } from 'react'
import { TablePagination } from '@/components/ui/table-pagination'
import Link from 'next/link'
import { useOrders } from '@/hooks/use-orders'
import { OrderTable } from '@/components/orders/order-table'
import { OrderFilters } from '@/components/orders/order-filters'
import { ParcelExport } from '@/components/orders/parcel-export'
import { CustomerExport } from '@/components/orders/customer-export'
import { PeriodSelector } from '@/components/dashboard/period-selector'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { useAuthStore } from '@/stores/auth-store'
import { getPeriodDates, type DatePreset } from '@/lib/date-periods'

export default function OrdersPage() {
  const listStart = useRef<HTMLDivElement>(null)
  const organization = useAuthStore(state => state.organization)
  const isManager = useAuthStore(s=>s.profile?.role==='manager')
  const isAdmin = useAuthStore((state) => state.isAdmin())

  const [chosenPreset, setPreset] = useState<DatePreset | null>(null)
  const defaultPreset: DatePreset = isManager ? 'last7d' : 'today'
  const preset = chosenPreset ?? defaultPreset
  const fullDay = preset === 'today' || preset === 'yesterday'
  const { orders, filters, isLoading, updateStatus, setFilters, page, setPage, hasMore, error, retry } = useOrders({ list: true, fullDay })
  const [customFrom, setCustomFrom] = useState<string | undefined>()
  const [customTo, setCustomTo] = useState<string | undefined>()

  // Default period once the role is known: delivery managers follow the week's runs, others today.
  useEffect(() => {
    if (chosenPreset) return
    const range = getPeriodDates(defaultPreset)
    setFilters({ dateFrom: range.dateFrom, dateTo: range.dateTo })
  }, [defaultPreset]) // eslint-disable-line react-hooks/exhaustive-deps

  function handlePeriodChange(p: DatePreset, from?: string, to?: string) {
    setPreset(p)
    setCustomFrom(from)
    setCustomTo(to)

    if (p === 'custom') {
      if (from && to) setFilters({ ...filters, dateFrom: from, dateTo: to })
      return
    }
    const range = getPeriodDates(p)
    setFilters({ ...filters, dateFrom: range.dateFrom, dateTo: range.dateTo })
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Commandes</h1>
          <p className="text-gray-500 text-sm mt-1">
            {organization?.name && <span className="text-indigo-600 font-medium">{organization.name} · </span>}
            <span role="status">{isLoading ? 'Chargement…' : error ? '' : orders.length + (fullDay ? ' commande(s)' : ' commande(s) sur cette page')}</span>
          </p>
        </div>
        {!isManager && <Link href="/orders/new">
          <Button>+ Nouvelle commande</Button>
        </Link>}
      </div>

      <div className="mb-4">
        <PeriodSelector
          preset={preset}
          customFrom={customFrom}
          customTo={customTo}
          onChange={handlePeriodChange}
        />
      </div>

      <OrderFilters filters={filters} onChange={setFilters} />

      {isAdmin && <CustomerExport />}
      {isAdmin && <ParcelExport />}

      <Card>
        <div ref={listStart} className="scroll-mt-20" />
        <CardHeader>
          <h2 className="font-semibold text-gray-900">Liste des commandes</h2>
        </CardHeader>
        <CardContent>
          <TablePagination page={page} hasMore={hasMore} busy={isLoading} onPage={setPage} />
          {error ? (
            <div role="alert">{error} <Button onClick={retry}>Réessayer</Button></div>
          ) : isLoading && !orders.length ? (
            <div className="space-y-3">
              {[...Array(5)].map((_, i) => (
                <Skeleton key={i} className="h-12 w-full" />
              ))}
            </div>
          ) : (
            <div inert={isLoading} aria-busy={isLoading} className={isLoading ? 'opacity-50' : ''}>
              <OrderTable orders={orders} onStatusChange={updateStatus} />
            </div>
          )}
          {!error && orders.length > 5 && (
            <TablePagination page={page} hasMore={hasMore} busy={isLoading} onPage={next => {
              setPage(next)
              listStart.current?.scrollIntoView({ block: 'start' })
            }} />
          )}
        </CardContent>
      </Card>
    </div>
  )
}
