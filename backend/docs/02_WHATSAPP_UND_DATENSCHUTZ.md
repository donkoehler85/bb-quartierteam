# WhatsApp-Anbindung für Quartiermeister: Architektur und Datenschutz

Ziel: Ein Quartiermeister schreibt per WhatsApp „erledigt“ mit einem Foto. Das System ordnet die Nachricht seiner Aufgabe zu und erfasst die Leistung automatisch. **Status: Konzept mit gebautem Eingang** (Webhook, Signaturprüfung, Eingangsprotokoll, Befehlserkennung). Der Worker ist noch nicht gebaut.

## 1. Ablauf

```
Quartiermeister ──WhatsApp──▶ Meta (WhatsApp Business Platform)
                                   │ HTTPS-Webhook, Header X-Hub-Signature-256
                                   ▼
                   POST /api/v1/webhooks/whatsapp         (gebaut)
                   1. Signatur über den rohen Body prüfen (HMAC-SHA256, App-Secret)
                   2. Nachrichten lesen (Text, Bild, anderes)
                   3. Rufnummer → HMAC-Hash → whatsapp_links (freigeschaltet?)
                   4. Eingang speichern (whatsapp_inbound), doppelte Nachrichten ignorieren
                   5. Sofort 200 antworten
                                   │
                                   ▼
                   Worker (z. B. pg-boss oder Cron alle 1 Min)   (nicht gebaut)
                   a. Bild über Meta-Graph-API laden (Token), verkleinern, Metadaten entfernen
                   b. Befehl lesen: „erledigt 211 Lampe getauscht“ / „nicht möglich, Tür verschlossen“
                   c. Aufgabe zuordnen: Nummer im Text, sonst die EINE offene Aufgabe der Person, sonst „unklar“
                   d. Leistung aus Katalog der Aufgabe anlegen, Foto anhängen, abschließen, Aufgabe auf erledigt
                   e. Rückmeldung per WhatsApp („Erledigt: Treppenhaus Lindenhof“) oder Rückfrage bei Unklarheit
```

Zuständigkeiten sind getrennt: Der Webhook nimmt nur an und protokolliert, weil Meta schnelle Antworten erwartet und sonst wiederholt. Die Fachverarbeitung nutzt dieselben Datenbankfunktionen wie die App (Pflichtfoto und Trigger gelten damit auch hier).

## 2. Sicherheit
- **Signatur:** Jede Anfrage wird mit dem App-Secret geprüft (`verifySignature`, zeitkonstanter Vergleich). Ohne gültige Signatur 401.
- **Nur freigeschaltete Nummern:** Zuordnung über `whatsapp_links` (verifiziert, nicht widerrufen, aktiver Mitarbeiter). Unbekannte Nummern werden mit Vermerk abgelehnt und nicht verarbeitet.
- **Nummern geschützt:** Zum Zuordnen reicht ein HMAC-Hash mit geheimem Pepper; die Nummer für Antworten liegt verschlüsselt (AES-256-GCM).
- **Idempotenz:** `provider_message_id` ist eindeutig; Meta liefert mehrfach.
- **Gleiche Regeln wie in der App:** Ohne Foto wird eine Leistung nicht abgeschlossen. Ein Quartiermeister erledigt nur Aufgaben, die ihm zugeordnet oder an seinen Objekten sichtbar sind.
- **Abschaltbar:** Ohne `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_PHONE_PEPPER` antwortet der Webhook mit 404.
- **Kein Ersatz für die App:** Korrekturen, Freigaben und Zeitkonto laufen nur in der App.

## 3. Datenschutz-Hinweise (Vorschlag, bitte juristisch prüfen)

| Punkt | Hinweis |
|---|---|
| Rolle | Meta wird zum **Auftragsverarbeiter von B&B** (Verarbeitung von Nachrichten der Beschäftigten) bzw. verarbeitet teils als eigener Verantwortlicher (Metadaten). Das ist die heikelste Stelle: Metadaten (wer schreibt wann mit wem) liegen bei Meta, Server außerhalb der EU möglich. |
| Drittland | Übermittlung in die USA: Prüfung auf Angemessenheitsbeschluss (EU-US Data Privacy Framework) oder Standardvertragsklauseln; Transfer-Folgenabschätzung dokumentieren. |
| Rechtsgrundlage | **Freiwillige, widerrufliche Einwilligung** der Mitarbeitenden (Opt-in, Zeitstempel in `whatsapp_links.opted_in_at`). Im Beschäftigungsverhältnis ist Freiwilligkeit heikel: Es muss immer die gleichwertige Alternative über die App geben, ohne Nachteil bei Ablehnung. |
| Bewohnerdaten | Fotos dürfen **keine Personen** zeigen (Anweisung an Mitarbeitende). Keine Namen oder Wohnungsnummern in WhatsApp-Texten. Bilder werden nach dem Laden sofort neu kodiert (Metadaten weg) und nur noch im eigenen Speicher gehalten. |
| Verhältnis zu Hausverwaltungen | B&B ist hier Auftragsverarbeiter. Der Einsatz von WhatsApp als Eingabekanal ist als **Unterauftragsverarbeiter (Meta)** im AVV aufzuführen oder mit der Verwaltung abzustimmen. Alternativ: Nachrichten enthalten nur Aufgabennummer und Foto ohne Objektdaten. |
| Privatgeräte | Private Mobiltelefone: Betriebsvereinbarung bzw. Nutzungsregel (BYOD). Die Telefonnummer der Beschäftigten ist ein personenbezogenes Datum. |
| Speicherdauer | Eingänge löschen nach 30 Tagen (`delete_after`), nach erfolgreicher Verarbeitung früher. Fotos leben als Leistungsfotos nach den Fristen der Leistungsdokumentation. |
| Betroffenenrechte | Widerruf jederzeit: `revoked_at` setzen, ab dann werden Nachrichten dieser Nummer abgelehnt. |
| Transparenz | Hinweis in der Datenschutzinformation für Beschäftigte, Eintrag im Verzeichnis der Verarbeitungstätigkeiten. Folgenabschätzung (DSFA) prüfen. |

## 4. Aufwand und Kosten (Größenordnung)
- Meta-Konto verifizieren, Telefonnummer für die Business-Plattform (eigene Nummer, keine private) und Vorlagen-Nachrichten: einmalig mehrere Tage Organisationsaufwand.
- Kosten: Meta rechnet nach Nachrichtenart und Land ab; das Preismodell ändert sich regelmäßig und wurde hier nicht geprüft. Vor dem Start die aktuelle Preisliste von Meta ansehen. Nachrichten außerhalb des 24-Stunden-Fensters brauchen vorab freigegebene Vorlagen.
- Alternativen: nur die PWA mit Kamerafunktion (keine Drittanbieter, kein Drittland-Transfer) oder ein anderer Messenger mit offizieller Geschäftsschnittstelle. Empfehlung: **WhatsApp erst nach dem MVP**, wenn die App im Alltag läuft, und nur als zusätzlicher Kanal.

## 5. Umsetzungsschritte für den Entwickler
1. Meta-Entwicklerkonto, WhatsApp-Business-Konto verifizieren, Webhook auf `https://app.quartierteam.de/api/v1/webhooks/whatsapp` setzen, Umgebungsvariablen eintragen.
2. Admin-Funktion „Nummer verknüpfen“: Mitarbeitende bestätigen per Code, den das System per WhatsApp sendet (setzt `verified_at`). **Noch nicht gebaut.**
3. Worker implementieren (Schritte a–e oben). Matching-Regeln in `parseCommand` (`src/whatsapp.ts`) sind getestet; Aufgaben werden über `tasks.id` (Ziffern im Text) oder die einzige offene Aufgabe zugeordnet.
4. Tests mit der Meta-Testnummer; Wiederholungs- und Fehlerfälle (Bild nicht ladbar, mehrere offene Aufgaben).
