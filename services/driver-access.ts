import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { createAdminClient } from '@/services/supabase/server'

const derive = promisify(scrypt)
export const secret = () => randomBytes(32).toString('hex')
export const digest = (value: string) => createHash('sha256').update(value).digest('hex')

export async function encodePin(pin: string) {
  const salt = secret()
  const hash = (await derive(pin, salt, 64)) as Buffer
  return salt + '.' + hash.toString('hex')
}

export async function startDriverSession(link: string, pin: string) {
  const db = await createAdminClient()
  const linkHash = digest(link)
  const { data, error } = await db.rpc('driver_login_attempt', { p_link: linkHash })
  if (error) throw error
  if (!data) return null
  const [salt, expected] = data.split('.')
  const actual = (await derive(pin, salt, 64)) as Buffer
  if (!timingSafeEqual(actual, Buffer.from(expected, 'hex'))) return null
  const token = secret()
  const result = await db
    .from('driver_access')
    .update({
      session_hash: digest(token),
      expires_at: new Date(Date.now() + 86400000).toISOString(),
      attempts: 0,
    })
    .eq('link_hash', linkHash)
    .eq('pin_hash', data)
    .select('driver_id')
    .maybeSingle()
  if (result.error) throw result.error
  return result.data ? token : null
}
