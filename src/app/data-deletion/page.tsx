import type { Metadata } from 'next'
import Link from 'next/link'

export const metadata: Metadata = {
  title: 'Data deletion instructions',
  description: 'How to request deletion of WaCRM data.',
  robots: { index: true, follow: true },
}

export default function DataDeletionPage() {
  return (
    <main className="mx-auto max-w-3xl space-y-6 px-6 py-12 text-foreground">
      <h1 className="text-3xl font-semibold">WaCRM data deletion</h1>
      <p>You can request deletion of your WaCRM account information or data associated with a workspace.</p>
      <section className="space-y-2">
        <h2 className="text-xl font-semibold">Account and privacy requests</h2>
        <p>Email <a className="underline" href="mailto:vikassontakke2002@gmail.com?subject=WaCRM%20data%20deletion%20request">vikassontakke2002@gmail.com</a> with the subject “WaCRM data deletion request”. Include your account email, the workspace name if applicable, and the data you want deleted.</p>
        <p>We may ask you to verify your identity and authority over the requested data. Do not send passwords, access tokens or other credentials.</p>
      </section>
      <section className="space-y-2">
        <h2 className="text-xl font-semibold">Messages and customer records</h2>
        <p>If a business uses WaCRM to manage your WhatsApp messages, contact that business or its workspace administrator. They can review the records they control and help with your request.</p>
        <p>Some records may need to be retained for security, legal obligations or backup recovery. The request will be reviewed with the workspace operator where appropriate.</p>
      </section>
      <p><Link className="underline" href="/privacy">Read the privacy policy</Link>.</p>
    </main>
  )
}
