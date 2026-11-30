# Architektur: Workflow-Engine

Entwicklungswerkzeug, das das Vorgehensmodell aus `docs/phasen.md` ausführt. Es hängt von keinem Produktpaket ab, und kein Produktpaket importiert es.

## Bausteine

| Datei | Verantwortung |
|---|---|
| `src/phases.ts` | Phasen, Rollen, Abnahmen als typisierte Definition. Einzige ausführbare Quelle. |
| `src/story.ts` | Lesen und Schreiben des YAML-Kopfs (`pakete`) und des Abschnitts `## Workflow`. Reine Funktionen. |
| `src/engine.ts` | Zustandsübergänge: `run`, `approve`, `redo`, `back`. Koordiniert Git, Agent und Log. |
| `src/git.ts` | Git-Operationen über `git`-Aufrufe. Branch, Sauberkeit, Commits, Verwerfen. |
| `src/rules.ts` | Schreibrechte pro Rolle, Bash-Allowlist, Entscheidung für Tool-Aufrufe. |
| `src/agent.ts` | `AgentRunner`-Schnittstelle und die Anbindung an das Claude Agent SDK. |
| `src/log.ts` | JSON-Lines-Log pro Story. |
| `src/cli.ts` | Kommandozeile und Freigabe-Dialog im Terminal. |
| `roles/*.md` | Systemprompts der Rollen (Architekt, Testentwickler, Entwickler). |

## Zustand

Der Zustand liegt ausschließlich in der Story-Datei, Abschnitt `## Workflow`. Es gibt keine separate Zustandsdatei und keinen Zeiger. Die nächste Phase ist die erste, die nicht `freigegeben` ist.

Status pro Phase: `offen`, `wartet auf Freigabe`, `freigegeben`.

## Ablauf

- **`run NN`:** Legt beim ersten Start den Branch `story/NN-slug` aus `main` an. Verlangt ein sauberes Arbeitsverzeichnis, führt die Phase aus und prüft die Schreibrechte. Bei Erfolg steht die Phase auf `wartet auf Freigabe`, ohne Commit.
- **`approve NN`:** Setzt die wartende Phase auf `freigegeben` und committet alles im Arbeitsverzeichnis als `NN: <phase>`.
- **`redo NN`:** Verwirft alle uncommitteten Änderungen (`git reset --hard`, `git clean -fd`) und startet die Phase neu. Ignorierte Dateien wie die Logs bleiben.
- **`back NN <phase>`:** Setzt die Phase und alle späteren auf `offen`. Committet nur die Story-Datei als `NN: zurück zu <phase>`.

## Pfad-Durchsetzung

Zwei Ebenen:

1. **Tool-Ebene:** `canUseTool` im SDK prüft jeden Schreibzugriff gegen die Globs der Rolle. Bash ist auf `npm test|typecheck|lint` und lesendes Git beschränkt.
2. **Diff-Ebene:** Nach dem Lauf prüft die Engine alle geänderten Dateien (`git status`). Verstöße lassen die Phase auf `offen` und stehen im Log. Das fängt Schreibzugriffe ab, die über Bash erfolgen.

Die Story-Datei prüft die Engine zusätzlich per Inhaltsvergleich, weil sie selbst zu den geänderten Dateien gehört.

## Schnittstellen

- `AgentRunner.run(request)`: führt einen Agenten mit Rollen-Prompt, Kontext und `cwd` aus und liefert Kosten und Dauer. Tests verwenden eine Attrappe.
- `Git`: kleine Schnittstelle über Git. Tests laufen gegen echte Repos in temporären Verzeichnissen.

## Tests

`npm test` im Root oder `npx vitest run` im Paket.

- `test/story.test.ts`: Lesen und Schreiben des Abschnitts, Zustandsübergänge.
- `test/rules.test.ts`: Schreibrechte, Bash-Allowlist, Tool-Entscheidungen.
- `test/engine.test.ts`: Ablauf gegen echte Git-Repos mit Agent-Attrappe.

## Offen

- Automatische Prüfungen pro Phase (siehe `docs/phasen.md`, Offene Punkte).
- `lint` ruft aktuell nur `tsc --noEmit` auf. Ein eigenes Lint-Werkzeug ist noch nicht gewählt.
- Die Rollen-Prompts sind ein Entwurf und müssen gelesen und freigegeben werden.
