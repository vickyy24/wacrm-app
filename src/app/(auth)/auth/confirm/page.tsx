'use client'

import { Suspense, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'

function ConfirmationForm() {
  const token = useSearchParams().get('token')
  const [status, setStatus] = useState<'ready' | 'working' | 'done' | 'error'>('ready')

  async function confirm() {
    if (!token) { setStatus('error'); return }
    setStatus('working')
    try {
      const response = await fetch('/api/app-auth/confirm', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token }),
      })
      setStatus(response.ok ? 'done' : 'error')
    } catch {
      setStatus('error')
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <Card className="w-full max-w-md">
        <CardHeader><CardTitle>Confirm your WaCRM email</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          {status === 'done' ? <p>Your email is confirmed. You can sign in now.</p> : null}
          {status === 'error' ? <p>This link is invalid or has expired. Request a new confirmation email.</p> : null}
          {status === 'ready' || status === 'working' ? (
            <Button onClick={confirm} disabled={!token || status === 'working'}>
              {status === 'working' ? 'Confirming…' : 'Confirm email'}
            </Button>
          ) : null}
          <div><Link href="/login" className="text-sm underline">Go to sign in</Link></div>
        </CardContent>
      </Card>
    </div>
  )
}

export default function ConfirmEmailPage() {
  return <Suspense fallback={null}><ConfirmationForm /></Suspense>
}
