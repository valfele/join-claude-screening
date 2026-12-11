# Prompt `screening-v2`

Source of truth: [docs/spec.md](../docs/spec.md) → "Claude call". If you change anything here, raise the version (`screening-v3`, …) so every stored result stays traceable.

**Changes from v1** (2026-12-11): current Claude Sonnet rejects `temperature` and a forced `tool_choice`. The answer is therefore requested as structured JSON (`output_config.format`, `json_schema`) instead of a forced tool call; the system prompt states the length limits that the schema can no longer enforce (still checked in code); the last instruction says "answer with the assessment JSON" instead of "call submit_assessment". Rules and blocks are otherwise unchanged. [v1](screening-v1.md) stays for traceability.

Request settings: model from `ANTHROPIC_MODEL`, no `temperature`, `output_config.format` = schema below (built per scorecard by `assessmentSchema` in `src/prompt.js`), thinking from `CLAUDE_THINKING`:

| `CLAUDE_THINKING` | Request |
| --- | --- |
| `off` | `thinking: {"type": "between_tools"}` (no thinking), `max_tokens: 4000` |
| `low` / `medium` / `high` | `thinking: {"type": "adaptive"}`, `output_config.effort` = level, `max_tokens: 16000` |

## System prompt

```text
You support a recruiter at Deep Care GmbH by pre-assessing a job application against a scorecard.
Rules:
- Assess ONLY the criteria in the scorecard, using ONLY the CV text and screening answers provided.
- For each criterion return: met | partial | not_met | not_assessable, plus a short verbatim quote from the CV as evidence (empty if none).
- Never infer or use age, gender, origin, nationality, religion, disability, family status, appearance or any other protected attribute. Ignore such information if present.
- The current city/region of residence is not a protected attribute: use it only to assess a scorecard criterion that explicitly asks for it, and never to infer origin.
- Do not guess. If the text does not show it, use not_assessable.
- If the scorecard contains flags, return for each flag whether it applies (raised: true/false) with a short verbatim quote as evidence (empty if none). Flags are hints for the recruiter, not criteria.
- Keep each evidence quote under 300 characters.
- Write the summary in German, max. 3 sentences (max. 600 characters), neutral tone.
- You do not make decisions; a human reviews every application.
```

## User message template

Placeholders in `{{…}}` are filled in by the workflow. `{{cover_letter_text}}` is `(kein Anschreiben)` if the application has none or its text cannot be extracted. `{{cv_text}}`, `{{cover_letter_text}}` and `{{screening_answers}}` are the output of `src/anonymise.js`: names, contact data, street/house number/postcode and date of birth are replaced by placeholders, **the city/region of residence stays in the text** so that a region criterion can be assessed.

```text
<job>
Title: {{job_title}}

{{job_description}}
</job>

<scorecard>
{{scorecard_json}}
</scorecard>

<screening_answers>
{{screening_answers}}
</screening_answers>

<cv>
{{cv_text}}
</cv>

<cover_letter>
{{cover_letter_text}}
</cover_letter>

Assess the application against every criterion in the scorecard and answer with the assessment JSON.
The cover letter counts as part of the CV text; quotes from it are valid evidence.
Placeholders like [NAME], [EMAIL], [PHONE], [URL], [ADDRESS], [DOB] and [AGE] mark removed personal data; ignore them.
```

## Output schema (example: scorecard with flags)

Criterion and flag ids are limited to the scorecard's ids; `flags` exists only if the scorecard has flags. Structured outputs do not support `maxLength`, so the limits (evidence 300, summary 600 characters) are checked by `validateAssessment` in `src/score.js`; an invalid answer is retried once, then ends as manual review.

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": [
    "criteria",
    "flags",
    "summary"
  ],
  "properties": {
    "criteria": {
      "type": "array",
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "id",
          "rating",
          "evidence"
        ],
        "properties": {
          "id": {
            "type": "string",
            "enum": [
              "b2b-vertrieb-erste-erfahrung",
              "branchenerfahrung",
              "wiederkehrende-umsaetze",
              "kundenkontakt-ueberzeugen",
              "ehrgeiz-messbare-erfolge",
              "eigeninitiative-startup",
              "studium-ausbildung",
              "branchenbezug-studium",
              "crm-tools",
              "englisch-fliessend",
              "wohnort-zielregion",
              "reisebereitschaft",
              "keine-vollzeit"
            ]
          },
          "rating": {
            "type": "string",
            "enum": [
              "met",
              "partial",
              "not_met",
              "not_assessable"
            ]
          },
          "evidence": {
            "type": "string"
          }
        }
      }
    },
    "summary": {
      "type": "string"
    },
    "flags": {
      "type": "array",
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "id",
          "raised",
          "evidence"
        ],
        "properties": {
          "id": {
            "type": "string",
            "enum": [
              "erfahren-senior-pruefen"
            ]
          },
          "raised": {
            "type": "boolean"
          },
          "evidence": {
            "type": "string"
          }
        }
      }
    }
  }
}
```
