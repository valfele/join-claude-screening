# JOIN × Claude AI Screening (n8n prototype)

Local prototype of an n8n workflow that pre-screens JOIN applications with Claude and writes **one note + one `KI:` tag** back to JOIN. A human decides everything in JOIN — the workflow never changes stages, rejects or emails.

- Behaviour / source of truth: [docs/spec.md](docs/spec.md)
- How Claude Code builds it: [CLAUDE.md](CLAUDE.md)

## Status

| Phase | Content | Status |
| --- | --- | --- |
| 1 | Setup (Docker, n8n, API access) | done |
| 2 | Anonymisation, score, note + tests | done |
| 3 | JOIN API check ([findings](docs/join-api-notes.md)) | done |
| 4 | Workflow dry run (test job, `WRITE_BACK=false`) | done |
| 5 | Write-back on test job ([acceptance results](docs/acceptance-phase5.md)) | done, 4 points open |
| 6 | Live jobs (only after explicit OK + DPA) | – |
| 7 | Handover to company n8n | – |

## Requirements

- Windows with **Docker Desktop** running
- **Node.js** ≥ 22 (for tests and helper scripts)
- Git

## Setup

1. **Create `.env`** (holds secrets, is gitignored):
   ```powershell
   Copy-Item .env.example .env
   ```
2. **Start n8n:**
   ```powershell
   docker compose up -d
   ```
   Open http://localhost:5678 (only reachable from this computer).
3. **Create the n8n owner account** in the browser (first start only). Use your own email + a strong password; it stays local.
4. **Create an n8n API key:** in n8n bottom left click your avatar → **Settings** → **n8n API** → **Create an API key** → label `claude-code`, expiration as you like → copy the key.
5. **Paste the key into `.env`** after `N8N_API_KEY=` and save.
6. **Check everything works:**
   ```powershell
   node scripts/check-n8n.mjs
   ```
   Expected: `n8n health: 200 OK` and `n8n API (key): 200 OK`.

## Logic and tests (phase 2)

| File | What it does |
| --- | --- |
| [src/anonymise.js](src/anonymise.js) | Replaces name, email, phone, URL, street/house no./postcode, date/place of birth, age with placeholders; removes lines with marital status, nationality, religion, gender. **City/region of residence stays.** |
| [src/score.js](src/score.js) | Validates Claude's answer against the schema + scorecard; computes score and recommendation (Ja / Unsicher / Nein) per spec rules |
| [src/note.js](src/note.js) | German note text for JOIN, manual-review note, `KI:` tag handling |
| [prompts/screening-v2.md](prompts/screening-v2.md) | System prompt, user message template, JSON output schema (v1 kept for traceability) |
| [scorecards/test-sales-manager.json](scorecards/test-sales-manager.json) | Example scorecard for the JOIN test job (incl. NICE criterion "region") |
| [tests/fixtures/cvs/](tests/fixtures/cvs/) | 10 **invented** CVs (4 fit, 3 borderline, 3 misfit; DE + EN) with the expected anonymisation result in the header |
| [tests/fixtures/files/](tests/fixtures/files/) | The same CVs as PDF/DOCX for test applications (one with photo + date of birth, one scanned PDF without text) – regenerate with `npm run fixtures` |

The `src/*.js` files have no dependencies and are copied unchanged into n8n Code nodes later.

```powershell
npm test
```

**Known limits of the anonymisation** (accepted residual risk, see spec): names are only caught if JOIN knows them (e.g. a reference person's name stays); unusual address formats (outside DE/UK, PO boxes) may slip through; personal websites without `www.`/`https://` and without a path are not detected; a common word that equals the candidate's name (e.g. "Koch") is also replaced.

## Workflow (phase 4)

The n8n workflow **"JOIN KI-Screening"** is generated from the repo – do not edit it in the n8n UI (changes would be overwritten):

| Source | Becomes |
| --- | --- |
| [workflow/nodes/*.js](workflow/nodes/) | the Code nodes; `// @include src/x.js` pulls in the tested logic |
| [src/](src/) | anonymise, score, note, prompt (Claude request), docx (DOCX text), mock (test mode) |
| [scorecards/](scorecards/) | inlined into node "Konfiguration", keyed by JOIN job id |
| [scripts/build-workflow.mjs](scripts/build-workflow.mjs) | node layout + connections → [workflow/screening.json](workflow/screening.json) |

Flow: list applications of the allowed jobs → skip those already in the processing log → per application: load, download CV + cover letter (pre-signed URL, no token), PDF text via *Extract from File* / DOCX in code → anonymise → Claude (or test mode) → validate, score, note, tags → write to JOIN only if `WRITE_BACK=true` **and** `CLAUDE_MODE=live` → processing log.

```powershell
npm run setup:n8n   # once: credentials (from .env, domain-restricted) + data table "KI-Screening Protokoll"
npm run deploy      # build + create/update both workflows in n8n (activation unchanged)
npm run deploy -- --activate     # same, and switch the schedule on (--deactivate: off)
npm run screening   # one manual run; prints ids/status/score, report with note texts in data/
npm run screening -- --reset-test-job   # same, but assess the TEST job's applications again
```

- **Test mode** (`CLAUDE_MODE=mock`): a keyword match replaces Claude, nothing leaves n8n, results are marked "TESTMODUS" and are never written to JOIN. Lets the whole chain run without an Anthropic key.
- **Processing log:** n8n → *Overview* → *Data tables* → "KI-Screening Protokoll". One row per application (status, recommendation, score, model, prompt version, input hash, tokens, note text). No CV text, no names.
- **Re-assess** (e.g. after a scorecard change): in that table set `status` to `reassess` for the rows you want (or `npm run screening -- --reassess-job <jobId>`). Next run: new note "Neubewertung", the job's KI tags are replaced, the old note stays.
- **Check JOIN** (test job, read-only): `node scripts/check-join-results.mjs` – stage, KI tags and number of KI notes per application.
- **Schedule:** 08, 10, 12, 14 and 16 h, Mon–Fri (Berlin time), while the workflow is active and Docker runs on this PC. Runs without new applications cost nothing (no Claude call).
- **Start manually:** n8n → workflow "JOIN KI-Screening" → button *Execute workflow* (bottom centre). Or `npm run screening`.
- **Applications without CV** are not assessed: no note, no tag (log status `skipped`).
- **Error emails** go to `ALERT_EMAIL` (.env): one email per run with the applications that failed (ids + step only), and one if a run aborts as a whole (workflow "JOIN KI-Screening – Fehlermeldung"). Needs the SMTP credential below.

### SMTP credential for error emails (one-time, Valentin)
n8n → *Overview* → *Create* (arrow next to it) → *Credential* → search **SMTP** → fill in:
- Name (top left, click the title): `SMTP Fehlermeldung` (exactly)
- User: your Microsoft 365 address · Password: your password or an app password · Host: `smtp.office365.com` · Port: `587` · SSL/TLS: off (STARTTLS is used)
- *Save*. Then tell Claude – it redeploys and sends a test email. If Microsoft refuses the login ("SMTP AUTH disabled"), IT has to enable SMTP AUTH for this mailbox or provide a sending mailbox.

## Everyday commands

```powershell
docker compose up -d        # start
docker compose down         # stop (data is kept in volume n8n_data)
docker compose logs -f n8n  # logs
# update n8n: raise N8N_VERSION, then: docker compose pull; docker compose up -d
```

## Settings (`.env`)

| Variable | Meaning |
| --- | --- |
| `N8N_API_KEY` | n8n public API key (used by Claude Code to deploy the workflow) |
| `JOIN_API_TOKEN` | JOIN API token – only used to create the n8n credential, never in workflow JSON |
| `ANTHROPIC_API_KEY` | Anthropic key – only used to create the n8n credential |
| `ANTHROPIC_MODEL` | Claude Sonnet model id |
| `JOIN_JOB_IDS` | Comma-separated JOIN job ids the workflow may touch (allowlist) |
| `WRITE_BACK` | `false` = results only in local log; `true` = note + tag in JOIN |
| `PROMPT_VERSION` | `screening-v2` (current) |
| `ALERT_EMAIL` | recipient of error emails |
| `ALERT_FROM` | optional sender address (default: `ALERT_EMAIL`) |
| `CLAUDE_MODE` | `mock` = test mode without Claude (default), `live` = real Claude call |
| `CLAUDE_THINKING` | `off` / `low` / `medium` (default) / `high` – see [prompts/screening-v2.md](prompts/screening-v2.md) |
| `SCREENING_START_DATE` | optional: only applications created on/after this date (e.g. `2026-12-01`) |
| `MAX_PER_RUN` | optional cost guard, default 25 applications per run |
| `N8N_VERSION` | optional n8n image tag (default pinned in compose: `3.5.6`) |

Only the non-secret settings (`ANTHROPIC_MODEL`, `JOIN_JOB_IDS`, `WRITE_BACK`, `PROMPT_VERSION`) are passed into the n8n container. API keys live in n8n credentials only.

## Privacy defaults in this setup

- n8n telemetry, version check and personalisation are off.
- Successful executions are not stored; failed ones are deleted after 14 days (`EXECUTIONS_DATA_MAX_AGE=336`) – executions can contain CV text.
- n8n listens on `127.0.0.1` only.
- `data/` (local logs) and `.env` are gitignored. Keep the repo outside synced folders (Nextcloud, OneDrive), e.g. in `C:\dev\join-claude-screening`, so secrets and logs stay on this computer.
