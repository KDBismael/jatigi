'use client'

interface PaginationProps {
  page: number
  hasMore: boolean
  busy?: boolean
  onPage: (page: number) => void
}

export function TablePagination({ page, hasMore, busy, onPage }: PaginationProps) {
  if (page === 1 && !hasMore) return null
  return (
    <nav aria-label="Pagination" className="my-3 flex items-center justify-between gap-2 text-sm">
      <button className="min-h-11 rounded-lg border px-3 disabled:opacity-40" disabled={busy || page === 1} onClick={() => onPage(page - 1)}>Précédent</button>
      <span aria-live="polite">Page {page}</span>
      <button className="min-h-11 rounded-lg border px-3 disabled:opacity-40" disabled={busy || !hasMore} onClick={() => onPage(page + 1)}>Suivant</button>
    </nav>
  )
}
