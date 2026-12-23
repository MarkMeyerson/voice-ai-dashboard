'use client'

import Link from 'next/link'
import { useActionState, useRef, useState } from 'react'
import { requestSignInLink, type LinkState } from '@/app/auth/actions'
import { login, type LoginState } from './actions'
import { Logo } from '@/components/brand'
import { LinkSent } from '@/components/link-sent'
import { PropertyFooter, SummitBackdrop } from '@/components/summit'
import { rememberEmail } from '@/lib/remembered-email'

export default function LoginPage() {
  // A new key starts the form over after a link was sent.
  const [round, setRound] = useState(0)

  return (
    <main className="relative flex min-h-screen flex-col bg-paper">
      <SummitBackdrop />
      <div className="relative z-10 mx-auto flex w-full max-w-sm flex-1 flex-col justify-center p-4">
        <div className="mb-10 flex flex-col items-center gap-4 text-center">
          <Logo className="h-12 w-12" />
          <div className="space-y-1">
            <p className="text-[11px] uppercase tracking-[0.25em] text-muted">
              VoiceDesk
            </p>
            <h1 className="font-serif text-3xl font-semibold tracking-tight text-ink">
              おかえり
            </h1>
            <p className="text-sm text-muted">Welcome back. Please sign in.</p>
          </div>
        </div>

        <SignInForm key={round} onRestart={() => setRound((n) => n + 1)} />

        <p className="mt-8 text-center text-[11px] uppercase tracking-[0.2em] text-muted/70">
          Each client sees only their own calls
        </p>
      </div>
      <PropertyFooter />
    </main>
  )
}

// One email box, two ways in: the password (Enter does this, as always), or a
// link by email.
function SignInForm({ onRestart }: { onRestart: () => void }) {
  const [state, action, pending] = useActionState<LoginState, FormData>(login, undefined)
  const [link, linkAction, linkPending] = useActionState<LinkState, FormData>(
    requestSignInLink,
    undefined
  )
  // Kept so a wrong password does not also clear the email box.
  const [lastEmail, setLastEmail] = useState('')
  const emailRef = useRef<HTMLInputElement>(null)
  const busy = pending || linkPending

  if (link?.ok) {
    return (
      <>
        <LinkSent kind="signin" />
        <button
          type="button"
          onClick={onRestart}
          className="mt-6 text-center text-sm text-muted transition hover:text-ink"
        >
          ← Back to sign in
        </button>
      </>
    )
  }

  return (
    <form
      action={action}
      onSubmit={() => setLastEmail(emailRef.current?.value ?? '')}
      className="space-y-6 border border-ink/15 bg-card p-8 shadow-[0_1px_0_rgba(32,29,22,0.04)]"
    >
      <Field label="Email">
        <input
          ref={emailRef}
          name="email"
          type="email"
          defaultValue={lastEmail}
          required
          autoComplete="email"
          placeholder="you@agency.com"
          className="w-full border-b border-ink/20 bg-transparent pb-2 text-sm text-ink placeholder:text-muted/60 outline-none transition focus:border-seal"
        />
      </Field>

      <Field label="Password">
        <input
          name="password"
          type="password"
          required
          autoComplete="current-password"
          placeholder="••••••••"
          className="w-full border-b border-ink/20 bg-transparent pb-2 text-sm text-ink placeholder:text-muted/60 outline-none transition focus:border-seal"
        />
      </Field>

      <div className="text-right">
        <Link
          href="/forgot-password"
          className="text-xs text-muted transition hover:text-seal"
        >
          Forgot password?
        </Link>
      </div>

      {state?.error && (
        <p className="border-l-2 border-seal pl-3 text-sm text-seal">
          {state.error}
        </p>
      )}

      <button
        type="submit"
        disabled={busy}
        className="group relative w-full overflow-hidden rounded-full bg-ink px-3 py-3 text-sm font-medium tracking-wide text-card transition hover:bg-ink/90 disabled:opacity-60"
      >
        {pending ? 'Signing in…' : 'Sign in'}
        <span className="absolute right-4 top-1/2 h-1.5 w-1.5 -translate-y-1/2 rounded-full bg-seal" />
      </button>

      <div className="flex items-center gap-3 text-[11px] uppercase tracking-[0.2em] text-muted">
        <span className="h-px flex-1 bg-ink/15" />
        or
        <span className="h-px flex-1 bg-ink/15" />
      </div>

      {link?.error && (
        <p className="border-l-2 border-seal pl-3 text-sm text-seal">{link.error}</p>
      )}

      <div className="space-y-2">
        <button
          type="submit"
          formAction={linkAction}
          formNoValidate
          disabled={busy}
          onClick={(e) => {
            // Only the email matters here, so check just that box.
            const box = emailRef.current
            if (!box?.reportValidity()) return e.preventDefault()
            rememberEmail(box.value)
          }}
          className="w-full rounded-full border border-ink/25 px-3 py-3 text-sm font-medium tracking-wide text-ink transition hover:bg-ink/[0.04] disabled:opacity-60"
        >
          {linkPending ? 'Sending…' : 'Email me a sign-in link'}
        </button>
        <p className="text-center text-xs text-muted">No password needed.</p>
      </div>
    </form>
  )
}

function Field({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) {
  return (
    <label className="block space-y-2">
      <span className="text-[11px] uppercase tracking-[0.2em] text-muted">
        {label}
      </span>
      {children}
    </label>
  )
}
