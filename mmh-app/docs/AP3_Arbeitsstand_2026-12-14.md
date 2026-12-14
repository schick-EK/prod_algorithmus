# AP3 – Arbeitsstand am 14.12.2026

Ausgangsbasis ist der veröffentlichte Commit `6fea2e0` vom 07.12.2026. Als
Planbasis liegt weiterhin `AP3_Konzept_v4.md` vor. Abschnitt 44 sieht für
Dezember Regel-KI-Varianten, Constraints, Konflikterkennung und Audit Trail vor.
Dieser Schritt vertieft die technische Auswertung und Nachvollziehbarkeit der
vorhandenen Pilotstrecke: D3.5, D3.10 und D3.12. Die Zeitspanne ist ein
Entwicklungsziel, kein Nachweis geleisteter Arbeitsstunden.

## Fortschritt seit dem 07.12.

Der vorherige Stand konnte einen Modellendpunkt ansprechen und vollständige
sowie fehlgeschlagene Läufe archivieren. Die Vergleichs-CLI las jedoch lediglich
Eingaben, Referenzen und Antworten. Sie überprüfte dabei weder das Laufmanifest
noch die Anbieterbelege. Der gepaarte Bericht enthielt Befundanzahlen, aber
keine zusammengeführte Sicht auf die Ursachen und Änderungen je Beobachtung.

Neu hinzugekommen sind:

- Ein strikt lesender Prüfer für vollständige `ap3-ai-run/0.1.0`-Archive.
- Ein Archivvergleich, der zuerst prüft und anschließend ausschließlich den
  eingefrorenen Eingabestand und die geprüften Antworten verwendet.
- Ein Konfliktbericht mit Belegstellen, Verweisen auf die ursprünglichen
  Findings und Änderungen gegenüber der Regelbaseline.
- Tests für inkonsistente Archive, Offline-Wiedereinlesung und die fachlich
  vorsichtige Zählung von Konfliktbefunden.

## Geprüfte Wiedereinlesung

```bash
npm run --silent ap3:verify-ai -- work/ap3-run-2026-12-07
npm run --silent ap3:compare-run -- work/ap3-run-2026-12-07 tests/fixtures/ap3/references.jsonl > work/ap3-comparison-2026-12-14.json
```

Die Befehle benötigen weder Anbieterzugang noch Konfigurationsvariablen. Sie
starten keine Netzwerkverbindung und schreiben keine Daten in App oder Archiv.
Der ursprüngliche Ausführungsbefehl `ap3:run-ai` bleibt unverändert nutzbar.
Das Beispiel setzt einen tatsächlich erzeugten, vollständigen Lauf voraus;
es erzeugt oder behauptet keinen bereits durchgeführten Anbieterversuch.

Die Prüfung umfasst:

| Bereich       | Prüfung                                                                                                                            |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Laufabschluss | Bekannte Schema-/Adapterversion, Zustand `complete`, kein Fehler, Zeitbereich und Run-ID                                           |
| Eingaben      | Gültige JSONL-Beobachtungen, eindeutige IDs, sortierter Snapshot und passender Input-Hash                                          |
| Plan          | Neu aus den Eingaben erzeugter Plan einschließlich aktueller Pipeline, Regeln, Prompt und Ontologie stimmt vollständig überein     |
| Zähler        | Logische/eindeutige Anfragen, geplante/versuchte/erfolgreiche Anbieteraufrufe und lokale Auslassungen stimmen mit dem Plan überein |
| Einzelbeleg   | Anfrage, Klassenraum, Memozitat, Modellkennung und Antwortbindung passen zur Beobachtung                                           |
| Anbieterbeleg | Gesendeter Body entspricht dem rekonstruierten Body; ursprüngliche Completion ergibt dieselbe lokal gebundene Antwort              |
| Receipt       | Inhalts-Hashes, Endpunkt, Modellkennungen, Completion-ID, erfolgreicher HTTP-Status und Zeitbezug sind konsistent                  |
| Auslassung    | Fälle ohne individuelles Memo haben ausschließlich lokale leere Evidenz und keinen erfundenen Anbieterbeleg                        |
| Antwortdatei  | Alle drei Strategien entsprechen exakt den geprüften Einzelbelegen und dem Manifest-Hash                                           |

Live- und Archivantworten verwenden dieselbe Completion-Validierung. Dadurch
gelten dieselben Regeln für Refusals, unvollständige Antworten, Klassen,
Rohscores und Textspannen. Die Transportlogik wurde dafür nicht dupliziert.

Fehler führen zu Exitcode 1, einer knappen Fehlermeldung und keiner JSON-Ausgabe
auf stdout. Ein `failed`- oder `running`-Lauf wird nicht zu einem vollständigen
Vergleich ergänzt. Die bisherigen Einzelbelege bleiben zur Untersuchung erhalten.

Der Prüfer akzeptiert nur die erwarteten Dateien und Belege. Zusätzliche
Dateien, symbolische Links an den geprüften Artefaktpfaden und Dateien über
32 MiB werden zurückgewiesen. Berichte deshalb außerhalb des Archivverzeichnisses
ablegen; Archive während des Lesens nicht verändern. Große Korpora sind in
geeignete Pilotläufe aufzuteilen.

`archive_sha256` bindet das Manifest, die Eingaben, den Plan, die Antworten
und die Inhalte aller Einzelbelege. Objekt-Schlüsselreihenfolge und JSON-
Einrückung ändern ihn nicht. Unterschiedliche Läufe können durch Run-ID,
Zeitbezüge und Anbieter-Metadaten unterschiedliche Fingerprints besitzen,
auch wenn sie dieselben Eingaben verwenden.

Das ist eine **lokale Inhaltskonsistenzprüfung**. Die Hashes sind keine
Signaturen; wer sämtliche Dateien konsistent umschreibt, kann ein anderes
konsistentes Archiv erzeugen. Anbieterherkunft und unveränderte Modellgewichte
werden damit nicht unabhängig nachgewiesen. Zukünftige oder inkompatible
Pipeline-/Ontologiestände werden zurückgewiesen; ein historischer Replay
benötigt den dazu passenden Code und dessen Abhängigkeiten.

## Konfliktbericht

`ap3:compare-run` liefert ein `ap3-verified-comparison/0.1.0`-Dokument mit
Archivfingerprint, bisherigem Strategie-/Referenzvergleich und
`ap3-conflict-review/0.1.0`. Die vorhandene Referenzvalidierung bleibt aktiv,
einschließlich vollständiger Zuordnung und Prüfung auf Gruppen-/Memo-Leakage
zwischen Development und Test.

Der Konfliktbericht enthält pro Beobachtung und Strategie:

- Entscheidungsstatus und explizite Merkmalskonflikte mit Originalfundstellen.
- Constraint-Befunde für fehlenden Pflichtkontext, Gegenevidenz und disjunkte
  positive Unterstützung.
- Die ursprünglichen Finding- und Evidenzindizes, vollständige Beiträge und
  die Kennzeichnung, ob ein Beitrag in die Rohscorebildung einging.
- Kontextlücken und zulässige Fallbackvorschläge als Prüfhilfe.
- Hinzugekommene, bestehende und entfallene Befunde gegenüber `rules_only`.

Gleichartige Findings werden über Constraint, Befundcode, Klassenmenge und
fehlenden Kontext gruppiert. Sämtliche ursprünglichen Evidenzverweise bleiben
erhalten. Zusätzliche KI-Evidenz für denselben Befund erzeugt daher nicht
automatisch eine neue Ursache. Die Zusammenfassung zählt Beobachtungen mit
Konflikten bzw. Befundcodes und protokolliert Statusübergänge. Sie trennt
Referenzquelle und Datensplit; bei leerer Teilmenge ist die Rate `null`.

Die Befunde stammen weiterhin aus `audit.source_evidence`. Auch wenn eine
Strategie Regelbeiträge nicht für die Rohscores verwendet, bleiben deren
Constraint-Befunde prüfbar. Die aktuelle Pipeline erhält deshalb viele
Baseline-Befunde in allen Varianten. Eine Abnahme von Befunden oder ein
Statuswechsel ist für sich genommen keine Verbesserung der Modellgüte.
Regeln und KI zum selben Memo bilden weiterhin abhängige Evidenz.

## Prüfung und Grenzen

- 120 automatisierte Tests erfolgreich: 92 bestehende sowie 28 neue Archiv-
  und Konflikttests.
- Archivtests erzeugen echte HTTP-Läufe gegen einen lokalen Testserver,
  schalten diesen aus und prüfen anschließend Offline-Replay und CLI-Vergleich.
  Zusätzlich werden unter anderem Hashes, Zähler, Zeitbereiche, Bodies,
  Completion-Inhalte, Dateisätze und Belegzuordnungen gezielt verändert.
- Konflikttests prüfen Gruppierung, Originalfundstellen, Scoring-Verwendung,
  Fallbackvorschläge, Beobachtungsraten und Quell-/Split-Trennung. Testfälle
  mit einer technischen `human_reviewed`-Kennzeichnung sind keine echten
  menschlich annotierten Daten und kein neuer empirischer Referenzkorpus.
- TypeScript-Prüfung und Produktionsbuild erfolgreich. Lint ohne Fehler;
  die zwei bestehenden Warnungen bleiben erhalten.
- Keine neue Laufzeitabhängigkeit, keine Datenbankänderung. Appoberfläche,
  Regeln und Rohscorebildung bleiben unverändert. AP3-Pipeline und
  Ergebnisschema behalten den Versionsstand `0.4.0`; Adapter und Laufmanifest
  bleiben bei `0.1.0`.

Die Erweiterung ist ein technischer Fortschritt in der Dezember-Pilotstrecke.
Es gab keinen externen Modellaufruf und keine fachliche Evaluation eines
echten Anbieters. Konkrete Anbieterkompatibilität, dokumentierte Realversuche,
doppelt geprüfte Referenzdaten und vollständigere AP1-Abdeckung bleiben offen.
Die Januar-Schritte Evidenzkombination, Kalibrierung und Granularität werden
dadurch nicht vorweggenommen: `candidate_distribution` und `resolved` bleiben
`null`, Rohscores sind keine Wahrscheinlichkeiten.
