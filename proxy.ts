import { canManageDeliveries } from '@/lib/delivery-access'
import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

// Only these paths are accessible without a session
const PUBLIC_PATHS = ['/', '/livreur', '/conditions', '/confidentialite', '/contact', '/auth/login', '/auth/callback', '/auth/signup', '/auth/forgot-password', '/auth/reset-password']

// Admin-only paths — authenticated non-admins get redirected to /orders
const ADMIN_ONLY_PATHS = ['/dashboard', '/products', '/deliveries', '/analytics', '/team', '/expenses', '/pilotage', '/reports', '/subscription']

function isPublic(pathname: string): boolean {
  return PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(p + '/'))
}

function isAdminOnly(pathname: string): boolean {
  return ADMIN_ONLY_PATHS.some((p) => pathname === p || pathname.startsWith(p + '/'))
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl

  // Always allow static assets and API routes
  if (
    pathname.startsWith('/_next') ||
    pathname.startsWith('/api/') ||
    pathname === '/favicon.ico'
  ) {
    return NextResponse.next()
  }

  // Safety net: if Supabase falls back to the Site URL and drops an auth
  // `code` on a non-callback path (e.g. `/?code=...`), forward it to the
  // callback route so the session is exchanged and the user reaches reset.
  const code = request.nextUrl.searchParams.get('code')
  if (code && pathname !== '/auth/callback') {
    const callbackUrl = new URL('/auth/callback', request.url)
    callbackUrl.searchParams.set('code', code)
    const next = request.nextUrl.searchParams.get('next') ?? '/auth/reset-password'
    callbackUrl.searchParams.set('next', next)
    return NextResponse.redirect(callbackUrl)
  }

  let supabaseResponse = NextResponse.next({ request })

  let user = null

  try {
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll() {
            return request.cookies.getAll()
          },
          setAll(cookiesToSet) {
            cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
            supabaseResponse = NextResponse.next({ request })
            cookiesToSet.forEach(({ name, value, options }) =>
              supabaseResponse.cookies.set(name, value, options)
            )
          },
        },
      }
    )

    const { data } = await supabase.auth.getUser()
    user = data.user ?? null

    // Is the logged-in user a platform (super) admin? They live above all orgs
    // in their own /admin area and have no profile/organization.
    let isPlatformAdmin = false
    if (user) {
      const { data: pa } = await supabase
        .from('platform_admins')
        .select('user_id')
        .eq('user_id', user.id)
        .maybeSingle()
      isPlatformAdmin = Boolean(pa)
    }

    const isAdminArea = pathname === '/admin' || pathname.startsWith('/admin/')

    // Platform admin area gating
    if (isAdminArea) {
      if (!user) return NextResponse.redirect(new URL('/auth/login', request.url))
      if (!isPlatformAdmin) return NextResponse.redirect(new URL('/orders', request.url))
      return supabaseResponse
    }

    // Redirect authenticated users away from public auth pages
    if (user && (pathname.startsWith('/auth/login') || pathname.startsWith('/auth/signup'))) {
      if (isPlatformAdmin) return NextResponse.redirect(new URL('/admin', request.url))
      const { data: member } = await supabase.from('profiles').select('role').eq('id', user.id).maybeSingle()
      return NextResponse.redirect(new URL(member?.role === 'admin' ? '/dashboard' : '/orders', request.url))
    }

    // Allow public paths through
    if (isPublic(pathname)) {
      return supabaseResponse
    }

    // All other paths require authentication
    if (!user) {
      const loginUrl = new URL('/auth/login', request.url)
      return NextResponse.redirect(loginUrl)
    }

    // A platform admin has no organization — keep them inside /admin.
    if (isPlatformAdmin) {
      return NextResponse.redirect(new URL('/admin', request.url))
    }

    // Admin-only routes: check role
    if (isAdminOnly(pathname)) {
      const { data: profile } = await supabase
        .from('profiles')
        .select('role')
        .eq('id', user.id)
        .single()

      const isDeliveryPath = pathname === '/deliveries' || pathname.startsWith('/deliveries/')
      if (isDeliveryPath ? !canManageDeliveries(profile?.role) : profile?.role !== 'admin') {
        return NextResponse.redirect(new URL('/orders', request.url))
      }
    }

    return supabaseResponse
  } catch {
    // If Supabase is unavailable (missing env vars, network error),
    // block all non-public routes to fail safely
    if (isPublic(pathname)) {
      return NextResponse.next()
    }
    return NextResponse.redirect(new URL('/auth/login', request.url))
  }
}

export const config = {
  matcher: [
    // Match all paths except Next internals, favicon, and static asset files
    // (images/fonts/etc. in /public) so the auth proxy doesn't redirect them.
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|jpeg|gif|svg|webp|ico|avif|woff2?|ttf|css|js|map)$).*)',
  ],
}
