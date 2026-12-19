import 'server-only'
import { NextResponse, type NextRequest } from 'next/server'

export const ACCESS_COOKIE = 'wacrm_access'
export const REFRESH_COOKIE = 'wacrm_refresh'

export function sameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get('origin')
  if (!origin) return false
  const expected = process.env.APP_AUTH_ISSUER
  if (!expected) throw new Error('APP_AUTH_ISSUER is required')
  if (origin === new URL(expected).origin) return true
  return process.env.NODE_ENV !== 'production' && origin === new URL(request.url).origin
}

export function setAuthCookies(response: NextResponse, accessToken: string, refreshToken: string) {
  const secure = process.env.NODE_ENV === 'production'
  response.cookies.set(ACCESS_COOKIE, accessToken, {
    httpOnly: true, secure, sameSite: 'lax', path: '/', maxAge: 5 * 60,
  })
  response.cookies.set(REFRESH_COOKIE, refreshToken, {
    httpOnly: true, secure, sameSite: 'lax', path: '/', maxAge: 30 * 24 * 60 * 60,
  })
}

export function clearAuthCookies(response: NextResponse) {
  const secure = process.env.NODE_ENV === 'production'
  response.cookies.set(ACCESS_COOKIE, '', {
    httpOnly: true, secure, sameSite: 'lax', path: '/', maxAge: 0,
  })
  response.cookies.set(REFRESH_COOKIE, '', {
    httpOnly: true, secure, sameSite: 'lax', path: '/', maxAge: 0,
  })
}
