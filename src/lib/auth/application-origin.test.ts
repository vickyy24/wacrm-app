import { afterEach, describe, expect, it, vi } from 'vitest'
import { applicationOrigin } from './application-origin'

afterEach(() => vi.unstubAllEnvs())

describe('applicationOrigin', () => {
  it('uses the configured issuer when present', () => {
    vi.stubEnv('APP_AUTH_ISSUER', 'https://crm.example.com')
    vi.stubEnv('VERCEL_ENV', 'production')
    vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', 'other.vercel.app')
    expect(applicationOrigin()).toBe('https://crm.example.com')
  })

  it('uses the Vercel production domain when no issuer is configured', () => {
    vi.stubEnv('APP_AUTH_ISSUER', '')
    vi.stubEnv('VERCEL_ENV', 'production')
    vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', 'wacrmapp.vercel.app')
    expect(applicationOrigin()).toBe('https://wacrmapp.vercel.app')
  })

  it('rejects unconfigured previews and invalid Vercel hosts', () => {
    vi.stubEnv('APP_AUTH_ISSUER', '')
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', 'wacrmapp.vercel.app')
    expect(applicationOrigin).toThrow()
    vi.stubEnv('VERCEL_ENV', 'production')
    vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', 'example.com/path')
    expect(applicationOrigin).toThrow()
  })
})
