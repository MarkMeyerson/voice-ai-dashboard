'use client'

import { Analytics } from '@vercel/analytics/next'
import { SpeedInsights } from '@vercel/speed-insights/next'

// Emailed links put a one-time token in the address of /auth pages. Those
// addresses must never reach analytics, so events from them are dropped.
function skipAuthPages<T extends { url: string }>(event: T): T | null {
  return /\/auth(\/|$|\?)/.test(event.url) ? null : event
}

export function SiteAnalytics() {
  return (
    <>
      <Analytics beforeSend={skipAuthPages} />
      <SpeedInsights beforeSend={skipAuthPages} />
    </>
  )
}
