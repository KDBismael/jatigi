import { NextRequest, NextResponse } from 'next/server'
import { invalidRequest } from '@/lib/api-validation'
import { getOrderContext } from '@/lib/order-context'
import { isDeliveryOrder, orderForRole } from '@/lib/order-access'
import { orderErrorResponse } from '@/lib/order-errors'
import { orderSchema } from '@/lib/schemas/order.schema'
import { createOrder, getOrders } from '@/services/order-service'
import { recordEvent } from '@/services/analytics-events-service'

import { ORDER_PAGE_SIZE } from '@/lib/table-page'
import { STATUSES } from '@/lib/constants'
import { z } from 'zod'

const listQuery = z.object({
  page: z.coerce.number().int().positive().max(1000000).default(1),
  fullDay: z.literal('1').optional(),
  dateFrom: z.iso.date().optional(),
  dateTo: z.iso.date().optional(),
  status: z.enum(STATUSES).optional(),
  search: z.string().trim().max(200).optional(),
  deliverySearch: z.string().trim().max(200).optional(),
  live: z.uuid().optional(),
})

export async function GET(request?: Request) {
  const ctx = await getOrderContext()
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const parsed = listQuery.safeParse(request ? Object.fromEntries(new URL(request.url).searchParams) : {})
  if (!parsed.success) return invalidRequest(parsed.error)
  const manager = ctx.profile.role === 'manager'
  const { live, page, fullDay, ...filters } = parsed.data
  const singleDay = fullDay && filters.dateFrom && filters.dateFrom === filters.dateTo
  const paginated = !live && !singleDay
  try {
    // Live capture needs the complete session for its running totals.
    const orders = await getOrders(ctx.profile.organization_id, live
      ? { live, manager }
      : { ...filters, page: paginated ? page : undefined, manager })
    const visible = manager ? orders.filter(isDeliveryOrder) : orders
    const rows = paginated ? visible.slice(0, ORDER_PAGE_SIZE) : visible
    return NextResponse.json(rows.map(order => orderForRole(order, ctx.profile.role)), {
      headers: { 'X-Has-More': String(paginated && visible.length > ORDER_PAGE_SIZE) },
    })
  } catch (err) {
    return orderErrorResponse(err)
  }
}

export async function POST(request: NextRequest) {
  const ctx = await getOrderContext()
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  if (ctx.profile.role === 'manager') return NextResponse.json({ error: 'Accès réservé aux livraisons' }, { status: 403 })

  const body = await request.json()
  const parsed = orderSchema.safeParse(body)
  if (!parsed.success) {
    return invalidRequest(parsed.error)
  }

  try {
    const order = await createOrder(parsed.data, ctx.user.id, ctx.profile.organization_id)
    await recordEvent('order_created', { userId: ctx.user.id, organizationId: ctx.profile.organization_id }, { channel: parsed.data.channel, role: ctx.profile.role })
    return NextResponse.json(orderForRole(order, ctx.profile.role), { status: 201 })
  } catch (err) {
    return orderErrorResponse(err)
  }
}
