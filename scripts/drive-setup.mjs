// One-time setup for a pod's Google Drive drop. Run it yourself, locally:
//
//   node scripts/drive-setup.mjs --client "C:\path\to\oauth-client.json" --drive <shared drive id> --root "IRC Listening Agent"
//
// What it does:
//   1. Opens a Google sign-in page. Sign in as the account that is already a
//      member of the shared drive. It asks for one permission only: files this
//      app creates (drive.file).
//   2. Saves the three values VoiceDesk needs into .env.drive.local in this
//      folder (ignored by git). Nothing secret is printed. Copy those three
//      values into Vercel yourself, then keep or remove the file as you like.
//   3. Creates the folder named by --root at the top of the shared drive, with
//      "Transcripts" and "Recordings" inside it, and prints their ids (ids are
//      not secrets). Running it again finds the same folders; it never makes
//      a second set, and it never deletes, shares or moves anything.
//
// Add --reuse to skip the sign-in and use the values already in .env.drive.local.
//
// --client is the "Desktop app" OAuth client JSON downloaded from Google Cloud
// (Google Auth Platform, Clients). Keep that file out of this repo.

import { createServer } from 'node:http'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { randomBytes, createHash } from 'node:crypto'
import { spawn } from 'node:child_process'

const ENV_FILE = '.env.drive.local'
const SCOPE = 'https://www.googleapis.com/auth/drive.file'
const API = 'https://www.googleapis.com/drive/v3'
const FOLDER = 'application/vnd.google-apps.folder'

function arg(name) {
  const i = process.argv.indexOf(`--${name}`)
  return i > -1 ? process.argv[i + 1] : undefined
}
const reuse = process.argv.includes('--reuse')
const driveId = arg('drive')
const rootName = arg('root')
if (!driveId || !rootName || (!reuse && !arg('client'))) {
  console.error('Usage: node scripts/drive-setup.mjs --client <oauth-client.json> --drive <shared drive id> --root "<folder name>" [--reuse]')
  process.exit(1)
}

function readEnvFile() {
  const out = {}
  for (const line of readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line.trim())
    if (m) out[m[1]] = m[2]
  }
  return out
}

async function signIn() {
  const json = JSON.parse(readFileSync(arg('client'), 'utf8'))
  const c = json.installed ?? json.web
  if (!c?.client_id || !c?.client_secret) throw new Error('That file is not an OAuth client JSON.')

  const verifier = randomBytes(48).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const state = randomBytes(16).toString('hex')

  const code = await new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1')
      if (!u.searchParams.has('code') && !u.searchParams.has('error')) {
        res.writeHead(204).end()
        return
      }
      const ok = u.searchParams.get('state') === state && u.searchParams.has('code')
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end(ok ? 'Signed in. You can close this tab and go back to the terminal.' : 'Sign-in did not complete. Go back to the terminal.')
      server.close()
      if (ok) resolve({ code: u.searchParams.get('code'), redirect: server.redirect })
      else reject(new Error(`Sign-in refused: ${u.searchParams.get('error') ?? 'state mismatch'}`))
    })
    server.listen(0, '127.0.0.1', () => {
      server.redirect = `http://127.0.0.1:${server.address().port}`
      const url =
        'https://accounts.google.com/o/oauth2/v2/auth?' +
        new URLSearchParams({
          client_id: c.client_id,
          redirect_uri: server.redirect,
          response_type: 'code',
          scope: SCOPE,
          access_type: 'offline',
          prompt: 'consent',
          state,
          code_challenge: challenge,
          code_challenge_method: 'S256',
        })
      console.log('\nOpening Google sign-in. If no browser opens, paste this address into one:\n')
      console.log(url + '\n')
      try {
        if (process.platform === 'win32') spawn('rundll32', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore' }).unref()
        else spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { detached: true, stdio: 'ignore' }).unref()
      } catch {}
    })
  })

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: code.code,
      redirect_uri: code.redirect,
      client_id: c.client_id,
      client_secret: c.client_secret,
      code_verifier: verifier,
    }),
  })
  const tok = await res.json()
  if (!res.ok || !tok.refresh_token) {
    throw new Error(`Google did not return a refresh token (${tok.error ?? res.status}).`)
  }
  writeFileSync(
    ENV_FILE,
    `GOOGLE_DRIVE_CLIENT_ID=${c.client_id}\nGOOGLE_DRIVE_CLIENT_SECRET=${c.client_secret}\nGOOGLE_DRIVE_REFRESH_TOKEN=${tok.refresh_token}\n`,
    { mode: 0o600 }
  )
  console.log(`Saved the three values to ${ENV_FILE} (ignored by git). Nothing secret was printed.`)
  return tok.access_token
}

async function tokenFromEnvFile() {
  if (!existsSync(ENV_FILE)) throw new Error(`${ENV_FILE} not found; run once without --reuse.`)
  const e = readEnvFile()
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: e.GOOGLE_DRIVE_CLIENT_ID,
      client_secret: e.GOOGLE_DRIVE_CLIENT_SECRET,
      refresh_token: e.GOOGLE_DRIVE_REFRESH_TOKEN,
    }),
  })
  const tok = await res.json()
  if (!res.ok || !tok.access_token) throw new Error(`Saved sign-in refused (${tok.error ?? res.status}). Run again without --reuse.`)
  return tok.access_token
}

async function drive(token, path, init = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}` },
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(`Drive said: ${body?.error?.message ?? res.status}`)
  return body
}

// Find a folder this app made earlier, or make it. Shared-drive safe.
async function ensureFolder(token, name, parentId) {
  const q = `'${parentId}' in parents and name = '${name.replace(/'/g, "\\'")}' and mimeType = '${FOLDER}' and trashed = false`
  const params = new URLSearchParams({
    q,
    corpora: 'drive',
    driveId,
    includeItemsFromAllDrives: 'true',
    supportsAllDrives: 'true',
    fields: 'files(id,name)',
  })
  const found = await drive(token, `/files?${params}`)
  if (found.files?.[0]) return { id: found.files[0].id, made: false }
  const made = await drive(token, '/files?supportsAllDrives=true&fields=id,driveId', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, mimeType: FOLDER, parents: [parentId] }),
  })
  if (made.driveId && made.driveId !== driveId) throw new Error('The folder landed outside the shared drive.')
  return { id: made.id, made: true }
}

try {
  const token = reuse ? await tokenFromEnvFile() : await signIn()

  try {
    const about = await drive(token, '/about?fields=user(emailAddress)')
    console.log(`Signed in as: ${about.user?.emailAddress ?? 'unknown'}`)
  } catch {
    console.log('Signed in (could not read the account name; that is fine).')
  }

  const root = await ensureFolder(token, rootName, driveId)
  const transcripts = await ensureFolder(token, 'Transcripts', root.id)
  const recordings = await ensureFolder(token, 'Recordings', root.id)

  const word = (f) => (f.made ? 'created' : 'already there')
  console.log('\nFolders in the shared drive (ids are not secrets):')
  console.log(`  shared_drive_id        ${driveId}`)
  console.log(`  root_folder_id         ${root.id}   (${rootName}, ${word(root)})`)
  console.log(`  transcripts_folder_id  ${transcripts.id}   (${word(transcripts)})`)
  console.log(`  recordings_folder_id   ${recordings.id}   (${word(recordings)})`)
  console.log('\nNext: copy the three values from .env.drive.local into Vercel (Production),')
  console.log('and give the four ids above to whoever fills in drive_destinations.')
} catch (e) {
  console.error(`\nStopped: ${e.message}`)
  process.exit(1)
}
