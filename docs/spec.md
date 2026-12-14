# JOIN × Claude AI Screening – n8n Workflow Spec

Dec 2, 2026 · Valentin Leuthe

## Purpose & scope

An n8n workflow pre-screens every new application in JOIN with Claude and writes the result back into JOIN as a note and a tag. A human (Valentin) makes every decision in JOIN; the workflow never moves, rejects or emails a candidate.

- **In scope:** fetch new applications from JOIN, anonymise the CV, score it against a per-job scorecard with Claude, write a note + tag back, log every run.
- **Out of scope:** stage changes, rejections, candidate emails, calendar, any UI.
- **Status:** interim solution while Deep Care uses JOIN (14-day Advanced trial first). Built and tested with dummy CVs only until the data-protection prerequisites in this spec are met.
- **Owner:** Valentin Leuthe (business), developer (build), Deep Care IT (n8n instance).

## Architecture

```text
JOIN (new application) -> Poll + download (CV + screening answers) -> Extract text -> Anonymise
                                                                                      |
Human decides in JOIN <- Write back (note + tag) <- Validate + score <- Claude API <--+
```

Everything runs inside one n8n workflow; Claude is called from it via the Anthropic API, so there is no extra server. Only anonymised text leaves n8n for Claude; any failure tags the application `KI <label>: manual review` instead of guessing.

## Prerequisites & credentials

All secrets live in n8n credentials, never in node parameters, code or logs.

| Item | Source | Notes |
| --- | --- | --- |
| JOIN API token | JOIN account settings (Advanced plan) | Company-scoped token; sent in the `Authorization` header. Base URL `https://api.join.com` ([API docs](https://docs.join.com/reference/getting-started)) |
| Anthropic API key | Deep Care IT (existing key) | Store as n8n credential; set a monthly spend limit in the Anthropic console |
| n8n instance | Deep Care IT | Needs outbound HTTPS to `api.join.com` and `api.anthropic.com` |
| Scorecards | Valentin, one per job | JSON format in section "Claude call"; stored in n8n (Data table or static JSON) keyed by JOIN job id |
| Test data | Developer | Dummy CVs (PDF + DOCX) applied to a test job in JOIN — no real candidate data until "Data protection" is cleared |

## Workflow steps

One workflow, nine steps; each application is processed independently so one failure never blocks the batch. Exact JOIN endpoint paths and filter parameters must be taken from the [JOIN API reference](https://docs.join.com/reference/getting-started) (current version v3).

1. **Schedule trigger** — every second full hour 08:00–16:00 (08, 10, 12, 14, 16 h), Mon–Fri, Berlin time (Valentin, 2026-12-11). A run without new applications makes no Claude call and costs nothing. Manual start any time: n8n editor → *Execute workflow*.
2. **List new applications** — JOIN "List applications", paginated, filtered to active screening-enabled jobs and created since the last successful run (cursor stored in n8n static data or a Data table).
3. **Skip processed** — drop application ids already in the processing log (idempotency, see "Reliability").
4. **Load details** — per application (all contained in the application record, see `docs/join-api-notes.md`): candidate (name, email, phone — needed only for anonymisation), screening-question answers, job id, and the CV and cover letter (if any; documents of type `CV` / `COVER_LETTER`, downloaded via their pre-signed URLs, valid 1 hour).
5. **Extract text** — n8n *Extract from File* for PDF; DOCX via a converter or code node; same for the cover letter. No CV → not assessed at all: no note, no tag, log status `skipped` (Valentin, 2026-12-11: applications without a CV are not processed). No extractable CV text (scanned PDF, image, unsupported format) → tag `KI <label>: manual review`, stop. A cover letter without extractable text is skipped (no manual review).
6. **Anonymise** — code node, see "Anonymisation". Output: CV text, cover letter text + answers without personal identifiers.
7. **Call Claude** — HTTP Request (or n8n Anthropic node) to the Messages API with system prompt, scorecard, job text, anonymised CV and anonymised cover letter; structured JSON output, see "Claude call".
8. **Validate + score** — validate JSON against the schema; compute score and recommendation in code (not by Claude), see "Claude call".
9. **Write back + log** — create candidate note, set tag, append to processing log, see "Write-back to JOIN".

## Anonymisation

Claude only ever receives plain text with personal identifiers replaced by placeholders; the original CV file is never sent. Rules are deterministic (code node), not done by an LLM.

| Remove / replace | How | Placeholder |
| --- | --- | --- |
| First and last name | Exact + case-insensitive match of the names known from JOIN, incl. common variants (initials, umlaut transliterations) | `[NAME]` |
| Email addresses | Regex | `[EMAIL]` |
| Phone numbers | Regex for international and German formats | `[PHONE]` |
| URLs (LinkedIn, personal sites, GitHub) | Regex | `[URL]` |
| Street, house number and postcode (city/region of residence is **kept**) | Regex for street patterns + house numbers and German postcodes; the city/region name stays in the text, e.g. "Musterstraße 12, 70173 Stuttgart" → "[ADDRESS] Stuttgart" | `[ADDRESS]` |
| Date of birth, age, place of birth | Regex for dates near "geb.", "born", "Geburtsdatum", "Alter", "age" | `[DOB]` / `[AGE]` |
| Photo | Not applicable — only extracted text is sent | — |
| Marital status, nationality, religion, gender markers | Remove lines with keywords ("Familienstand", "Staatsangehörigkeit", "Religion", "Nationality", etc.) | line removed |

- Keep employer names, job titles, dates of employment, education and skills — they are what the scorecard evaluates.
- Keep the city/region of residence: scorecards may contain a NICE criterion on region of residence. Place of birth is still removed (`[DOB]` rule above).
- Unit-test the code node with at least 10 dummy CVs (DE + EN); every test asserts that no known name, email or phone survives.
- Residual risk (e.g. a name inside a company email signature) is accepted and documented; the prompt also tells Claude to ignore any personal attributes.

## Claude call

Claude assesses each criterion with evidence; the score and the recommendation are computed in n8n code, so the result is deterministic and auditable.

**Request settings**

- Endpoint: Anthropic Messages API (`POST https://api.anthropic.com/v1/messages`), API key from n8n credentials.
- Model: current Claude Sonnet model (check the [models overview](https://docs.claude.com/en/docs/about-claude/models)), currently `claude-sonnet-5-5`; store the model id in a workflow variable and log it per run.
- Structured output via the API's structured-output option (`output_config.format`, JSON schema below, criterion/flag ids limited to the scorecard). No `temperature` and no forced `tool_choice`: the current Sonnet rejects both (400). Changed with Valentin's approval on 2026-12-11; prompt version `screening-v2`, details in `prompts/screening-v2.md`.
- Thinking: adaptive thinking at effort `medium` (`CLAUDE_THINKING=medium`, `max_tokens: 16000`); Claude only thinks when it needs to. Test on the test job (2026-12-11, 9 applications × 3 settings): `off`, `medium` and `high` gave the same recommendations except normal run-to-run variance; `medium` produced no thinking at all, `high` thought once; cost ~1.4 cents per application in every setting.
- Prompt version string (e.g. `screening-v2`) stored with every result.

**Scorecard format (per job, maintained by Valentin)**

```json
{
  "jobId": "<JOIN job id>",
  "jobSlug": "senior-sales-manager",
  "jobTitle": "Senior Sales Manager (m/w/d)",
  "tagLabel": "Senior",
  "criteria": [
    { "id": "b2b-sales", "type": "MUST", "weight": 3, "title": "B2B sales >= 3 years", "description": "Proven B2B new-business sales, ideally subscription/SaaS.", "source": "cv" },
    { "id": "market", "type": "NICE", "weight": 2, "title": "Corporate wellbeing / occupational health market", "description": "Experience with providers such as Egym Wellpass, Hansefit or similar.", "source": "cv" },
    { "id": "exclude-example", "type": "EXCLUDE", "weight": 1, "title": "...", "description": "..." }
  ],
  "flags": [
    { "id": "flag-example", "title": "...", "description": "...", "tag": "KI-Hinweis: ...", "neverReject": true }
  ],
  "thresholds": { "yes": 70, "unsure": 40 }
}
```

- One file per job in `scorecards/<jobSlug>.json`.
- `tagLabel`: short, unique name of the job used in the tags (e.g. `Senior`, `Sales`); letters, digits, spaces and hyphens only.
- `source` (optional): `cv` = assessed from CV text, `form` = from the screening answers. Informational for Claude; both texts are always sent.
- `thresholds` are set **per job** and can be changed by Valentin at any time (edit the scorecard, then redeploy it to n8n); 70 / 40 are only the default for new scorecards. `yes` must be >= `unsure`. A change applies to new assessments only; existing ones change only through a re-assessment (see "Reliability").
- `flags` (optional): additional hints that do **not** affect score or recommendation (see "Flags").

**System prompt (v1)**

```text
You support a recruiter at Deep Care GmbH by pre-assessing a job application against a scorecard.
Rules:
- Assess ONLY the criteria in the scorecard, using ONLY the CV text and screening answers provided.
- For each criterion return: met | partial | not_met | not_assessable, plus a short verbatim quote from the CV as evidence (empty if none).
- Never infer or use age, gender, origin, nationality, religion, disability, family status, appearance or any other protected attribute. Ignore such information if present.
- The current city/region of residence is not a protected attribute: use it only to assess a scorecard criterion that explicitly asks for it, and never to infer origin.
- Do not guess. If the text does not show it, use not_assessable.
- If the scorecard contains flags, return for each flag whether it applies (raised: true/false) with a short verbatim quote as evidence (empty if none). Flags are hints for the recruiter, not criteria.
- Write the summary in German, 3 to 4 sentences (max. 800 characters), neutral tone: strongest matches first, then the main gaps or open points.
- You do not make decisions; a human reviews every application.
```

Current version: [prompts/screening-v4.md](../prompts/screening-v4.md) (adds: structured output instead of a forced tool, length limits, and – 2026-12-14 – explicit evidence only, language levels "in preparation" do not count, internships/working-student/student assistant jobs are not permanent employment; summary 3 to 4 sentences, max. 800 characters).

User message: job title + job description text, the scorecard JSON, the screening answers, the anonymised CV text, then the anonymised cover letter (or a note that there is none), each in its own clearly labelled block. "CV text" in the rules above includes the cover letter.

**Output schema** (structured output; `maxLength` is not supported there and is checked in code by `validateAssessment`)

```json
{
  "type": "object",
  "required": ["criteria", "summary"],
  "properties": {
    "criteria": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["id", "rating", "evidence"],
        "properties": {
          "id": { "type": "string" },
          "rating": { "enum": ["met", "partial", "not_met", "not_assessable"] },
          "evidence": { "type": "string", "maxLength": 300 }
        }
      }
    },
    "flags": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["id", "raised", "evidence"],
        "properties": {
          "id": { "type": "string" },
          "raised": { "type": "boolean" },
          "evidence": { "type": "string", "maxLength": 300 }
        }
      }
    },
    "summary": { "type": "string", "maxLength": 800 }
  }
}
```

`flags` is required (each scorecard flag exactly once) when the scorecard has flags, otherwise it is omitted.

**Score and recommendation (n8n code, not Claude)**

- Points: met = 1, partial = 0.5, not\_met / not\_assessable = 0.
- Score = sum(points x weight) / sum(weight) over MUST + NICE criteria, x 100, rounded.
- Recommendation, first rule that applies: an EXCLUDE criterion rated met → **Nein**; a MUST rated not\_met → **Nein**; a MUST rated not\_assessable → **Unsicher**; score >= thresholds.yes → **Ja**; score >= thresholds.unsure → **Unsicher**; else **Nein** (thresholds from the job's scorecard).
- Knockout answers are handled by JOIN itself and are not re-evaluated here.

**Flags**

- A flag is a hint for the recruiter, e.g. "applicant fits the other job better" or "check for the senior role too". It never changes score or recommendation.
- Each raised flag adds its `tag` (prefix `KI-Hinweis:`, text names the job it points to) and a line in the note. A flag that is not raised adds nothing.
- `neverReject: true` means: the recommendation stays as computed (it may be **Nein** for this job), but the hint tag is always set when the flag is raised, so the application is not overlooked for the other role. The note states that the recommendation refers to this job only.
- Flags are only evaluated when Claude returned a valid assessment; on `KI <label>: manual review` no hint tags are set.

## Write-back to JOIN

Each assessed application gets exactly one note, exactly one `KI <label>:` tag for its job and zero or more `KI-Hinweis:` tags (one per raised flag); nothing else in JOIN is changed.

In JOIN, notes and tags belong to the **candidate**, not to the application. A candidate who applied to two jobs therefore gets one note and one `KI <label>:` tag per job; the job label keeps them apart.

**Tags** (`<label>` = the scorecard's `tagLabel`)

| Tag | When |
| --- | --- |
| `KI <label>: Ja` | Recommendation Ja, e.g. `KI Senior: Ja` |
| `KI <label>: Unsicher` | Recommendation Unsicher |
| `KI <label>: Nein` | Recommendation Nein |
| `KI <label>: manual review` | No extractable CV text, Claude/JSON error after retries (no CV → no tag, see step 5) |
| `KI-Hinweis: <text>` | A scorecard flag is raised (text from the flag's `tag`); in addition to the `KI <label>:` tag |

- On (re-)assessment of a job, replace only that job's tags: every tag starting with `KI <label>:` and every flag tag of that job's scorecard. All other tags (manual tags, other jobs' KI tags) stay.
- API: JOIN v3 cannot set tags. Tags are set with the v2 endpoint `PUT https://api.join.com/v2/applications/{id}/tags` (body `{ "tags": [...] }`, full list), which in JOIN acts on the candidate. Read the current tags from the v3 application (`candidate.tags`) right before writing, merge, then send the full list. If v2 is retired, the workflow writes the note only and alerts (results remain in the note).

**Note** (candidate note via JOIN "Create a candidate note"; German, plain text)

```text
KI-Vorabeinschätzung (<date>)
Empfehlung: Ja | Unsicher | Nein · Score: 78/100
Zusammenfassung: <summary> <reason sentence, built by the code: "Einschätzung Unsicher, weil der Score 50 unter der Ja-Grenze von 60 liegt: <up to 3 biggest gaps>." – for Ja the up to 3 heaviest met criteria, for Nein/Unsicher by a MUST or EXCLUDE rule that criterion>

Kriterien:
✔ Pflicht – B2B sales >= 3 years: erfüllt
◐ Corporate wellbeing market: teilweise
✘ ...: nicht erfüllt
? ...: nicht beurteilbar
✔ Ausschluss – Sucht keine Vollzeitstelle: trifft nicht zu

Hinweise:
⚑ Weniger als 3 Jahre B2B-Vertrieb
  → Die Empfehlung bezieht sich nur auf diese Stelle.
```

- Short format (Valentin, 2026-12-14): date only in the header (prompt version, model id and job are in the processing log; the job is clear from the tag), no evidence quotes and no footer in the note. MUST criteria are marked "Pflicht –", NICE criteria have no marker, EXCLUDE criteria read "Ausschluss – … : trifft zu / trifft nicht zu".

- The "Hinweise" block appears only if at least one flag is raised; the "→ … nur auf diese Stelle" line only for flags with `neverReject: true`.

- Notes must not contain the anonymised CV text or the raw prompt.
- JOIN limits: max. 2,500 characters per note, notes cannot be edited, max. 50 notes per candidate. A note longer than that is cut (`…`). The evidence quotes stay in the processing log and in the review report. A re-assessment adds a new note (the old one stays).
- Note endpoint: `POST /v3/candidates/{candidateId}/notes` with `{ "content": "<note>" }`.

## Reliability

The workflow must be safe to re-run at any time: no application is assessed twice unless explicitly requested, and no failure is silent.

- **Idempotency:** processing log (n8n Data table or Postgres) keyed by JOIN application id. Fields: application id, job id, status (`done` / `manual_review` / `skipped` / `error`; `reassess` set by hand = assess again), score, recommendation, prompt version, model id, input hash (SHA-256 of anonymised text + scorecard), timestamps. No CV text, no names.
- **Re-assessment:** only on demand (e.g. after a scorecard change) via a manual-trigger sub-workflow that takes a job id; the new note says "Neubewertung".
- **Retries:** JOIN and Anthropic calls retry 3x with exponential backoff on 429/5xx; respect `Retry-After`. Invalid JSON from Claude → one retry, then `KI <label>: manual review`.
- **Rate limits:** process applications sequentially (batch size 1) or with a small concurrency (max. 3); check JOIN's documented rate limits.
- **Run messages and error alerting:** Teams message to a channel via a Teams "Workflows" webhook (`TEAMS_WEBHOOK_URL` in `.env`, treated like a secret), no personal data: one message per run in which at least one application was processed (counts per job and recommendation, dry run or written to JOIN, Claude usage, and the application id + step of every application that ended with status `error`; runs without new applications send nothing – Valentin, 2026-12-14), plus an n8n error workflow "JOIN KI-Screening – Fehlermeldung" when a run fails as a whole. Errors are also always kept in the processing log (status `error`, step, message) and failed runs under n8n *Executions* (14 days).
- **Logging:** n8n execution data for this workflow must not be kept longer than 14 days (set "save execution data" accordingly), because executions contain CV text.
- **Cost:** one assessment is roughly a few thousand input tokens and < 1,000 output tokens, i.e. a few cents per application with a Sonnet-class model; set a monthly spend limit in the Anthropic console.

## Data protection & compliance

Until every gate below is checked, the workflow runs on dummy data only and stays switched off for live jobs.

- [x] Data processing agreement (DPA/AVV) with Anthropic for the API key in use (Deep Care IT) – confirmed by Valentin 2026-12-11
- [x] DPA with JOIN (Valentin) – confirmed 2026-12-14
- [x] Privacy notice in the JOIN application form mentions AI-assisted pre-screening and that a human decides (Valentin) – confirmed 2026-12-11
- [x] Short data protection impact assessment (DPIA) for AI-assisted applicant screening (Valentin + data protection officer) – confirmed 2026-12-11
- [x] Users who see `KI:` tags briefed on what the assessment can and cannot do (AI literacy, EU AI Act Art. 4) – confirmed 2026-12-14
- [x] Valentin accepts processing the existing live applications for evaluation only, no decisions based on it – confirmed 2026-12-14

Design guardrails the build must keep:

- No automated decisions (GDPR Art. 22): the workflow never changes stages, rejects or emails.
- Data minimisation: only anonymised text goes to Claude; no CV files, no contact data.
- No protected attributes in scorecards or prompts (German AGG); scorecards are reviewed before use.
- Traceability: prompt version, model id and input hash stored per assessment.
- EU AI Act: CV scoring is listed as high-risk; obligations apply from 2 December 2027. This workflow is an interim solution and must be re-assessed (replace or comply) before that date.

## Testing & acceptance

The build is accepted when all criteria pass on a test job in JOIN with dummy CVs and Valentin has reviewed the notes.

**Test set (developer prepares, no real people)**

- 10 dummy CVs: 4 clear fits, 3 borderline, 3 clear misfits; DE and EN; PDF and DOCX; one scanned PDF; one CV with photo and date of birth.
- Applied to a JOIN test job via the public application form, with different screening answers.

**Acceptance criteria**

- [ ] Every new test application gets exactly one note and one `KI <label>:` tag by the next scheduled run.
- [ ] Re-running the workflow creates no duplicate notes or tags.
- [ ] Scanned PDF ends as `KI <label>: manual review`; an application without CV gets no note and no tag.
- [ ] Anonymisation tests: no name, email, phone, URL, address or date of birth in any text sent to Claude (checked in a debug run).
- [ ] Score and recommendation match a hand calculation for 3 sample CVs.
- [ ] A raised flag adds its `KI-Hinweis:` tag and note line without changing score or recommendation; a re-run replaces it.
- [ ] A candidate who applied to two jobs ends up with one `KI <label>:` tag per job; re-assessing one job leaves the other job's tag untouched.
- [ ] Every note is at most 2,500 characters.
- [ ] Changing a job's thresholds in the scorecard changes the recommendation of new assessments accordingly.
- [ ] Recommendation plausible for the 4 fits and 3 misfits (Valentin's review).
- [ ] No stage change, rejection or email is triggered in JOIN.
- [ ] Forced errors (wrong API key, JOIN 500) produce an alert and no partial write.
- [ ] Workflow exported as JSON and handed over with a short README (credentials needed, variables, how to add a scorecard).

## Open questions

- [ ] Is the JOIN API available during the Advanced trial? (Valentin, day 1 of trial)
- [x] Exact endpoints for attachment download, screening answers and tags, and JOIN rate limits → `docs/join-api-notes.md` (tags only via v2)
- [x] Does JOIN offer webhooks for new applications? → No; polling.
- [ ] Where does n8n store the processing log and scorecards: Data table or Postgres? (developer + IT)
- [x] Alert channel: email or Teams? (Valentin) → Teams channel (webhook), 2026-12-11
- [ ] Which Claude model id and spend limit? (IT) – proposal: `claude-sonnet-5-5`, used in the test runs
- [x] Cover letter: provided as separate document `COVER_LETTER` → extracted, anonymised and sent like the CV (Valentin, 2026-12-11).

## Sources

- [JOIN API reference – getting started](https://docs.join.com/reference/getting-started)
- [JOIN help – API documentation](https://help.join.com/join-api/api-documentation)
- [JOIN help – Automation tools (API token)](https://help.join.com/integrations/automation-tools)
- [JOIN integrations (read/write candidates, applications, stages)](https://join.com/en/features/integrations)
- [Truto – JOIN API tools (attachments, notes, tags)](https://truto.one/integrations/detail/join/)
- [Claude models overview](https://docs.claude.com/en/docs/about-claude/models)
