// The one message shown after any emailed-link request. It is the same for
// every address, so it never reveals who has a login.
export function LinkSent({ kind }: { kind: 'signin' | 'reset' }) {
  const reset = kind === 'reset'
  return (
    <div role="status" className="border border-ink/15 bg-card p-8 text-center">
      <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full border border-ink/20">
        <span className="h-2 w-2 rounded-full bg-seal" />
      </div>
      <p className="font-serif text-lg text-ink">Check your inbox</p>
      <p className="mt-1 text-sm text-muted">
        If that address has a VoiceDesk login, a {reset ? 'reset' : 'sign-in'} link is on its way.
        It works once, for one hour.
      </p>
      <p className="mt-3 text-sm text-muted">
        Nothing after a few minutes? Look in spam for the subject &ldquo;
        {reset ? 'Reset your VoiceDesk password' : 'Your VoiceDesk sign-in link'}&rdquo;, or ask for
        another one.
      </p>
    </div>
  )
}
