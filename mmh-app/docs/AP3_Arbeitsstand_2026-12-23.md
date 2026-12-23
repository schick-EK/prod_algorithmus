# AP3 – Arbeitsstand am 23.12.2026

Ausgangsbasis ist der veröffentlichte Commit `d88845d` vom 14.12.2026.
Die Planbasis bleibt `AP3_Konzept_v4.md`: Dezember-Ziele in Abschnitt 44
sowie Referenzdatensatz und Referenzformen in den Abschnitten 27 und 28.
Dieser Schritt ergänzt D3.9 (Referenz- und Evaluationsdatensatz), D3.10
(Experimentbericht) und D3.12 (Audit Trail). Er implementiert die Vorbereitung
und Prüfung der Bewertungen; tatsächliche fachliche Bewertungen und ein
empirischer Referenzkorpus sind damit noch nicht erbracht.

## Fortschritt seit dem 14.12.

Die vorhandene Versuchsstrecke prüft inzwischen Anbieterarchive und stellt
Konflikte mit Originalbelegen dar. Referenzlabels konnten bisher nur als fertige
JSONL-Dateien eingelesen werden. Es fehlte ein technischer Ablauf, der die
Beobachtungsgrundlage festhält, getrennte Bewertungen zusammenführt und offene
Abweichungen vor dem Export sichtbar macht.

Neu sind drei CLI-Befehle:

| Befehl                 | Ergebnis                                                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `ap3:reference-task`   | Eingefrorene Eingaben, Ontologie, Gruppierung und zwei zugewiesene Reviewer-IDs; getrennte Pakete und leere Bewertungsvorlagen |
| `ap3:reference-status` | Vollständigkeits-/Übereinstimmungsbericht einschließlich offener Fälle und vorliegender Klärungen                              |
| `ap3:reference-export` | Neues Referenzpaket, sobald sämtliche Beobachtungen geklärt sind; direkt mit der vorhandenen Evaluation nutzbar                |

## 1. Bewertungsaufgabe vorbereiten

Aus `mmh-app/`:

```bash
mkdir -p work
npm run --silent ap3:reference-task -- tests/fixtures/ap3/observations.jsonl work/reference-task reviewer-a reviewer-b
```

Die beiden Kennungen sind durch die Kennungen der tatsächlich beauftragten,
verschiedenen Personen zu ersetzen. Der Beispieldatensatz ist synthetisch.
Der Befehl erzeugt ausschließlich leere Vorlagen, keine Bewertungen.

Die Aufgabe enthält einen vollständigen Eingabesnapshot und den aktuellen
AP1-Ausschnitt mit 19 Klassen. Task-ID und Input-Hashes binden die Bewertungen
an diese Grundlage. Änderungen an Eingaben, Reviewer-Zuweisung, Ontologie
oder Gruppierung erfordern eine neue Aufgabe. Bereits ausgefüllte Bewertungen
lassen sich nicht stillschweigend an den neuen Stand anhängen.

Standardmäßig erhält jede Beobachtung `group_id = provenance.study_id` und
`split = development`. Damit wird kein künstlicher Testsplit aus einzelnen
Beobachtungen derselben Studie erzeugt. Eine explizite Partitionierung kann
als fünftes Argument übergeben werden:

```bash
npm run --silent ap3:reference-task -- observations.jsonl work/reference-task-v2 reviewer-a reviewer-b partitions.jsonl
```

Die Partitionierungsdatei benötigt exakt eine Zeile pro Observation mit
`observation_id`, nichtleerer `group_id` und `split` (`development` oder `test`).
Gruppen dürfen nicht in beiden Splits vorkommen; dieselbe Memo-Quell-ID innerhalb
einer Studie ebenfalls nicht. Diese Prüfung wird jetzt gemeinsam von der
Referenzvorbereitung und der vorhandenen Evaluation verwendet. Weitergehende
Abhängigkeiten, etwa gleiche Anlagen oder Schichten, müssen fachlich in die
Gruppierung einbezogen werden. Nach Sichtung der Ergebnisse darf der Testsplit
nicht zur Optimierung umdefiniert werden.

Das neue Verzeichnis enthält:

```text
manifest.json
task.json
inputs.jsonl
packet-a.json
packet-b.json
review-a.jsonl
review-b.jsonl
```

`task.json`, `inputs.jsonl` und Manifest bleiben bei der Versuchsleitung.
Die Bewertenden erhalten jeweils nur ihr Paket und ihre Bewertungsvorlage.
Das Paket enthält Zeitbezug, Merkmale, Missingness, Memo mit Scope, Kontext,
Qualität und die Ontologie. Es enthält keine automatischen Vorschläge,
ObserverHints, alten Ablaufartlabels oder Splitzuordnungen. Die Memoinhalte
werden als originale Beobachtungsevidenz erhalten.

## 2. Zwei getrennte Bewertungen erfassen

Die JSONL-Vorlagen behalten alle Zeilen und die vorgegebenen Bindungsfelder.
Pro Zeile werden ausschließlich folgende Felder fachlich ausgefüllt:

- `reference`: eine der bestehenden Referenzformen.
- `rationale`: nichtleere Begründung zur vorliegenden Evidenz.
- `reviewed_at`: tatsächlicher UTC-Zeitpunkt, beispielsweise
  `2026-12-23T09:00:00Z` oder mit Millisekunden.

Zulässige Referenzformen sind:

```json
{"kind":"class_set","class_ids":["PS_WAIT_MATERIAL"],"accept_descendants":false}
{"kind":"class_set","class_ids":["PS_WAITING"],"accept_descendants":true}
{"kind":"expected_abstain","allowed_statuses":["ABSTAIN_INSUFFICIENT_EVIDENCE"]}
{"kind":"out_of_scope"}
```

Eine Klassenmenge kann mehrere zulässige Klassen enthalten. Parent-/Child-
Beziehungen und `accept_descendants` werden ausdrücklich bewertet. Ein noch
nicht bearbeiteter Fall behält `reference`, `rationale` und `reviewed_at` auf
`null`. Er darf nicht als Out-of-Scope oder Abstain ersetzt werden, nur um
das Paket abschließen zu können.

```bash
npm run --silent ap3:reference-status -- work/reference-task work/reference-task/review-a.jsonl work/reference-task/review-b.jsonl > work/reference-status.json
```

Fehlende, doppelte, fremde oder veraltete Zeilen sind Dateifehler. Die gleiche
Reviewer-ID für beide Dateien oder gemischte Reviewer innerhalb einer Datei
wird abgewiesen. Vollständige Dateien mit unbearbeiteten Fällen liefern einen
gültigen Bericht mit `state: pending`; sie werden nicht stillschweigend auf
die Schnittmenge der vorhandenen Labels reduziert.

## 3. Abweichungen klären

Der Bericht unterscheidet `pending`, `agreed`, `disagreement` und `adjudicated`.
Mengenreihenfolgen sind für Übereinstimmung unerheblich. Ein Parentlabel und
ein Childlabel gelten nicht automatisch als gleich; auch die Descendant-Regel
und die erlaubten Abstain-Status müssen übereinstimmen.

Für eine Abweichung kann eine dritte Person eine Zeile in
`adjudications.jsonl` erfassen. Das Format lautet:

```json
{
  "schema_version": "ap3-reference-adjudication/0.1.0",
  "task_id": "aus-task.json",
  "observation_id": "betroffene-ID",
  "input_sha256": "aus-task.json",
  "review_pair_sha256": "aus-dem-Statusbericht",
  "adjudicator_id": "tatsaechliche-dritte-Kennung",
  "reviewed_at": "2026-12-23T10:00:00Z",
  "reference": {
    "kind": "class_set",
    "class_ids": ["PS_WAITING"],
    "accept_descendants": true
  },
  "rationale": "Fachliche Begründung nach Prüfung beider Bewertungen."
}
```

Die dritte Kennung muss sich von beiden zugewiesenen Reviewer-IDs unterscheiden.
Die Klärung darf erst nach beiden Bewertungen datiert sein. Sie kann eine
abweichende, aber gültige Referenz festlegen und überschreibt die ursprünglichen
Bewertungen nicht. Eine Klärung ohne vollständige widersprechende Bewertungen
wird abgewiesen.

`review_pair_sha256` bindet die Klärung an beide normalisierten Bewertungen
einschließlich Begründungen und Zeitbezügen. Wird später eine dieser Angaben
inhaltlich geändert, muss die Klärung erneut erfolgen. Der Statusbericht kann
mit der Klärungsdatei als letztem Argument erneut erstellt werden.

Die Übereinstimmungsrate zählt ursprüngliche exakte Übereinstimmungen unter
allen doppelt bearbeiteten Beobachtungen. Eine spätere Klärung erhöht diese
Rate nicht. Unbearbeitete Fälle sind nicht im Nenner; bei leerem Nenner ist
die Rate `null`. Die Statistik trennt zusätzlich synthetische und als real
deklarierte Quellen sowie Development/Test. Es handelt sich nicht um ein
zufallskorrigiertes oder hierarchiegewichtetes Reliabilitätsmaß.

## 4. Referenzen exportieren und auswerten

```bash
npm run --silent ap3:reference-export -- work/reference-task work/reference-task/review-a.jsonl work/reference-task/review-b.jsonl work/reference-export adjudications.jsonl
npm run --silent ap3:evaluate -- work/reference-export/inputs.jsonl work/reference-export/references.jsonl
```

Wenn keine Abweichung vorliegt, entfällt das letzte Argument. Der Export
verweigert offene Fälle vor dem Anlegen des Zielverzeichnisses. Erfolgreich
entstehen `inputs.jsonl`, `references.jsonl`, `task.json`, die normalisierten
Einzelbewertungen, Klärungen, der Statusbericht und ein Manifest mit den
zugehörigen Inhalts-Hashes. Das Manifest wird zuletzt geschrieben; ein
I/O-Fehler kann ein unvollständiges Verzeichnis ohne Abschlussmanifest
hinterlassen. Bestehende Aufgaben und Exporte werden nicht überschrieben.

Der Referenzexport verwendet das vorhandene Schema `ap3-reference/0.1.0`.
Synthetische Beobachtungen bleiben auch nach zwei Bewertungen synthetisch.
Der Export kann neben der Evaluation auch als Referenzgrundlage für den
bisherigen Kanal- und KI-Vergleich dienen. Dabei stets den passenden
Eingabesnapshot verwenden; die alten Evaluationsbefehle setzen keinen
zuvor durchlaufenen Reviewprozess voraus.

## Prüfung und verbleibende Arbeit

Die neue Strecke wurde mit technischen Testdaten geprüft: Aufgabenbindung,
ausgeblendete Vorschläge, zulässige Referenzformen, offene Fälle, getrennte
Bewertende, veraltete Klärungen, Quellen-/Split-Trennung und vollständiger
CLI-Ablauf bis zur bestehenden Evaluation. Die verwendeten Reviewer-IDs,
Zeitbezüge und Bewertungen sind synthetische Testangaben.

140 automatisierte Tests sind erfolgreich, darunter 20 neue Tests für den
Referenzablauf und dessen Anbindung. TypeScript-Prüfung und Produktionsbuild
sind erfolgreich; Lint hat keine Fehler und die zwei bereits bestehenden
Warnungen. Es sind keine neuen Laufzeitabhängigkeiten oder Datenbankänderungen
erforderlich. Die AP3-Pipeline und ihr Ergebnisschema bleiben bei `0.4.0`;
die neuen Referenzaufgaben, Bewertungen, Klärungen und Pakete starten bei
`0.1.0`.

Der Ablauf prüft Dateikonsistenz und die dokumentierte Rollenverteilung. Er
authentifiziert keine Personen und kann deren tatsächliche Unabhängigkeit
oder fachliche Sorgfalt nicht beweisen. Organisatorisch sind getrennte
Erstbewertungen und eine fachlich qualifizierte Klärung sicherzustellen.
Manuell bearbeitete Aufgaben besitzen noch keine Datenbank-Revisionshistorie;
abgeschlossene Exporte sind als eigene Versuchsversionen aufzubewahren.

Es wurde kein externer Modellanbieter aufgerufen und kein echter Referenzkorpus
erhoben. Anbieterkompatibilität, Realversuche und fachliche Datenerhebung bleiben
offen. Modellgüte oder geleistete Personenstunden werden aus diesem Codefortschritt
nicht abgeleitet. Die Januar-Arbeiten zu Evidenzkombination, Kalibrierung und
Granularitätsfallback bleiben offen; Rohscores und konservativer Abstain der
Pipeline sind in diesem Schritt unverändert.
