// Node "Tag-Fehler": the note exists, but the tags could not be set (note id is logged, so it is not created twice).
const r = $('Ergebnis bauen').item.json;
const msg = String(($json.error && ($json.error.message || $json.error)) || $json.message || 'unbekannt').slice(0, 200);
return { json: { ...r, status: 'error', step: 'join_tags', errorMessage: msg, written: false, noteId: r.skipNote ? r.noteId : $('JOIN: Notiz anlegen').item.json.data.id } };
