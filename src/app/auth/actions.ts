'use server'

import { after } from 'next/server'
import { createClient } from '@/lib/supabase/server'

// Where Supabase falls back to if an email template ever uses its own
// ConfirmationURL again. Our templates link to /auth/confirm themselves.
const confirmUrl = (next: string) =>
  `${process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'}/auth/confirm?next=${next}`

export type LinkState = { ok?: boolean; error?: string } | undefined

// "Email me a sign-in link". Never creates a login (shouldCreateUser: false),
// and answers the same way, in the same time, whether or not the address has
// one: the send happens after the response, and failures only reach the log.
export async function requestSignInLink(
  _prev: LinkState,
  formData: FormData
): Promise<LinkState> {
  const email = String(formData.get('email') ?? '').trim()
  if (!email) return { error: 'Enter your email.' }

  const supabase = await createClient()
  after(async () => {
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: { shouldCreateUser: false, emailRedirectTo: confirmUrl('/pods') },
    })
    // Code only: no address and no link in the logs.
    if (error) console.warn('sign-in link not sent:', error.code ?? error.status)
  })

  return { ok: true }
}

// Forgot password. Same rule: one answer for every address.
export async function requestReset(
  _prev: LinkState,
  formData: FormData
): Promise<LinkState> {
  const email = String(formData.get('email') ?? '').trim()
  if (!email) return { error: 'Enter your email.' }

  const supabase = await createClient()
  after(async () => {
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: confirmUrl('/reset-password'),
    })
    if (error) console.warn('reset link not sent:', error.code ?? error.status)
  })

  return { ok: true }
}
