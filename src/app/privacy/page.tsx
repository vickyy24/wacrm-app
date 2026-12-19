import type { Metadata } from 'next'
import Link from 'next/link'

export const metadata: Metadata = {
  title: 'Privacy policy',
  description: 'How WaCRM handles account and WhatsApp workspace data.',
  robots: { index: true, follow: true },
}

export default function PrivacyPage() {
  return (
    <main className="mx-auto max-w-3xl space-y-6 px-6 py-12 text-foreground">
      <h1 className="text-3xl font-semibold">WaCRM privacy policy</h1>
      <p>WaCRM is a private customer relationship management workspace for WhatsApp. Access is for authorized workspace members.</p>
      <section className="space-y-2">
        <h2 className="text-xl font-semibold">Information processed</h2>
        <p>WaCRM processes account names, email addresses, password hashes and session information to provide sign-in and security. Workspace members can store contact details, WhatsApp messages and attachments, notes, sales records and other workspace settings.</p>
        <p>When a workspace connects WhatsApp, WaCRM processes the connection credentials and the identifiers and message events needed to send and receive messages. Optional integrations process the data their workspace members choose to share with them.</p>
      </section>
      <section className="space-y-2">
        <h2 className="text-xl font-semibold">How information is used and shared</h2>
        <p>Information is used to operate the workspace, deliver messages, maintain security and provide the features members enable. Authorized members can access data according to their workspace roles.</p>
        <p>Hosting and database providers process data for the service. WhatsApp messaging uses Meta services. Email and optional integration providers receive the information needed for the configured feature. Workspace administrators control their workspace settings and integrations.</p>
      </section>
      <section className="space-y-2">
        <h2 className="text-xl font-semibold">Retention and security</h2>
        <p>Workspace data remains available while it is needed for the workspace and its configured features. Retention can depend on workspace actions, provider settings and applicable obligations. Access controls and encryption are used to protect sensitive information.</p>
      </section>
      <section className="space-y-2">
        <h2 className="text-xl font-semibold">Privacy and deletion requests</h2>
        <p>For requests about messages held by a business, contact that business or its workspace administrator. For WaCRM account or privacy requests, email <a className="underline" href="mailto:vikassontakke2002@gmail.com">vikassontakke2002@gmail.com</a>. Include the account email or relevant workspace and describe your request. Never send passwords or access tokens.</p>
        <p><Link className="underline" href="/data-deletion">Read the data deletion instructions</Link>.</p>
      </section>
    </main>
  )
}
