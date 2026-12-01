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
| `grant NN "<muster>" [--dauerhaft]` | Gibt einen offenen Regelverstoß frei: nur für diese Phase oder dauerhaft. |
| `status NN` | Zeigt den Status aller Phasen und einen offenen Verstoß. |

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
- **Freigaben:** temporär in `.workflow/grants/NN-phase.json` (nicht versioniert, mit der Phase gelöscht). Dauerhaft in `packages/workflow/permissions.json` (versioniert).
- **Offener Verstoß:** `.workflow/pending/NN.json`, bis er freigegeben oder verworfen ist.
- **Live-Anzeige:** Während eines Agentenlaufs zeigt die CLI Texte, Tool-Aufrufe und verweigerte Schreibversuche. Am Ende jedes Laufs folgt eine kurze Zusammenfassung. Mit `--leise` entfallen die einzelnen Schritte, die Zusammenfassung bleibt.
- **Reasoning (optional):** Mit `--reasoning` schreibt die Engine das zusammengefasste Denken der Agenten nach `.workflow/logs/NN.reasoning.jsonl`, eine Zeile pro Agentenlauf. Ohne die Option entsteht die Datei nicht. Die API liefert nur eine Zusammenfassung des Denkens, nicht das vollständige.

Beispiel: `npx --prefix packages/workflow tsx packages/workflow/src/cli.ts run 05 --reasoning`

## Wenn etwas hängt

- **"Arbeitsverzeichnis ist nicht sauber":** Committe oder verwirf die Änderungen (`redo`).
- **"verletzt die Schreibrechte":** Eine Datei liegt außerhalb der Rechte der Rolle, oder der Agent hat einen Schreibzugriff verweigert bekommen. Die Engine nennt Datei und Grund. Die Phase bleibt offen, der Verstoß wird gespeichert.
  - Die Engine fragt dich je Datei: `[t]` temporär (nur diese Phase), `[d]` dauerhaft oder `[n]` nein. Das Muster schlägt die Engine vor (Ordner mit `/**`), du kannst es ändern.
  - Dauerhafte Freigaben stehen in `packages/workflow/permissions.json` und gehen mit dem nächsten Phasen-Commit ein. Die Änderung ist in der Pause sichtbar.
  - Ohne Freigabe: `redo` verwirft die Phase und startest sie neu.
  - Dateien der Deny-Liste (z. B. Testdateien für den Entwickler) und die Story-Datei lassen sich nicht freigeben.
  - Hat der Agent einen Schreibzugriff verweigert bekommen, setzt er nach der Freigabe die Phase fort.
  - Nicht interaktiv: `grant NN "<muster>" [--dauerhaft]`, danach `run NN` oder `approve NN`.
- **Rücksprung nötig:** `back NN <phase>`. Den Rücksprung hast du selbst ausgelöst, es gibt kein Limit.

Die Rollen und ihre Rechte stehen in `roles/`. Das Modell dahinter steht in `docs/phasen.md`, die Architektur in `ARCHITECTURE.md`.
