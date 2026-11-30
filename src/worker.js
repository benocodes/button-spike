// Throwaway spike Worker. Every response holds states and booleans only, never a var or secret value.
import { WorkflowEntrypoint } from 'cloudflare:workers'

export class SpikeFlow extends WorkflowEntrypoint {
  async run(_event, step) {
    return await step.do('one step', async () => ({ ok: true }))
  }
}

const NAMES = [
  'SPIKE_ENTERED_VAR',
  'SPIKE_BLANK_VAR',
  'SPIKE_ENTERED_SECRET',
  'SPIKE_BLANK_SECRET',
  'SPIKE_GENERATED_SECRET',
]

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
const digest = async (salt, value) =>
  hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}\0${value}`)))

// The first non-blank value seen is remembered as a salted digest in D1 (never returned), so a later deploy
// can be told "same value" or "changed" without anything printing it. Enter dummy values only.
async function valueState(db, name, value) {
  const state = value === undefined ? 'absent' : typeof value !== 'string' ? 'not-a-string' : value.trim() === '' ? (value === '' ? 'empty-string' : 'whitespace') : 'non-blank'
  let row = await db.prepare('SELECT salt, digest FROM spike_marks WHERE name = ?').bind(name).first()
  if (!row && state === 'non-blank') {
    const salt = crypto.randomUUID()
    await db
      .prepare('INSERT INTO spike_marks (name, salt, digest) VALUES (?, ?, ?) ON CONFLICT (name) DO NOTHING')
      .bind(name, salt, await digest(salt, value))
      .run()
    return { state, sinceFirstSeen: 'first-seen-now' }
  }
  if (!row) return { state, sinceFirstSeen: 'never-had-a-value' }
  const same = state === 'non-blank' && (await digest(row.salt, value)) === row.digest
  return { state, sinceFirstSeen: same ? 'same' : 'CHANGED' }
}

async function attempt(fn) {
  try {
    return await fn()
  } catch (error) {
    // The class name only: a message could echo input.
    return { error: error?.constructor?.name ?? 'Error' }
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === '/workflow') {
      const id = url.searchParams.get('id') ?? ''
      return Response.json(
        await attempt(async () => ({ status: (await (await env.SPIKE_FLOW.get(id)).status()).status })),
      )
    }
    if (url.pathname !== '/check') return new Response('button spike: open /check\n')

    const out = { build: env.SPIKE_BUILD ?? null }
    out.d1 = await attempt(async () => ({ ok: (await env.DB.prepare('SELECT 1 AS one').first())?.one === 1 }))
    out.control_d1 = await attempt(async () => ({
      ok: (await env.CONTROL_DB.prepare('SELECT 1 AS one').first())?.one === 1,
    }))
    out.migrated_runs = await attempt(async () => ({
      db: (await env.DB.prepare('SELECT count(*) AS n FROM spike_runs').first()).n,
      control: (await env.CONTROL_DB.prepare('SELECT count(*) AS n FROM spike_control_runs').first()).n,
    }))
    out.r2 = await attempt(async () => {
      const key = `spike-${crypto.randomUUID()}`
      await env.BODIES.put(key, 'x')
      const read = await (await env.BODIES.get(key))?.text()
      await env.BODIES.delete(key) // leaves the bucket empty, so it can be deleted afterwards
      return { ok: read === 'x' }
    })
    out.workflow = await attempt(async () => ({ id: (await env.SPIKE_FLOW.create()).id }))
    out.values = await attempt(async () => {
      await env.DB.prepare(
        'CREATE TABLE IF NOT EXISTS spike_marks (name TEXT PRIMARY KEY, salt TEXT NOT NULL, digest TEXT NOT NULL)',
      ).run()
      const values = {}
      for (const name of NAMES) values[name] = await valueState(env.DB, name, env[name])
      return values
    })
    return Response.json(out, { headers: { 'cache-control': 'no-store' } })
  },
}
