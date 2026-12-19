import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'

const HEADER = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
const ACCESS_TTL_SECONDS = 5 * 60

export type AccessClaims = {
  iss: string
  aud: 'wacrm'
  sub: string
  sid: string
  sv: number
  iat: number
  exp: number
  jti: string
}

function signingKey(): Buffer {
  const encoded = process.env.APP_AUTH_JWT_KEY
  if (!encoded) throw new Error('APP_AUTH_JWT_KEY is required')
  const key = Buffer.from(encoded, 'base64url')
  if (key.length < 32) throw new Error('APP_AUTH_JWT_KEY must encode at least 32 random bytes')
  return key
}

function issuer(): string {
  const value = process.env.APP_AUTH_ISSUER
  if (!value) throw new Error('APP_AUTH_ISSUER is required')
  const url = new URL(value)
  if (url.protocol !== 'https:' && !(process.env.NODE_ENV !== 'production' && url.hostname === 'localhost')) {
    throw new Error('APP_AUTH_ISSUER must use HTTPS')
  }
  return url.origin
}

function signature(input: string): Buffer {
  return createHmac('sha256', signingKey()).update(input).digest()
}

export function signAccessToken(userId: string, sessionId: string, sessionVersion: number): string {
  const now = Math.floor(Date.now() / 1000)
  const payload: AccessClaims = {
    iss: issuer(),
    aud: 'wacrm',
    sub: userId,
    sid: sessionId,
    sv: sessionVersion,
    iat: now,
    exp: now + ACCESS_TTL_SECONDS,
    jti: randomUUID(),
  }
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const input = `${HEADER}.${body}`
  return `${input}.${signature(input).toString('base64url')}`
}

export function verifyAccessToken(token: string): AccessClaims | null {
  const parts = token.split('.')
  if (parts.length !== 3 || parts[0] !== HEADER) return null
  const input = `${parts[0]}.${parts[1]}`
  const received = Buffer.from(parts[2], 'base64url')
  const expected = signature(input)
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) return null
  try {
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as AccessClaims
    const now = Math.floor(Date.now() / 1000)
    if (
      claims.iss !== issuer() || claims.aud !== 'wacrm' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(claims.sub) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(claims.sid) ||
      !Number.isInteger(claims.sv) || claims.sv < 1 ||
      !Number.isInteger(claims.iat) || !Number.isInteger(claims.exp) ||
      claims.iat > now + 30 || claims.exp <= now || claims.exp - claims.iat > ACCESS_TTL_SECONDS ||
      typeof claims.jti !== 'string'
    ) return null
    return claims
  } catch {
    return null
  }
}
