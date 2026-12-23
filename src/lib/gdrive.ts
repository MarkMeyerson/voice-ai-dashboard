// Google Drive client for the per-pod Drive drop (see drive-drop.ts).
// Not to be confused with drive.ts, which is Supabase Storage despite its name.
//
// Plain fetch against Drive v3, authorised with an OAuth refresh token
// (scope drive.file: this app can only see files it created). Every request
// is shared-drive safe: supportsAllDrives=true on create/get/update, and
// includeItemsFromAllDrives=true + corpora=drive + driveId on list.
//
// Env (server only, entered in Vercel by the owner):
//   GOOGLE_DRIVE_CLIENT_ID, GOOGLE_DRIVE_CLIENT_SECRET, GOOGLE_DRIVE_REFRESH_TOKEN

const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const API = 'https://www.googleapis.com/drive/v3'
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3'

// Recording copy: read this much from the source per request and send it on.
// Must be a multiple of 256 KiB (Drive resumable upload rule). Memory use is
// about one chunk whatever the length of the recording.
const CHUNK_BYTES = 8 * 1024 * 1024
const CHUNK_RETRIES = 3

export class DriveError extends Error {
  status?: number
  constructor(message: string, status?: number) {
    super(message)
    this.name = 'DriveError'
    this.status = status
  }
}

// The source file (the recording) is not there yet or cannot be read. Kept
// apart from DriveError so a recording that is still being finalised is
// retried quietly instead of raising an alert.
export class SourceNotReadyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SourceNotReadyError'
  }
}

export function driveConfigured(): boolean {
  return Boolean(
    process.env.GOOGLE_DRIVE_CLIENT_ID &&
      process.env.GOOGLE_DRIVE_CLIENT_SECRET &&
      process.env.GOOGLE_DRIVE_REFRESH_TOKEN
  )
}

let cached: { token: string; expiresAt: number } | null = null

async function accessToken(forceRefresh = false): Promise<string> {
  if (!forceRefresh && cached && cached.expiresAt > Date.now() + 60_000) return cached.token
  if (!driveConfigured()) {
    throw new DriveError('Google Drive credentials are not set (GOOGLE_DRIVE_* env vars)')
  }
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: process.env.GOOGLE_DRIVE_CLIENT_ID!,
      client_secret: process.env.GOOGLE_DRIVE_CLIENT_SECRET!,
      refresh_token: process.env.GOOGLE_DRIVE_REFRESH_TOKEN!,
    }),
    cache: 'no-store',
  })
  const json = (await res.json().catch(() => ({}))) as {
    access_token?: string
    expires_in?: number
    error?: string
    error_description?: string
  }
  if (!res.ok || !json.access_token) {
    // invalid_grant = the refresh token expired or was revoked: sign in again
    // with scripts/drive-setup.mjs and update GOOGLE_DRIVE_REFRESH_TOKEN.
    throw new DriveError(
      `Google sign-in refused (${json.error ?? res.status}${
        json.error_description ? `: ${json.error_description}` : ''
      })`,
      res.status
    )
  }
  cached = { token: json.access_token, expiresAt: Date.now() + (json.expires_in ?? 3000) * 1000 }
  return cached.token
}

async function errorText(res: Response): Promise<string> {
  const body = await res.text().catch(() => '')
  try {
    const j = JSON.parse(body) as { error?: { message?: string } }
    if (j.error?.message) return j.error.message
  } catch {}
  return body.slice(0, 300)
}

// Authorised request; one retry with a fresh token on 401.
async function driveFetch(url: string, init: RequestInit = {}): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const token = await accessToken(attempt > 0)
    const res = await fetch(url, {
      ...init,
      headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${token}` },
      cache: 'no-store',
    })
    if (res.status === 401 && attempt === 0) continue
    return res
  }
}

export type DriveFile = { id: string; name?: string }

// Marks stamped on every file so a retry can find a file that was written
// but whose id was never saved (second guard against duplicates).
export type FileMarks = { vdCallId: string; vdKind: string }

function esc(value: string) {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
}

// Find a file this app already wrote for a call in a folder, if any.
export async function findExistingFile(args: {
  driveId: string
  folderId: string
  marks: FileMarks
}): Promise<DriveFile | null> {
  const q = [
    `'${esc(args.folderId)}' in parents`,
    'trashed = false',
    `appProperties has { key='vdCallId' and value='${esc(args.marks.vdCallId)}' }`,
    `appProperties has { key='vdKind' and value='${esc(args.marks.vdKind)}' }`,
  ].join(' and ')
  const params = new URLSearchParams({
    q,
    corpora: 'drive',
    driveId: args.driveId,
    includeItemsFromAllDrives: 'true',
    supportsAllDrives: 'true',
    fields: 'files(id,name)',
    pageSize: '10',
  })
  const res = await driveFetch(`${API}/files?${params}`)
  if (!res.ok) throw new DriveError(`Drive list failed: ${await errorText(res)}`, res.status)
  const { files = [] } = (await res.json()) as { files?: DriveFile[] }
  return files[0] ?? null
}

// Create a Google Doc from HTML (Drive converts it on upload).
export async function createGoogleDoc(args: {
  name: string
  folderId: string
  html: string
  marks: FileMarks
}): Promise<DriveFile> {
  const boundary = `vd${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`
  const metadata = {
    name: args.name,
    parents: [args.folderId],
    mimeType: 'application/vnd.google-apps.document',
    appProperties: args.marks,
  }
  const body =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n` +
    `${args.html}\r\n--${boundary}--`
  const res = await driveFetch(
    `${UPLOAD}/files?uploadType=multipart&supportsAllDrives=true&fields=id,name`,
    {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    }
  )
  if (!res.ok) throw new DriveError(`Drive doc create failed: ${await errorText(res)}`, res.status)
  return (await res.json()) as DriveFile
}

async function readSourceChunk(sourceUrl: string, start: number, endInclusive: number) {
  let res: Response
  try {
    res = await fetch(sourceUrl, {
      headers: { Range: `bytes=${start}-${endInclusive}` },
      cache: 'no-store',
    })
  } catch (e) {
    throw new SourceNotReadyError(`recording could not be read (${(e as Error).message})`)
  }
  if (res.status !== 206 && res.status !== 200) {
    throw new SourceNotReadyError(`recording not available (HTTP ${res.status})`)
  }
  const bytes = new Uint8Array(await res.arrayBuffer())
  let total: number | null = null
  if (res.status === 206) {
    const m = /\/(\d+)\s*$/.exec(res.headers.get('content-range') ?? '')
    if (m) total = Number(m[1])
  } else {
    // The host ignored Range and sent the whole file. Fine for a small file;
    // refuse a large one rather than hold it all in memory.
    if (start !== 0) throw new SourceNotReadyError('recording host does not support partial reads')
    total = bytes.length
  }
  if (!total || bytes.length === 0) throw new SourceNotReadyError('recording is empty')
  return { bytes, total }
}

// Copy a file from a URL into Drive unchanged, a chunk at a time: ranged
// reads from the source feed a Drive resumable upload, so the file is never
// held whole in memory and is not re-encoded.
export async function uploadFromUrl(args: {
  name: string
  folderId: string
  mimeType: string
  sourceUrl: string
  marks: FileMarks
}): Promise<DriveFile & { bytes: number }> {
  let chunk = await readSourceChunk(args.sourceUrl, 0, CHUNK_BYTES - 1)
  const total = chunk.total

  const init = await driveFetch(
    `${UPLOAD}/files?uploadType=resumable&supportsAllDrives=true&fields=id,name`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': args.mimeType,
        'X-Upload-Content-Length': String(total),
      },
      body: JSON.stringify({
        name: args.name,
        parents: [args.folderId],
        mimeType: args.mimeType,
        appProperties: args.marks,
      }),
    }
  )
  const session = init.headers.get('location')
  if (!init.ok || !session) {
    throw new DriveError(`Drive upload could not start: ${await errorText(init)}`, init.status)
  }

  let offset = 0
  for (;;) {
    const end = offset + chunk.bytes.length - 1
    let res: Response | null = null
    let lastError = ''
    for (let attempt = 0; attempt < CHUNK_RETRIES; attempt++) {
      try {
        // The session URL is itself the authorisation; no bearer token needed.
        res = await fetch(session, {
          method: 'PUT',
          headers: { 'Content-Range': `bytes ${offset}-${end}/${total}` },
          body: chunk.bytes,
          cache: 'no-store',
        })
        if (res.status < 500) break
        lastError = `HTTP ${res.status}`
      } catch (e) {
        lastError = (e as Error).message
        res = null
      }
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)))
    }
    if (!res || res.status >= 500) {
      throw new DriveError(`Drive upload interrupted at byte ${offset} (${lastError})`)
    }

    if (res.status === 200 || res.status === 201) {
      const file = (await res.json()) as DriveFile
      return { ...file, bytes: total }
    }
    if (res.status !== 308) {
      throw new DriveError(`Drive upload failed: ${await errorText(res)}`, res.status)
    }
    // 308 = chunk accepted, more to send. Range says how far Drive has got.
    const m = /bytes=0-(\d+)/.exec(res.headers.get('range') ?? '')
    const next = m ? Number(m[1]) + 1 : offset
    if (next <= offset || next >= total) throw new DriveError('Drive upload did not advance')
    offset = next
    chunk = await readSourceChunk(args.sourceUrl, offset, Math.min(offset + CHUNK_BYTES, total) - 1)
    if (chunk.total !== total) throw new SourceNotReadyError('recording changed size during copy')
  }
}
