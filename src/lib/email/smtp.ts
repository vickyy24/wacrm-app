import 'server-only'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import nodemailer from 'nodemailer'

export type AuthEmail = {
  to: string
  kind: 'confirm' | 'reset' | 'change'
  actionUrl: string
}

function smtpConfig() {
  const host = process.env.SMTP_HOST
  const port = Number(process.env.SMTP_PORT ?? '587')
  const user = process.env.SMTP_USER
  const password = process.env.SMTP_PASSWORD
  const from = process.env.SMTP_FROM

  if (!host || !Number.isInteger(port) || port < 1 || port > 65535 || !user || !password || !from) {
    throw new Error('SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, and SMTP_FROM must be configured')
  }

  return { host, port, user, password, from }
}

export function assertEmailConfigured() {
  smtpConfig()
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }
    return entities[character]
  })
}

export async function sendAuthEmail({ to, kind, actionUrl }: AuthEmail) {
  const config = smtpConfig()
  const url = new URL(actionUrl)
  if (url.protocol !== 'https:' && !(process.env.NODE_ENV !== 'production' && url.hostname === 'localhost')) {
    throw new Error('Auth email action URL must use HTTPS')
  }
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL
  if (siteUrl && url.origin !== new URL(siteUrl).origin) {
    throw new Error('Auth email action URL must use the configured site origin')
  }

  const subject = kind === 'confirm'
    ? 'Confirm your WaCRM email'
    : kind === 'reset'
      ? 'Reset your WaCRM password'
      : 'Confirm your new WaCRM email'
  const instruction = kind === 'confirm'
    ? 'Confirm your email address'
    : kind === 'reset'
      ? 'Reset your password'
      : 'Confirm your new email address'
  const safeUrl = escapeHtml(url.toString())
  // Resolve with the platform resolver before connecting. TLS still verifies
  // the configured SMTP hostname, even when the socket uses its IP address.
  const address = isIP(config.host) ? config.host : (await lookup(config.host)).address
  const transport = nodemailer.createTransport({
    host: address,
    port: config.port,
    secure: config.port === 465,
    requireTLS: config.port !== 465,
    auth: { user: config.user, pass: config.password },
    tls: isIP(config.host) ? undefined : { servername: config.host, rejectUnauthorized: true },
    disableFileAccess: true,
    disableUrlAccess: true,
  })

  await transport.sendMail({
    from: config.from,
    to,
    subject,
    text: `${instruction}: ${url.toString()}\n\nIf you did not request this, you can ignore this email.`,
    html: `<p>${instruction}:</p><p><a href="${safeUrl}">${safeUrl}</a></p><p>If you did not request this, you can ignore this email.</p>`,
  })
}
