# Workflow

Führt das Vorgehensmodell aus `docs/phasen.md` aus: Spezifikation, Test, Implementierung. Nach jeder Phase hältst du an, prüfst das Ergebnis und gibst es frei.

Die Befehle laufen aus dem Repo-Root:

```bash
npx --prefix packages/workflow tsx packages/workflow/src/cli.ts <befehl> <NN>
```

## Befehle

| Befehl | Wirkung |
|---|---|
| `neu` | Vergibt die nächste Nummer und startet den Entwurf-Dialog. |
| `run NN` | Führt die nächste offene Phase aus. Bei Entwurf öffnet sich der Dialog. |
| `run NN --hinweis "…"` | Wie `run`, der Hinweis geht als Korrektur an den Agenten. |
| `approve NN` | Gibt die wartende Phase frei und committet sie. |
| `nachbessern NN "…"` | Bessert die wartende Phase mit einer Anweisung nach. |
| `redo NN` | Verwirft alle uncommitteten Änderungen und startet die Phase neu. |
| `back NN <phase>` | Setzt die Phase und alle späteren auf `offen`. |
| `status NN` | Zeigt den Status aller Phasen. |

`NN` ist die Nummer der Story, z. B. `01` für `docs/stories/01-spiel-einrichten.md`.

## Entwurf: Story im Dialog

1. `neu` vergibt eine Nummer und startet den Dialog. Die KI begrüßt dich und fragt nach deiner Idee.
2. Du beschreibst die Idee in eigenen Worten. Die KI stellt Rückfragen und schreibt die Story-Datei `docs/stories/NN-slug.md` mit. Du kannst sie jederzeit im Editor öffnen und ändern. Die KI berücksichtigt deine Änderungen beim nächsten Schritt.
3. Im Dialog stehen dir diese Eingaben zur Verfügung:
   - `übernehmen`: Der Dialog endet, die Phase wartet auf Freigabe.
   - `beenden`: Der Dialog pausiert. Mit `run NN` setzt du ihn fort, der Verlauf bleibt erhalten.
4. Nach `übernehmen` fragt die Engine nach der Freigabe wie bei allen Phasen.

## Ablauf

1. `run 01` legt den Branch `story/01-spiel-einrichten` aus `main` an und startet den Architekten.
2. Ist die Phase fertig, fragt die Engine: `Phase "spezifikation" freigeben? [j/n/nachbessern/später]`.
   - `j`: Die Phase wird committet. Danach fragt die Engine, ob die nächste Phase starten soll.
   - `n`: Nach einer Bestätigung werden alle Änderungen verworfen und die Phase läuft neu. Du kannst einen Hinweis mitgeben.
   - `nachbessern`: Du gibst eine Anweisung, der Agent arbeitet an derselben Stelle weiter. Die Phase bleibt wartend.
   - `später`: Die Engine beendet sich. Der Status bleibt erhalten, und du machst später mit `run 01` oder `approve 01` weiter.
3. Zwischen den Schritten darfst du das Ergebnis von Hand ändern. Die Änderungen landen beim Freigeben im Commit.

Bei `run` muss das Arbeitsverzeichnis sauber sein. Liegt eine wartende Phase vor, gilt das nicht.

## Wo der Stand liegt

- **Status:** im Abschnitt `## Workflow` der Story-Datei. Die Engine ist die einzige, die ihn ändert.
- **Commits:** eine je Freigabe (`01: spezifikation`) und eine je Rücksprung (`01: zurück zu test`).
- **Log:** `.workflow/logs/NN.jsonl`, eine Zeile pro Ereignis mit Kosten und Dauer. Die Datei ist nicht versioniert und dient der Fehlersuche.
- **Entscheidungsprotokoll:** `.tmp/workflow/NN-phase.md`. Es ist nur für die Pause gedacht, ignoriert und wird bei der Freigabe gelöscht.
- **Session:** `.workflow/sessions/NN-phase.json`. Darüber setzt `nachbessern` den Agenten fort.
- **Reasoning (optional):** Mit `--reasoning` schreibt die Engine das zusammengefasste Denken der Agenten nach `.workflow/logs/NN.reasoning.jsonl`, eine Zeile pro Agentenlauf. Ohne die Option entsteht die Datei nicht. Die API liefert nur eine Zusammenfassung des Denkens, nicht das vollständige.

Beispiel: `npx --prefix packages/workflow tsx packages/workflow/src/cli.ts run 05 --reasoning`

## Wenn etwas hängt

- **"Arbeitsverzeichnis ist nicht sauber":** Committe oder verwirf die Änderungen (`redo`).
- **"verletzt die Schreibrechte":** Der Agent hat außerhalb seiner Rolle geschrieben. Die Phase bleibt offen. Mit `redo` startest du sie neu, optional mit Hinweis.
- **Rücksprung nötig:** `back NN <phase>`. Den Rücksprung hast du selbst ausgelöst, es gibt kein Limit.

Die Rollen und ihre Rechte stehen in `roles/`. Das Modell dahinter steht in `docs/phasen.md`, die Architektur in `ARCHITECTURE.md`.
