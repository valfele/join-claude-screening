# JOIN API – findings (phase 3)

Checked on 2026-12-11 against the [JOIN API reference](https://docs.join.com/reference/getting-started) (v3, revision `2026-11-17`) and with read-only requests using Deep Care's company token (`scripts/join-probe.mjs`). This file contains endpoints and response **shapes** only, no real data. All example values are invented.

## Basics

| Item | Value |
| --- | --- |
| Base URL | `https://api.join.com/v3` |
| Auth | `Authorization: Bearer <company token>` (token from JOIN → Settings → Developer → API tokens) |
| Version header | `Join-Version: 2026-11-17` – **required** on every v3 request (missing → `400 missing_api_version`) |
| Response envelope | single record and lists under `data`; paginated lists add `nextCursor` (`null` = last page) |
| Pagination | `limit` 1–50 (default 10), `cursor` = previous `nextCursor` (opaque) |
| Rate limits | per token: 600 requests / 60 s **and** 100 requests / 10 s; `429 rate_limit_exceeded` with `Retry-After` (seconds); headers `X-RateLimit-*` |
| Errors | `{ "error": { "code", "message", "details?" } }`; branch on `error.code` |
| Retries | reads: exponential backoff, respect `Retry-After`; writes: on 5xx/timeout the outcome is uncertain → read before retrying |
| Webhooks | **none** in v3 (and none in v2) → polling, as planned |

Verified live: token valid on v3 and v2, rate-limit headers present (600 / 100).

## Endpoints the workflow needs

| Purpose | Endpoint | Status |
| --- | --- | --- |
| List jobs (ids, titles) | `GET /v3/jobs?limit=50` | ✔ verified live |
| List new applications | `GET /v3/applications?jobId=<id>&createdAfter=<ISO>&limit=50&cursor=…` | ✔ verified live (filters `jobId`, `createdAfter` work; oldest first) |
| Application details | `GET /v3/applications/{id}` – same shape as a list item | docs |
| Candidate (name, email, phone for anonymisation) | contained in the application (`candidate`) – no extra call needed | ✔ verified live |
| Screening answers | contained in the application (`screeningQuestions`) – no extra endpoint | ✔ verified live |
| CV download | `documents[].url` in the application: pre-signed Google Cloud Storage URL, **valid 1 hour**, plain GET **without** the JOIN token (never send the token to the storage host); re-read the application for a fresh URL | ✔ host verified live, download not tested (no real files downloaded) |
| Create candidate note | `POST /v3/candidates/{candidateId}/notes` body `{ "content": "<text>" }` → `201` | docs only (write – tested in phase 5 on the test job) |
| Set tags | v3: not available. v2: `PUT https://api.join.com/v2/applications/{id}/tags` – see "Tags" below | docs only (write – tested in phase 5) |

Endpoints the workflow must **never** call (change stages, reject, delete, email): `PUT /v3/applications/{id}/stage`, `POST /v3/applications/{id}/reject`, `…/unreject`, `DELETE /v3/candidates/{id}`, `DELETE /v3/candidates/{id}/notes/{noteId}`, `POST /v3/applications`, `POST /v3/interviews`, `PATCH /v3/jobs/{id}`.

## Response shapes

### Application (`GET /v3/applications` → `data[]`)

```json
{
  "id": 998877,
  "jobId": 4321,
  "externalId": null,
  "candidate": {
    "id": 7788,
    "firstName": "Erika",
    "lastName": "Beispiel",
    "email": "erika@example.com",
    "phoneNumber": "+49 30 23125000",
    "countryCode": "DE",
    "professionalLinks": [{ "type": "LINKEDIN", "url": "https://www.linkedin.com/in/example" }],
    "tags": ["Beispiel-Tag"],
    "consent": { "status": "PENDING", "requestedAt": "2026-12-01T09:00:00.000Z", "updatedAt": null }
  },
  "status": "ACTIVE",
  "currentStage": { "id": 501, "name": "Application review", "type": "APPLICATION_REVIEW", "order": 2 },
  "documents": [
    { "type": "CV", "name": "lebenslauf.pdf", "url": "https://storage.googleapis.com/…" },
    { "type": "COVER_LETTER", "name": "anschreiben.pdf", "url": "https://storage.googleapis.com/…" }
  ],
  "screeningQuestions": [
    { "question": "Wie gut sprichst du Englisch?", "type": "SINGLE_CHOICE", "answer": null, "selectedOptions": ["Fließend (C1)"], "file": null, "isSkipped": false },
    { "question": "Bist du bereit, regelmäßig zu Kunden zu reisen?", "type": "BOOLEAN", "answer": "true", "selectedOptions": null, "file": null, "isSkipped": false }
  ],
  "source": { "id": 12, "name": "JOIN" },
  "createdAt": "2026-12-09T09:05:23.860Z",
  "updatedAt": "2026-12-09T09:05:23.860Z"
}
```

- `status`: `ACTIVE` | `REJECTED` (incl. withdrawn) | `HIRED`.
- `currentStage.type`: `APPLIED` | `APPLICATION_REVIEW` | `INTERVIEW` | `OFFER` | `HIRED`. Applications rejected by a knockout question stay in `APPLIED` with status `REJECTED`.
- `documents[].type`: `CV`, `COVER_LETTER`, `PORTFOLIO`, `LETTER_OF_RECOMMENDATION`, `DIPLOMA`, `VISA`.
- `screeningQuestions[].type`: `TEXT`, `BOOLEAN`, `INTEGER`, `DATE` → `answer`; `SINGLE_CHOICE`, `MULTI_CHOICE` → `selectedOptions`; `FILE` → `file`. Only the recruiter's own questions are returned, not JOIN's built-in ones.
- `candidate.professionalLinks` and `candidate.countryCode` are personal data too → not sent to Claude.

### Note (`POST /v3/candidates/{candidateId}/notes` → `201`)

```json
{ "data": { "id": 5521, "content": "…", "isPrivate": false, "replies": [], "createdAt": "2026-12-11T09:00:00.000Z", "updatedAt": "2026-12-11T09:00:00.000Z" } }
```

- Notes belong to the **candidate**, not to the application, and are visible company-wide without an author.
- Max. **2,500 characters**; notes **cannot be edited**; max. **50 notes** per candidate (`note_limit_reached`).

## What we saw in Deep Care's account (counts only)

- 2 jobs online: `17023993` "Senior Sales Manager (m/w/d)", `17024391` "Sales Manager (m/w/d)". **No test job yet.**
- 21 applications (10 + 11), created 2026-12-09 to 2026-12-11; all with a CV, all CVs PDF; 2 with a cover letter.
- 2 of 19 candidates applied to **both** jobs.
- No candidate has tags yet.
- Screening questions exist in two wordings ("Sie" and "du") because the form was changed; the English question also exists in a misspelt variant ("sprichtst"). The workflow passes all answered questions to Claude, so this is harmless.

## Tags – the API does not support what the spec assumes

- **v3:** tags are read-only (`candidate.tags`). The only way to set tags is while *creating* an application – not usable.
- **v2:** `PUT https://api.join.com/v2/applications/{id}/tags` with `{ "tags": ["…"] }` (auth header: plain token, no `Bearer`). Despite the path, reading v2 applications shows tags only on the **candidate** (no application-level `tags` field), so it most likely sets the candidate's tags and replaces the whole list (PUT). Not tested (write).
- v2 is still served and the company token works there (verified with a read), but v3 is the current version and v2 may be retired; no sunset date is announced in the docs.
- Because tags sit on the candidate, a person who applied to both jobs would get `KI:` tags from both assessments – the spec rule "exactly one `KI:` tag, replace previous" would then overwrite the other job's result.

**Decision (Valentin, 2026-12-11):** use the v2 tag endpoint with a job label in the tag (`KI Senior: Ja`, `KI Sales: Unsicher`); each assessment replaces only its own job's tags. If v2 is retired, only the note is written. See spec → "Write-back to JOIN".

## Other consequences for the spec (all decided 2026-12-11 and in the spec)

1. **Note length:** with 11–13 criteria and evidence up to 300 characters, a note can exceed the 2,500-character limit → evidence in the note must be shortened (the full evidence stays in the processing log).
2. **Note per candidate:** a candidate with two applications gets two notes on the same profile → the note must name the job.
3. **Cover letter:** available as a separate document (`COVER_LETTER`) in the same application response, no extra call needed.
4. **Polling:** no webhooks; poll with `createdAfter` = last successful run (minus a small overlap) and skip ids already in the processing log.
