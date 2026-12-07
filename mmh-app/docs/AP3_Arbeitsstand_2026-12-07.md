# AP3 – Arbeitsstand am 07.12.2026

Geprüfte Ausgangsbasis: Commit `5b2f803` vom 01.12.2026. Als Planbasis liegt im
Repository `AP3_Konzept_v4.md` vor, insbesondere die Dezember-Ziele in Abschnitt
44 und die Bausteine D3.4, D3.10 und D3.12: kontrollierte KI, Versuche und Audit
Trail. Der vorherige Stand konnte Anfragen erzeugen und vorliegende Antworten
vergleichen. Die operative Ausführung gegen einen Modellendpunkt fehlte noch.

Der aktuelle Entwicklungsschritt schließt diese technische Lücke für einen
begrenzten Pilotbetrieb. Er führt die bestehende Regel-/Constraint-Logik fort;
empirische Evidenzkombination und Kalibrierung bleiben spätere Arbeit.

## Fortschritt seit dem 01.12.

| Baustein           | Neuer Stand                                                                                                                                         |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Modelladapter      | Konfigurierbarer HTTP-Client für das Chat-Completions-Protokoll mit strikter JSON-Schema-Ausgabe                                                    |
| Lokale Validierung | Anfragebindung, geschlossener Klassenraum, endliche Rohscores und exakte UTF-16-Textspannen werden auch nach der Anbieterantwort geprüft            |
| Metadaten          | Observation-ID und lokale Hashes werden lokal gebunden; die Modellkennung stammt aus dem Antwortumschlag, nicht aus generiertem Text                |
| Versuchsausführung | Die drei vorhandenen Varianten werden mit einem eingefrorenen Eingabestand abgearbeitet; identische Anfragen teilen einen Aufruf                    |
| Laufprotokoll      | Manifest, Ein-/Ausgangsbezüge, verwendete Modellkennung und erfolgreiche Einzelantworten werden archiviert                                          |
| Fehlerverhalten    | Teilfehler erzeugen einen fehlgeschlagenen Lauf; validierte Einzelbelege bleiben erhalten, eine vollständige Antwortdatei wird nicht bereitgestellt |
| Vergleich          | Die fertige Antwortdatei und der Eingabesnapshot sind direkt mit `ap3:compare-ai` verwendbar                                                        |

## Explizite Konfiguration

Die CLI liest folgende Prozessumgebungsvariablen. Sie lädt keine zusätzliche
`.env`-Datei selbständig; die Umgebung wird durch die lokale Shell oder die
verwendete Secretverwaltung bereitgestellt.

| Variable                    | Bedeutung                                                            | Standard                            |
| --------------------------- | -------------------------------------------------------------------- | ----------------------------------- |
| `AP3_CHAT_COMPLETIONS_URL`  | vollständige URL des Chat-Completions-Endpunkts                      | erforderlich                        |
| `AP3_MODEL`                 | gewünschte konkrete Modellkennung                                    | erforderlich                        |
| `AP3_API_KEY`               | Bearer-Zugang zum gewählten Dienst                                   | erforderlich außerhalb von Loopback |
| `AP3_TIMEOUT_MS`            | Zeitlimit für einen vollständigen Aufruf einschließlich Antwortlesen | 30000, maximal 120000               |
| `AP3_MAX_COMPLETION_TOKENS` | an den Dienst übergebenes Completion-Limit                           | 2048, maximal 32768                 |
| `AP3_MAX_CALLS`             | Höchstzahl eindeutiger Anbieteraufrufe je Lauf                       | 50, maximal 10000                   |

Der Endpunkt muss HTTPS verwenden; für einen lokalen Dienst sind HTTP-Adressen
auf `localhost`, `127.0.0.1` und `::1` zulässig. Zugangsdaten, Queryparameter
und Fragmente werden in der Endpunkt-URL abgewiesen. Externe Verbindungen
nutzen mit Undici die vorhandenen Proxy- und CA-Einstellungen; Loopback-Verbindungen
bleiben lokal. Weiterleitungen werden nicht verfolgt.

Unterstützt wird das nicht streamende **Chat-Completions-Protokoll** mit
`messages`, `response_format.json_schema` und `max_completion_tokens`. Ein
beliebiger Endpunkt mit einem ähnlichen Namen genügt dafür nicht. Die konkrete
Kompatibilität eines externen Dienstes muss beim ersten konfigurierten Pilotlauf
bestätigt werden. Es ist kein allgemeiner Adapter für die Responses API oder
beliebige proprietäre Anbieterprotokolle.

Der Modellinput enthält Memo-Status, Memo-Scope, Memotext und benötigte
Klassendefinitionen. Lokale Observation-/Studien-IDs, Hashes und sonstige
Provenienzfelder werden nicht als Modellinput übertragen. Kontextanforderungen
werden weiterhin durch die vorhandene lokale Pipeline geprüft.

## Ausführen und anschließend vergleichen

Nach `npm ci` und bereitgestellter Konfiguration aus `mmh-app/`:

```bash
mkdir -p work
npm run --silent ap3:run-ai -- tests/fixtures/ap3/observations.jsonl work/ap3-run-2026-12-07
npm run --silent ap3:compare-ai -- work/ap3-run-2026-12-07/inputs.jsonl tests/fixtures/ap3/references.jsonl work/ap3-run-2026-12-07/responses.json
```

Ohne Konfiguration bricht der Ausführungsbefehl vor dem ersten Aufruf und vor
dem Anlegen eines Laufverzeichnisses ab. Ebenso werden ungültige Eingaben und
eine Überschreitung des Aufruflimits vorher zurückgewiesen. Vorhandene
Laufverzeichnisse werden nicht überschrieben; jeder Versuch erhält ein neues
Verzeichnis.

Die Ausführung verarbeitet Anfragen nacheinander. Wiederverwendung gilt
innerhalb eines Laufs für denselben Anfrage-Hash. Beispielsweise können
`parallel` und `ai_only` dieselbe Modellantwort verwenden, wenn ihre konkreten
Anfragen identisch sind. Die unterschiedlichen Scorevarianten bleiben über die
Annotationskonfiguration unterscheidbar. Das sind keine unabhängigen Modell-
Wiederholungen. Zwischen verschiedenen Läufen gibt es keinen automatischen Cache.

Beobachtungen ohne verfügbares individuelles Memo werden nicht an das Modell
gesendet. Für sie wird lokal eine leere Evidenzantwort mit
`source: local_empty_evidence` protokolliert. Diese Datensätze besitzen keinen
erfundenen Anbieterbeleg. Wenn ein Lauf nur solche Fälle enthält, bleiben
Anbieteraufrufe und `reported_model` entsprechend bei null.

Ein Dienst kann eine Modell-Aliaskennung auf eine konkrete Kennung auflösen.
Beide Werte werden gespeichert; innerhalb des Laufs muss die tatsächlich
gemeldete Kennung identisch bleiben. Ein Wechsel führt zum Abbruch. Das ist
eine Konsistenzprüfung der Dienstmetadaten, kein unabhängiger Nachweis gleich
gebliebener Modellgewichte.

## Archiv und Audit Trail

Ein erfolgreiches Laufverzeichnis enthält:

```text
manifest.json
inputs.jsonl
plan.json
responses.json
records/
  <request_sha256>.json
```

Das Manifest führt Run-ID, Plan-/Input-Hash, Adapterversion, Anfang/Ende,
Konfiguration ohne API-Schlüssel, geplante und tatsächlich versuchte Aufrufe,
erfolgreiche Aufrufe, lokale Auslassungen und den Inhalts-Hash der Antworten.
`inputs.jsonl` ist der eingefrorene, sortierte Eingabestand für spätere Vergleiche.

Ein erfolgreicher Anbieterbeleg enthält die ursprüngliche AP3-Anfrage,
den tatsächlich gesendeten JSON-Body, die originale erfolgreiche
Anbieterantwort, die lokal gebundene `AiResponse` sowie Request-/Completion-ID,
Zeitbezug, Modellkennungen und Inhalts-Hashes. Eventuell vom Anbieter gemeldete
Tokenverbrauchsdaten bleiben in der originalen Antwort erhalten. API-Schlüssel
und Authorization-Header werden nicht in die Artefakte übernommen.

Der Manifestwechsel erfolgt über eine temporäre Datei und atomare Umbenennung.
Die Zustände heißen `running`, `complete` und `failed`. Fehler werden durch
Code, gegebenenfalls HTTP-Status und den betroffenen Anfrage-Hash dokumentiert.
Rohe Servicefehlertexte werden nicht in Fehlermeldungen oder das Manifest
übernommen. Bereits erfolgreich abgeschlossene Einzelbelege bleiben verfügbar.

Bei Timeout, HTTP-Fehler, Modellwechsel, unvollständiger Completion, Refusal,
ungültigem JSON, übergroßer Antwort oder ungültigen Scores wird nicht auf eine
scheinbar gültige leere Modellantwort zurückgefallen. Es gibt keine automatische
Wiederholung, da nach einem Transportfehler der Bearbeitungs- und Kostenstatus
beim Anbieter unbekannt sein kann. Eine gewaltsame Prozessunterbrechung kann
ein Manifest in `running` zurücklassen; nur `complete` bestätigt den vollständigen
Abschluss. Die CLI unterstützt noch keine automatische Wiederaufnahme.

Die Weboberfläche arbeitet weiterhin mit ihrer Regelbaseline. Die neue
Ausführung ist eine separate CLI-Versuchsstrecke und schreibt keine AP2-
Beobachtungen oder individuellen Evidenzrevisionen um.

## Validierung und Einordnung

- 92 automatisierte Tests erfolgreich: bestehende 74 Tests sowie 18 neue
  Provider-/Lauftests mit einem lokalen HTTP-Testserver.
- Geprüft sind unter anderem geschlossene Ausgabeschemas, Anfragebindung,
  Zitate, abgewiesene Metadaten im generierten Text, HTTP-Fehler, Timeouts,
  Größenbegrenzung, Weiterleitungen, Wiederverwendung, Aufruflimit, Modellwechsel,
  Teilfehlerarchive, eingefrorene Eingaben und der CLI-Ablauf bis zum Vergleich.
- TypeScript-Prüfung und Produktionsbuild erfolgreich; Lint ohne Fehler,
  zwei bereits bestehende Warnungen bleiben erhalten.
- Neue Komponente `chat-completions/0.1.0`, Laufmanifest `ap3-ai-run/0.1.0`.
  Der Transport verwendet die neue Abhängigkeit Undici. Die AP3-Pipeline und
  ihr Ergebnisschema bleiben bei `0.4.0`; Datenbankschema und Scorelogik sind
  in diesem Schritt unverändert.

Es wurde kein externer Modellanbieter aufgerufen. Die HTTP-Prüfungen belegen
die technische Integration gegen einen kontrollierten lokalen Dienst, keine
fachliche Modellgüte oder Anbieterkompatibilität im Livebetrieb. Die Tests
verwenden synthetische Beobachtungen und Antwortdaten.

Damit ist der operative Pilotadapter implementiert. Die Freigabe eines
konkreten Endpunkts, erste dokumentierte Anbieterversuche, fachlich doppelt
geprüfte Referenzdaten, vollständigere Ontologie-/Constraint-Abdeckung und
anschließend Kalibrierung bleiben offen. Rohscores sind weiterhin keine
Wahrscheinlichkeiten; AP3 ist noch nicht abgeschlossen.
