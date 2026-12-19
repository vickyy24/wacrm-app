export function applicationOrigin(): string {
  const configured = process.env.APP_AUTH_ISSUER
  const vercelHost = process.env.VERCEL_ENV === 'production'
    ? process.env.VERCEL_PROJECT_PRODUCTION_URL
    : undefined

  if (!configured && (!vercelHost || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(vercelHost) || !vercelHost.includes('.'))) {
    throw new Error('APP_AUTH_ISSUER is required')
  }

  const url = new URL(configured || `https://${vercelHost}`)
  const localHttp = process.env.NODE_ENV !== 'production' && url.protocol === 'http:' && url.hostname === 'localhost'
  if ((url.protocol !== 'https:' && !localHttp) || url.username || url.password) {
    throw new Error('APP_AUTH_ISSUER must use HTTPS')
  }
  return url.origin
}
