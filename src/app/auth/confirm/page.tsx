import type { Metadata } from 'next'
import { Logo } from '@/components/brand'
import { PropertyFooter, SummitBackdrop } from '@/components/summit'
import { ConfirmLink } from './confirm-link'

export const metadata: Metadata = {
  title: 'VoiceDesk sign-in',
  robots: { index: false, follow: false },
}

// Where emailed links land (sign-in, password reset, invite). Opening the page
// does nothing by itself; the button completes it. The link carries a token
// hash, so it works from any browser or device.
export default async function ConfirmPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = await searchParams
  const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : '')
  const type = one(params.type)
  // Links from the old email template carry no type; their `next` tells.
  const recovery = type === 'recovery' || (!type && one(params.next) === '/reset-password')

  return (
    <main className="relative flex min-h-screen flex-col bg-paper">
      <SummitBackdrop />
      <div className="relative z-10 mx-auto flex w-full max-w-sm flex-1 flex-col justify-center p-4">
        <div className="mb-10 flex flex-col items-center gap-4 text-center">
          <Logo className="h-12 w-12" />
          <div className="space-y-1">
            <p className="text-[11px] uppercase tracking-[0.25em] text-muted">VoiceDesk</p>
            <h1 className="font-serif text-3xl font-semibold tracking-tight text-ink">
              {recovery ? 'Reset password' : 'Sign in'}
            </h1>
          </div>
        </div>
        <ConfirmLink tokenHash={one(params.token_hash)} type={type} recovery={recovery} />
      </div>
      <PropertyFooter />
    </main>
  )
}
