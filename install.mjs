// The button's deploy command for the spike. Records every check in the build log and ends with a SPIKE REPORT block.
// Rule: no secret or credential value is ever printed, including in errors. Everything goes through say(), which masks.
import { spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

if (!process.env.WORKERS_CI && process.env.SPIKE_RUN_OUTSIDE_BUILDS !== '1') {
  console.error('install.mjs: WORKERS_CI is not set, so this is not Workers Builds. It would touch a real Cloudflare account; stopping.')
  console.error('If the build log shows this, record it as a finding and set the build variable SPIKE_RUN_OUTSIDE_BUILDS=1.')
  process.exit(1)
}

const GENERATED = 'SPIKE_GENERATED_SECRET'
const DEFAULTS = {
  worker: 'button-spike',
  DB: 'button-spike-db',
  CONTROL_DB: 'button-spike-control-db',
  BODIES: 'button-spike-bodies',
  workflow: 'button-spike-flow',
}

// ---- masking ----------------------------------------------------------------
const masks = new Set()
const mask = (value) => {
  if (typeof value === 'string' && value.trim().length >= 4) masks.add(value)
}
for (const [name, value] of Object.entries(process.env)) {
  if (/TOKEN|SECRET|PASSWORD|KEY|CREDENTIAL|AUTH|ACCOUNT_ID|EMAIL/i.test(name)) mask(value)
}
function clean(text) {
  let out = String(text)
  for (const value of [...masks].sort((a, b) => b.length - a.length)) out = out.split(value).join('[masked]')
  return out
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [masked]')
    .replace(/(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])/gi, '[32-hex]')
    .replace(/[A-Za-z0-9_+/=]{40,}/g, '[long-string]')
}
const say = (text = '') => console.log(clean(text))

const report = []
let failed = false
function record(id, status, detail) {
  const line = clean(`[${status}] ${id}: ${detail}`)
  report.push(line)
  console.log(line)
}
const fail = (id, detail) => {
  failed = true
  record(id, 'FAIL', detail)
}
const section = (title) => say(`\n--- ${title} ---`)

function wrangler(args, { input, quiet = false } = {}) {
  say(`$ wrangler ${args.join(' ')}`)
  const r = spawnSync('npx', ['--no-install', 'wrangler', ...args], {
    encoding: 'utf8',
    input: input ?? '',
    timeout: 240_000,
    maxBuffer: 20 * 1024 * 1024,
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG: 'log', NO_COLOR: '1', FORCE_COLOR: '0' },
  })
  const stdout = r.stdout ?? ''
  const output = `${stdout}\n${r.stderr ?? ''}`.trim()
  // quiet: output is parsed here and only shown (masked) when the command fails.
  if (!quiet || (r.status !== 0 && input === undefined)) say(output)
  return { ok: r.status === 0, code: r.status ?? r.signal ?? r.error?.code ?? 'none', stdout, output }
}
const errorCodes = (text) => [...new Set([...text.matchAll(/\[code:\s*(\d+)\]/g)].map((m) => m[1]))].join(',') || 'none'
function jsonFrom(text) {
  const start = text.search(/^\s*[[{]/m)
  if (start < 0) return undefined
  try {
    return JSON.parse(text.slice(start))
  } catch {
    return undefined
  }
}

async function main() {
  // ---- 1. build environment -------------------------------------------------
  section('1. build environment (names and presence only)')
  record('env.node', 'INFO', process.version)
  for (const name of ['CI', 'WORKERS_CI', 'WORKERS_CI_BRANCH', 'WORKERS_CI_BUILD_UUID', 'WORKERS_CI_COMMIT_SHA']) {
    record(`env.${name}`, 'INFO', process.env[name] ? 'present' : 'absent')
  }
  for (const name of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'CF_API_TOKEN', 'CF_ACCOUNT_ID']) {
    record(`env.${name}`, 'INFO', process.env[name] ? 'present' : 'absent')
  }
  record(
    'env.names',
    'INFO',
    Object.keys(process.env).filter((n) => /^(CLOUDFLARE|CF_|WRANGLER|WORKERS|SPIKE)/.test(n)).sort().join(' ') || '(none)',
  )
  const override = process.env.WRANGLER_CI_OVERRIDE_NAME
  record('env.WRANGLER_CI_OVERRIDE_NAME', 'INFO', override ? `present: ${override}` : 'absent')
  for (const name of ['SPIKE_ENTERED_VAR', 'SPIKE_BLANK_VAR', 'SPIKE_ENTERED_SECRET', 'SPIKE_BLANK_SECRET']) {
    const v = process.env[name]
    record(`env.${name}`, 'INFO', v === undefined ? 'not in the build environment' : v === '' ? 'in the build environment, empty' : 'in the build environment, non-blank')
  }
  const version = wrangler(['--version'], { quiet: true })
  record('env.wrangler', version.ok ? 'INFO' : 'FAIL', version.stdout.trim().split('\n').pop() || `exit ${version.code}`)

  // ---- 2. config as cloned --------------------------------------------------
  section('2. wrangler.jsonc as it is in this clone')
  const raw = readFileSync(new URL('./wrangler.jsonc', import.meta.url), 'utf8')
  let config
  try {
    // Whole-line comments only; Cloudflare may rewrite the file, possibly with trailing commas.
    config = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1'))
  } catch {
    fail('config.parse', 'wrangler.jsonc could not be parsed by the spike script')
    return
  }
  const compare = (id, got, wanted) =>
    record(id, 'INFO', got === wanted ? `unchanged (${wanted})` : `changed: ${wanted} -> ${got ?? '(removed)'}`)
  compare('config.name', config.name, DEFAULTS.worker)
  for (const d of config.d1_databases ?? []) {
    compare(`config.${d.binding}.database_name`, d.database_name, DEFAULTS[d.binding])
    record(`config.${d.binding}.database_id`, 'INFO', d.database_id ? `written into the clone (starts ${String(d.database_id).slice(0, 8)})` : 'not in the clone')
  }
  compare('config.BODIES.bucket_name', config.r2_buckets?.[0]?.bucket_name, DEFAULTS.BODIES)
  compare('config.workflow.name', config.workflows?.[0]?.name, DEFAULTS.workflow)
  for (const name of ['SPIKE_ENTERED_VAR', 'SPIKE_BLANK_VAR']) {
    const v = config.vars?.[name]
    record(`config.vars.${name}`, 'INFO', v === undefined ? 'removed from the clone' : v === '' ? 'blank in the clone' : 'non-blank in the clone')
  }
  const worker = override || config.name
  record('worker.name', 'INFO', `${worker} (from ${override ? 'WRANGLER_CI_OVERRIDE_NAME' : 'wrangler.jsonc'})`)

  // ---- 3. D1 ----------------------------------------------------------------
  section('3. D1 migrations and queries (CONTROL_DB first, as the installer would)')
  for (const [binding, table] of [['CONTROL_DB', 'spike_control_runs'], ['DB', 'spike_runs']]) {
    const m = wrangler(['d1', 'migrations', 'apply', binding, '--remote'])
    if (m.ok) record(`d1.${binding}.migrate`, 'PASS', /No migrations to apply/i.test(m.output) ? 'nothing to apply (already migrated)' : 'applied')
    else fail(`d1.${binding}.migrate`, `exit ${m.code}, API error codes: ${errorCodes(m.output)}`)
    const q = wrangler(['d1', 'execute', binding, '--remote', '--json', '--command', `INSERT INTO ${table} DEFAULT VALUES; SELECT count(*) AS n FROM ${table};`], { quiet: true })
    const n = jsonFrom(q.stdout)?.flatMap?.((r) => r.results ?? []).find((r) => r.n !== undefined)?.n
    if (q.ok && n !== undefined) record(`d1.${binding}.query`, 'PASS', `write and read work; rows now ${n} (2 or more on a later build means the same database)`)
    else fail(`d1.${binding}.query`, `exit ${q.code}, API error codes: ${errorCodes(q.output)}${q.ok ? ', result not understood' : ''}`)
  }

  // ---- 4. credentials and API reads -------------------------------------------
  section('4. direct API reads (what the installer would need)')
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
  let token = process.env.CLOUDFLARE_API_TOKEN
  if (!token) {
    // Can wrangler hand over the credential it signs in with? Output is never shown.
    const r = spawnSync('npx', ['--no-install', 'wrangler', 'auth', 'token', '--json'], { encoding: 'utf8', input: '', timeout: 60_000 })
    const parsed = jsonFrom(r.stdout ?? '')
    mask(parsed?.token)
    mask(parsed?.key)
    token = parsed?.token
    record('creds.wrangler-auth-token', 'INFO', r.status === 0 && token ? 'wrangler can hand over a token (not printed)' : `no token from wrangler (exit ${r.status ?? 'none'})`)
  }
  const canCallApi = Boolean(token && accountId)
  if (!canCallApi) record('api', 'SKIP', `no direct API reads: token ${token ? 'available' : 'unavailable'}, account id ${accountId ? 'available' : 'unavailable'}`)

  async function api(id, path) {
    if (!canCallApi) return undefined
    try {
      const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/${path}`, {
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
        signal: AbortSignal.timeout(20_000),
      })
      const body = await res.json().catch(() => null)
      if (res.ok && body?.success !== false) {
        record(`api.${id}`, 'PASS', `HTTP ${res.status}`)
        return body?.result
      }
      // Codes only: bodies and messages are never printed. A 404 before the first deploy is expected.
      record(`api.${id}`, 'INFO', `HTTP ${res.status}, error codes: ${(body?.errors ?? []).map((e) => e.code).join(',') || 'none'}`)
    } catch (error) {
      record(`api.${id}`, 'INFO', `request failed (${error?.name ?? 'Error'})`)
    }
    return undefined
  }

  const SHOWN = ['type', 'name', 'id', 'database_id', 'bucket_name', 'jurisdiction', 'workflow_name', 'class_name', 'script_name']
  async function readSettings(when) {
    const result = await api(`settings.${when}`, `workers/scripts/${worker}/settings`)
    if (!result) return undefined
    const bindings = result.bindings ?? []
    for (const b of bindings) {
      const shown = SHOWN.filter((k) => b[k] !== undefined).map((k) => `${k}=${b[k]}`)
      const textState = b.type === 'plain_text' ? ` text=${b.text === '' ? '(empty)' : '(non-blank)'}` : ''
      record(`settings.${when}.binding`, 'INFO', `${shown.join(' ')}${textState} | fields: ${Object.keys(b).sort().join(',')}`)
    }
    return bindings
  }
  const resourceOf = (bindings) =>
    new Map((bindings ?? []).filter((b) => ['d1', 'r2_bucket', 'workflow'].includes(b.type)).map((b) => [b.name, String(b.database_id ?? b.id ?? b.bucket_name ?? b.workflow_name)]))

  const subdomain = await api('account-subdomain', 'workers/subdomain')
  if (subdomain?.subdomain) record('subdomain.account', 'INFO', subdomain.subdomain)
  const before = await readSettings('before-deploy')

  // ---- 5. before deploy -------------------------------------------------------
  section('5. secret names before this deploy')
  function secretNames(when) {
    const r = wrangler(['secret', 'list', '--format', 'json'], { quiet: true })
    const list = r.ok ? jsonFrom(r.stdout) : undefined
    if (!Array.isArray(list)) {
      record(`secrets.${when}`, 'INFO', `could not list (exit ${r.code}, API error codes: ${errorCodes(r.output)})`)
      return undefined
    }
    const names = list.map((s) => s.name)
    record(`secrets.${when}`, 'INFO', `names: ${names.sort().join(' ') || '(none)'}`)
    return names
  }
  secretNames('before-deploy')

  // ---- 6. deploy --------------------------------------------------------------
  section('6. deploy')
  const buildId = randomUUID()
  const d = wrangler(['deploy', '--var', `SPIKE_BUILD:${buildId}`])
  if (d.ok) record('deploy', 'PASS', 'wrangler deploy succeeded')
  else fail('deploy', `exit ${d.code}, API error codes: ${errorCodes(d.output)}`)
  record('deploy.dashboard-edit-warning', 'INFO', /differs from the remote configuration/i.test(d.output) ? 'wrangler warned that local config differs from dashboard edits' : 'not shown')
  record('deploy.script-api-warning', 'INFO', /last updated via the script API/i.test(d.output) ? 'shown' : 'not shown')
  record('deploy.secret-override-warning', 'INFO', /conflicts? with|already exists? as a secret|override.*secret/i.test(d.output) ? 'a warning may be about secrets: read the deploy output' : 'not shown')
  record('deploy.provisioning', 'INFO', /Provisioning|Creating new/i.test(d.output) ? 'wrangler provisioned something during deploy: read the deploy output' : 'wrangler reported no provisioning')
  if (!d.ok) return
  const url = d.stdout.match(/https:\/\/[a-z0-9.-]+\.workers\.dev/i)?.[0]
  record('deploy.url', url ? 'PASS' : 'INFO', url ?? 'no workers.dev URL in the deploy output')
  if (url && subdomain?.subdomain) {
    const derived = `https://${worker}.${subdomain.subdomain}.workers.dev`
    record('subdomain.derived-url', url === derived ? 'PASS' : 'FAIL', url === derived ? 'derived URL equals the deployed one' : `derived ${derived}`)
  }
  const flow = config.workflows?.[0]?.name
  const w = wrangler(['workflows', 'describe', flow])
  if (w.ok) record('workflow.exists', 'PASS', `${flow} is described by wrangler`)
  else fail('workflow.exists', `describe ${flow}: exit ${w.code}, API error codes: ${errorCodes(w.output)}`)

  // ---- 7. generated secret ----------------------------------------------------
  section('7. generated secret (set only when missing; never replaced, never printed)')
  const names = secretNames('after-deploy')
  if (!names) fail('generated-secret', 'secret names cannot be read, so nothing was generated')
  else if (names.includes(GENERATED)) record('generated-secret', 'PASS', 'already present: kept')
  else {
    const value = randomBytes(32).toString('base64url')
    mask(value)
    // On stdin, never argv. quiet + input: this command's output is never shown, even on failure.
    const put = wrangler(['secret', 'bulk'], { input: JSON.stringify({ [GENERATED]: value }), quiet: true })
    if (put.ok) record('generated-secret', 'PASS', 'was missing: generated and set')
    else fail('generated-secret', `secret bulk: exit ${put.code}, API error codes: ${errorCodes(put.output)}`)
    secretNames('after-put')
  }

  // ---- 8. after deploy --------------------------------------------------------
  section('8. live bindings after deploy')
  const after = await readSettings('after-deploy')
  if (before && after) {
    const was = resourceOf(before)
    const is = resourceOf(after)
    const moved = [...was].filter(([name, id]) => is.get(name) !== id).map(([name]) => name)
    record('bindings.same-resources', moved.length ? 'FAIL' : was.size ? 'PASS' : 'INFO', moved.length ? `this deploy repointed: ${moved.join(' ')}` : was.size ? `${was.size} resource bindings unchanged by this deploy` : 'no earlier resource bindings to compare')
    if (moved.length) failed = true
  }
  for (const b of after ?? []) {
    if (b.type === 'd1') {
      const db = await api(`d1.${b.name}`, `d1/database/${b.database_id ?? b.id}`)
      if (db?.name) record(`live.${b.name}`, 'INFO', `database name: ${db.name}`)
    }
    if (b.type === 'r2_bucket') await api(`r2.${b.name}`, `r2/buckets/${b.bucket_name}`)
  }
  await api('workflow', `workflows/${flow}`)
  await api('domains', `workers/domains?service=${encodeURIComponent(worker)}`)
  const sd = await api('script-subdomain', `workers/scripts/${worker}/subdomain`)
  if (sd) record('subdomain.enabled', 'INFO', String(sd.enabled))

  // ---- 9. the running Worker --------------------------------------------------
  section('9. the running Worker (/check)')
  if (!url) {
    record('runtime', 'SKIP', 'no URL; open https://<worker>.<subdomain>.workers.dev/check in a browser')
    return
  }
  const get = async (path) => {
    try {
      const res = await fetch(`${url}${path}`, { signal: AbortSignal.timeout(15_000) })
      return res.ok ? await res.json() : { http: res.status }
    } catch (error) {
      return { http: error?.name ?? 'Error' }
    }
  }
  let check
  for (let i = 0; i < 18; i++) {
    check = await get('/check')
    // Wait until this build's version answers and sees the generated secret.
    if (check.build === buildId && check.values?.SPIKE_GENERATED_SECRET?.state === 'non-blank') break
    // `secret bulk` makes a new version that keeps the plain vars, SPIKE_BUILD included.
    await new Promise((resolve) => setTimeout(resolve, 5000))
  }
  if (!check?.values) {
    record('runtime', 'SKIP', `/check did not answer from the build (${check?.http ?? 'unexpected body'}); open ${url}/check in a browser`)
    return
  }
  record('runtime.this-build', 'INFO', check.build === buildId ? 'answered by this build' : 'answered by another version (propagation?)')
  for (const [id, value] of [['d1', check.d1], ['control_d1', check.control_d1], ['r2', check.r2]]) {
    record(`runtime.${id}`, value?.ok ? 'PASS' : 'FAIL', JSON.stringify(value))
  }
  record('runtime.migrated_runs', 'INFO', JSON.stringify(check.migrated_runs))
  for (const [name, v] of Object.entries(check.values)) {
    record(`runtime.value.${name}`, v?.sinceFirstSeen === 'CHANGED' ? 'CHANGED' : 'INFO', typeof v === 'object' ? `${v.state}, ${v.sinceFirstSeen}` : String(v))
  }
  if (!check.workflow?.id) record('runtime.workflow-create', 'FAIL', JSON.stringify(check.workflow))
  else {
    let status
    for (let i = 0; i < 12; i++) {
      status = await get(`/workflow?id=${encodeURIComponent(check.workflow.id)}`)
      if (['complete', 'errored', 'terminated'].includes(status.status)) break
      await new Promise((resolve) => setTimeout(resolve, 5000))
    }
    record('runtime.workflow-run', status?.status === 'complete' ? 'PASS' : 'INFO', JSON.stringify(status))
  }
}

try {
  await main()
} catch (error) {
  // Name and masked message only: no stack, cause or object dump.
  fail('script.crash', `${error?.name ?? 'Error'}: ${String(error?.message ?? '').slice(0, 300)}`)
}
say('\n===== SPIKE REPORT (copy from here) =====')
for (const line of report) console.log(line)
say(`===== SPIKE REPORT END (${failed ? 'with failures' : 'no failures'}) =====`)
process.exit(failed ? 1 : 0)
