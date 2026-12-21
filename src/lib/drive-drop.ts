import type { SupabaseClient } from '@supabase/supabase-js'
import {
  createGoogleDoc,
  findExistingFile,
  uploadFromUrl,
  SourceNotReadyError,
  type DriveFile,
} from '@/lib/gdrive'
import {
  dropFileName,
  recordingExtension,
  transcriptDocHtml,
  type DropCall,
} from '@/lib/drive-drop-format'
import { sendEmail } from '@/lib/email'

// Per-pod Google Drive drop. After a voice call is saved, write its transcript
// (a Google Doc) and its original recording to the pod's shared-drive folders.
//
// Off unless public.drive_destinations has an enabled row for the pod, so no
// other pod is affected. Everything here is safe to call more than once: each
// file has a row in public.call_drive_files that is claimed before writing and
// holds the Drive file id afterwards, so a webhook retry, the second webhook
// event for the same call, the reconcile cron and the admin button can all
// run without making a duplicate.
//
// Nothing here throws to its caller: a Drive failure is logged, recorded on
// the row, alerted by email and retried later. Call ingest never depends on it.

export type DriveDestination = {
  client_id: string
  shared_drive_id: string
  transcripts_folder_id: string
  recordings_folder_id: string
  file_prefix: string
  time_zone: string
  time_zone_label: string
  alert_email: string | null
}

type Kind = 'transcript' | 'recording'
const KINDS: Kind[] = ['transcript', 'recording']

// A claim older than this belongs to a worker that died; another may take over.
const CLAIM_STALE_MS = 20 * 60 * 1000
// For this long after a call ends, a missing transcript or recording is
// treated as "not ready yet" (retried quietly). After it, it is a failure.
const SOURCE_GRACE_MS = 30 * 60 * 1000
// The cron stops retrying a file after this many attempts; the admin button
// ("Send missing files") always retries.
export const CRON_MAX_ATTEMPTS = 12

const CALL_COLUMNS =
  'id, client_id, retell_call_id, started_at, duration_seconds, from_number, to_number, transcript, recording_url, agent_label, raw'

type CallRow = DropCall & { id: string; client_id: string; recording_url: string | null }

export type DropResult = {
  kind: Kind
  outcome: 'written' | 'adopted' | 'already' | 'busy' | 'waiting' | 'skipped' | 'failed'
  fileId?: string
  error?: string
}

// The pod's destination, or null when the drop is off for it. Tolerant: if
// the table does not exist yet or the query fails, the answer is "off".
export async function getDriveDestination(
  supabase: SupabaseClient,
  clientId: string
): Promise<DriveDestination | null> {
  try {
    const { data, error } = await supabase
      .from('drive_destinations')
      .select(
        'client_id, enabled, shared_drive_id, transcripts_folder_id, recordings_folder_id, file_prefix, time_zone, time_zone_label, alert_email'
      )
      .eq('client_id', clientId)
      .maybeSingle()
    if (error || !data || !data.enabled) return null
    return data as DriveDestination
  } catch {
    return null
  }
}

function isChat(raw: unknown) {
  return Boolean((raw as { chat_id?: string } | null)?.chat_id)
}

function callEndedAt(call: CallRow): number {
  const start = call.started_at ? Date.parse(call.started_at) : NaN
  if (Number.isNaN(start)) return 0
  return start + (call.duration_seconds ?? 0) * 1000
}

function clean(message: string) {
  return message.replace(/\s+/g, ' ').slice(0, 500)
}

// Take the right to write one file. Returns null when it is already written,
// or another worker holds a fresh claim.
async function claim(
  supabase: SupabaseClient,
  call: CallRow,
  kind: Kind,
  maxAttempts: number | null
): Promise<{ state: 'claimed'; alerted: boolean } | { state: 'already' | 'busy' | 'capped' }> {
  await supabase
    .from('call_drive_files')
    .upsert(
      { call_id: call.id, client_id: call.client_id, kind },
      { onConflict: 'call_id,kind', ignoreDuplicates: true }
    )
  const { data: cur, error } = await supabase
    .from('call_drive_files')
    .select('status, attempts, alerted_at')
    .eq('call_id', call.id)
    .eq('kind', kind)
    .maybeSingle()
  if (error || !cur) throw new Error(`drive file record unavailable: ${error?.message ?? 'no row'}`)
  if (cur.status === 'done' || cur.status === 'skipped') return { state: 'already' }
  if (maxAttempts !== null && cur.attempts >= maxAttempts) return { state: 'capped' }

  const now = new Date()
  const stale = new Date(now.getTime() - CLAIM_STALE_MS).toISOString()
  // One conditional UPDATE: of two workers racing, only one gets a row back.
  const { data: won } = await supabase
    .from('call_drive_files')
    .update({
      claimed_at: now.toISOString(),
      attempts: cur.attempts + 1,
      updated_at: now.toISOString(),
    })
    .eq('call_id', call.id)
    .eq('kind', kind)
    .in('status', ['pending', 'failed'])
    .or(`claimed_at.is.null,claimed_at.lt.${stale}`)
    .select('call_id')
  if (!won || won.length === 0) return { state: 'busy' }
  return { state: 'claimed', alerted: Boolean(cur.alerted_at) }
}

async function settle(
  supabase: SupabaseClient,
  call: CallRow,
  kind: Kind,
  patch: Record<string, unknown>
) {
  await supabase
    .from('call_drive_files')
    .update({ ...patch, claimed_at: null, updated_at: new Date().toISOString() })
    .eq('call_id', call.id)
    .eq('kind', kind)
}

async function writeOne(
  supabase: SupabaseClient,
  dest: DriveDestination,
  call: CallRow,
  kind: Kind,
  maxAttempts: number | null
): Promise<DropResult & { alerted?: boolean }> {
  const c = await claim(supabase, call, kind, maxAttempts)
  if (c.state === 'already') return { kind, outcome: 'already' }
  if (c.state !== 'claimed') return { kind, outcome: 'busy' }
  const alerted = c.alerted

  const fmt = {
    filePrefix: dest.file_prefix,
    timeZone: dest.time_zone,
    timeZoneLabel: dest.time_zone_label,
  }
  const baseName = dropFileName(call, fmt)
  const folderId = kind === 'transcript' ? dest.transcripts_folder_id : dest.recordings_folder_id
  const marks = { vdCallId: call.retell_call_id, vdKind: kind }
  const withinGrace = Date.now() - callEndedAt(call) < SOURCE_GRACE_MS

  try {
    // Second guard: a file written earlier whose id was never saved.
    const existing = await findExistingFile({ driveId: dest.shared_drive_id, folderId, marks })
    let file: DriveFile
    let outcome: DropResult['outcome'] = 'written'
    let fileName = baseName
    if (existing) {
      file = existing
      outcome = 'adopted'
      fileName = existing.name ?? baseName
    } else if (kind === 'transcript') {
      if (!call.transcript && withinGrace) throw new SourceNotReadyError('no transcript yet')
      file = await createGoogleDoc({
        name: baseName,
        folderId,
        html: transcriptDocHtml(call, fmt, baseName),
        marks,
      })
    } else {
      if (!call.recording_url) {
        if (withinGrace) throw new SourceNotReadyError('no recording yet')
        await settle(supabase, call, kind, { status: 'skipped', error: 'no recording for this call' })
        console.warn(`[drive-drop] skipped call=${call.retell_call_id} kind=${kind} reason=no recording`)
        return { kind, outcome: 'skipped', error: 'no recording for this call', alerted }
      }
      const { ext, mimeType } = recordingExtension(call.recording_url)
      fileName = `${baseName}.${ext}`
      file = await uploadFromUrl({
        name: fileName,
        folderId,
        mimeType,
        sourceUrl: call.recording_url,
        marks,
      })
    }
    await settle(supabase, call, kind, {
      status: 'done',
      file_id: file.id,
      file_name: fileName,
      error: null,
    })
    console.log(`[drive-drop] ok call=${call.retell_call_id} kind=${kind} file=${file.id} (${outcome})`)
    return { kind, outcome, fileId: file.id }
  } catch (e) {
    const reason = clean((e as Error)?.message ?? String(e))
    // Source not ready soon after the call: wait for the next pass, no alert.
    if (e instanceof SourceNotReadyError && withinGrace) {
      await settle(supabase, call, kind, { status: 'pending', error: reason })
      console.warn(`[drive-drop] waiting call=${call.retell_call_id} kind=${kind} reason=${reason}`)
      return { kind, outcome: 'waiting', error: reason }
    }
    await settle(supabase, call, kind, { status: 'failed', error: reason })
    console.error(`[drive-drop] FAILED call=${call.retell_call_id} kind=${kind} reason=${reason}`)
    return { kind, outcome: 'failed', error: reason, alerted }
  }
}

// One short alert per call for files that failed and have not been alerted
// yet. Carries the call id and the error only; never transcript content.
async function alertFailures(
  supabase: SupabaseClient,
  dest: DriveDestination,
  call: CallRow,
  results: (DropResult & { alerted?: boolean })[]
) {
  const fresh = results.filter(
    (r) => (r.outcome === 'failed' || r.outcome === 'skipped') && !r.alerted
  )
  if (fresh.length === 0) return
  const to = dest.alert_email || process.env.ADMIN_SUMMARY_EMAIL
  if (!to) return
  try {
    const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://voicedesk.sherpatech.ai'
    await sendEmail({
      to,
      subject: `Drive write failed: ${dest.file_prefix} call ${call.retell_call_id}`,
      heading: 'A call file did not reach Google Drive',
      intro:
        'The call itself is saved in VoiceDesk. The file below was not written to the shared drive. ' +
        'It is retried automatically every 15 minutes, and "Send missing files" on the pod\'s admin page retries it at once.',
      bodyHtml:
        `<strong>Call:</strong> ${call.retell_call_id}<br/>` +
        fresh
          .map((r) => `<strong>${r.kind}:</strong> ${(r.error ?? 'unknown error').replace(/</g, '&lt;')}`)
          .join('<br/>'),
      ctaText: 'Open admin dashboard',
      ctaUrl: `${appUrl}/admin`,
    })
    await supabase
      .from('call_drive_files')
      .update({ alerted_at: new Date().toISOString() })
      .eq('call_id', call.id)
      .in('kind', fresh.map((r) => r.kind))
  } catch (e) {
    console.error('[drive-drop] alert email failed', e)
  }
}

// Write whatever is missing for one call. Never throws.
export async function driveDropForCall(
  supabase: SupabaseClient,
  dest: DriveDestination,
  callRowId: string,
  opts: { maxAttempts?: number | null } = {}
): Promise<DropResult[]> {
  try {
    const { data: call } = await supabase
      .from('calls')
      .select(CALL_COLUMNS)
      .eq('id', callRowId)
      .eq('client_id', dest.client_id) // never another pod's call
      .maybeSingle()
    if (!call || isChat(call.raw)) return []
    const results: (DropResult & { alerted?: boolean })[] = []
    for (const kind of KINDS) {
      results.push(await writeOne(supabase, dest, call as CallRow, kind, opts.maxAttempts ?? null))
    }
    await alertFailures(supabase, dest, call as CallRow, results)
    return results
  } catch (e) {
    console.error(`[drive-drop] FAILED call_row=${callRowId} reason=${clean((e as Error)?.message ?? String(e))}`)
    return []
  }
}

export type BackfillSummary = {
  checked: number
  written: number
  failed: number
  waiting: number
  remaining: number
}

// Backfill and retry path for one pod: every voice call that is missing a
// Drive file gets it written, oldest first, until done or out of time.
// Running it twice in a row writes nothing the second time.
export async function driveDropBackfill(
  supabase: SupabaseClient,
  dest: DriveDestination,
  opts: { sinceMs?: number; maxAttempts?: number | null; deadlineMs: number }
): Promise<BackfillSummary> {
  const summary: BackfillSummary = { checked: 0, written: 0, failed: 0, waiting: 0, remaining: 0 }
  try {
    let q = supabase
      .from('calls')
      .select('id, raw->>chat_id')
      .eq('client_id', dest.client_id)
      .order('started_at', { ascending: true })
      .limit(1000)
    if (opts.sinceMs) q = q.gte('started_at', new Date(opts.sinceMs).toISOString())
    const { data: calls, error } = await q
    if (error) throw new Error(error.message)

    const { data: files, error: fErr } = await supabase
      .from('call_drive_files')
      .select('call_id, kind, status')
      .eq('client_id', dest.client_id)
      .in('status', ['done', 'skipped'])
    if (fErr) throw new Error(fErr.message)
    const settled = new Map<string, number>()
    for (const f of files ?? []) settled.set(f.call_id, (settled.get(f.call_id) ?? 0) + 1)

    const todo = (calls ?? [])
      .filter((c) => !(c as { chat_id?: string | null }).chat_id)
      .filter((c) => (settled.get(c.id) ?? 0) < KINDS.length)
    summary.checked = (calls ?? []).length
    summary.remaining = todo.length

    for (const c of todo) {
      if (Date.now() > opts.deadlineMs) break
      const results = await driveDropForCall(supabase, dest, c.id, { maxAttempts: opts.maxAttempts })
      for (const r of results) {
        if (r.outcome === 'written' || r.outcome === 'adopted') summary.written++
        else if (r.outcome === 'failed') summary.failed++
        else if (r.outcome === 'waiting' || r.outcome === 'busy') summary.waiting++
      }
      if (results.length > 0 && results.every((r) => ['written', 'adopted', 'already', 'skipped'].includes(r.outcome))) {
        summary.remaining--
      }
    }
  } catch (e) {
    console.error(`[drive-drop] backfill failed client=${dest.client_id} reason=${clean((e as Error)?.message ?? String(e))}`)
  }
  return summary
}
