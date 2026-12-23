'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { sendMissingDriveFiles } from '@/app/admin/pod-actions'

// Admin: write any transcript or recording that this pod's calls are missing
// in Google Drive. Backfill and manual retry in one; safe to press twice.
export function DriveBackfillButton({ clientId }: { clientId: string }) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null)

  return (
    <div className="flex flex-wrap items-center gap-3">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          start(async () => {
            setNote(null)
            const res = await sendMissingDriveFiles(clientId)
            if (res?.error) setNote({ text: res.error, bad: true })
            else {
              setNote({ text: res?.message ?? 'Done.', bad: false })
              router.refresh()
            }
          })
        }
        className="rounded-full bg-ink px-5 py-2.5 text-sm tracking-wide text-card transition hover:bg-ink/90 disabled:opacity-60"
      >
        {pending ? 'Sending to Drive…' : 'Send missing files'}
      </button>
      {note && (
        <p className={`text-[12px] ${note.bad ? 'text-seal' : 'text-muted'}`}>{note.text}</p>
      )}
    </div>
  )
}
