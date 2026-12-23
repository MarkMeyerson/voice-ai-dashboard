// Pure formatting for the Drive drop: file names and the transcript document.
// No imports, so it can be checked on its own. No vendor names appear in
// anything a client sees, and the text written here uses no em dashes.

export type DropCall = {
  retell_call_id: string
  started_at: string | null
  duration_seconds: number | null
  from_number: string | null
  to_number: string | null
  transcript: string | null
  agent_label: string | null
  raw: unknown
}

export type DropFormat = {
  filePrefix: string // e.g. 'IRC'
  timeZone: string // e.g. 'America/New_York'
  timeZoneLabel: string // e.g. 'ET'
}

function zonedParts(iso: string | null, timeZone: string) {
  const d = iso ? new Date(iso) : null
  if (!d || Number.isNaN(d.getTime())) return null
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  return { y: get('year'), mo: get('month'), d: get('day'), h: get('hour'), mi: get('minute') }
}

export function durationMinutes(seconds: number | null): number {
  const s = seconds ?? 0
  if (s <= 0) return 0
  return Math.max(1, Math.round(s / 60))
}

// A call is a test call when its agent label says so (admins set the label
// "TEST" on the agent before go-live and clear it afterwards).
export function isTestCall(call: Pick<DropCall, 'agent_label'>): boolean {
  return /\btest\b/i.test(call.agent_label ?? '')
}

// "IRC - 2026-12-28 1405 ET - 42min - a1b2c3", with "TEST - " in front for
// test calls. Same base name for the transcript and the recording.
export function dropFileName(call: DropCall, fmt: DropFormat): string {
  const p = zonedParts(call.started_at, fmt.timeZone)
  const when = p ? `${p.y}-${p.mo}-${p.d} ${p.h}${p.mi}` : 'undated'
  const tail = call.retell_call_id.slice(-6)
  const name = `${fmt.filePrefix} - ${when} ${fmt.timeZoneLabel} - ${durationMinutes(
    call.duration_seconds
  )}min - ${tail}`
  return isTestCall(call) ? `TEST - ${name}` : name
}

// Keep the recording's own extension so it opens and plays from Drive.
export function recordingExtension(url: string): { ext: string; mimeType: string } {
  let path = url
  try {
    path = new URL(url).pathname
  } catch {}
  const ext = (/\.([a-z0-9]{2,5})$/i.exec(path)?.[1] ?? 'wav').toLowerCase()
  const types: Record<string, string> = {
    wav: 'audio/wav',
    mp3: 'audio/mpeg',
    m4a: 'audio/mp4',
    ogg: 'audio/ogg',
    webm: 'audio/webm',
  }
  return { ext, mimeType: types[ext] ?? 'application/octet-stream' }
}

function esc(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function callerNumber(call: DropCall): string {
  const raw = (call.raw ?? {}) as { direction?: string; call_type?: string }
  if (raw.call_type === 'web_call') return 'Web call (no phone number)'
  const n = raw.direction === 'outbound' ? call.to_number : call.from_number
  return n || 'Not available'
}

function durationText(seconds: number | null): string {
  const s = Math.max(0, Math.round(seconds ?? 0))
  const m = Math.floor(s / 60)
  return `${m} min ${String(s % 60).padStart(2, '0')} sec`
}

type Turn = { speaker: string; text: string }

// Every turn, in order, with a speaker label. Uses the structured turns when
// present, otherwise the plain transcript line by line. Nothing is dropped.
export function transcriptTurns(call: DropCall): Turn[] {
  const obj = (call.raw as { transcript_object?: unknown } | null)?.transcript_object
  if (Array.isArray(obj) && obj.length > 0) {
    const turns: Turn[] = []
    for (const t of obj as { role?: string; content?: string }[]) {
      const text = (t?.content ?? '').trim()
      if (!text) continue
      const speaker = t.role === 'agent' ? 'Agent' : t.role === 'user' ? 'Caller' : t.role || 'Speaker'
      turns.push({ speaker, text })
    }
    if (turns.length > 0) return turns
  }
  const turns: Turn[] = []
  for (const line of (call.transcript ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue
    const m = /^(Agent|User)\s*:\s*(.*)$/i.exec(line.trim())
    if (m) {
      turns.push({ speaker: /^agent$/i.test(m[1]) ? 'Agent' : 'Caller', text: m[2] })
    } else if (turns.length > 0) {
      turns[turns.length - 1].text += `\n${line.trim()}` // a turn that wrapped onto a new line
    } else {
      turns.push({ speaker: 'Speaker', text: line.trim() })
    }
  }
  return turns
}

// The transcript document, as HTML that Drive converts to a Google Doc.
export function transcriptDocHtml(call: DropCall, fmt: DropFormat, title: string): string {
  const p = zonedParts(call.started_at, fmt.timeZone)
  const when = p
    ? `${p.y}-${p.mo}-${p.d} ${p.h}:${p.mi} ${fmt.timeZoneLabel}`
    : 'Not available'
  const rows: [string, string][] = [
    ['Call date and time', when],
    ['Duration', durationText(call.duration_seconds)],
    ['Caller number', callerNumber(call)],
    ['Call ID', call.retell_call_id],
  ]
  const turns = transcriptTurns(call)
  const body =
    turns.length > 0
      ? turns
          .map(
            (t) =>
              `<p><b>${esc(t.speaker)}:</b> ${esc(t.text).replace(/\n/g, '<br>')}</p>`
          )
          .join('\n')
      : '<p><i>No transcript was produced for this call.</i></p>'
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${esc(title)}</title></head>
<body style="font-family:Arial,sans-serif;font-size:11pt">
<h1 style="font-size:16pt">${esc(title)}</h1>
<table style="border-collapse:collapse">
${rows
  .map(
    ([k, v]) =>
      `<tr><td style="padding:2px 16px 2px 0"><b>${esc(k)}</b></td><td style="padding:2px 0">${esc(v)}</td></tr>`
  )
  .join('\n')}
</table>
<h2 style="font-size:13pt">Transcript</h2>
${body}
</body></html>`
}
