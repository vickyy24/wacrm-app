import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'

const KEY_BYTES = 64
const COST = 16384
const BLOCK_SIZE = 8
const PARALLELISM = 1

function derive(password: string, salt: Buffer, n: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, KEY_BYTES, { N: n, r, p, maxmem: 32 * 1024 * 1024 }, (error, key) => {
      if (error) reject(error)
      else resolve(key)
    })
  })
}

export async function hashPassword(password: string): Promise<string> {
  if (password.length < 12 || password.length > 1024) {
    throw new Error('Password must be 12 to 1024 characters')
  }
  const salt = randomBytes(16)
  const hash = await derive(password, salt, COST, BLOCK_SIZE, PARALLELISM)
  return `scrypt:${COST}:${BLOCK_SIZE}:${PARALLELISM}:${salt.toString('base64url')}:${hash.toString('base64url')}`
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split(':')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false
  const [, nText, rText, pText, saltText, hashText] = parts
  const n = Number(nText)
  const r = Number(rText)
  const p = Number(pText)
  if (n !== COST || r !== BLOCK_SIZE || p !== PARALLELISM || password.length > 1024) return false
  const salt = Buffer.from(saltText, 'base64url')
  const expected = Buffer.from(hashText, 'base64url')
  if (salt.length !== 16 || expected.length !== KEY_BYTES) return false
  const actual = await derive(password, salt, n, r, p)
  return timingSafeEqual(actual, expected)
}
