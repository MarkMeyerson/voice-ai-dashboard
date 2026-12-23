'use client'

import Link from 'next/link'
import { useActionState } from 'react'
import { requestReset, requestSignInLink, type LinkState } from '@/app/auth/actions'
import { LinkSent } from '@/components/link-sent'
import { rememberedEmail, rememberEmail } from '@/lib/remembered-email'
import { completeLink, type ConfirmState } from './actions'

const button =
  'group relative w-full rounded-full bg-ink px-3 py-3 text-sm font-medium tracking-wide text-card transition hover:bg-ink/90 disabled:opacity-60'

export function ConfirmLink({
  tokenHash,
  type,
  recovery,
}: {
  tokenHash: string
  type: string
  recovery: boolean
}) {
  const [state, action, pending] = useActionState<ConfirmState, FormData>(completeLink, undefined)

  if (!tokenHash || state?.problem === 'expired') return <NewLink recovery={recovery} />

  return (
    <form action={action} className="space-y-6 border border-ink/15 bg-card p-8 text-center">
      <input type="hidden" name="token_hash" value={tokenHash} />
      <input type="hidden" name="type" value={type} />
      <p className="text-sm text-muted">
        {recovery
          ? 'Press the button to choose a new password.'
          : 'Press the button to finish signing in.'}
      </p>
      {state?.problem === 'retry' && (
        <p className="border-l-2 border-seal pl-3 text-left text-sm text-seal">
          That did not go through. Your link is still good. Please try again in a moment.
        </p>
      )}
      <button type="submit" disabled={pending} className={button}>
        {pending ? 'One moment…' : recovery ? 'Choose a new password' : 'Sign in'}
        <span className="absolute right-4 top-1/2 h-1.5 w-1.5 -translate-y-1/2 rounded-full bg-seal" />
      </button>
    </form>
  )
}

// Expired, already used, or cut short by a mail program.
function NewLink({ recovery }: { recovery: boolean }) {
  const [state, action, pending] = useActionState<LinkState, FormData>(
    recovery ? requestReset : requestSignInLink,
    undefined
  )
  if (state?.ok) return <LinkSent kind={recovery ? 'reset' : 'signin'} />

  return (
    <form
      action={action}
      onSubmit={(e) => rememberEmail(String(new FormData(e.currentTarget).get('email') ?? ''))}
      className="space-y-6 border border-ink/15 bg-card p-8"
    >
      <div className="text-center">
        <p className="font-serif text-lg text-ink">This link no longer works</p>
        <p className="mt-1 text-sm text-muted">
          Each link works once, for one hour. This one has expired or was already used.
        </p>
      </div>
      <label className="block space-y-2">
        <span className="text-[11px] uppercase tracking-[0.2em] text-muted">Email</span>
        <input
          name="email"
          type="email"
          required
          autoComplete="email"
          placeholder="you@agency.com"
          ref={(el) => {
            if (el && !el.value) el.value = rememberedEmail()
          }}
          className="w-full border-b border-ink/20 bg-transparent pb-2 text-sm text-ink placeholder:text-muted/60 outline-none transition focus:border-seal"
        />
      </label>
      {state?.error && (
        <p className="border-l-2 border-seal pl-3 text-sm text-seal">{state.error}</p>
      )}
      <button type="submit" disabled={pending} className={button}>
        {pending ? 'Sending…' : recovery ? 'Send a new reset link' : 'Send a new sign-in link'}
        <span className="absolute right-4 top-1/2 h-1.5 w-1.5 -translate-y-1/2 rounded-full bg-seal" />
      </button>
      <p className="text-center text-xs text-muted">
        Already signed in on this device?{' '}
        <Link href="/pods" className="text-seal hover:underline">
          Open your dashboard
        </Link>
      </p>
    </form>
  )
}
