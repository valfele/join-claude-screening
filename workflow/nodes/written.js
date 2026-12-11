// Node "Geschrieben": note and tags are in JOIN.
const r = $('Ergebnis bauen').item.json;
const noteId = r.skipNote ? r.noteId : $('JOIN: Notiz anlegen').item.json.data.id;
return { json: { ...r, written: true, noteId } };
