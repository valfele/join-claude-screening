// Node "Notiz-Fehler": the note could not be created -> nothing was written to JOIN.
const r = $('Ergebnis bauen').item.json;
const msg = String(($json.error && ($json.error.message || $json.error)) || $json.message || 'unbekannt').slice(0, 200);
return { json: { ...r, status: 'error', step: 'join_note', errorMessage: msg, written: false } };
