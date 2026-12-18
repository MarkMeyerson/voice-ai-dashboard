import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getAccessiblePods, getProfile } from '@/lib/auth'
import { Logo } from '@/components/brand'
import { SignOut } from '@/components/sign-out'
import { PropertyFooter } from '@/components/summit'

// Picker for a login that can open more than one dashboard. A login with a
// single dashboard never sees this page.
export default async function PodPicker() {
  const profile = await getProfile()
  if (!profile) redirect('/login')
  if (profile.role === 'admin') redirect('/admin')

  const pods = await getAccessiblePods()
  if (pods.length === 0) redirect('/')
  if (pods.length === 1) redirect(`/${pods[0].slug}`)

  return (
    <main className="flex min-h-screen flex-col bg-paper">
      <header className="flex items-center justify-between border-b border-ink/15 px-7 py-4">
        <div className="flex items-center gap-3">
          <Logo className="h-8 w-8" />
          <span className="font-serif text-lg font-semibold text-ink">Your dashboards</span>
        </div>
        <SignOut className="rounded-full border border-ink/20 px-4 py-1.5 text-sm tracking-wide text-ink transition hover:bg-card" />
      </header>

      <div className="mx-auto w-full max-w-xl flex-1 space-y-6 p-7">
        <div>
          <p className="text-[11px] uppercase tracking-[0.25em] text-muted">
            Signed in as {profile.email}
          </p>
          <h1 className="mt-1 font-serif text-3xl font-semibold tracking-tight text-ink">
            Choose a dashboard
          </h1>
        </div>

        <ul className="divide-y divide-ink/10 border border-ink/15 bg-card">
          {pods.map((pod) => (
            <li key={pod.id}>
              <Link
                href={`/${pod.slug}`}
                className="flex items-center justify-between px-6 py-4 transition hover:bg-ink/[0.03]"
              >
                <span className="font-serif text-lg text-ink">{pod.name}</span>
                <span className="text-sm text-muted">Open →</span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
      <PropertyFooter />
    </main>
  )
}
