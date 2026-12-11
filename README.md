# JOIN × Claude AI Screening (n8n prototype)

Local prototype of an n8n workflow that pre-screens JOIN applications with Claude and writes **one note + one `KI:` tag** back to JOIN. A human decides everything in JOIN — the workflow never changes stages, rejects or emails.

- Behaviour / source of truth: [docs/spec.md](docs/spec.md)
- How Claude Code builds it: [CLAUDE.md](CLAUDE.md)

## Status

| Phase | Content | Status |
| --- | --- | --- |
| 1 | Setup (Docker, n8n, API access) | done |
| 2 | Anonymisation, score, note + tests | – |
| 3 | JOIN API check | – |
| 4 | Workflow dry run (test job, `WRITE_BACK=false`) | – |
| 5 | Write-back on test job | – |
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
| `PROMPT_VERSION` | e.g. `screening-v1` |
| `N8N_VERSION` | optional n8n image tag (default pinned in compose: `3.5.6`) |

Only the non-secret settings (`ANTHROPIC_MODEL`, `JOIN_JOB_IDS`, `WRITE_BACK`, `PROMPT_VERSION`) are passed into the n8n container. API keys live in n8n credentials only.

## Privacy defaults in this setup

- n8n telemetry, version check and personalisation are off.
- Successful executions are not stored; failed ones are deleted after 14 days (`EXECUTIONS_DATA_MAX_AGE=336`) – executions can contain CV text.
- n8n listens on `127.0.0.1` only.
- `data/` (local logs) and `.env` are gitignored. Keep the repo outside synced folders (Nextcloud, OneDrive), e.g. in `C:\dev\join-claude-screening`, so secrets and logs stay on this computer.
