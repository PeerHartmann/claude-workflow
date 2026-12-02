# Architektur: Workflow-Engine

Entwicklungswerkzeug, das das Vorgehensmodell aus `docs/phasen.md` ausführt. Es hängt von keinem Produktpaket ab, und kein Produktpaket importiert es.

## Bausteine

| Datei | Verantwortung |
|---|---|
| `src/phases.ts` | Phasen (Entwurf, Spezifikation, Test, Implementierung), Rollen, Abnahmen, Modus (`auftrag` oder `dialog`). Einzige ausführbare Quelle. |
| `src/story.ts` | Lesen und Schreiben des YAML-Kopfs (`pakete`) und des Abschnitts `## Workflow`. Reine Funktionen. |
| `src/engine.ts` | Zustandsübergänge: `run`, `approve`, `redo`, `back`. Koordiniert Git, Agent und Log. |
| `src/git.ts` | Git-Operationen über `git`-Aufrufe. Branch, Sauberkeit, Commits, Verwerfen. |
| `src/rules.ts` | Schreibrechte pro Rolle, Bash-Allowlist, Befehlsfreigaben, Lesen und Schreiben von `permissions.json`, Entscheidung für Tool-Aufrufe. |
| `src/agent.ts` | `AgentRunner`-Schnittstelle und die Anbindung an das Claude Agent SDK. Rückfrage an den Menschen bei nicht freigegebenen Befehlen. |
| `src/log.ts` | JSON-Lines-Log pro Story unter `.workflow/logs/NN.jsonl`. |
| `src/cli.ts` | Kommandozeile, Entwurf-Dialog und Freigabe-Dialog im Terminal. |
| `roles/*.md` | Systemprompts der Rollen (Entwurf, Architekt, Testentwickler, Entwickler). |

Zusätzliche Dateien zur Laufzeit:

- `.workflow/sessions/NN-phase.json`: Session-ID der Phase, damit `nachbessern` sie fortsetzen kann.
- `.tmp/workflow/NN-phase.md`: Entscheidungsprotokoll für die Pause. Ignoriert und nach Freigabe oder Verwerfen gelöscht.
- `.workflow/pending/NN.json`: offener Regelverstoß einer Phase (Dateien, Gründe, verweigerte Schreibversuche). Bleibt über Neustarts der CLI erhalten.
- `.workflow/grants/NN-phase.json`: temporäre Schreibfreigaben für diese Phase. Ignoriert, mit der Phase gelöscht.
- `packages/workflow/permissions.json`: dauerhafte Freigaben je Rolle, für Schreibzugriffe (`write`) und Programmnamen (`bash`). Wird von `grant --dauerhaft` und von der Befehlsfrage (`d`) geschrieben und mit dem Phasen-Commit committet. Die Engine prüft die Datei, der Agent darf sie nicht schreiben. Format und Beispiele: `README.md`, Abschnitt „Befehle freigeben“.
- `.workflow/logs/NN.reasoning.jsonl`: zusammengefasstes Reasoning, nur mit `--reasoning`. Die Anforderung läuft über `thinking: { type: 'adaptive', display: 'summarized' }` im SDK. Die Engine gibt die Blöcke unverändert weiter und bewertet sie nicht.

## Zustand

Der Zustand liegt ausschließlich in der Story-Datei, Abschnitt `## Workflow`. Es gibt keine separate Zustandsdatei und keinen Zeiger. Die nächste Phase ist die erste, die nicht `freigegeben` ist.

Status pro Phase: `offen`, `wartet auf Freigabe`, `freigegeben`.

Vor dem Entwurf gibt es noch keine Story-Datei. Der Zustand ist dann „alles offen“, und die Engine legt die Datei im Dialog an.

## Ablauf

- **`neu`:** Vergibt die nächste freie Nummer (berücksichtigt Stories und angefangene Sessions) und startet den Entwurf-Dialog.
- **Entwurf-Dialog:** Jede Nachricht ist ein Lauf des Entwurf-Agenten. Die Session wird über `resume` fortgesetzt, damit der Verlauf erhalten bleibt. Der Agent schreibt die Story-Datei selbst. Sobald sie existiert und der Branch noch nicht angelegt ist, legt die Engine `story/NN-slug` an und nimmt die Datei mit. `übernehmen` setzt die Phase auf `wartet auf Freigabe`, `beenden` pausiert.
- **`run NN`:** Führt die nächste offene Phase aus. Dialogphasen liefern den Dialog zurück. Auftragsphasen verlangen ein sauberes Arbeitsverzeichnis, starten einen frischen Agenten, prüfen die Schreibrechte und setzen die Phase auf `wartet auf Freigabe`, ohne Commit.
- **`approve NN`:** Setzt die wartende Phase auf `freigegeben`, committet alles im Arbeitsverzeichnis als `NN: <phase>` und entfernt Protokoll und Session der Phase.
- **`nachbessern NN "…"`:** Setzt die Session der wartenden Phase fort. Fehlt sie, bekommt der Agent das Entscheidungsprotokoll als Kontext. Die Phase bleibt wartend. Verletzt der Lauf die Schreibrechte, geht sie auf `offen` zurück. Geprüft werden nur Dateien, die dieser Lauf verändert hat, damit manuelle Änderungen des Menschen nicht als Verstoß gelten.
- **Regelverstoß:** Schreibt eine Phase außerhalb der Rechte oder verweigert der Agent einen Schreibzugriff, bleibt sie offen und der Verstoß wird als `pending` gespeichert. `grant` gibt Dateien temporär (für diese Phase) oder dauerhaft (in `permissions.json`) frei und prüft danach neu. Verweigerte Zugriffe führen nach der Freigabe zur Fortsetzung des Agenten (`continuePhase`). Die Deny-Liste bleibt auch mit Freigabe hart.
- **`redo NN`:** Verwirft alle uncommitteten Änderungen (`git reset --hard`, `git clean -fd`), entfernt Protokolle, Sessions, temporäre Freigaben und offene Verstöße der Nummer und löscht den Branch, wenn er keine Commits enthält. Danach startet die Phase neu. Ignorierte Dateien wie die Logs bleiben. Die `permissions.json` liest `redo` vorher ein und schreibt sie danach wieder, weil dauerhafte Freigaben Entscheidungen des Menschen sind. `requireClean` zählt die Datei ebenfalls nicht als Änderung.
- **`back NN <phase>`:** Setzt die Phase und alle späteren auf `offen`. Committet nur die Story-Datei als `NN: zurück zu <phase>`.

## Pfad-Durchsetzung

Zwei Ebenen:

1. **Tool-Ebene:** `canUseTool` im SDK prüft jeden Schreibzugriff gegen die Globs der Rolle. Bash ist auf `npm test|typecheck|lint|build` und lesendes Git beschränkt, plus die dauerhaft freigegebenen Programmnamen der Rolle.
   - Bei einem nicht freigegebenen Befehl fragt der Runner den Menschen über `askCommand` (siehe „Befehlsfreigaben“). Die Antwort ist `deny`, `once` oder `always`. Ohne Rückfrage wird abgelehnt.
   - Rückfragen laufen nacheinander, weil der Agent Werkzeuge parallel anfragen kann.
2. **Diff-Ebene:** Nach dem Lauf prüft die Engine alle geänderten Dateien (`git status`). Verstöße lassen die Phase auf `offen` und stehen im Log. Das fängt Schreibzugriffe ab, die über Bash erfolgen.

Die Story-Datei prüft die Engine zusätzlich per Inhaltsvergleich, weil sie selbst zu den geänderten Dateien gehört.

Befehlsfreigaben:
- Jeder Bash-Befehl, der nicht schon erlaubt ist, löst eine Befehlsfrage aus. Befehle mit Verkettung oder Umleitung lassen sich nur einmal erlauben, nie dauerhaft.
- `always` schreibt den Programmnamen über `Engine.grantCommand` in `permissions.json`. Der Engine-Wrapper in `runAgent` reicht die gespeicherten Namen als `extraBash` in jeden Lauf der Rolle weiter.
- Verweigerte Befehle zählen nicht als Verstoß. Sie gehen nicht in `denied` und lassen die Phase nicht offen. Der Agent bekommt nur die Ablehnung und arbeitet weiter.
- Die Entscheidung über das Verbieten liegt beim Menschen. Ausnahme: `git push` (und `git … push`) ist in `rules.ts` (`NEVER_ALLOWED`) grundsätzlich verboten. Diese Befehle gehen nicht in die Rückfrage und lassen sich nicht freigeben.

Ausnahmen:
- Jede Rolle darf `.tmp/workflow/**` schreiben, das Entscheidungsprotokoll. Das Verzeichnis ist ignoriert und landet nie im Commit.
- Die Rolle Entwurf darf nur `docs/stories/NN-*.md` schreiben. Die Erlaubnis gilt nur für diesen Lauf (`extraWrite`), weil der Slug erst im Dialog entsteht.

## Schnittstellen

- `AgentRunner.run(request)`: führt einen Agenten mit Rollen-Prompt, Kontext und `cwd` aus und liefert Kosten und Dauer. Tests verwenden eine Attrappe.
- `EngineOptions.askCommand(question)`: Rückfrage bei einem nicht freigegebenen Befehl. Die CLI stellt sie im Terminal, Tests stellen sie als Funktion bereit. Ohne Angabe wird abgelehnt.
- `Git`: kleine Schnittstelle über Git. Tests laufen gegen echte Repos in temporären Verzeichnissen.

## Tests

`npm test` im Root oder `npx vitest run` im Paket.

- `test/story.test.ts`: Lesen und Schreiben des Abschnitts, Zustandsübergänge.
- `test/rules.test.ts`: Schreibrechte, Bash-Allowlist, Befehlsfreigaben, Format von `permissions.json`, Tool-Entscheidungen.
- `test/engine.test.ts`: Ablauf gegen echte Git-Repos mit Agent-Attrappe, inklusive Befehlsfreigabe (einmal, dauerhaft, verbieten, Verkettung).
- Nicht abgedeckt: der SDK-Runner in `src/agent.ts` (`canUseTool` mit echter Rückfrage im Terminal). Er läuft nur über die manuelle Prüfung.

## Offen

- Automatische Prüfungen pro Phase (siehe `docs/phasen.md`, Offene Punkte).
- `lint` ruft aktuell nur `tsc --noEmit` auf. Ein eigenes Lint-Werkzeug ist noch nicht gewählt.
- Die Rollen-Prompts sind ein Entwurf und müssen gelesen und freigegeben werden.
