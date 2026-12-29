import { NextRequest, NextResponse } from 'next/server'
import { deliveryDriverSchema } from '@/lib/schemas/delivery-driver.schema'
import { createAdminClient } from '@/services/supabase/server'
import { z } from 'zod'
import { requireOrganizationAdmin } from '@/lib/admin-context'
import { setDeliveryDriverActive } from '@/services/delivery-driver-service'

const schema = z.union([z.object({ is_active: z.boolean() }).strict(), deliveryDriverSchema.strict()])
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireOrganizationAdmin()
  if (!auth) return NextResponse.json({ error: 'Accès réservé aux administrateurs' }, { status: 403 })
  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Informations du livreur invalides' }, { status: 400 })
  try {
    const { id } = await params
    if ('name' in parsed.data) {
      const db = await createAdminClient()
      const { data, error } = await db.from('delivery_drivers')
        .update({ ...parsed.data, phone: parsed.data.phone || null })
        .eq('id', id).eq('organization_id', auth.organizationId).select().single()
      if (error) throw error
      return NextResponse.json(data)
    }
    const driver = await setDeliveryDriverActive(id, parsed.data.is_active, auth.organizationId)
    if (!driver) return NextResponse.json({ error: 'Livreur introuvable' }, { status: 404 })
    return NextResponse.json(driver, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch {
    return NextResponse.json({ error: 'Impossible de modifier le livreur. Réessayez.' }, { status: 500 })
  }
}
