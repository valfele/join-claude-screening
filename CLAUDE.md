# CLAUDE.md – JOIN × Claude AI Screening (n8n)

## What this repo is
A local prototype of an n8n workflow that pre-screens job applications from JOIN (Deep Care's ATS) with Claude and writes a note + tag back to JOIN. A human (Valentin) makes every decision in JOIN. Later the workflow is moved to Deep Care's company n8n server by a developer/IT.

**Read `docs/spec.md` before any task.** It is the source of truth for behaviour (steps, anonymisation, prompt, output schema, score logic, write-back format, acceptance criteria). This file only adds how to build it locally.

Owner: Valentin (Founders Associate, not a full-time developer) → explain decisions briefly, keep setup simple, give him click-paths for anything he must do himself.

## Non-negotiable rules
- **No automated decisions.** The workflow never changes a stage, rejects, archives or emails a candidate in JOIN. Only: create a candidate note + set one `KI:` tag.
- **Only anonymised text goes to Claude.** Never send CV files, names, emails, phone numbers, URLs, addresses or dates of birth (see spec → Anonymisation).
- **Secrets only in `.env`** (gitignored). Never print, log, echo or commit API keys or tokens. Use `.env.example` with placeholders.
- **No real candidate data in the repo, tests, fixtures, commits, terminal output or chat.** Real CVs/applications are only ever processed inside n8n. When debugging real runs, print ids and statuses only — never CV text, names or contact data.
- **Job allowlist:** the workflow only touches applications of JOIN job ids listed in `JOIN_JOB_IDS`.
- **Write-back switch:** `WRITE_BACK=false` (default) → results go only to the local processing log; `true` → note + tag in JOIN.
- Do not use JOIN endpoints that change stages, send messages or delete anything.

## Local setup (Windows, Docker Desktop)
- `docker compose up -d` → n8n at http://localhost:5678 (image `n8nio/n8n`, data in a named volume, timezone `Europe/Berlin`).
- n8n env in compose: disable telemetry/diagnostics; `EXECUTIONS_DATA_SAVE_ON_SUCCESS=none`, `EXECUTIONS_DATA_PRUNE=true`, `EXECUTIONS_DATA_MAX_AGE=336` (14 days) – executions contain CV text.
- Valentin creates the n8n owner account and an n8n API key in the n8n UI (Settings → n8n API) and puts it in `.env` as `N8N_API_KEY`. Give him this click-path when needed.
- Claude Code manages workflows via the n8n public REST API (`http://localhost:5678/api/v1`, header `X-N8N-API-KEY`): create/update workflow from `workflow/screening.json`, activate/deactivate, read executions.
- Credentials for JOIN and Anthropic are created **in n8n** (by Valentin via UI, or via the n8n API from `.env` values without printing them). Workflow JSON references credentials by name only.

### `.env.example`
```
N8N_API_KEY=
JOIN_API_TOKEN=
ANTHROPIC_API_KEY=
ANTHROPIC_MODEL=            # current Claude Sonnet model id, see spec
JOIN_JOB_IDS=               # comma-separated JOIN job ids the workflow may process
WRITE_BACK=false
PROMPT_VERSION=screening-v1
```

## Repo structure
```
CLAUDE.md, README.md, docker-compose.yml, .env.example, .gitignore
docs/spec.md                  spec (do not change without Valentin)
workflow/screening.json       exported n8n workflow (credentials by name only)
src/anonymise.js              anonymisation (pure function, copied into the n8n Code node)
src/score.js                  score + recommendation logic (pure function, copied into n8n)
src/note.js                   note text builder (German, format in spec)
prompts/screening-v1.md       system prompt + user message template
scorecards/<job-slug>.json    one scorecard per job (format in spec), keyed by JOIN job id
tests/fixtures/               10 invented CVs (PDF + DOCX, DE + EN) – fictional people only
tests/*.test.js               unit tests (node:test or vitest)
data/                         local outputs/logs – gitignored, never committed
```
Keep `src/*.js` and the n8n Code nodes identical (a small script `npm run sync` may inject them into `workflow/screening.json`).

## Phases (stop after each phase, summarise, wait for Valentin's OK)
1. **Setup** – repo, compose, `.env.example`, `.gitignore` (`.env`, `data/`, `node_modules/`), README with setup steps. n8n runs; API reachable with the key.
2. **Pure logic + tests** – `anonymise.js`, `score.js`, `note.js` with unit tests on the fictional fixtures. Tests assert: no name/email/phone/URL/address/DOB survives anonymisation; score/recommendation match the spec rules; note format matches spec.
3. **JOIN read access** – verify with the real API (JOIN API reference, v3) the endpoints for: list applications (filter by job + created date), candidate, screening answers, attachment download, create candidate note, set tags. Write findings to `docs/join-api-notes.md` (endpoints + example response *shapes*, no real data). Check whether webhooks exist; default is polling.
4. **Workflow, dry run** – build the workflow per spec with `WRITE_BACK=false`, test on a JOIN **test job** with applications Valentin submits using the fictional CVs. Results only in the local processing log.
5. **Write-back on test job** – `WRITE_BACK=true`, test job only. Run the spec's acceptance criteria.
6. **Live jobs (real applications)** – only after Valentin explicitly confirms in the chat that all of these are true:
   - Phases 2–5 green, anonymisation tests pass
   - Deep Care IT confirmed the Anthropic API key runs under Deep Care's commercial terms incl. data processing agreement (DPA/AVV)
   - Valentin accepts processing the existing live applications for evaluation only (no decisions based on it)
   Then add the live job ids to `JOIN_JOB_IDS`, start with `WRITE_BACK=false` for one run, let Valentin review results, then switch to `true`.
7. **Handover** – export final `workflow/screening.json`, README section "Move to company n8n" (credentials to recreate, scorecards, processing log/start date, n8n version, execution retention, alerting).

## Working style
- Small commits with clear messages; one branch per phase is fine, merge after Valentin's OK. If a GitHub remote URL is given, push there; never force-push.
- When unsure about JOIN API behaviour, read the docs or ask – never guess endpoints that could modify data.
- Stop and ask when: a step would touch real candidate data outside the rules above, an endpoint could change JOIN data beyond note/tag, a new paid service or dependency is needed, or tests stay red after 3 attempts.
- Report costs: after test runs, show number of Claude calls and approximate token usage.
