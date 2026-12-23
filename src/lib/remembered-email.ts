// Remembers, on this device only, the address a sign-in or reset link was just
// requested for, so an expired link can offer "send a new one" in one click.
// Browser only. Forgotten after two hours. Never holds a password or token.
const KEY = 'voicedesk-link-email'
const MAX_AGE_MS = 2 * 60 * 60 * 1000

export function rememberEmail(email: string) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ email, at: Date.now() }))
  } catch {
    /* storage blocked: the person just types the address again */
  }
}

export function rememberedEmail(): string {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    if (typeof saved?.email === 'string' && Date.now() - saved.at < MAX_AGE_MS) {
      return saved.email
    }
    localStorage.removeItem(KEY)
  } catch {
    /* storage blocked or unreadable */
  }
  return ''
}
