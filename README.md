# Workflow

Führt das Vorgehensmodell aus `docs/phasen.md` aus: Spezifikation, Test, Implementierung. Nach jeder Phase hältst du an, prüfst das Ergebnis und gibst es frei.

Die Befehle laufen aus dem Repo-Root:

```bash
npx --prefix packages/workflow tsx packages/workflow/src/cli.ts <befehl> <NN>
```

## Befehle

| Befehl | Wirkung |
|---|---|
| `run NN` | Führt die nächste offene Phase aus und fragt danach nach der Freigabe. |
| `run NN --hinweis "…"` | Wie `run`, der Hinweis geht als Korrektur an den Agenten. |
| `approve NN` | Gibt die wartende Phase frei und committet sie. |
| `redo NN` | Verwirft alle uncommitteten Änderungen und startet die Phase neu. |
| `back NN <phase>` | Setzt die Phase und alle späteren auf `offen`. |
| `status NN` | Zeigt den Status aller Phasen. |

`NN` ist die Nummer der Story, z. B. `01` für `docs/stories/01-spiel-einrichten.md`.

## Ablauf

1. `run 01` legt den Branch `story/01-spiel-einrichten` aus `main` an und startet den Architekten.
2. Ist die Phase fertig, fragt die Engine: `Phase "spezifikation" freigeben? [j/n/später]`.
   - `j`: Die Phase wird committet. Danach fragt die Engine, ob die nächste Phase starten soll.
   - `n`: Nach einer Bestätigung werden alle Änderungen verworfen und die Phase läuft neu. Du kannst einen Hinweis mitgeben.
   - `später`: Die Engine beendet sich. Der Status bleibt erhalten, und du machst später mit `run 01` oder `approve 01` weiter.
3. Zwischen den Schritten darfst du das Ergebnis von Hand ändern. Die Änderungen landen beim Freigeben im Commit.

Bei `run` muss das Arbeitsverzeichnis sauber sein. Liegt eine wartende Phase vor, gilt das nicht.

## Wo der Stand liegt

- **Status:** im Abschnitt `## Workflow` der Story-Datei. Die Engine ist die einzige, die ihn ändert.
- **Commits:** eine je Freigabe (`01: spezifikation`) und eine je Rücksprung (`01: zurück zu test`).
- **Log:** `.workflow/logs/<slug>.jsonl`, eine Zeile pro Ereignis mit Kosten und Dauer. Die Datei ist nicht versioniert und dient der Fehlersuche.

## Wenn etwas hängt

- **"Arbeitsverzeichnis ist nicht sauber":** Committe oder verwirf die Änderungen (`redo`).
- **"verletzt die Schreibrechte":** Der Agent hat außerhalb seiner Rolle geschrieben. Die Phase bleibt offen. Mit `redo` startest du sie neu, optional mit Hinweis.
- **Rücksprung nötig:** `back NN <phase>`. Den Rücksprung hast du selbst ausgelöst, es gibt kein Limit.

Die Rollen und ihre Rechte stehen in `roles/`. Das Modell dahinter steht in `docs/phasen.md`, die Architektur in `ARCHITECTURE.md`.
