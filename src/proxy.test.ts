import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { NextRequest } from 'next/server'

import { proxy } from './proxy'

const ACCESS_COOKIE = 'wacrm_access'
const REFRESH_COOKIE = 'wacrm_refresh'

describe('application session proxy', () => {
  it('redirects signed-out visitors from the dashboard to login', async () => {
    const response = await proxy(new NextRequest('https://app.test/dashboard'))
    expect(new URL(response.headers.get('location')!).pathname).toBe('/login')
  })

  it('redirects visitors with an application session cookie from login', async () => {
    const response = await proxy(new NextRequest('https://app.test/login', {
      headers: { cookie: `${ACCESS_COOKIE}=opaque` },
    }))
    expect(new URL(response.headers.get('location')!).pathname).toBe('/dashboard')
  })

  it('preserves an invitation destination for authenticated visitors', async () => {
    const response = await proxy(new NextRequest('https://app.test/login?invite=abc123', {
      headers: { cookie: `${ACCESS_COOKIE}=opaque` },
    }))
    expect(new URL(response.headers.get('location')!).pathname).toBe('/join/abc123')
  })

  it('allows reauthentication when stale cookies remain', async () => {
    const response = await proxy(new NextRequest('https://app.test/login?session=expired', {
      headers: { cookie: ACCESS_COOKIE + '=opaque; ' + REFRESH_COOKIE + '=opaque' },
    }))
    expect(response.headers.get('location')).toBeNull()
  })

  it('allows a request with a refresh cookie through to server-side session validation', async () => {
    const response = await proxy(new NextRequest('https://app.test/dashboard', {
      headers: { cookie: `${REFRESH_COOKIE}=opaque` },
    }))
    expect(response.headers.get('location')).toBeNull()
  })

  it('allows signed-out visitors to access signup and recovery pages', async () => {
    for (const path of ['/signup', '/forgot-password', '/reset-password']) {
      const response = await proxy(new NextRequest(`https://app.test${path}`))
      expect(response.headers.get('location')).toBeNull()
    }
  })

  const dashboardRoutes = readdirSync(join(__dirname, 'app', '(dashboard)'), { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => `/${entry.name}`)
  it.each(dashboardRoutes)('guards %s without an authenticated user', async route => {
    const response = await proxy(new NextRequest(`https://app.test${route}`))
    expect(new URL(response.headers.get('location')!).pathname).toBe('/login')
  })
})
