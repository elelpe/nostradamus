# Nostradamus online stellen

Drei private Konten sind nötig. Lege sie selbst an; Claude führt dich bei jedem Schritt und trägt ein, was in Dateien gehört.

**Wichtig zu den Schlüsseln**

| Schlüssel | Geheim? | Wohin |
|---|---|---|
| Supabase-Projektadresse | nein | `js/config.js` und GitHub-Geheimnis `SUPABASE_URL` |
| Supabase, öffentlicher Schlüssel (publishable / anon) | nein | `js/config.js` |
| Supabase, Dienstschlüssel (secret / service_role) | **ja** | nur GitHub-Geheimnis `SUPABASE_SERVICE_KEY` |
| Claude-Schlüssel | **ja** | nur GitHub-Geheimnis `ANTHROPIC_API_KEY` |

Die beiden geheimen Schlüssel kommen nie in eine Datei, nie in den Chat und nie auf diesen Rechner. Du kopierst sie direkt von der einen Webseite in die andere.

## 1. Supabase: Datenbank

1. Auf supabase.com ein Konto anlegen und ein neues Projekt erstellen (Region in Europa, zum Beispiel Frankfurt).
2. Im Projekt den SQL-Editor öffnen, den gesamten Inhalt von `supabase/schema.sql` einfügen und ausführen. Es darf kein Fehler erscheinen.
3. In den Projekteinstellungen unter „API“ stehen die Projektadresse und die Schlüssel. Projektadresse und öffentlichen Schlüssel an Claude geben; sie kommen in `js/config.js`.

## 2. Claude Console: Zugang für die KI

1. Auf platform.claude.com ein Konto anlegen (getrennt von einem Claude-Abo).
2. Guthaben aufladen (mindestens 5 Dollar) und eine monatliche Ausgabengrenze setzen, zum Beispiel 10 Dollar.
3. Einen API-Schlüssel erstellen und für Schritt 3 bereithalten.

## 3. GitHub: Seite und täglicher KI-Lauf

1. Auf github.com ein Konto anlegen und ein neues, öffentliches Repository erstellen.
2. Den Inhalt dieses Ordners hochladen, ohne `node_modules`.
3. Unter Settings › Secrets and variables › Actions drei Geheimnisse anlegen: `ANTHROPIC_API_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`.
4. Unter Settings › Pages die Veröffentlichung aus dem Hauptzweig einschalten. Danach ist das Spiel unter der angezeigten Adresse erreichbar.
5. Unter Actions › Orakel › „Run workflow“ zuerst `probe` wählen. Der Lauf zeigt Beispiel-Weissagungen und die Kosten an, speichert aber nichts. Sind sie brauchbar, den Lauf mit `alles` starten; danach läuft er täglich von selbst.

## Was danach von selbst geschieht

- Täglich früh am Morgen erzeugt die KI den Pool für anstehende Runden (Woche: ab zwei Tage vor Beginn, Monat: vier, Jahr: zehn) und wertet Ereignisse aus, deren Stichtag vorbei ist.
- Ausgewertet werden nur Ereignisse, die mindestens eine Gruppe gezogen hat. Ohne Beleg aus der Websuche wird nach drei weiteren Tagen annulliert.
- Jeder Lauf schreibt am Ende seinen Verbrauch ins Protokoll (Aufrufe, Suchen, ungefähre Kosten).
- GitHub schaltet den Zeitplan ab, wenn 60 Tage lang nichts am Repository geändert wurde. Dann unter Actions wieder einschalten.

## Zum Ausprobieren ohne Konten

`npm install`, dann `npm run testserver` und http://127.0.0.1:8790 öffnen: die Spielseite mit einer Testdatenbank im Arbeitsspeicher. `npm test` prüft Spielregeln, Datenbank-Regeln und den KI-Lauf.
