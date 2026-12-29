import { PAGE_SIZE, type ListPage } from '@/lib/table-page'
import { createAdminClient } from '@/services/supabase/server'
import type { DeliveryDriverInput, DeliverySettlementInput } from '@/lib/schemas/delivery-driver.schema'
import type { DeliveryDriver, DeliveryDriverSummary } from '@/types/delivery-driver'
import { calculateDeliveryMetrics } from '@/lib/delivery-metrics'
import { orderCollectibleAmount, orderRemittableAmount } from '@/lib/order-amounts'

async function readAllPages<T>(
  fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = []
  const pageSize = 500
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await fetchPage(offset, offset + pageSize - 1)
    if (error) throw new Error(error.message)
    const page = data ?? []
    rows.push(...page)
    if (page.length < pageSize) return rows
  }
}

export async function getDriverPage(org: string, page: ListPage | null) {
  const db = await createAdminClient()
  const offset = page ? (page.page - 1) * PAGE_SIZE : 0
  const { data, error } = await db.rpc('delivery_summary_page', {
    p_org: org, p_archived: page?.archived ?? null, p_offset: offset, p_limit: page ? PAGE_SIZE : null,
  })
  if (!error) return data
  // Allow the application to roll out before the function enters PostgREST's schema cache.
  if (error.code !== 'PGRST202') throw new Error(error.message)
  const drivers = await getDeliveryDrivers(org)
  const active = drivers.filter(d => d.is_active).length
  const totals = drivers.reduce((sum, d) => ({
    active: sum.active + d.packages_in_progress,
    delivered: sum.delivered + d.packages_delivered,
    due: sum.due + d.amount_due,
  }), { active: 0, delivered: 0, due: 0 })
  const rows = page ? drivers.filter(d => d.is_active !== page.archived).slice(offset, offset + PAGE_SIZE) : drivers
  return { rows, counts: { active, archived: drivers.length - active }, totals }
}

export async function getDeliveryDrivers(organizationId: string, mode: 'summary' | 'options' = 'summary'): Promise<DeliveryDriverSummary[]> {
  const supabase = await createAdminClient()
  const [drivers, orders, settlements] = await Promise.all([
    readAllPages((from, to) => supabase.from('delivery_drivers').select('*')
      .eq('organization_id', organizationId).order('name').order('id').range(from, to)),
    mode === 'options' ? [] : readAllPages((from, to) => supabase.from('orders')
      .select('delivery_driver_id, status, internal_delivery, confirmation_amount, delivery_fee, order_lines(line_total, unit_price, quantity)')
      .eq('organization_id', organizationId).not('delivery_driver_id', 'is', null).order('id').range(from, to)),
    mode === 'options' ? [] : readAllPages((from, to) => supabase.from('delivery_settlements').select('delivery_driver_id, amount')
      .eq('organization_id', organizationId).order('id').range(from, to)),
  ])

  const byDriver = new Map<string, Array<(typeof orders)[number]>>()
  for (const order of orders) {
    const group = byDriver.get(order.delivery_driver_id)
    if (group) group.push(order)
    else byDriver.set(order.delivery_driver_id, [order])
  }
  const remitted = new Map<string, number>()
  for (const settlement of settlements) {
    const id = settlement.delivery_driver_id
    remitted.set(id, (remitted.get(id) ?? 0) + Number(settlement.amount))
  }

  return (drivers as DeliveryDriver[]).map((driver) => {
    const assigned = byDriver.get(driver.id) ?? []
    const metricOrders = assigned.map((order) => {
      const lines = (order.order_lines as unknown as { line_total?: number; unit_price?: number | null; quantity: number }[]) ?? []
      const deposit = Number(order.confirmation_amount ?? 0)
      return { status: order.status, amount: orderCollectibleAmount(lines, deposit, Number(order.delivery_fee ?? 0)), remittable: orderRemittableAmount(lines, deposit, order.internal_delivery ? Number(order.delivery_fee) : 0) }
    })
    const amountRemitted = remitted.get(driver.id) ?? 0

    return {
      ...driver,
      ...calculateDeliveryMetrics(metricOrders, amountRemitted),
    }
  })
}

export async function createDeliveryDriver(input: DeliveryDriverInput, organizationId: string): Promise<DeliveryDriver> {
  const supabase = await createAdminClient()
  const { data, error } = await supabase.from('delivery_drivers').insert({
    organization_id: organizationId,
    name: input.name,
    is_internal: input.is_internal ?? false,
    phone: input.phone || null,
  }).select().single()
  if (error) throw new Error(error.message)
  return data as DeliveryDriver
}

export async function setDeliveryDriverActive(id: string, isActive: boolean, organizationId: string): Promise<DeliveryDriver | null> {
  const db = await createAdminClient()
  const { data, error } = await db.from('delivery_drivers').update({ is_active: isActive })
    .eq('id', id).eq('organization_id', organizationId).select().maybeSingle()
  if (error) throw new Error('Impossible de modifier le livreur.')
  return data as DeliveryDriver | null
}

export async function addDeliverySettlement(
  driverId: string,
  input: DeliverySettlementInput,
  organizationId: string,
  userId: string,
): Promise<void> {
  const supabase = await createAdminClient()
  const { data: driver } = await supabase.from('delivery_drivers').select('id')
    .eq('id', driverId).eq('organization_id', organizationId).single()
  if (!driver) throw new Error('Livreur introuvable')

  const [deliveredOrders, settlements] = await Promise.all([
    readAllPages((from, to) => supabase.from('orders')
      .select('internal_delivery, delivery_fee, confirmation_amount, order_lines(line_total, unit_price, quantity)')
      .eq('organization_id', organizationId)
      .eq('delivery_driver_id', driverId)
      .eq('status', 'delivered').order('id').range(from, to)),
    readAllPages((from, to) => supabase.from('delivery_settlements')
      .select('amount')
      .eq('organization_id', organizationId)
      .eq('delivery_driver_id', driverId).order('id').range(from, to)),
  ])

  const remittable = deliveredOrders?.reduce((total, order) => {
    const lines = (order.order_lines as unknown as { line_total?: number; unit_price?: number | null; quantity: number }[]) ?? []
    return total + orderRemittableAmount(lines, Number(order.confirmation_amount ?? 0), order.internal_delivery ? Number(order.delivery_fee) : 0)
  }, 0) ?? 0
  const alreadyRemitted = settlements?.reduce((total, settlement) => total + Number(settlement.amount), 0) ?? 0
  const amountDue = Math.max(0, remittable - alreadyRemitted)

  if (amountDue === 0) {
    throw new Error('Aucun montant à reverser. Une commande doit d’abord être marquée comme livrée.')
  }
  if (input.amount > amountDue) {
    throw new Error(`Le versement ne peut pas dépasser le solde dû de ${amountDue} FCFA.`)
  }

  const { error } = await supabase.from('delivery_settlements').insert({
    delivery_driver_id: driverId,
    organization_id: organizationId,
    amount: input.amount,
    settled_at: input.settled_at,
    note: input.note || null,
    created_by: userId,
  })
  if (error) throw new Error(error.message)
}

export async function getDeliverySettlementHistory(driverId: string, organizationId: string): Promise<import('@/types/delivery-driver').DeliverySettlement[]> {
 const db=await createAdminClient()
 return readAllPages((from,to)=>db.from('delivery_settlements')
   .select('id,amount,settled_at,note,created_by,recorder:profiles!delivery_settlements_created_by_fkey(full_name)')
   .eq('organization_id',organizationId).eq('delivery_driver_id',driverId)
   .order('settled_at',{ascending:false}).order('id',{ascending:false}).range(from,to)) as unknown as Promise<import('@/types/delivery-driver').DeliverySettlement[]>
}
