export const ORDER_PAGE_SIZE = 50
export const PAGE_SIZE = 25

export interface PageCounts { active: number; archived: number }
export interface ListPage { page: number; archived: boolean }

export function parseListPage(request?: Request): ListPage | null {
  if (!request) return null
  const params = new URL(request.url).searchParams
  if (!params.has('page')) return null
  const page = Number(params.get('page'))
  return {
    page: Number.isSafeInteger(page) && page > 0 && page <= 1000000 ? page : 1,
    archived: params.get('archived') === 'true',
  }
}
