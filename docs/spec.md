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

Everything runs inside one n8n workflow; Claude is called from it via the Anthropic API, so there is no extra server. Only anonymised text leaves n8n for Claude; any failure tags the application `KI: manual review` instead of guessing.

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

1. **Schedule trigger** — every 15 minutes, weekdays 07:00–20:00 (configurable).
2. **List new applications** — JOIN "List applications", paginated, filtered to active screening-enabled jobs and created since the last successful run (cursor stored in n8n static data or a Data table).
3. **Skip processed** — drop application ids already in the processing log (idempotency, see "Reliability").
4. **Load details** — per application: candidate (name, email, phone — needed only for anonymisation), screening-question answers, job id, and the CV attachment (download via the attachment endpoint).
5. **Extract text** — n8n *Extract from File* for PDF; DOCX via a converter or code node. No extractable text (scanned PDF, image) → tag `KI: manual review`, stop.
6. **Anonymise** — code node, see "Anonymisation". Output: CV text + answers without personal identifiers.
7. **Call Claude** — HTTP Request (or n8n Anthropic node) to the Messages API with system prompt, scorecard, job text and anonymised CV; structured JSON output, see "Claude call".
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
- Model: current Claude Sonnet model (check the [models overview](https://docs.claude.com/en/docs/about-claude/models)); store the model id in a workflow variable and log it per run.
- `temperature: 0`, `max_tokens: 2000`.
- Force structured output: one tool `submit_assessment` with the JSON schema below and `tool_choice` set to that tool (or the API's structured-output option, if enabled for the key).
- Prompt version string (e.g. `screening-v1`) stored with every result.

**Scorecard format (per job, maintained by Valentin)**

```json
{
  "jobId": "<JOIN job id>",
  "jobSlug": "senior-sales-manager",
  "jobTitle": "Senior Sales Manager (m/w/d)",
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
- Write the summary in German, max. 3 sentences, neutral tone.
- You do not make decisions; a human reviews every application.
```

User message: job title + job description text, the scorecard JSON, the screening answers, then the anonymised CV text, each in its own clearly labelled block.

**Output schema (tool input)**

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
    "summary": { "type": "string", "maxLength": 600 }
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
- Each raised flag adds its `tag` (prefix `KI-Hinweis:`) and a line in the note. A flag that is not raised adds nothing.
- `neverReject: true` means: the recommendation stays as computed (it may be **Nein** for this job), but the hint tag is always set when the flag is raised, so the application is not overlooked for the other role. The note states that the recommendation refers to this job only.
- Flags are only evaluated when Claude returned a valid assessment; on `KI: manual review` no hint tags are set.

## Write-back to JOIN

Each assessed application gets exactly one note, exactly one `KI:` tag and zero or more `KI-Hinweis:` tags (one per raised flag); nothing else in JOIN is changed.

**Tags** (replace any previous `KI:` and `KI-Hinweis:` tags on re-run; keep all other tags)

| Tag | When |
| --- | --- |
| `KI: Ja` | Recommendation Ja |
| `KI: Unsicher` | Recommendation Unsicher |
| `KI: Nein` | Recommendation Nein |
| `KI: manual review` | No CV, no extractable text, Claude/JSON error after retries |
| `KI-Hinweis: <text>` | A scorecard flag is raised (text from the flag's `tag`); in addition to the `KI:` tag |

**Note** (candidate note via JOIN "Create a candidate note"; German, plain text)

```text
KI-Vorabeinschätzung (screening-v1, <model id>, <date>)
Empfehlung: Ja | Unsicher | Nein · Score: 78/100
Zusammenfassung: <summary>

Kriterien:
✔ B2B sales >= 3 years (MUST, x3): erfüllt – "<evidence>"
◐ Corporate wellbeing market (NICE, x2): teilweise – "<evidence>"
✘ ... : nicht erfüllt
? ... : nicht beurteilbar

Hinweise:
⚑ Weniger als 3 Jahre B2B-Vertrieb – "<evidence>"
  → Die Empfehlung bezieht sich nur auf diese Stelle.

Hinweis: Automatisch erstellte Empfehlung. Die Entscheidung trifft ein Mensch.
```

- The "Hinweise" block appears only if at least one flag is raised; the "→ … nur auf diese Stelle" line only for flags with `neverReject: true`.

- Notes must not contain the anonymised CV text or the raw prompt.
- Tag endpoint: verify in the JOIN API reference whether tags are set on the candidate or the application (third-party connectors list a candidate tag update).

## Reliability

The workflow must be safe to re-run at any time: no application is assessed twice unless explicitly requested, and no failure is silent.

- **Idempotency:** processing log (n8n Data table or Postgres) keyed by JOIN application id. Fields: application id, job id, status (`done` / `manual_review` / `error`), score, recommendation, prompt version, model id, input hash (SHA-256 of anonymised text + scorecard), timestamps. No CV text, no names.
- **Re-assessment:** only on demand (e.g. after a scorecard change) via a manual-trigger sub-workflow that takes a job id; the new note says "Neubewertung".
- **Retries:** JOIN and Anthropic calls retry 3x with exponential backoff on 429/5xx; respect `Retry-After`. Invalid JSON from Claude → one retry, then `KI: manual review`.
- **Rate limits:** process applications sequentially (batch size 1) or with a small concurrency (max. 3); check JOIN's documented rate limits.
- **Error alerting:** n8n error workflow sends a short alert (application id + step, no personal data) to Valentin by email or Teams.
- **Logging:** n8n execution data for this workflow must not be kept longer than 14 days (set "save execution data" accordingly), because executions contain CV text.
- **Cost:** one assessment is roughly a few thousand input tokens and < 1,000 output tokens, i.e. a few cents per application with a Sonnet-class model; set a monthly spend limit in the Anthropic console.

## Data protection & compliance

Until every gate below is checked, the workflow runs on dummy data only and stays switched off for live jobs.

- [ ] Data processing agreement (DPA/AVV) with Anthropic for the API key in use (Deep Care IT)
- [ ] DPA with JOIN (Valentin)
- [ ] Privacy notice in the JOIN application form mentions AI-assisted pre-screening and that a human decides (Valentin)
- [ ] Short data protection impact assessment (DPIA) for AI-assisted applicant screening (Valentin + data protection officer)
- [ ] Users who see `KI:` tags briefed on what the assessment can and cannot do (AI literacy, EU AI Act Art. 4)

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

- [ ] Every new test application gets exactly one note and one `KI:` tag within 20 minutes.
- [ ] Re-running the workflow creates no duplicate notes or tags.
- [ ] Scanned PDF and missing CV end as `KI: manual review`.
- [ ] Anonymisation tests: no name, email, phone, URL, address or date of birth in any text sent to Claude (checked in a debug run).
- [ ] Score and recommendation match a hand calculation for 3 sample CVs.
- [ ] A raised flag adds its `KI-Hinweis:` tag and note line without changing score or recommendation; a re-run replaces it.
- [ ] Changing a job's thresholds in the scorecard changes the recommendation of new assessments accordingly.
- [ ] Recommendation plausible for the 4 fits and 3 misfits (Valentin's review).
- [ ] No stage change, rejection or email is triggered in JOIN.
- [ ] Forced errors (wrong API key, JOIN 500) produce an alert and no partial write.
- [ ] Workflow exported as JSON and handed over with a short README (credentials needed, variables, how to add a scorecard).

## Open questions

- [ ] Is the JOIN API available during the Advanced trial? (Valentin, day 1 of trial)
- [ ] Exact endpoints for attachment download, screening answers and tags, and JOIN rate limits (developer, from the API reference)
- [ ] Does JOIN offer webhooks for new applications? If yes, replace polling (developer)
- [ ] Where does n8n store the processing log and scorecards: Data table or Postgres? (developer + IT)
- [ ] Alert channel: email or Teams? (Valentin)
- [ ] Which Claude model id and spend limit? (IT)
- [ ] Cover letter: scorecard criteria (e.g. travel) mention the "Anschreiben". If JOIN provides it as a separate attachment, should it be extracted, anonymised and sent like the CV? (developer checks the API in phase 3, Valentin decides)

## Sources

- [JOIN API reference – getting started](https://docs.join.com/reference/getting-started)
- [JOIN help – API documentation](https://help.join.com/join-api/api-documentation)
- [JOIN help – Automation tools (API token)](https://help.join.com/integrations/automation-tools)
- [JOIN integrations (read/write candidates, applications, stages)](https://join.com/en/features/integrations)
- [Truto – JOIN API tools (attachments, notes, tags)](https://truto.one/integrations/detail/join/)
- [Claude models overview](https://docs.claude.com/en/docs/about-claude/models)
