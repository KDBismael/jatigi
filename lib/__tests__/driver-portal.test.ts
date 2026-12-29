import { expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { GET, POST } from '@/app/api/livreur/route'
import { digest, encodePin, secret } from '@/services/driver-access'
import { orderRemittableAmount } from '@/lib/order-amounts'
import { whatsappNumber } from '@/lib/driver-phone'

const db = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }))
vi.mock('@/services/supabase/server', () => ({ createAdminClient: async () => db }))

const url = 'https://warko.test/api/livreur'
function request(body: object, token = '') {
  return new NextRequest(url, {
    method: 'POST',
    headers: { 'X-Warko-Action': 'driver', cookie: 'warko_driver=' + token },
    body: JSON.stringify(body),
  })
}

it('n’ouvre une session qu’avec le lien et le PIN correspondants', async () => {
  expect((await GET(new NextRequest(url))).status).toBe(401)
  const link = secret()
  const hash = await encodePin('012345')
  db.rpc.mockResolvedValue({ data: hash })
  const query = {
    update: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(), maybeSingle: async () => ({ data: { driver_id: 'd' } }),
  }
  db.from.mockReturnValue(query)
  expect((await POST(request({ action: 'login', link, pin: '000000' }))).status).toBe(401)
  expect(query.update).not.toHaveBeenCalled()
  const response = await POST(request({ action: 'login', link, pin: '012345' }))
  expect(db.rpc).toHaveBeenCalledWith('driver_login_attempt', { p_link: digest(link) })
  const session = response.cookies.get('warko_driver')
  expect(session).toMatchObject({ httpOnly: true, sameSite: 'strict', path: '/api/livreur' })
  expect(query.update).toHaveBeenCalledWith(expect.objectContaining({ session_hash: digest(session!.value) }))
  expect(await response.json()).toEqual({ ok: true })
})

it('refuse les autres actions et vérifie la version du colis côté serveur', async () => {
  const id = 'ab000000-0000-4000-8000-000000000001'
  const version = '2026-12-29T14:03:00.234567+00:00'
  expect((await POST(request({ action: 'cancel', id }))).status).toBe(400)
  db.rpc.mockResolvedValue({ data: false })
  const result = await POST(request({ action: 'confirm', id, version }, 'token'))
  expect(db.rpc).toHaveBeenCalledWith('confirm_driver_delivery', { p_order: id, p_version: version, p_session: digest('token') })
  expect(result.status).toBe(409)
})

it('intègre les frais internes après avance et conserve les numéros ivoiriens', () => {
  expect(orderRemittableAmount([{ line_total: 10000, quantity: 1 }], 2000, 1500)).toBe(9500)
  expect(orderRemittableAmount([{ line_total: 10000, quantity: 1 }], 2000)).toBe(8000)
  expect(whatsappNumber('07 01 02 03 04')).toBe('2250701020304')
})
