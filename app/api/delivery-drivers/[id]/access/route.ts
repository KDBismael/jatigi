import { NextResponse } from 'next/server'
import { randomInt } from 'node:crypto'
import { requireOrganizationAdmin } from '@/lib/admin-context'
import { createAdminClient } from '@/services/supabase/server'
import { digest, encodePin, secret } from '@/services/driver-access'

type Context = { params: Promise<{ id: string }> }
const reply = (data: object, status = 200) =>
  NextResponse.json(data, {
    status,
    headers: { 'Cache-Control': 'private, no-store' },
  })

async function access(request: Request, { params }: Context) {
  const auth = await requireOrganizationAdmin()
  if (!auth) return reply({ error: 'Accès refusé' }, 403)
  const { id } = await params
  const db = await createAdminClient()
  const { data: driver } = await db
    .from('delivery_drivers')
    .select('is_active')
    .eq('organization_id', auth.organizationId)
    .eq('id', id)
    .maybeSingle()
  if (!driver) return reply({ error: 'Livreur introuvable' }, 404)
  const unavailable = () => reply({ error: 'Accès indisponible. Réessayez.' }, 503)
  if (request.method === 'GET') {
    const { data, error } = await db
      .from('driver_access')
      .select('driver_id')
      .eq('driver_id', id)
      .maybeSingle()
    return error ? unavailable() : reply({ enabled: Boolean(data) })
  }
  if (request.headers.get('x-warko-action') !== 'access') return reply({ error: 'Accès refusé' }, 403)
  if (request.method === 'DELETE') {
    const { error } = await db.from('driver_access').delete().eq('driver_id', id)
    return error ? unavailable() : reply({ enabled: false })
  }
  if (!driver.is_active) return reply({ error: 'Livreur archivé' }, 409)
  const link = secret()
  const pin = String(randomInt(1000000)).padStart(6, '0')
  const { error } = await db.from('driver_access').upsert({
    driver_id: id,
    link_hash: digest(link),
    pin_hash: await encodePin(pin),
    session_hash: null,
    expires_at: null,
    attempts: 0,
    window_start: new Date().toISOString(),
  })
  return error ? unavailable() : reply({ enabled: true, link, pin })
}

export { access as GET, access as POST, access as DELETE }
