import { MANAGER_STATUSES } from '@/lib/order-access'
import { matchesOrderSearch } from '@/lib/order-search'
import { ORDER_PAGE_SIZE } from '@/lib/table-page'
import { createAdminClient, createClient } from '@/services/supabase/server'
import type { Order } from '@/types/order'
import type { OrderInput, OrderStatusUpdate } from '@/lib/schemas/order.schema'
import type { Channel, OrderStatus, PaymentMethod } from '@/lib/constants'
import { nextStatusForConfirmation } from '@/lib/order-amounts'

export interface OrderUpdate {
  client_name?: string
  client_phone?: string | null
  channel?: Channel
  order_date?: string
  seller_id?: string
  live_session_id?: string | null
  delivery_driver_id?: string | null
  delivery_date?: string | null
  delivery_location?: string | null
  delivery_fee?: number
  confirmation_amount?: number
  payment_method?: PaymentMethod | '' | null
}

interface ListOptions {
  page?: number
  dateFrom?: string
  dateTo?: string
  status?: string
  search?: string
  deliverySearch?: string
  live?: string
  manager?: boolean
}

export async function getOrders(organizationId: string, options: ListOptions = {}): Promise<Order[]> {
  const supabase = await createAdminClient()
  const columns = '*, seller:sales_people!orders_seller_id_fkey(id, full_name), live_session:live_sessions(id, name, session_date, slot), delivery_driver:delivery_drivers(id, name, phone), order_lines(*, product:products(name))'
  function scopedQuery(selection: string) {
    let query = supabase.from('orders').select(selection).eq('organization_id', organizationId)
    if (options.manager) query = query.not('delivery_driver_id', 'is', null).in('status', MANAGER_STATUSES)
    if (options.dateFrom) query = query.gte('order_date', options.dateFrom)
    if (options.dateTo) query = query.lte('order_date', options.dateTo)
    if (options.status) query = query.eq('status', options.status)
    if (options.live) query = query.eq('live_session_id', options.live)
    return query.order('created_at', { ascending: false }).order('id', { ascending: false })
  }

  // Read one extra row to detect a next page without a separate count.
  const start = ((options.page ?? 1) - 1) * ORDER_PAGE_SIZE
  const end = start + ORDER_PAGE_SIZE
  if (options.page && !options.search && !options.deliverySearch) {
    const { data, error } = await scopedQuery(columns).range(start, end)
    if (error) throw new Error(error.message)
    return data as unknown as Order[]
  }

  // Preserve local/international phone matching. Scan only compact candidates
  // within the selected period, then hydrate the visible matches.
  const searching = options.search || options.deliverySearch
  const selection = searching && options.page
    ? 'id,client_name,client_phone' + (options.deliverySearch ? ',delivery_driver:delivery_drivers(id,name)' : '')
    : columns
  const orders: Order[] = []
  const ids: string[] = []
  let matched = 0
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await scopedQuery(selection).range(offset, offset + 499)
    if (error) throw new Error(error.message)
    const rows = (data ?? []) as unknown as Order[]
    if (!searching) orders.push(...rows)
    else for (const row of rows) {
      if (options.search && !matchesOrderSearch(row, options.search)) continue
      if (options.deliverySearch && !row.delivery_driver?.name.toLowerCase().includes(options.deliverySearch.toLowerCase())) continue
      if (!options.page) {
        orders.push(row)
        continue
      }
      if (matched++ >= start) ids.push(row.id)
      if (matched > end) break
    }
    if (rows.length < 500 || matched > end) break
  }
  if (!ids.length) return orders
  const { data, error } = await scopedQuery(columns).in('id', ids)
  if (error) throw new Error(error.message)
  return data as unknown as Order[]
}

export async function getOrderById(id: string, organizationId: string): Promise<Order | null> {
  const supabase = await createAdminClient()
  const { data, error } = await supabase
    .from('orders')
    .select('*, seller:sales_people!orders_seller_id_fkey(id, full_name), live_session:live_sessions(id, name, session_date, slot), delivery_driver:delivery_drivers(id, name, phone), order_lines(*, product:products(name, purchase_cost, import_cost, packaging_cost))')
    .eq('id', id)
    .eq('organization_id', organizationId)
    .single()

  if (error) return null
  return data as Order
}

export async function createOrder(input: OrderInput, userId: string, organizationId: string): Promise<Order> {
  const supabase = await createClient()
  void userId
  const { data: orderId, error } = await supabase.rpc('create_order_complete', { p_data: input })
  if (error) {
    if (error.message.includes('INSUFFICIENT_STOCK')) throw new Error('INSUFFICIENT_STOCK')
    throw new Error(error.message)
  }
  const order = await getOrderById(orderId as string, organizationId)
  if (!order) throw new Error('Commande créée mais introuvable')
  return order
}

export async function updateOrder(id: string, input: OrderUpdate, organizationId: string): Promise<Order> {
  const supabase = await createAdminClient()
  if (input.delivery_driver_id) {
    const { data: driver } = await supabase.from('delivery_drivers').select('id')
      .eq('id', input.delivery_driver_id).eq('organization_id', organizationId).single()
    if (!driver) throw new Error('Livreur introuvable dans votre organisation')
  }
  if (input.seller_id) {
    const { data: seller } = await supabase.from('sales_people').select('id').eq('id', input.seller_id).eq('organization_id', organizationId).single()
    if (!seller) throw new Error('Vendeur introuvable dans votre organisation')
  }
  if (input.live_session_id) {
    const { data: live } = await supabase.from('live_sessions').select('id').eq('id', input.live_session_id).eq('organization_id', organizationId).single()
    if (!live) throw new Error('Live introuvable dans votre organisation')
  }

  const update: Record<string, unknown> = { ...input }

  if (input.delivery_driver_id && input.delivery_date === undefined) {
    const { data: current } = await supabase.from('orders').select('delivery_driver_id')
      .eq('id', id).eq('organization_id', organizationId).single()
    if (!current) throw new Error('Commande introuvable')
    if (current.delivery_driver_id !== input.delivery_driver_id) update.delivery_date = new Date().toISOString().slice(0,10)
  }

  if (input.delivery_location !== undefined) update.delivery_location = input.delivery_location || null

  // A confirmation change flips the order between the two initial states.
  if (input.confirmation_amount !== undefined) {
    const { data: current } = await supabase.from('orders').select('status')
      .eq('id', id).eq('organization_id', organizationId).single()
    if (!current) throw new Error('Commande introuvable')
    update.confirmation_amount = input.confirmation_amount
    update.payment_method = input.payment_method || null
    update.status = nextStatusForConfirmation(current.status as OrderStatus, input.confirmation_amount)
  }

  const { error } = await supabase
    .from('orders')
    .update(update)
    .eq('id', id)
    .eq('organization_id', organizationId)
    .select()
    .single()
  if (error) throw new Error(error.message)
  const order = await getOrderById(id, organizationId)
  if (!order) throw new Error('Commande introuvable')
  return order
}

export async function updateOrderStatus(id: string, update: OrderStatusUpdate, organizationId: string): Promise<Order> {
  const supabase = await createClient()
  const { error } = await supabase.rpc('update_order_status_safe', { p_order_id: id, p_status: update.status })
  if (error) throw new Error(error.message)
  const admin = await createAdminClient()
  await admin.from('orders').update({ delivered_at: update.status === 'delivered' ? new Date().toISOString() : null })
    .eq('id', id).eq('organization_id', organizationId)
  const order = await getOrderById(id, organizationId)
  if (!order) throw new Error('Commande introuvable')
  return order
}
