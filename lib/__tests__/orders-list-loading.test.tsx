// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useOrders } from '@/hooks/use-orders'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('does not request order history for creation', () => {
  const fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)
  renderHook(() => useOrders())
  expect(fetcher).not.toHaveBeenCalled()
})

it('waits for the period, pages within it and resets to page one on search', async () => {
  const fetcher = vi.fn(async (url: string) => Response.json([{ id: url }], { headers: { 'X-Has-More': 'true' } }))
  vi.stubGlobal('fetch', fetcher)
  const { result } = renderHook(() => useOrders({ list: true }))
  expect(fetcher).not.toHaveBeenCalled()
  act(() => result.current.setFilters({ dateFrom: '2026-12-01', dateTo: '2026-12-16' }))
  await waitFor(() => expect(result.current.hasMore).toBe(true))
  act(() => result.current.setPage(2))
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  act(() => result.current.setFilters({ search: 'A' }))
  act(() => result.current.setFilters({ search: 'Awa' }))
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  const range = 'dateFrom=2026-12-01&dateTo=2026-12-16'
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    `/api/orders?page=1&${range}`,
    `/api/orders?page=2&${range}`,
    `/api/orders?page=1&${range}&search=Awa`,
  ])
})
