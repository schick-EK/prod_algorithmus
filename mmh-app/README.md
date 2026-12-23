# MMH – Multimomentaufnahme App

Lokaler Next.js-Prototyp zur Erfassung von Studien, Produktionssystemen,
Stationen, Rundgängen, Ablaufarten und Stationsnotizen. Die aktuelle App nutzt
SQLite (`local.db`) und hat keine Anmeldung. PostgreSQL und NextAuth sind trotz
verbliebener Pakete derzeit nicht aktiv eingebunden.

## Lokal starten

Voraussetzung: Node.js **22 oder neuer**, npm und gegebenenfalls eine lokale
C++-Build-Umgebung für `better-sqlite3`.

```bash
cd mmh-app
npm ci
npm run db:push
npm run dev
```

Öffnen: <http://localhost:3000>. Für diesen Stand sind keine `.env`-Datei,
PostgreSQL-Datenbank oder Zugangsdaten erforderlich. `db:push` richtet die
Tabellen der lokalen Entwicklungsdatenbank ein; bestehende Datenbanken vorher
sichern. Der Produktionsbuild setzt ebenfalls eine eingerichtete Datenbank
voraus:

```bash
npm run build
npm start
```

## AP3 – fortgeführter Arbeitsstand 23.12.2026

AP3 besitzt eine erste unabhängige TypeScript-Regelbaseline mit einem
versionierten AP1-Ausschnitt, expliziter Missingness, Kandidaten, Memo-Fundstellen,
Kontextprüfung und Abstain-Diagnosen. Rohscores sind **keine Wahrscheinlichkeiten**.
Kalibrierung und endgültige Klassenauflösung sind noch offen. Die Anwendung
unterstützt individuelle Evidenzrevisionen, KI-Replay und eine erste
Referenzauswertung.

Seit dem Stand vom 16.11. sind zusätzliche Memo-Regeln, bidirektionale
Maschinenstatus-Konflikte mit Originalfundstellen und ein gepaarter
Kanalvergleich hinzugekommen:

```bash
npm run --silent ap3:compare -- tests/fixtures/ap3/observations.jsonl tests/fixtures/ap3/references.jsonl
```

Der Bericht vergleicht strukturierte Beobachtung, individuelles Memo und ihre
Kombination auf denselben Daten. ObserverHint und externe KI sind in diesem
E1/E2-Vergleich ausgeschaltet. Die ursprünglichen Eingaben werden nicht verändert.

Der Dezember-Schritt ergänzt Regel-KI-Varianten und nachvollziehbare
Constraint-Befunde mit Verweisen auf die ursprünglichen Evidenzbeiträge:

```bash
npm run --silent ap3:ai-plan -- tests/fixtures/ap3/observations.jsonl
npm run --silent ap3:compare-ai -- observations.jsonl references.jsonl responses.json
```

Der Plan erzeugt geschlossene Anfragen für `rule_gated`, `parallel` und
`ai_only`. Die Vergleichsdatei `responses.json` benötigt je Strategie eine
vollständige Antwortliste; sie ist ein JSON-Objekt, kein JSONL. Antworten
werden auf Anfrage-Hash, Klassenraum, Fundstellen und einheitliche Modellkennung
geprüft. Ein Plan allein führt keinen externen Modellaufruf aus.

Seit dem 07.12. kann ein konfigurierter Chat-Completions-Dienst diese Anfragen
auch ausführen. Erforderlich sind `AP3_CHAT_COMPLETIONS_URL` (vollständige URL),
`AP3_MODEL` und bei externen Diensten `AP3_API_KEY` in der Prozessumgebung.
Der Dienst muss strikte JSON-Schema-Ausgaben und `max_completion_tokens`
unterstützen. Die Weboberfläche bleibt im Regelbetrieb; der Anbieter wird
ausschließlich über den ausdrücklich gestarteten CLI-Versuch aufgerufen.

Nach Konfiguration:

```bash
mkdir -p work
npm run --silent ap3:run-ai -- tests/fixtures/ap3/observations.jsonl work/ap3-run-2026-12-07
npm run --silent ap3:compare-ai -- work/ap3-run-2026-12-07/inputs.jsonl tests/fixtures/ap3/references.jsonl work/ap3-run-2026-12-07/responses.json
```

Jeder Lauf benötigt ein neues Verzeichnis. Es enthält Eingabesnapshot, Plan,
Manifest und Einzelbelege; `responses.json` entsteht nur bei vollständigem
Erfolg. Identische Anfragen werden innerhalb des Laufs wiederverwendet.
Standardgrenzen sind 50 Anbieteraufrufe, 30 Sekunden je Aufruf und 2048
Completion-Tokens. Weitere Konfiguration und Grenzen stehen im aktuellen
Arbeitsstand. Ein Vergleich mit einem echten Anbieter wurde noch nicht
fachlich evaluiert; die HTTP-Integration ist mit einem lokalen Testserver geprüft.

Seit dem 14.12. gibt es eine lokale Archivprüfung und einen daran gebundenen
Strategie-/Konfliktvergleich. Für archivierte Anbieterläufe ist dies der
empfohlene Auswertungsweg:

```bash
npm run --silent ap3:verify-ai -- work/ap3-run-2026-12-07
npm run --silent ap3:compare-run -- work/ap3-run-2026-12-07 tests/fixtures/ap3/references.jsonl > work/ap3-comparison-2026-12-14.json
```

Beide Befehle arbeiten ohne Anbieteraufruf und ohne API-Schlüssel. Die Prüfung
akzeptiert nur vollständige, zur aktuellen Pipeline passende Archive. Sie
vergleicht Eingabesnapshot, rekonstruierten Plan, Aufrufzähler, Einzelbelege,
ursprüngliche Anbieterantworten und Antwortdatei. Das Ergebnis ist ein
Inhaltsfingerprint und eine lokale Konsistenzprüfung, kein signierter
Herkunftsnachweis. Archive während der Prüfung nicht verändern; maximal
32 MiB je Datei, keine zusätzlichen Dateien oder symbolischen Links im Archiv.
Vergleichsberichte daher außerhalb des Laufverzeichnisses speichern.

Der Vergleich enthält den bisherigen Referenzbericht und eine Konfliktsicht:
Befunde pro Beobachtung, originale Evidenz mit Fundstellen, Verwendung für
die Rohscorebildung sowie hinzugekommene, bestehende und entfallene Befunde
gegenüber der Regelbaseline. Gleichartige Evidenzpaare werden zusammengefasst;
Raten zählen Beobachtungen. Synthetische/geprüfte Referenzen und Development/Test
bleiben getrennt. Befundänderungen sind diagnostisch und belegen keine fachliche
Verbesserung. Der bisherige `ap3:compare-ai` bleibt für manuell zusammengestellte
Replay-Dateien verfügbar; er bestätigt keine Archivkonsistenz.

Seit dem 23.12. unterstützt eine separate CLI die Vorbereitung fachlicher
Referenzen mit zwei Bewertungen und einer dritten Person zur Klärung von
Abweichungen:

```bash
mkdir -p work
npm run --silent ap3:reference-task -- tests/fixtures/ap3/observations.jsonl work/reference-task reviewer-a reviewer-b
npm run --silent ap3:reference-status -- work/reference-task work/reference-task/review-a.jsonl work/reference-task/review-b.jsonl
```

Die Kennungen müssen zwei verschiedenen Bewertenden zugeordnet werden.
Jeweils nur `packet-a.json` und `review-a.jsonl` bzw. die entsprechenden B-Dateien
getrennt zur Bewertung geben. Die Pakete enthalten Beobachtungen und die
vollständigen Klassendefinitionen des experimentellen Ausschnitts. Modell- und
Regelvorschläge, ObserverHint und alte Ablaufartlabels werden ausgeblendet.
Vorlagen beginnen ohne Labels, Begründungen oder Bewertungszeitpunkte.

Erst nach zwei übereinstimmenden Bewertungen bzw. dokumentierter Klärung aller
Abweichungen kann ein neues Referenzpaket erzeugt werden:

```bash
npm run --silent ap3:reference-export -- work/reference-task work/reference-task/review-a.jsonl work/reference-task/review-b.jsonl work/reference-export
npm run --silent ap3:evaluate -- work/reference-export/inputs.jsonl work/reference-export/references.jsonl
```

Bei Abweichungen folgt als zusätzliches Argument die ausgefüllte
`adjudications.jsonl`. Gruppen und Development/Test-Splits werden vor der
Bewertung eingefroren; standardmäßig liegt jede Studie als ganze Gruppe im
Development-Split. Synthetische Eingaben behalten die Kennzeichnung
`synthetic`. Der Ablauf und die Datensatzformate stehen im
[Arbeitsstand vom 23.12.](docs/AP3_Arbeitsstand_2026-12-23.md).

Nach Aktualisierung einer vorhandenen Installation zuerst `npm run db:push`
ausführen: Die neue Tabelle `observation_evidence` speichert Ergänzungen separat
von den ursprünglichen Beobachtungen und Rundgangsnotizen.

Über **Auswertung → Individuelle Evidenz erfassen** lassen sich Merkmale,
Missingness, Qualität, Prozessschritt und Textmemo je Beobachtung nacherfassen.
Jede Speicherung erzeugt eine neue Revision; veraltete Browserstände werden
abgewiesen. Der Export übernimmt jeweils die neueste Revision.

Die Auswertung bietet folgende studienweite Downloads:

- `GET /observations/annotation-export?studyId=…`: AP3-Eingaben als JSONL.
- `GET /observations/annotation-export?studyId=…&mode=baseline`: Ergebnisse mit Audit-Daten.
- `GET /observations/annotation-export?studyId=…&mode=bundle`: JSON-Paket mit Eingaben, Ergebnissen, Ontologie und Manifest-Prüfsummen.

Die Diagrammfilter gelten für diese Downloads nicht. Alte Ablaufarten bleiben
als Quelldaten erhalten; fehlende AP2-Merkmale werden nicht daraus abgeleitet.
Stationsnotizen werden nicht einzelnen gezählten Beobachtungen zugeordnet.
Deshalb ergibt die Baseline für unveränderte Altdaten normalerweise
`ABSTAIN_INSUFFICIENT_EVIDENCE`.

Eine technische Demonstration mit zehn ausdrücklich synthetischen Fällen:

```bash
npm run --silent ap3:annotate -- tests/fixtures/ap3/observations.jsonl
npm run --silent ap3:ai-request -- tests/fixtures/ap3/observations.jsonl
npm run --silent ap3:evaluate -- tests/fixtures/ap3/observations.jsonl tests/fixtures/ap3/references.jsonl
```

Die zweite Ausgabe enthält kontrollierte Modellanfragen als JSONL, führt aber
keinen externen KI-Aufruf aus. Vorliegende Antworten können reproduzierbar
eingelesen werden:

```bash
npm run --silent ap3:annotate -- observations.jsonl --ai-responses responses.jsonl
npm run --silent ap3:evaluate -- observations.jsonl references.jsonl --ai-responses responses.jsonl
```

Antworten benötigen Input- und Anfrage-Hash sowie Promptversion
`memo-evidence/0.2.0`. Fehlende, doppelte, fremde oder unpassende Antworten lassen
den Lauf fehlschlagen. Die Evaluation trennt synthetische Beispiele und
geprüfte Realdaten. Rohscore-Rangfolgen sind diagnostische Baselines.

Details und Grenzen: [aktueller Entwicklungsschritt](docs/AP3_Arbeitsstand_2026-12-23.md),
[Stand vom 14.12.](docs/AP3_Arbeitsstand_2026-12-14.md),
[Stand vom 07.12.](docs/AP3_Arbeitsstand_2026-12-07.md),
[Stand vom 01.12.](docs/AP3_Arbeitsstand_2026-12-01.md),
[Stand vom 25.11.](docs/AP3_Arbeitsstand_2026-11-25.md),
[Stand vom 16.11.](docs/AP3_Arbeitsstand_2026-11-16.md)
und [Ausgangsstand vom 11.11.](docs/AP3_Arbeitsstand_2026-11-11.md).

## Prüfen

```bash
npm run test:ap3
npm run typecheck
npm run lint
npm run build
```

`db:generate` und `db:migrate` sind weiterhin vorhanden; im Repository liegen
noch keine versionierten Migrationen. Für eine neue lokale Entwicklungsdatenbank
ist daher aktuell `db:push` der nutzbare Weg.
