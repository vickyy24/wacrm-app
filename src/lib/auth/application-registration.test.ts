import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  send: vi.fn(),
  transaction: vi.fn(),
  hashPassword: vi.fn(),
}))

vi.mock('@/lib/db/pool', () => ({
  transaction: mocks.transaction,
}))
vi.mock('@/lib/email/smtp', () => ({
  assertEmailConfigured: vi.fn(),
  sendAuthEmail: mocks.send,
}))
vi.mock('./password', () => ({ hashPassword: mocks.hashPassword }))
vi.mock('./application-origin', () => ({ applicationOrigin: () => 'https://example.test' }))
vi.mock('./application-login', () => ({
  normalizeLoginEmail: (email: string) => email.includes('@') ? email.toLowerCase() : null,
}))

import { registerApplicationUser } from './application-registration'

const token = 'a'.repeat(43)

beforeEach(() => {
  vi.resetAllMocks()
  mocks.transaction.mockImplementation(async (work) => work({ query: mocks.query }))
  mocks.hashPassword.mockResolvedValue('hashed')
  mocks.send.mockResolvedValue(undefined)
})

describe('invitation-only registration', () => {
  it('rejects missing or malformed invitations before touching the database', async () => {
    await expect(registerApplicationUser('a@example.test', 'password', 'A', 'bad')).rejects.toThrow('Invitation required')
    expect(mocks.transaction).not.toHaveBeenCalled()
  })

  it('rejects unknown and expired invitations', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [] })
    await expect(registerApplicationUser('a@example.test', 'password', 'A', token)).rejects.toThrow('Invitation required')
    mocks.query.mockResolvedValueOnce({ rows: [{ valid: false, accepted_at: null }] })
    await expect(registerApplicationUser('a@example.test', 'password', 'A', token)).rejects.toThrow('Invitation required')
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('redeems the invitation before sending a confirmation', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ valid: true, accepted_at: null }] })
      .mockResolvedValueOnce({ rows: [{ id: 'user-1' }] })
      .mockResolvedValue({ rows: [] })
    await registerApplicationUser('a@example.test', 'password', 'A', token)
    expect(mocks.query.mock.calls.some(([sql]) => String(sql).includes('redeem_invitation'))).toBe(true)
    expect(mocks.send).toHaveBeenCalledOnce()
  })

  it('does not change an existing account or send a confirmation for it', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ valid: true, accepted_at: null }] })
      .mockResolvedValueOnce({ rows: [] })
    await registerApplicationUser('a@example.test', 'password', 'A', token)
    expect(mocks.send).not.toHaveBeenCalled()
    expect(mocks.query).toHaveBeenCalledTimes(2)
  })

  it('only retries a used invitation for its unverified recipient', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ accepted_at: new Date(), accepted_by_user_id: 'user-1' }] })
      .mockResolvedValueOnce({ rows: [] })
    await expect(registerApplicationUser('other@example.test', 'password', 'A', token)).rejects.toThrow('Invitation required')
    expect(mocks.send).not.toHaveBeenCalled()
  })
})
