# AP3 – Arbeitsstand am 01.12.2026

Ausgangspunkt ist Commit `bef8578` vom 25.11. mit der erweiterten Regelbaseline
und dem gepaarten E1/E2-Vergleich. Das AP3-Konzept v4 nennt für Dezember
Regel-KI-Varianten, Constraints, Konflikterkennung und Audit Trail. Der aktuelle
Schritt setzt dafür eine erste ausführbare Vergleichs- und Prüfstrecke um.

## Fortschritt gegenüber dem 25.11.

1. **Constraint-Befunde:** Fehlender Pflichtkontext, widersprüchliche Vorzeichen
   derselben Klasse und disjunkte Klassenunterstützung werden als strukturierte
   Findings ausgegeben. Beiträge werden dabei vor einer möglichen
   Scorekompensation geprüft.
2. **Nachvollziehbare Rückfallpfade:** Bei fehlendem Pflichtkontext werden
   kontextseitig mögliche gröbere Klassen entlang der AP1-Fallback-Kette
   aufgeführt. Die Auswahl einer endgültigen Klasse bleibt offen.
3. **Regel-KI-Varianten:** Regelbegrenzte KI, parallele Regel-/KI-Bewertung und
   eine KI-Memo-Score-Baseline lassen sich auf denselben Eingaben vergleichen.
4. **Reproduzierbarer Versuchsplan:** Geschlossene Modellanfragen werden je
   Variante mit ihren Kandidaten und Hashes erzeugt. Vorliegende Modellantworten
   können anschließend gemeinsam geprüft und ausgewertet werden.
5. **Ausführlicherer Audit Trail:** Ursprüngliche Quellenbeiträge, zur
   Scorebildung verwendete Beiträge, Experimentkonfiguration, Anfragebezug
   und Constraint-Findings sind getrennt zugänglich.

## Varianten und ihre Bedeutung

| Kennung      | KI-Kandidatenraum                                                                 | Verwendete Scorebeiträge |
| ------------ | --------------------------------------------------------------------------------- | ------------------------ |
| `rule_gated` | bisherige regelbasierte Kandidatenbildung mit Geschwistern und Fallbacks          | KI-Memo-Scores           |
| `parallel`   | alle 19 Klassen des geschlossenen AP1-Ausschnitts, ohne `PS_UNKNOWN` als KI-Label | Regeln und KI            |
| `ai_only`    | derselbe geschlossene Ausschnitt wie bei `parallel`                               | KI-Memo-Scores           |

Zusätzlich wird eine Regelbaseline ohne KI-Antworten mitgeführt. ObserverHint
ist in sämtlichen Vergleichsvarianten und der Regelbaseline deaktiviert.

Die normale App-Annotation behält das bisherige Verhalten: `hybrid` verwendet
die regelbasierten Kandidaten und kombiniert Regeln mit einer optionalen
validierten Antwort. Ohne Antwort arbeitet sie weiterhin als Regelbaseline.

Wenn Regeln keine spezifischen Kandidaten stützen, bleibt nach der bisherigen
konservativen Logik der gesamte experimentelle Ausschnitt offen. Rule-Gating
bedeutet deshalb nicht, dass fehlende Regeln einen Ontologiebereich endgültig
ausschließen dürfen.

Auch bei `ai_only` bleiben die ursprünglichen Beobachtungen als Constraints
und Audit-Quellen wirksam. Die Kennung beschreibt die verwendeten Scores;
sie bezeichnet keine von den Rohdaten losgelöste freie KI-Klassifikation.

Regel und KI zum selben Memo werden weiterhin als abhängige Interpretationen
derselben Quelle behandelt. Der bestehende Maximal-/Minimalbeitrag je
Quellengruppe verhindert, dass ein doppelt interpretiertes Memo allein durch
Addition zweier Stimmen stärker erscheint. Die gewählte Kombination ist eine
unkalibrierte Arbeitsbaseline, noch kein empirisch ausgewähltes Zielverfahren.

## Constraint- und Fallback-Prüfung

`audit.constraint_findings` enthält je Befund:

- `constraint_id`: AP1-Constraint oder Verweis auf den Disjunktheitsabschnitt;
- `code`: `MISSING_REQUIRED_CONTEXT`, `COUNTEREVIDENCE` oder `DISJOINT_SUPPORT`;
- `class_ids`: betroffene Klassen;
- `evidence_indices`: Verweise auf **`audit.source_evidence`**;
- `missing_context`: fehlende Pflichtkontextfelder;
- `eligible_fallback_ids`: kontextseitig mögliche gröbere Klassen.

`audit.source_evidence` hält sämtliche verfügbaren Regel- und validierten
KI-Beiträge fest. `audit.evidence` enthält die je Variante tatsächlich zur
Rohscorebildung verwendeten Beiträge. Deshalb dürfen die Finding-Indizes
nicht auf `audit.evidence` angewendet werden.

Für `PS_WAIT_MATERIAL` ohne Prozessschritt lautet die mögliche Rückfallkette
im aktuellen Snapshot `PS_WAITING → PS_LOSS → PS_UNKNOWN`. Sie wird gegen den
aktuellen Kandidatenraum und erforderlichen Kontext geprüft. Das ist eine
Prüfhilfe; `resolved` bleibt `null`. Die im Ausschnitt als `candidate`
geführten Klassen werden dadurch nicht fachlich freigegeben.

Gleich plausible oder widersprüchliche Beiträge werden nicht gelöscht.
Disjunktheit wird auch über Oberklassen berücksichtigt. Widersprüche aus
Rohdaten können somit auch bei KI-geführter Scorebildung zu Abstain führen.
Die bereits vorhandenen expliziten Maschinenstatuskonflikte mit Original-
Fundstellen bleiben zusätzlich unter `audit.channel_conflicts` erhalten.

Der Ontologie-Lader prüft nun strenger, dass G3 auf einen direkten G2-Parent
und G2 auf einen direkten G1-Parent zurückfällt. G1 endet bei `PS_UNKNOWN`.
Fremde Zweige und übersprungene Granularitätsstufen werden zurückgewiesen.

## Reproduzierbar ausführen

Aus `mmh-app/`:

```bash
npm run --silent ap3:ai-plan -- tests/fixtures/ap3/observations.jsonl
```

Der JSON-Plan enthält pro Variante die tatsächlich zu bewertenden Anfragen.
Er ist durch `plan_id`, Input-Hash, Pipeline-, Ruleset- und Promptversion
referenzierbar. Ein passender Modelladapter kann diese Anfragen später
ausführen; der aktuelle Befehl erzeugt ausschließlich den Plan.

Der bestehende Antwortvertrag mit Observation-ID, Input-/Anfrage-Hash,
Promptversion, Modellkennung, Rohscores und exakten Zitaten gilt weiter.
Sind zwei Anfragen inhaltlich identisch, etwa bei `parallel` und `ai_only`,
darf dieselbe passende Modellantwort für beide Scorevarianten verwendet werden.
Die Annotationen bleiben über ihre Konfiguration unterscheidbar.

Die Vergleichsdatei ist ein JSON-Objekt mit genau diesen drei Schlüsseln:

```json
{
  "rule_gated": [],
  "parallel": [],
  "ai_only": []
}
```

Die leeren Listen zeigen nur die Struktur. Für einen nichtleeren Datensatz
muss jede Liste genau eine Antwort pro Observation enthalten. Die Reihenfolge
ist beliebig; die Zuordnung erfolgt über IDs und die konkreten Anfrage-Hashes.

```bash
npm run --silent ap3:compare-ai -- observations.jsonl references.jsonl responses.json
```

Unvollständige, doppelte, fremde oder veraltete Antworten verhindern den Bericht
und führen zu Exitcode 1. Für diesen kontrollierten Vergleich ist eine
einheitliche deklarierte `model_id` über alle Fälle und Varianten erforderlich.
Unterschiedliche Modelle lassen sich durch getrennte Versuche untersuchen.
Eine deklarierte Modellkennung allein beweist keinen erfolgten Anbieteraufruf.

Der Bericht enthält die Regelbaseline, drei Varianten mit vollständigen
Annotationen und Evaluationen sowie eine gepaarte Übersicht über Status und
Anzahl der Constraint-Befunde je Observation. Die bisherigen Prüfungen gegen
Referenzlücken und geteilte Quellen über Splitgrenzen bleiben aktiv. Referenzen
werden erst bei der Auswertung verwendet, nicht zur Kandidatenbildung.

## Versionen, Prüfungen und Grenzen

- Pipeline `0.4.0`, Ergebnisschema `ap3-result/0.4.0`.
- Versuchsplan `ap3-ai-plan/0.1.0`, Vergleich `ap3-ai-comparison/0.1.0`.
- Inputschema, Ruleset `0.2.0`, Promptvertrag `memo-evidence/0.2.0` und
  Ontologieausschnitt unverändert. Keine neue Datenbankmigration erforderlich.
- 74 automatisierte Tests erfolgreich, einschließlich Constraint-Indizes,
  Fallbackpfaden, getrennter Scorebildung, Anfragebindung, Modellkonsistenz,
  Reihenfolgeunabhängigkeit und CLI-Fehlerfällen.
- TypeScript-Prüfung und Produktionsbuild erfolgreich. Lint ohne Fehler;
  zwei bereits bestehende Warnungen zu ungenutzten Symbolen bleiben bestehen.

Die neuen KI-Vergleichstests verwenden ausdrücklich synthetische Replay-
Antworten und lokale Dateien. Es wurde kein externes Modell aufgerufen und
keine Leistungsverbesserung auf Realdaten gemessen. Coverage und probabilistische
Kalibrierungsmetriken können daraus nicht als Abnahme von AP3 abgeleitet werden.

Weiterhin offen sind ein operativer Anbieteradapter, fachlich geprüfte
Referenzdaten, vollständige Ontologie- und Constraint-Abdeckung, empirisch
begründete Evidenzkombination, Kalibrierung, selektive Granularitätsentscheidungen
und die endgültige probabilistische AP5-Übergabe. Der Stand ist eine ausführbare
Dezember-Vorstufe für diese Untersuchungen.
