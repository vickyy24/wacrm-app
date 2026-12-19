import { NextResponse, type NextRequest } from 'next/server'
import { ACCESS_COOKIE, REFRESH_COOKIE } from '@/lib/auth/application-http'

const protectedPaths = [
  '/dashboard', '/inbox', '/contacts', '/pipelines', '/broadcasts',
  '/automations', '/flows', '/agents', '/notifications', '/settings',
]
const authPaths = ['/login', '/signup', '/forgot-password']

function within(pathname: string, root: string): boolean {
  return pathname === root || pathname.startsWith(`${root}/`)
}

export async function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname
  const hasApplicationSession =
    request.cookies.has(ACCESS_COOKIE) || request.cookies.has(REFRESH_COOKIE)

  if (hasApplicationSession && authPaths.includes(pathname) &&
      !(pathname === '/login' && request.nextUrl.searchParams.get('session') === 'expired')) {
    const invite = request.nextUrl.searchParams.get('invite')
    const target = invite && pathname !== '/forgot-password'
      ? `/join/${encodeURIComponent(invite)}`
      : '/dashboard'
    return NextResponse.redirect(new URL(target, request.url))
  }

  if (!hasApplicationSession && protectedPaths.some(path => within(pathname, path))) {
    return NextResponse.redirect(new URL('/login', request.url))
  }

  return NextResponse.next()
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
