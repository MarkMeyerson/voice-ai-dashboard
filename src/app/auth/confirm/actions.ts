'use server'

import { redirect } from 'next/navigation'
import type { EmailOtpType } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'

const TYPES: EmailOtpType[] = ['recovery', 'email', 'magiclink', 'invite', 'signup']

export type ConfirmState = { problem: 'expired' | 'retry' } | undefined

// Runs only when the person presses the button on /auth/confirm, so a mail
// scanner that merely opens the link cannot use it up.
export async function completeLink(
  _prev: ConfirmState,
  formData: FormData
): Promise<ConfirmState> {
  const token_hash = String(formData.get('token_hash') ?? '')
  const type = String(formData.get('type') ?? '') as EmailOtpType
  if (!token_hash || !TYPES.includes(type)) return { problem: 'expired' }

  const supabase = await createClient()
  const { error } = await supabase.auth.verifyOtp({ type, token_hash })
  if (error) {
    // Supabase unreachable or busy: the link is still good, so say "try again".
    const status = error.status ?? 0
    return { problem: status === 429 || status === 0 || status >= 500 ? 'retry' : 'expired' }
  }

  // The destination follows from the link type, never from the URL. /pods
  // sends admins to /admin and a login with one dashboard straight to it,
  // which is where a password sign-in lands.
  redirect(type === 'recovery' ? '/reset-password' : '/pods')
}
