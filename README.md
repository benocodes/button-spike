# button-spike (throwaway)

A tiny Worker for one test of the [Deploy to Cloudflare button](https://developers.cloudflare.com/workers/platform/deploy-buttons/):
two D1 databases, one R2 bucket, one Workflow, optional vars and secrets, and a Node deploy script (`install.mjs`)
that records each check in the build log. No real data. Delete everything afterwards (last section).

Two fields of each optional kind, because one click must test both a filled field and a blank one:
`SPIKE_ENTERED_VAR` / `SPIKE_ENTERED_SECRET` get dummy values, `SPIKE_BLANK_VAR` / `SPIKE_BLANK_SECRET` stay blank.
The script also generates `SPIKE_GENERATED_SECRET`. **Never type a real secret into any field.**

The script prints no secret or credential value. It does print resource names, the first 8 characters of database ids,
resource ids from the Worker's settings, your workers.dev URL, and wrangler's own output, with secrets, tokens, emails
and 32-hex ids masked. Masking is a safety net, so glance over the text before you paste it anywhere public.

## Steps

Keep one notes file. "Copy" means paste into it; screenshots are fine for dashboard pages.

### 1. Publish the scratch repo

From this folder (already committed locally), with your own GitHub login:

    gh repo create <your-user>/button-spike --public --source=. --push

### 2. Click the button

Open `https://deploy.workers.cloudflare.com/?url=https://github.com/<your-user>/button-spike`.
Use an account where nothing is named `button-spike*`.

On the setup page, **before submitting**, screenshot the whole page and note:

1. Which fields are shown: the four vars and secrets, their descriptions, the resource names, the Workflow (or not),
   the build and deploy commands (expected deploy command: `npm run deploy`).
2. **Blank fields:** leave both `SPIKE_BLANK_*` fields empty. Does the page mark them required or block Deploy? If it
   blocks, copy the message, type `x` only in the field(s) that block, and note which.
3. Type `entered-var-dummy` in `SPIKE_ENTERED_VAR` and `entered-secret-dummy` in `SPIKE_ENTERED_SECRET`.
4. **Renamed resources:** change every editable name by adding `-r`: Worker, both D1 databases, the R2 bucket, and the
   Workflow if shown. Note which cannot be edited. Do not use the name `vb`.
5. If offered, make the new repo private. Note any permissions or token the page asks for. Do **not** create or pick
   a custom build token; keep what the page does by itself.

Then deploy, once.

### 3. Read the first build

In Workers & Pages > your Worker > Deployments > build history, open the log. **Copy** the block from
`===== SPIKE REPORT` to `SPIKE REPORT END`. Also copy:

- any lines before the deploy command runs that mention creating or provisioning resources;
- the whole log if the build failed or the report is missing.

A red build with a full report is a result, not something to fix. The script carries on after a D1 failure so the
other checks still run, then fails the build.

- **If `d1.*.migrate` or `d1.*.query` failed**, that is the main finding (the installer design must be reconsidered if
  D1 needs a custom build token). Copy the error codes. Stop here, or, only to learn more, note the build token's
  permissions (step 6.4) before changing anything.
- If the log says `WORKERS_CI is not set`, add the build variable `SPIKE_RUN_OUTSIDE_BUILDS` = `1`
  (Settings > Build > Variables and secrets) and retry. Record that it happened.

Now open `https://<worker>.<subdomain>.workers.dev/check` in a browser and **copy** the JSON. Do this even if the
build already checked it: it makes sure the first values are remembered. It holds states only, no values.
A workflow's final status is in the report (`runtime.workflow-run`); if that line is missing, open
`/workflow?id=<the workflow id in the /check JSON>`.

### 4. Look at the dashboard and the new repo

1. Worker > Settings > Variables and Secrets: list each name, its type (plaintext or secret), and for the two
   plaintext `SPIKE_*_VAR`s whether the value is what you typed. Are the blank ones listed at all?
2. D1, R2 and Workflows pages: the actual resource names. Did your `-r` names apply? Any extra, unrenamed resources?
   Did the Workflow keep `button-spike-flow`?
3. The new repo Cloudflare created in your GitHub account: open `wrangler.jsonc`. **Copy it.** Were names rewritten,
   ids added, typed var values written in? Also note whether any typed **secret** value appears anywhere in the repo.
   Note whether the repo is private, and the commits Cloudflare made.

### 5. Dashboard edits, then one push

In Worker > Settings > Variables and Secrets:

1. Set `SPIKE_BLANK_SECRET` (type: Secret; add it if missing) to `added-in-dashboard-dummy`.
2. Set `SPIKE_BLANK_VAR` (type: Text) to `edited-in-dashboard`.
3. Leave the `SPIKE_ENTERED_*` and generated ones alone. Save and deploy.
4. Open `/check` again and **copy** it. This remembers the two new values (`first-seen-now`).

Then push once to **the repo Cloudflare created** (not your scratch source): in GitHub's web editor add a line to
`README.md` on the default branch and commit. When the build ends, **copy** its SPIKE REPORT, the deploy output
around any `differs from the remote configuration` or other warning, and `/check` once more.

How to read the second report:

| Line | Good result |
|---|---|
| `d1.*.migrate` | PASS, nothing to apply |
| `d1.*.query` | rows 2 or more (same database as before) |
| `generated-secret` | `already present: kept` |
| `runtime.value.SPIKE_GENERATED_SECRET`, `..._ENTERED_SECRET` | `non-blank, same` |
| `runtime.value.SPIKE_BLANK_SECRET` | `non-blank, same` (a dashboard-added secret survives) |
| `runtime.value.SPIKE_ENTERED_VAR` | `same`. `CHANGED` means a push wipes values typed at setup |
| `runtime.value.SPIKE_BLANK_VAR` | `empty-string, CHANGED` is expected: the repo config overwrites a dashboard edit |
| `bindings.same-resources` | PASS. FAIL means the deploy moved to other resources |
| `deploy.provisioning` | nothing provisioned; check the D1 and R2 pages for new duplicates too |

In the first report `rows` should be 1 and the values `first-seen-now` or `never-had-a-value`. If you opened `/check`
before the build's own call, `same` is equally fine.

### 6. Disconnect

1. Worker > Settings > Builds > **Disconnect**. Copy the confirmation text.
2. Check what remains: the Worker answers `/check`; bindings, vars and secrets are still listed; D1, R2, Workflow and
   the GitHub repo still exist; build history is still visible or not.
3. Push another small edit to the Cloudflare-created repo. Wait a few minutes: no build and no new deployment.
4. My Profile > API Tokens (and the account's API tokens page): did the button create a token? Copy its **name and
   permission list only** (is D1 in it?). Never copy or reveal a token value. Note whether it survived the disconnect.

### 7. Optional: deploy from your terminal after a dashboard edit

This is the only step that signs your machine in to Cloudflare. It shows what plain wrangler asks **in a terminal**.

1. In the dashboard set `SPIKE_BLANK_VAR` to `edited-again` and deploy.
2. Clone the Cloudflare-created repo into a new folder, then `npm ci`, `npx wrangler login`.
3. Run `npx wrangler deploy` (not `npm run deploy`). At the question about remote configuration, **copy** the warning
   and diff, and answer **no**. Note what it offers next (for example, updating the local config); decline that too.
4. If instead it offers to create or provision any resource, answer no or press Ctrl-C and record it.
5. If it deploys without asking, record that.
6. `npx wrangler logout`.

A deploy run by another program (no terminal) behaves differently: in wrangler 4.168.0's source it prints the warning
and **continues** unless `--strict` is set. The push in step 5 exercises that path. Neither step runs `vibase-server`.

### 8. Optional: only if the report said `no direct API reads`

To still get the binding field names from `/settings`, with a short-lived token of your own that can read Workers
Scripts (the token stays out of the command line and the output; plaintext values are removed):

    read -rs CF_TOKEN; read -r CF_ACCOUNT; read -r WORKER   # paste token, account id, Worker name
    printf 'Authorization: Bearer %s' "$CF_TOKEN" |
      curl -sH @- "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT/workers/scripts/$WORKER/settings" |
      jq '.result.bindings | map(del(.text))'
    unset CF_TOKEN

Delete that token afterwards.

## What to send back

The setup-page screenshots and notes (step 2), both SPIKE REPORTs, each `/check` JSON, the cloned `wrangler.jsonc`,
the dashboard notes (steps 4 and 6), and anything from steps 7 and 8.

## Delete everything

Use the names you saw in the dashboard, including any duplicates a deploy created.

1. Worker: Settings > Builds > Disconnect (if not done), then Settings > Delete the Worker.
2. Workflows page: if `button-spike-flow` (or its renamed form) is still listed, delete it.
3. D1: delete both databases.
4. R2: delete the bucket. `/check` removes the object it writes; if it is not empty, delete the objects first.
5. API tokens: delete the build token the button created, if no other project uses it, and any token from step 8.
6. GitHub: delete the Cloudflare-created repo and `<your-user>/button-spike`
   (`gh repo delete <owner>/<repo>`; it may first need `gh auth refresh -s delete_repo`).
7. If you installed the Cloudflare GitHub app only for this, remove it or its repo access (GitHub > Settings >
   Applications). If you did step 7, check you ran `npx wrangler logout`, and delete that clone.
8. Delete this local folder.

## What is verified and what is not

**From Cloudflare docs, read 2026-11-30:** the button needs a public GitHub or GitLab repo and clones it into your
account; it provisions D1 and R2 from the wrangler config; secrets are listed from `.dev.vars.example`; vars come from
the config; field help comes from `package.json` `cloudflare.bindings`; a `deploy` script pre-fills the deploy
command; D1 migrations belong in that script, by binding name
([deploy buttons](https://developers.cloudflare.com/workers/platform/deploy-buttons/)). Builds sets `CI`, `WORKERS_CI`,
`WORKERS_CI_BUILD_UUID`, `WORKERS_CI_COMMIT_SHA`, `WORKERS_CI_BRANCH`; the default token permission list has **no D1**
([build configuration](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)). Builds overrides the
Worker name with `WRANGLER_CI_OVERRIDE_NAME`
([troubleshooting](https://developers.cloudflare.com/workers/ci-cd/builds/troubleshoot/)). Disconnect is under
Settings > Builds ([Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/)).

**From wrangler 4.168.0 source or help:** deploy keeps secrets; a D1 binding without an id is looked up by
`database_name`; without a terminal the dashboard-edit confirmation is answered yes unless `--strict`;
`wrangler auth token --json` exists.

**Unverified until you run it:** whether the button's token can use D1; whether Builds exposes
`CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` to a Node script; blank and required fields; whether ids and renamed
names are written into the clone (the docs disagree on ids); whether the Workflow name is editable or provisioned by
the button; how typed vars and secrets reach the Worker; what disconnecting leaves behind; whether deleting a Worker
deletes its Workflow; the exact dashboard menu labels in these steps.

**Checked locally only:** syntax, `wrangler deploy --dry-run`, and `install.mjs` against a fake wrangler and fake API
(planted token, account id, email and secret values did not appear in its output). The Worker's `/check` and workflow
ran, and both migrations applied, in wrangler's local simulation. No command has touched a Cloudflare account.
