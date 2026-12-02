# Workflow

Führt das Vorgehensmodell aus `docs/phasen.md` aus: Spezifikation, Test, Implementierung. Nach jeder Phase hältst du an, prüfst das Ergebnis und gibst es frei.

Die Befehle laufen aus dem Repo-Root:

```bash
workflow <befehl> <NN>
```

## Installation

`npm install` im Repo, danach `npm link`. Anschließend ist `workflow` im Terminal verfügbar und arbeitet auf dem aktuellen Verzeichnis, also auf dem Zielprojekt.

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
- **Freigaben:** temporär in `.workflow/grants/NN-phase.json` (nicht versioniert, mit der Phase gelöscht). Dauerhaft in `permissions.json` (versioniert), für Schreibzugriffe wie für Befehle (siehe „Befehle freigeben“).
- **Offener Verstoß:** `.workflow/pending/NN.json`, bis er freigegeben oder verworfen ist.
- **Live-Anzeige:** Während eines Agentenlaufs zeigt die CLI Texte, Tool-Aufrufe und verweigerte Schreibversuche. Am Ende jedes Laufs folgt eine kurze Zusammenfassung. Mit `--leise` entfallen die einzelnen Schritte, die Zusammenfassung bleibt.
- **Reasoning (optional):** Mit `--reasoning` schreibt die Engine das zusammengefasste Denken der Agenten nach `.workflow/logs/NN.reasoning.jsonl`, eine Zeile pro Agentenlauf. Ohne die Option entsteht die Datei nicht. Die API liefert nur eine Zusammenfassung des Denkens, nicht das vollständige.

Beispiel: `workflow run 05 --reasoning`

## Freigaben: Beispiel

Ein Beispiel, wie eine Freigabe in der Praxis aussieht. Der Architekt soll ein Glossar nach `docs/glossar.md` schreiben. Die Rolle `architekt` darf aber nur `docs/specs/**`, `ARCHITECTURE.md` und `docs/**` schreiben (Beispiel für eine Projektkonfiguration). Die Phase bleibt deshalb offen:

```
Phase "spezifikation" verletzt die Schreibrechte (Rolle "architekt"), sie bleibt offen:
  docs/glossar.md
      nicht in den Schreibrechten der Rolle "architekt" (erlaubt: docs/specs/**, ARCHITECTURE.md)
```

Mit `grant` (oder der interaktiven Abfrage bei `run`) gibst du die Datei frei:

```
  docs/glossar.md: [t] temporär, [d] dauerhaft, [n] nein: d
    Muster [docs/**]: 
```

- `t` gilt nur für diese Phase. Die Freigabe liegt in `.workflow/grants/` und ist nicht versioniert.
- `d` schreibt die Freigabe in `permissions.json`. Sie gilt für alle künftigen Läufe und geht mit dem Phasen-Commit ein.
- Das Muster ist ein Glob relativ zum Projekt-Root. Der Vorschlag `docs/**` erlaubt alles unter `docs/`. Mit `docs/glossar.md` erlaubst du nur diese eine Datei.

Dieselbe Freigabe nicht interaktiv. `grant` braucht einen offenen Verstoß, der durch `run` entsteht. Die Reihenfolge ist deshalb: Lauf, Freigabe, Freigabe der Phase.

```bash
workflow run 05                                  # Verstoß entsteht, Phase bleibt offen
workflow grant 05 "docs/glossar.md" --dauerhaft  # Freigabe in permissions.json
workflow approve 05                              # Phase freigeben und committen
```

Das Ergebnis steht danach in `permissions.json`:

```json
{
  "architekt": ["docs/glossar.md"]
}
```

### Permissions direkt von Hand eintragen

`permissions.json` ist eine normale JSON-Datei. Die Engine liest sie bei jedem Lauf neu. Du kannst eine Freigabe also auch ohne offenen Verstoß eintragen, etwa für ein Muster, das du vorab kennst:

```json
{
  "entwickler": ["lib/**"]
}
```

Dabei gilt:

- **Rollen:** nur `entwurf`, `architekt`, `testentwickler` oder `entwickler`. Andere Schlüssel lassen die Engine mit „unbekannte Rolle“ abbrechen.
- **Form:** je Rolle entweder eine Liste von Schreib-Mustern (ältere Form) oder ein Objekt mit `write` (Muster) und/oder `bash` (Programmnamen). Beispiele stehen unter „permissions.json: Beispiele“.
- **Deny-Liste:** Dateien, die die Deny-Liste einer Rolle treffen, bleiben gesperrt, auch mit Eintrag. Für `entwickler` gilt das für `**/*.test.ts`, `**/__fixtures__/**` und `**/test/**`. Testdateien gehören dem Testentwickler.
- **Die Story-Datei** `docs/stories/NN-*.md` lässt sich nicht freigeben.

### „Kein offener Verstoß.“

Diese Meldung kommt von `grant`, wenn für die Story kein offener Verstoß existiert (`.workflow/pending/NN.json` fehlt). `grant` gibt nur Dateien eines gemeldeten Verstoßes frei und schreibt keine Freigabe auf Vorrat. Willst du eine Freigabe ohne Verstoß vorab setzen, trage sie wie oben von Hand in `permissions.json` ein.

## Befehle freigeben

Agenten dürfen per Bash nur einen festen Satz Befehle ausführen. Die Liste steht in `src/rules.ts` (`BASH_RULES`): `npm test`, `npm run typecheck|lint|build` und lesendes Git (`git status|diff|log`). Will ein Agent etwas anderes ausführen, z. B. `docker compose up -d`, stoppt die Engine den Befehl und fragt dich im Terminal:

```
Rolle "entwickler" will diesen Befehl ausführen:
  docker compose up -d
  [e] einmal erlauben, [d] dauerhaft erlauben ("docker" mit allen Argumenten), [n] verbieten:
```

Die drei Antworten:

- **`e` (einmal):** Genau dieser Aufruf ist erlaubt. Nichts wird gespeichert. Ein weiterer Aufruf, auch mit demselben Programm, fragt erneut.
- **`d` (dauerhaft):** Der Programmname (das erste Wort) kommt in `permissions.json` unter der Rolle. Ab jetzt darf die Rolle dieses Programm mit beliebigen Argumenten aufrufen, auch in künftigen Läufen. Die Datei wird sofort geschrieben und mit dem nächsten Phasen-Commit committet.
- **`n` (verbieten):** Der Befehl wird nicht ausgeführt. Der Agent bekommt die Meldung „Der Mensch hat den Befehl abgelehnt“ und soll eine andere Lösung suchen. Die Phase bleibt deshalb nicht offen, es entsteht kein Verstoß.

Ohne Terminal (z. B. in einer Pipe) gibt es niemanden zum Fragen. Dann werden Befehle abgelehnt, die nicht schon freigegeben sind.

### Was dauerhaft freigegeben wird

- Freigegeben wird **nur der Programmname**. `docker` erlaubt `docker ps`, `docker run --privileged …` und alles andere mit `docker`. Es gibt keine Muster wie `docker run*`.
- **Verkettung ist nie erlaubt.** Befehle mit `;`, `&&`, `||`, `|`, `>`, `<`, Backticks, `$(…)` oder Zeilenumbrüchen lassen sich nur einmal (`e`) erlauben, nie dauerhaft. Eine Freigabe von `docker` erlaubt also nicht `docker ps; rm -rf x`.
- **Pro Rolle.** Eine Freigabe für `entwickler` gilt nicht für `architekt`.
- **`git push` ist grundsätzlich verboten.** Auch eine Freigabe von `git` ändert daran nichts, und es gibt keine Rückfrage. Der Agent bekommt sofort die Meldung „grundsätzlich verboten“. Auch `git -C <pfad> push` ist betroffen.
- **Vorsicht bei anderen Programmen mit Schreibwirkung.** `git` dauerhaft erlaubt noch `git commit` und `git reset --hard`. Die Engine kann das nicht abfangen, weil sie nur Dateien prüft. Freigeben solltest du so etwas nur bewusst.

### permissions.json: Beispiele

Die Datei liegt unter `permissions.json`. Oberste Ebene: Rollen. Pro Rolle ist der Wert entweder eine Liste (nur Schreibrechte) oder ein Objekt mit `write` und/oder `bash`. Beide Schlüssel sind optional.

**1. Nur Schreibrechte (ältere Form, wie bisher):**

```json
{
  "architekt": ["docs/glossar.md"]
}
```

**2. Schreibrechte und ein Programm:**

```json
{
  "entwickler": {
    "write": ["container/**", ".dockerignore"],
    "bash": ["docker"]
  }
}
```

**3. Nur ein Programm, keine Schreibrechte:**

```json
{
  "testentwickler": {
    "bash": ["node", "make"]
  }
}
```

**4. Mehrere Rollen zusammen:**

```json
{
  "architekt": ["docs/glossar.md"],
  "entwickler": {
    "write": ["container/**"],
    "bash": ["docker", "node"]
  },
  "testentwickler": {
    "write": ["test/**"]
  }
}
```

**5. Leere Datei oder leeres Objekt: nichts ist freigegeben.**

```json
{}
```

Nach `d` auf `docker compose up -d` sieht die Datei so aus (Rolle `entwickler`, bisher ohne Freigaben):

```json
{
  "entwickler": {
    "write": [],
    "bash": ["docker"]
  }
}
```

Hat die Rolle nur Bash-Freigaben und noch keine Schreibrechte, schreibt die Engine trotzdem das Objekt mit `"write": []`. Reine Schreibfreigaben bleiben in der Listenform.

**Fehler, die die Engine meldet:**

| Eintrag | Meldung |
|---|---|
| `{"hacker": ["x"]}` | `unbekannte Rolle "hacker"` |
| `{"entwickler": {"shell": ["x"]}}` | `unbekannter Schlüssel "shell" (erlaubt: write, bash)` |
| `{"entwickler": {"bash": "docker"}}` | `… (bash) braucht eine Liste von Zeichenketten` |
| `{"entwickler": "docker"}` | `braucht eine Liste von Mustern oder ein Objekt …` |

### Befehl von Hand freigeben

Wie bei den Schreibrechten kannst du den Programmnamen direkt eintragen, ohne dass vorher ein Befehl abgelehnt wurde. Der Eintrag muss dann eine Zeile unter der Rolle sein, wie in Beispiel 2 oben.

## Projektregeln: workflow.json

Das Tool arbeitet auf dem aktuellen Verzeichnis (dem Zielprojekt). Die Schreibrechte pro Rolle legt das Projekt in `workflow.json` im Projekt-Root fest. Fehlt die Datei, gelten die Standardregeln:

```json
{
  "rollen": {
    "architekt": { "write": ["docs/specs/**", "ARCHITECTURE.md"] },
    "entwickler": { "write": ["src/**", "package.json"], "deny": ["**/*.test.*"] }
  }
}
```

Angegebene Felder ersetzen die Standardregeln der Rolle, nicht angegebene bleiben. Dauerhafte Befehlsfreigaben liegen weiter in `permissions.json`.

## Wenn etwas hängt

- **"Arbeitsverzeichnis ist nicht sauber":** Committe oder verwirf die Änderungen (`redo`).
- **"verletzt die Schreibrechte":** Eine Datei liegt außerhalb der Rechte der Rolle, oder der Agent hat einen Schreibzugriff verweigert bekommen. Die Engine nennt Datei und Grund. Die Phase bleibt offen, der Verstoß wird gespeichert.
  - Die Engine fragt dich je Datei: `[t]` temporär (nur diese Phase), `[d]` dauerhaft oder `[n]` nein. Das Muster schlägt die Engine vor (Ordner mit `/**`), du kannst es ändern.
  - Dauerhafte Freigaben stehen in `permissions.json` und gehen mit dem nächsten Phasen-Commit ein. Die Änderung ist in der Pause sichtbar.
  - Ohne Freigabe: `redo` verwirft die Phase und startest sie neu.
  - Dateien der Deny-Liste (z. B. Testdateien für den Entwickler) und die Story-Datei lassen sich nicht freigeben.
  - Hat der Agent einen Schreibzugriff verweigert bekommen, setzt er nach der Freigabe die Phase fort.
  - Nicht interaktiv: `grant NN "<muster>" [--dauerhaft]`, danach `run NN` oder `approve NN`.
- **Befehl wird abgelehnt, obwohl du ihn erlaubt hast:** Prüfe, ob er Verkettung oder Umleitung enthält (dann nur `e`, nie `d`) und ob der Programmname in `permissions.json` unter genau der Rolle steht, die ihn braucht.
- **Dauerhafte Freigabe nach `redo` weg:** Das sollte nicht passieren. `redo` verwirft die Phase, behält aber die `permissions.json`. Liegt die Datei nicht im Repo, prüfe, ob der Eintrag dort steht.
- **Rücksprung nötig:** `back NN <phase>`. Den Rücksprung hast du selbst ausgelöst, es gibt kein Limit.

Die Rollen und ihre Rechte stehen in `roles/`. Das Modell dahinter steht in `docs/phasen.md`, die Architektur in `ARCHITECTURE.md`.
