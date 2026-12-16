import { parseListPage } from '@/lib/table-page'
import { billingErrorResponse } from '@/lib/billing/access'
import { canManageDeliveries } from '@/lib/delivery-access'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/services/supabase/server'
import { deliveryDriverSchema } from '@/lib/schemas/delivery-driver.schema'
import { createDeliveryDriver, getDeliveryDrivers, getDriverPage } from '@/services/delivery-driver-service'
import { recordEvent } from '@/services/analytics-events-service'

async function getAuthContext() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null
  const { data: profile } = await supabase.from('profiles').select('role, organization_id').eq('id', user.id).single()
  return profile?.organization_id ? { user, profile } : null
}

export async function GET(request?: Request) {
  const auth = await getAuthContext()
  if (!auth) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 })
  try {
    if (request && new URL(request.url).searchParams.get('view') === 'options') {
      return NextResponse.json(await getDeliveryDrivers(auth.profile.organization_id, 'options'))
    }
    const page = parseListPage(request)
    if (page || (request && new URL(request.url).searchParams.get('view') === 'balances')) {
      if (!canManageDeliveries(auth.profile.role)) return NextResponse.json({ error: 'Accès refusé' }, { status: 403 })
      return NextResponse.json(await getDriverPage(auth.profile.organization_id, page))
    }
    const drivers = await getDeliveryDrivers(auth.profile.organization_id)
    if (!canManageDeliveries(auth.profile.role)) {
      return NextResponse.json(drivers.map((driver) => ({
        ...driver,
        packages_assigned: 0,
        packages_in_progress: 0,
        packages_delivered: 0,
        packages_cancelled: 0,
        success_rate: 0,
        amount_collected: 0,
        amount_delivery_fees: 0,
        amount_remitted: 0,
        amount_due: 0,
      })))
    }
    return NextResponse.json(drivers)
  } catch (error) {
    if (String(error).includes('PLAN_')) return billingErrorResponse(error)
    console.error('[/api/delivery-drivers] loading failed:', error)
    return NextResponse.json({ error: String(error) }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const auth = await getAuthContext()
  if (!auth) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 })
  if (auth.profile.role !== 'admin') return NextResponse.json({ error: 'Accès refusé' }, { status: 403 })
  const parsed = deliveryDriverSchema.safeParse(await request.json())
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Informations du livreur invalides' }, { status: 400 })
  try {
    const driver = await createDeliveryDriver(parsed.data, auth.profile.organization_id)
    await recordEvent('driver_created', { userId: auth.user.id, organizationId: auth.profile.organization_id })
    return NextResponse.json(driver, { status: 201 })
  } catch (error) {
    if (String(error).includes('PLAN_')) return billingErrorResponse(error)
    console.error('[/api/delivery-drivers] creation failed:', error)
    return NextResponse.json({ error: String(error) }, { status: 500 })
  }
}
