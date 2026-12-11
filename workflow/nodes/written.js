// Node "Geschrieben": note and tags are in JOIN.
return { json: { ...$('Ergebnis bauen').item.json, written: true, noteId: $('JOIN: Notiz anlegen').item.json.data.id } };
