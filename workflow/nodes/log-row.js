// Node "Protokoll-Zeile": exactly the columns of the data table "KI-Screening Protokoll".
// No CV text, no names, no contact data (spec -> "Reliability"). Evidence quotes are anonymised.
const r = $json;
const num = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
return {
  json: {
    applicationId: num(r.applicationId),
    jobId: num(r.jobId),
    candidateId: num(r.candidateId),
    status: r.status,
    recommendation: r.recommendation || '',
    score: num(r.score),
    reason: r.reason || '',
    step: r.step || '',
    errorMessage: String(r.errorMessage || '').slice(0, 300),
    promptVersion: r.promptVersion || '',
    model: r.model || '',
    mode: r.mode || '',
    thinking: r.thinking || '',
    inputHash: r.inputHash || '',
    tokensIn: num(r.tokensIn) || 0,
    tokensOut: num(r.tokensOut) || 0,
    criteriaJson: r.criteriaJson || '',
    flagsJson: r.flagsJson || '',
    tagsJson: JSON.stringify(r.newTags || []),
    noteText: r.noteText || '',
    noteLength: (r.noteText || '').length,
    writeBack: Boolean(r.written),
    storedWrite: Boolean(r.storedWrite),
    noteId: num(r.noteId),
    attempts: num(r.attempts) || 1,
    processedAt: new Date().toISOString(),
  },
};
