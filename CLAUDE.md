# Impfbuch – Hinweise für Claude

## Kommunikation
- Antworte immer auf **Deutsch**.
- Der Nutzer ist kein Entwickler: **Erkläre jeden Schritt in einfachen Worten** – was du tust, warum, und was dabei herauskam.

## Projekt
- iPhone-Web-App (PWA) ohne Build-Schritt: `index.html`, `css/`, `js/`, `sw.js`, `manifest.webmanifest`, `icons/`.
- Zweite App **Arztrechnungen** im Ordner `rechnungen/` (eigener `sw.js` mit eigener `VERSION`, eigene Tests `tests/rechnungen.test.js`). Siehe Abschnitt unten.
- Impfbuch-Google-Drive-Abgleich: `js/sync.js` (enthält auch das Apps-Skript, das der Nutzer in seinem Google-Konto bereitstellt; Tests mit nachgebautem Google in `tests/gas-mock.js`). Ändert sich das Skript, `SCRIPT_VERSION` erhöhen und dem Nutzer sagen, dass er es neu bereitstellen muss.
- Arztrechnungen speichern optional in Google Drive über das Apps-Skript `rechnungen/drive/skript.txt` (Abgleich: `rechnungen/js/sync.js`, `drive.js`). Ändert sich das Skript, muss der Nutzer es in script.google.com neu einfügen und eine **neue Version bereitstellen** – darauf hinweisen.
- Medizinische Logik: `js/data.js` (Impfstoffe, Länder), `js/rules.js` (STIKO-Regeln, Reise-Check), `js/search.js` (Namenssuche).
- Tests: `npm test` (Node 22) – vor jedem Push ausführen.
- Wenn sich App-Dateien ändern, in `sw.js` die Konstante `VERSION` erhöhen, damit das iPhone die neue Version lädt (bei der Rechnungs-App: `rechnungen/sw.js`).
- Veröffentlichung: Push auf `main` → GitHub Actions (`.github/workflows/pages.yml`) → https://nockchlhas.github.io/Impfbuch/
- Der Nutzer hat erlaubt, Änderungen direkt nach `main` zu pushen.

## Fehler
- Bei Fehlermeldungen von GitHub (Mails über fehlgeschlagene Läufe): Skill `/fehler-beheben` verwenden.
- GitHub-Zugriff nur über `gh api` (REST); die alten GitHub-MCP-Werkzeuge gibt es nicht mehr.

## Impfpass-Fotos auslesen
Wenn der Nutzer Fotos seines Impfpasses schickt: alle Impfungen auslesen und einen Import-Code als **ein** JSON-Codeblock ausgeben, den er in der App unter *Impfpass → Impfpass scannen lassen* einfügt (Parser: `js/importer.js`).

```json
{"impfbuch":"import","vaccinations":[
  {"date":"05.12.2016","name":"Boostrix Polio","batch":"AC52B123","doctor":"Dr. Meier"}
]}
```
- `date` als TT.MM.JJJJ; `name` = Handelsname vom Aufkleber (wird über `js/search.js` erkannt). Ohne Aufkleber stattdessen `"diseases":["tetanus",…]` mit IDs aus `js/data.js` angeben.
- `batch` (Chargen-Nr.), `doctor` (Arzt/Stempel), `note` optional.
- Unleserliches nicht raten: im Chat auflisten, was unsicher ist, und den Nutzer bitten, es zu prüfen.
- Vor dem Code kurz als Tabelle zeigen, was erkannt wurde.

## Arztrechnungen: Belege im Chat auslesen
Der Nutzer ist Beamter (Beihilfe + private Krankenversicherung, Beihilfe-Satz 50 %). Wenn er Fotos/PDFs von Arztrechnungen oder Bescheiden schickt: auslesen und einen Import-Code als **ein** JSON-Codeblock ausgeben, den er in der App unter *Mehr → Import-Code einfügen* einsetzt (Parser: `rechnungen/js/importer.js`).

```json
{"arztrechnungen":"import",
 "invoices":[{"provider":"Hausarzt","number":"555123/001612","date":"02.12.2026","amount":"25,64","note":""}],
 "notices":[{"type":"bh","date":"10.12.2026","number":"2026-0815",
   "items":[{"invoice":"555123/001612","refund":"12,82"},{"invoice":"44512","invoiceDate":"25.11.2026","invoiceAmount":"170,40","refund":"80,00","done":true}]}]}
```
- `provider` = Kategorie wie in seiner Liste (Hausarzt, Zahnarzt, Kieferorthopäde, Labor, Rückenzentrum, Medikamente, Orthopäde, Augenarzt, Hautarzt, Kardiologe, Lungenarzt, Magenarzt, Krankengymnastik, Massage, Sanitätshaus, Kernspinzentrum, Sonstiges) – nicht der Arztname.
- `amount` = Endbetrag der Rechnung; Datum TT.MM.JJJJ; Beträge mit Komma.
- Bescheide: `type` = `bh` (Beihilfe) oder `pkv`; je Rechnung `refund` = tatsächlich erstatteter Betrag (Teilerstattung so eintragen). Zuordnung über `invoice` (Rechnungsnummer), sonst `invoiceDate` + `invoiceAmount`. `done:false`, wenn noch etwas nachkommt.
- Unleserliches nicht raten, im Chat auflisten. Vor dem Code kurz als Tabelle zeigen, was erkannt wurde.
- **Datenschutz:** Das Repository ist öffentlich – niemals Rechnungen, Bescheide, Excel-Daten oder Import-Dateien des Nutzers committen.
