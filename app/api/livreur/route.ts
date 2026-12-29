import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { digest, startDriverSession } from '@/services/driver-access'
import { createAdminClient } from '@/services/supabase/server'
import { orderCollectibleAmount } from '@/lib/order-amounts'
import { abidjanToday } from '@/lib/report-periods'

const cookie = 'warko_driver'
const reply = (data: object, status = 200) =>
  NextResponse.json(data, {
    status,
    headers: { 'Cache-Control': 'private, no-store' },
  })
const denied = () => reply({ error: 'Accès expiré ou désactivé. Rouvrez votre lien personnel.' }, 401)
const failed = () => reply({ error: 'Service indisponible. Réessayez.' }, 503)
const session = (req: NextRequest) => digest(req.cookies.get(cookie)?.value ?? '')
const action = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('login'),
    link: z.string().regex(/^[a-f0-9]{64}$/),
    pin: z.string().regex(/^\d{6}$/),
  }),
  z.object({ action: z.literal('logout') }),
  z.object({ action: z.literal('confirm'), id: z.uuid(), version: z.iso.datetime({ offset: true }) }),
])

export async function POST(req: NextRequest) {
  if (req.headers.get('x-warko-action') !== 'driver') return denied()
  const result = action.safeParse(await req.json().catch(() => null))
  if (!result.success) return reply({ error: 'Données invalides.' }, 400)
  const input = result.data
  try {
    const db = await createAdminClient()
    const response = reply({ ok: true })
    if (input.action === 'login') {
      const token = await startDriverSession(input.link, input.pin)
      if (!token) return reply({ error: 'Lien ou code incorrect. Après 5 essais, attendez 15 minutes.' }, 401)
      response.cookies.set(cookie, token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'strict',
        path: '/api/livreur',
        maxAge: 86400,
      })
    } else if (input.action === 'logout') {
      const { error } = await db
        .from('driver_access')
        .update({ session_hash: null, expires_at: null })
        .eq('session_hash', session(req))
      if (error) return failed()
      response.cookies.set(cookie, '', { maxAge: 0, path: '/api/livreur' })
    } else {
      const { data, error } = await db.rpc('confirm_driver_delivery', {
        p_session: session(req),
        p_order: input.id,
        p_version: input.version,
      })
      if (error) return failed()
      if (!data)
        return reply({ error: 'Cette livraison a changé ou votre accès a expiré. Actualisez la liste.' }, 409)
    }
    return response
  } catch {
    return failed()
  }
}

const filters = z.object({
  view: z.enum(['today', 'pending', 'history']).default('today'),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
})

export async function GET(req: NextRequest) {
  if (!req.cookies.has(cookie)) return denied()
  const parsed = filters.safeParse(Object.fromEntries(req.nextUrl.searchParams))
  if (!parsed.success) return reply({ error: 'Filtres invalides.' }, 400)
  const { view, page, from, to } = parsed.data
  const db = await createAdminClient()
  const { data: access, error } = await db
    .from('driver_access')
    .select('driver_id')
    .eq('session_hash', session(req))
    .gt('expires_at', new Date().toISOString())
    .maybeSingle()
  if (error) return failed()
  if (!access) return denied()
  const { data: driver } = await db
    .from('delivery_drivers')
    .select('id,organization_id,name')
    .eq('id', access.driver_id)
    .eq('is_active', true)
    .maybeSingle()
  if (!driver) return denied()
  const today = abidjanToday()
  const base = (columns: string, count = false) =>
    db
      .from('orders')
      .select(columns, count ? { count: 'exact', head: true } : {})
      .eq('organization_id', driver.organization_id)
      .eq('delivery_driver_id', driver.id)
  const pending = ['confirmed', 'in_progress', 'postponed']
  let query = base(
    'id,updated_at,status,delivery_date,delivered_at,client_name,client_phone,delivery_location,delivery_fee,confirmation_amount,order_lines(quantity,line_total,unit_price,variant_name,product:products(name))',
  )
  if (view === 'history') {
    query = query.eq('status', 'delivered').order('delivered_at', { ascending: false })
    if (from) query = query.gte('delivered_at', from + 'T00:00:00Z')
    if (to) query = query.lte('delivered_at', to + 'T23:59:59.999999Z')
  } else {
    query = query.in('status', pending).order('delivery_date', { nullsFirst: true })
    if (view === 'today') query = query.eq('delivery_date', today)
  }
  const offset = (page - 1) * 25
  const [items, waiting, delivered, balance] = await Promise.all([
    query.order('id').range(offset, offset + 25),
    base('id', true).in('status', pending),
    base('id', true)
      .eq('status', 'delivered')
      .gte('delivered_at', today + 'T00:00:00Z'),
    db.rpc('driver_balance', { p_org: driver.organization_id, p_driver: driver.id }),
  ])
  if (items.error || waiting.error || delivered.error || balance.error) return failed()
  type Row = {
    id: string
    updated_at: string
    status: string
    delivery_date: string
    delivered_at: string
    client_name: string
    client_phone: string
    delivery_location: string
    delivery_fee: number
    confirmation_amount: number
    order_lines: {
      quantity: number
      line_total: number
      unit_price: number
      variant_name: string
      product: { name: string }
    }[]
  }
  const rows = (items.data as unknown as Row[]).slice(0, 25).map((o) => ({
    id: o.id,
    version: o.updated_at,
    status: o.status,
    date: o.delivery_date,
    delivered: o.delivered_at,
    client: o.client_name,
    phone: o.client_phone,
    location: o.delivery_location,
    amount: orderCollectibleAmount(o.order_lines, o.confirmation_amount, o.delivery_fee),
    products: o.order_lines.map(
      (l) => [l.product?.name, l.variant_name].filter(Boolean).join(' · ') + ' × ' + l.quantity,
    ),
  }))
  return reply({
    name: driver.name,
    waiting: waiting.count,
    delivered: delivered.count,
    due: balance.data,
    rows,
    more: items.data.length > 25,
  })
}
