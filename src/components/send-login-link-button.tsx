'use client'

import { useState, useTransition } from 'react'
import { sendLoginLink } from '@/app/admin/pod-actions'

// Admin: email one existing client login a sign-in link. Asks first, because it
// sends a real email to a real person.
export function SendLoginLinkButton({
  clientId,
  userId,
  email,
}: {
  clientId: string
  userId: string
  email: string
}) {
  const [pending, start] = useTransition()
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null)

  return (
    <span className="flex items-center gap-3">
      {note && (
        <span role="status" className={`text-[12px] ${note.bad ? 'text-seal' : 'text-muted'}`}>
          {note.text}
        </span>
      )}
      <button
        type="button"
        disabled={pending}
        onClick={() => {
          if (!window.confirm(`Email a sign-in link to ${email}?`)) return
          start(async () => {
            setNote(null)
            const res = await sendLoginLink(clientId, userId)
            setNote({ text: res.error ?? 'Link sent', bad: Boolean(res.error) })
          })
        }}
        className="whitespace-nowrap text-[11px] uppercase tracking-[0.2em] text-muted transition-colors hover:text-ink disabled:opacity-60"
      >
        {pending ? 'Sending…' : 'Send sign-in link'}
      </button>
    </span>
  )
}
