# B&B QuartierTeam Service-App: Konzept V3 (vereinfacht)

Stand: 2. Dezember 2026. Diese Fassung ersetzt die Abläufe aus V1/V2 (`docs/archiv/`). Architektur, Hosting und Sicherheitsgrundsätze aus V2 bleiben unverändert; geändert sind Bedienung, Statusmodell und Konfigurierbarkeit.

**Leitgedanke:** Weniger Klicks, weniger Unterseiten. Bewohner melden in einem Schritt, Quartiermeister arbeiten eine Aufgabenliste ab und drücken „Erledigt“ oder „Nicht möglich“. Blau-Weiß bleibt.

## 1. Was sich geändert hat (Übersicht)

| Thema | Vorher (V2) | Jetzt (V3) |
|---|---|---|
| Wording | „Defekt melden“ | „Mangel melden“ |
| Objektwahl Bewohner | Dropdown | entfällt, das Haus steht allein durch den QR-Code fest |
| Kategorien | fest im Code | Tabelle `ticket_categories`, im Admin pflegbar; neu: **Reinigung**, **Reparaturanfrage** (Prüfung, ob Fachfirma nötig) |
| Übersicht für Bewohner | nur eigener Status per Schlüssel | zusätzlich anonyme Liste **Offene Mängel** und **Historie** des Hauses |
| Status | 8 Stufen für Meldungen, 5 für Aufgaben | **offen → erledigt \| nicht möglich**, überall gleich |
| Meldungen für Mitarbeitende | eigene Seite „Meldungen“ | entfällt. Jede Meldung erzeugt automatisch eine **Aufgabe** |
| Aufgaben-Aktionen | Statusmenü | zwei Buttons: **Erledigt**, **Nicht möglich** (Kommentar Pflicht) |
| Leistung erfassen | Freitext, Objekt wählen | **Leistungskatalog** mit Vorgabezeiten, Objekt vorbelegt, **Foto Pflicht** |
| Routinen | nur als Feld | wöchentliche Routinen erzeugen Aufgaben automatisch |
| Abwesenheit | nicht vorgesehen | Urlaub/Krank selbst eintragen, Admin sieht Ersatzbedarf |
| Arbeitszeitkonto | nicht vorgesehen | Soll/Ist, Kappung ±10 h mit Ampel, Ausgleich binnen 12 Monaten |
| WhatsApp | nicht vorgesehen | Eingang per Webhook (Konzept, siehe `02_WHATSAPP_UND_DATENSCHUTZ.md`) |
| Konfiguration | teils im Code | Objekte, Zuordnungen, Kategorien, Katalog, Sollzeit, Grenzen im Admin-Bereich |

## 2. Bewohner-Seite (Zugang per QR-Code)

Ein Seitenaufruf, drei Bereiche, keine Unterseiten:

1. **Mangel melden.** Kategorie, kurze Beschreibung, optional Foto und Kontakt. Kein Objekt-Dropdown: Das Objekt kommt aus dem QR-Token (`GET /public/qr/{token}`), die API nimmt keinen Parameter entgegen, der es ändern könnte. Bei Kategorie „Reparaturanfrage“ erscheint der Hinweis „Wir prüfen, ob eine Fachfirma benötigt wird“.
2. **Offene Mängel.** Liste der aktuell offenen Meldungen des Hauses, damit nicht doppelt gemeldet wird.
3. **Historie.** Erledigte und nicht mögliche Meldungen der letzten 12 Monate.

Nach dem Absenden erscheint der **Statusschlüssel** (einmalig, kopierbar). Damit lässt sich der eigene Stand ohne Konto abrufen.

### Datenschutz der öffentlichen Liste
Wer den QR-Code scannen kann, sieht die Liste. Deshalb zeigt sie **nur** Kategorie, Bereich (z. B. „Treppenhaus“), Status und Datum, optional eine von uns geschriebene Kurzfassung. **Nie** den Text des Meldenden, Namen, Kontakte, Fotos oder Uhrzeiten. Kategorien wie „Beschwerde“ erscheinen gar nicht (`public_listed = false`). Eine Notbremse `hide_from_public` blendet einzelne Einträge aus. Datenbankfunktion: `public_issue_list`.

## 3. Quartiermeister-Seite

Eigener, persönlicher Login je Mitarbeitenden (kein Sammelkonto; Bearbeiter und Zeiten sind personenbezogen).

**Navigation:** Aufgaben · Leistung erfassen · Mein Konto (Dashboard mit Zeitkonto) · Abwesenheit. Die frühere Seite „Meldungen“ ist entfallen.

### Aufgaben
- Filter nach **Objekt** und **Zuständigem**, Standard „Meine“.
- Zuweisung direkt an der Aufgabe (Auswahl nur unter Personen mit Zugriff auf das Objekt).
- Pro Aufgabe zwei Hauptbuttons:
  - **Erledigt**: führt in „Leistung erfassen“ (Katalog, Foto). Ohne Foto lässt sich die Leistung nicht abschließen (Datenbank erzwingt es, `BB005`).
  - **Nicht möglich**: Kommentar ist **Pflicht** (mind. 3 Zeichen; zusätzlich als DB-Constraint). Entscheidung: Pflicht statt optional, damit die Einsatzleitung weiß, warum.
- Das zugehörige Ticket zieht automatisch mit (Trigger `tasks_sync_ticket`). Dadurch sieht der Bewohner den Stand in der Historie.
- Statusfolge: `offen → erledigt | nicht_moeglich`. Wiedereröffnen nur mit Begründung.

### Leistung erfassen
- Objekt ist vorausgewählt (Zuordnung des Mitarbeitenden); bei mehreren Objekten Auswahl nur unter den eigenen.
- **Leistungskatalog** statt Freitext: antippen, Vorgabezeit wird übernommen und lässt sich anpassen; Abweichung zur Vorgabe bleibt gespeichert (`catalog_default_min`).
- **Pflichtfoto:** mindestens ein Foto. Der Browser verkleinert vor dem Upload, der Server prüft den Typ am Inhalt, entfernt Metadaten (GPS) und verkleinert erneut.
- Zeiterfassung gilt für Einzelaufgaben und **wöchentliche Routinen**. Routinen (`routine_templates`: Objekt, Leistung, Wochentag, Zuständiger) erzeugen jeden Montag die Aufgaben der Woche (`generate_routine_tasks`, mehrfaches Ausführen ist unschädlich).
- Erfasste Zeit ist nicht automatisch abrechenbar. Die Bewertung setzt die Administration (unverändert zu V2).

### Abwesenheit
Mitarbeitende tragen **Urlaub** oder **Krank** selbst ein (Zeitraum, höchstens 60 Tage am Stück, keine Überschneidung). Die Antwort nennt, wie viele offene Aufgaben im Zeitraum betroffen sind. Die Administration sieht unter „Ersatzbedarf“ Aufgaben, deren Zuständige abwesend sind (`tasks_needing_cover`).
Bei **Krankheit wird kein Text gespeichert**, weder Grund noch Diagnose (Gesundheitsdaten, Art. 9 DSGVO).

## 4. Mitarbeiter-Dashboard und Arbeitszeitkonto

Das Dashboard zeigt zuerst die **erledigten Aufgaben** (`GET /me/completed-tasks`), darunter das Arbeitszeitkonto.

### Fachregeln (getestet in `src/timeAccount.ts`)
1. **Differenz je Monat** = geleistete Zeit + Gutschrift für Urlaub/Krank + manuelle Buchungen − monatliche Sollzeit.
   - Sollzeit: individuell je Mitarbeitendem (`employment_terms`, gültig ab Datum).
   - Gutschrift: je Abwesenheits-Werktag (Mo–Fr) der Tagessatz = Sollzeit ÷ Werktage des Monats. Abschaltbar (`absence_credits_target`).
2. **Konto** = Summe der **abgeschlossenen** Monate. Der laufende Monat wird nur als Vorschau gezeigt, weil das Soll noch nicht erreichbar ist.
3. **Kappung / Ampel** (Grenzen ±600 Minuten, im Admin änderbar):
   - **Grün:** unter 80 % der Grenze (unter 8 h).
   - **Gelb:** ab 80 % („Annäherung“, ab 8 h).
   - **Rot:** Grenze erreicht oder überschritten (ab 10 h). Eine Überschreitung wird **nicht abgeschnitten oder gelöscht**, sondern rot markiert und der Administration gezeigt, damit Zeit nicht stillschweigend verfällt.
4. **Ausgleich binnen 12 Monaten:** Gegenläufige Monate gleichen die **ältesten offenen** Beträge zuerst aus (FIFO). Der älteste noch offene Betrag bestimmt die **Frist** = Ende seines Monats + 12 Monate. Anzeige: Datum, verbleibende Tage, Zustand `ok` / `bald` (unter 60 Tage) / `überfällig`. Gleiche Anzeige für die Administration (`GET /admin/time-accounts`).
5. Manuelle Buchungen (Auszahlung, Freizeitausgleich, Korrektur) nur durch die Administration, immer mit Begründung, protokolliert.

### Bewusste Vereinfachungen (bitte rechtlich/arbeitsvertraglich prüfen)
- **Feiertage** sind in der Werktage-Rechnung nicht berücksichtigt. Soll-Anpassung bei Feiertagen läuft vorerst über die Monatssollzeit oder eine Buchung.
- Wechselt die Sollzeit mitten im Monat, gilt der zum Monatsende gültige Wert.
- Die Auslegung von „Ausgleich innerhalb von 12 Monaten“ als FIFO ist eine Entscheidung dieser Fassung. Bitte mit Geschäftsführung/Steuerberatung abstimmen. Das Arbeitszeitkonto ist Beschäftigtendaten-Verarbeitung (B&B ist hier Verantwortlicher, nicht Auftragsverarbeiter) und nur für die betroffene Person und die Administration sichtbar. Verwalter, Eigentümer und Beiräte sehen es nie (Datenbank-Regel `BB006`).
- Mindestlohn-/Arbeitszeitgesetz-Fragen (Dokumentationspflichten, Ruhezeiten) sind nicht Teil dieses Moduls.

## 5. Administration: alles konfigurierbar

Keine fest eingebauten Werte. Im Admin-Bereich pflegbar:

| Bereich | Endpunkte |
|---|---|
| Nutzer anlegen/ändern/deaktivieren (Mitarbeiter, Verwalter, Eigentümer, Beiräte) | `/admin/users` |
| Objekt-Zuordnung, Rechte für Fotos/Zeiten bei Externen | `/admin/users/{id}/properties` |
| Individuelle Sollarbeitszeit je Mitarbeitendem | `/admin/users/{id}/target` |
| Objekte, QR-Codes (erzeugen, erneuern, alte ungültig) | `/admin/properties`, `/admin/properties/{id}/qr` |
| Mangel-Kategorien | `/admin/categories` |
| Leistungskatalog mit Vorgabezeiten | `/admin/catalog` |
| Wöchentliche Routinen | `/admin/routines` |
| Grenzen und Fristen (Kappung, Ausgleichszeitraum, Warnschwelle, Rückdatierung, Korrekturfrist) | `/admin/settings` |
| Ersatzbedarf, Zeitkonten, Buchungen | `/admin/cover-needs`, `/admin/time-accounts`, `/admin/users/{id}/time-adjustments` |

Neue Nutzer erhalten ein Startpasswort, das einmal angezeigt wird und beim ersten Login geändert werden muss (`password_must_change`). Administratoren legt der Betreiber an (MFA-Pflicht).

## 6. Zugriffsschutz (unverändert streng)
Zwei unabhängige Schichten: Rechteprüfung in der API (`policies.ts`) und Row-Level Security in PostgreSQL. Externe sehen nur Freigegebenes; Felder, die sie nicht sehen dürfen, fehlen in der Antwort ganz. Die neuen Tabellen (Katalog, Abwesenheit, Zeitkonto, WhatsApp, Einstellungen) haben eigene RLS-Regeln, geprüft in `tests/v3.sql`.

## 7. Teststand (ehrlich)
- **Datenbank gegen echtes PostgreSQL 16:** Zugriffsregeln, Leistungs- und Zeitfunktionen, Pflichtfoto, Aufgaben-Trigger, Katalog, öffentliche Liste, Abwesenheit, Zeitkonto-Rohdaten, WhatsApp-Eingang (Dateien `tests/*.sql`).
- **Fachlogik ohne Datenbank:** Zeitkonto (Ampel, Kappung, FIFO-Frist), WhatsApp (Signatur, Parser, Rufnummern), Richtlinien, Statusautomat, Bildverarbeitung, Speicher (`tests/*.test.*`).
- **Nicht ausgeführt:** Die Fastify-Routen wurden nur auf Syntax geprüft, weil in der Entwicklungsumgebung keine Pakete installiert werden konnten. Erster Schritt für den Entwickler: `npm install`, dann HTTP-Tests ergänzen.
- **Browser-Vorschau** (`web/preview/index.html`) läuft mit Beispieldaten und ohne Server; sie zeigt Bedienung und Regeln, ist aber nicht das spätere Frontend.

## 8. Offene Punkte
1. Captcha-Prüfung (ALTCHA) im öffentlichen Formular ist ein Stub, der in Produktion alles ablehnt, bis er umgesetzt ist.
2. Öffentlicher Foto-Upload für Bewohner (Einmal-Token) fehlt noch.
3. WhatsApp-Worker (Medien laden, Aufgabe zuordnen, Antwort senden) ist nur beschrieben, nicht gebaut.
4. MFA-Einrichtung, Passwort-Reset, E-Mail-Einladungen, Benachrichtigungen, Aufbewahrungsjob.
5. Feiertagskalender je Bundesland für das Arbeitszeitkonto.
6. Rechtliche Prüfung: Arbeitszeitkonto-Auslegung, AVV mit Hausverwaltungen, Meta/WhatsApp (siehe Dokument 02).
