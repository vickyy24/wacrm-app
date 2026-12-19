import test from 'node:test'
import assert from 'node:assert/strict'
import { migrationTarget } from './migration-target.mjs'

test('uses the Supabase session pooler for production migrations', () => {
  const runtime = 'postgresql://postgres.ref:password@aws-0-region.pooler.supabase.com:6543/postgres'
  assert.equal(new URL(migrationTarget(undefined, runtime, true)).port, '5432')
})
test('requires an explicit target outside production', () => {
  assert.throws(() => migrationTarget(undefined, 'postgres://localhost/db', false))
})
test('rejects transaction poolers and production localhost', () => {
  assert.throws(() => migrationTarget('postgres://example.com:6543/db', undefined, true))
  assert.throws(() => migrationTarget('postgres://localhost/db', undefined, true))
})

test('requires an explicit migration URL for other production hosts', () => {
  assert.throws(() => migrationTarget(undefined, 'postgres://example.com:5432/db', true))
})
