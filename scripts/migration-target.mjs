export function migrationTarget(explicit, runtime, production) {
  let input = explicit
  if (!input && production && runtime) {
    const url = new URL(runtime)
    if (url.hostname.endsWith('.pooler.supabase.com') && ['5432', '6543'].includes(url.port)) {
      if (url.port === '6543') url.port = '5432'
      input = url.toString()
    }
  }
  if (!input) throw new Error('DEPLOY_DATABASE_URL is required')
  const url = new URL(input)
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('Invalid migration database URL')
  if (url.port === '6543') throw new Error('Migrations require a direct or session-pooler connection')
  if (production && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname)) {
    throw new Error('Production migrations cannot target localhost')
  }
  return url.toString()
}
