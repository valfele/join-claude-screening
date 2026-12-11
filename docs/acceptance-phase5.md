# Acceptance test – phase 5 (write-back on the test job)

Run on 2026-12-11 on JOIN test job `17032379` "Test Sales Manager (m/w/d)" with 11 fictional applications (10 from `tests/fixtures`, 1 added by hand with a `.txt` CV). Settings: `WRITE_BACK=true`, `CLAUDE_MODE=live`, model `claude-sonnet-5-5`, prompt `screening-v2`, `CLAUDE_THINKING=medium`, `JOIN_JOB_IDS=17032379` only. Check script: `node scripts/check-join-results.mjs` (read-only; ids, tags and counts only).

| Acceptance criterion (spec) | Result |
| --- | --- |
| Every new test application gets exactly one note and one `KI <label>:` tag | ✅ 11/11 after the first run (first 1 application alone, then the other 10) |
| By the next scheduled run (changed 2026-12-11: every 2nd hour 08–16, Mon–Fri) | ⏳ schedule switched on 2026-12-11 (test jobs only); check with the next new application |
| Re-running creates no duplicate notes or tags | ✅ re-run: "new: 0", notes and tags unchanged |
| Scanned PDF ends as manual review; no CV → nothing written (changed 2026-12-11) | ✅ scanned PDF (and the `.txt` CV: "format not supported") · no CV: covered by unit test only (JOIN requires a CV, so no such test application exists) |
| No name, email, phone, URL, address or date of birth in any text sent to Claude | ✅ checked on the execution data of the dry run (9 requests) + unit tests for all 10 fixtures |
| Score and recommendation match a hand calculation for 3 CVs | ✅ see below |
| A raised flag adds its `KI-Hinweis:` tag and note line without changing score/recommendation; a re-run replaces it | ✅ fixture 02 ("Head of New Business"): `KI-Hinweis: Test – Führungserfahrung` + recommendation Nein stays; after re-assessment still exactly one hint tag |
| A candidate who applied to two jobs keeps one `KI <label>:` tag per job | ⚠️ not testable end-to-end: a second application of an existing candidate created via API has a CV that JOIN never serves (404); a CV uploaded by hand in the JOIN UI is not visible in the API. Workflow behaved correctly (status `error`, nothing written, job-1 tags untouched, Teams alert). Tag logic covered by unit tests (`mergeTags`). Test application 56434250 set to `skipped` by hand to stop alerts. **Watch in phase 6:** real candidates applying to two jobs via the JOIN form. |
| Every note ≤ 2,500 characters | ✅ longest 1,484 |
| Changing a job's thresholds changes the recommendation of new assessments | ✅ `yes` set to 101 → fixture 01 (score 100) Ja → Unsicher after re-assessment; reset to 70/40 |
| Recommendation plausible for the 4 fits and 3 misfits | 👀 Valentin's review (see notes in JOIN). Misfits 3/3 Nein. Fits: 01 Ja; 03/04 Unsicher only because "Deutsch verhandlungssicher" is not stated in the CV (the form's German question would answer it – API-created test applications have no answers); 02 Nein is correct (German B2, the fixture was mislabelled) |
| No stage change, rejection or email | ✅ all 11 still `ACTIVE` / `APPLICATION_REVIEW`; the workflow contains no such endpoint (unit test) |
| Forced error produces an alert (Teams, added 2026-12-11) and no partial write | ✅ no partial write: unknown model id → status `error` (step `claude_api`, HTTP 404) in the log, no note, tags unchanged; next run with the right model assessed it normally · ⏳ alert: channel (email or Teams) still open · JOIN 500 not forced |
| Workflow exported as JSON + README | ✅ `workflow/screening.json` (built from the repo); handover README in phase 7 |

## Hand calculation (test scorecard: MUST b2b ×3, MUST German ×1, NICE SaaS ×2, NICE market ×2, NICE region ×1 → total weight 9)

| Application | Ratings | Score by hand | Rule | Workflow |
| --- | --- | --- | --- | --- |
| 56431328 (fixture 03) | b2b met, German not assessable, SaaS met, market met, region not met | (3 + 0 + 2 + 2 + 0) / 9 = 77.8 → **78** | MUST not assessable → **Unsicher** | 78, Unsicher ✅ |
| 56431331 (fixture 06) | b2b partial, rest not met / not assessable | (3 × 0.5) / 9 = 16.7 → **17** | MUST not assessable → **Unsicher** | 17, Unsicher ✅ |
| 56431332 (fixture 08) | b2b not met, rest not assessable | 0 / 9 = **0** | MUST not met → **Nein** | 0, Nein ✅ |

## Re-assessment (implementation note)

The spec describes a manual-trigger sub-workflow per job id. Implemented more simply: set `status` of a row in the data table "KI-Screening Protokoll" to `reassess` (n8n UI), or run `npm run screening -- --reassess-job <jobId>` / `--reassess-app <applicationId>`. The next run assesses those applications again: new note "KI-Vorabeinschätzung – Neubewertung", the job's `KI` and hint tags are replaced, the old note stays.

## Cost of phase 5

19 Claude calls, ~87,300 input / ~10,400 output tokens ≈ $0.28 (Sonnet 5.5: $2 / $10 per million tokens).

## Error alert (Teams, 2026-12-11)

- Test message via `node scripts/test-teams.mjs` → HTTP 202.
- Run with an application in error (Test II, CV download 404) → node "Fehlermeldung an Teams" sent 1 message (execution 17).
- Error workflow (run aborts as a whole) is published and set as error workflow; not forced yet (n8n only triggers it for scheduled runs).
