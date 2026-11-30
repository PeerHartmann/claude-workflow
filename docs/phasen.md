# Vorgehensmodell: Phasen

## Ziel

Die Entwicklung eines Features läuft in festen Phasen ab. Jede Phase hat eine klar beschriebene Aufgabe, eine Rolle, Eingaben, Ergebnisse und Abnahmekriterien. Jede Phase endet mit einer Pause, in der ein Mensch das Ergebnis prüft und freigibt. Der Ablauf folgt diesem Modell und wird nicht spontan abgeändert.

## Grundprinzipien

- **Feste Reihenfolge.** Die Phasen laufen in der beschriebenen Reihenfolge. Der Ablauf ist nicht frei wählbar.
- **Ein Ergebnis pro Phase.** Jede Phase liefert ein benanntes Artefakt, das in der Pause geprüft werden kann.
- **Mensch entscheidet über Weitergehen.** Kein Übergang in die nächste Phase ohne explizite Freigabe.
- **Nachvollziehbarkeit.** Jede Phase hinterlässt einen eigenen Commit. Alle Commits eines Features liegen auf einem eigenen Branch `story/NN-slug`.

## Phasen

| # | Phase | Rolle | Eingabe | Ergebnis | Abnahme |
|---|---|---|---|---|---|
| 0 | **Entwurf** | Entwurf (Dialog mit dem Auftraggeber) | Idee des Auftraggebers | Userstory `docs/stories/NN-slug.md` | Form „Als … möchte ich … damit …“, überprüfbare Akzeptanzkriterien, offene Fragen im Abschnitt „Offene Fragen“ |
| 1 | **Spezifikation** | Architekt | Userstory (`docs/stories/NN-slug.md`), bestehende Dokumentation (`ARCHITECTURE.md`, Paket-Doku) | Beschreibung der betroffenen Bereiche, Schnittstellen, Datenmodell und Testplan je Akzeptanzkriterium sowie die Projektdokumentation, die den Soll-Stand nach der Umsetzung beschreibt (soweit bekannt) | Jedes Akzeptanzkriterium ist durch mindestens einen geplanten Test abgedeckt, Architekturregeln sind eingehalten, Dokumentation beschreibt den geplanten Stand und widerspricht weder Story noch Architekturregeln. Implementierungsdetails sind bewusst ausgenommen |
| 2 | **Test** | Testentwickler | Spezifikation | Tests, die zu diesem Zeitpunkt fehlschlagen | Tests sind vorhanden und schlagen aus fachlichen Gründen fehl, nicht wegen Syntaxfehlern |
| 3 | **Implementierung** | Entwickler | Spezifikation, Tests | Umsetzung der Spezifikation | Alle Tests sind grün, Typprüfung und Linting sind ohne Fehler |

## Pausen und Freigabe

- Nach jeder Phase hält der Ablauf an.
- In der Pause prüft ein Mensch das Ergebnis, zum Beispiel über die Änderungen im Versionsverlauf.
- Manuelle Anpassungen sind ausdrücklich erlaubt.
- Nach manuellen Anpassungen prüft der Mensch das Ergebnis erneut.
- Die Abnahme macht ausschließlich der Mensch. Automatische Prüfungen sind derzeit nicht vorgesehen (siehe Offene Punkte).
- Weiter geht es erst nach expliziter Freigabe. Die Freigabe markiert die Phase als `freigegeben` und löst den Commit aus.

## Zustand und Log

- Zustand steht im Abschnitt `## Workflow` der jeweiligen Story-Datei. Alle Phasen sind aufgeführt, jede mit einem Status:

  ```
  ## Workflow

  - [x] spezifikation: freigegeben
  - [ ] test: wartet auf Freigabe
  - [ ] implementierung: offen
  ```

- Status: `offen`, `wartet auf Freigabe` (Phase gelaufen, Ergebnis noch nicht freigegeben), `freigegeben`.
- Die nächste Phase ist die erste, die nicht `freigegeben` ist. Einen separaten Zeiger gibt es nicht.
- Nur die Engine ändert diesen Abschnitt. Die Story-Datei ist für Agenten schreibgeschützt.
- Jede Story-Datei beginnt mit einem YAML-Kopf, der die betroffenen Pakete nennt (`pakete: [backend, game]`).
- Log: JSON Lines pro Story unter `.workflow/logs/NN.jsonl`. Die Datei steht nicht unter Versionskontrolle und dient der Fehlersuche und Kostenkontrolle.

## Phase 0 im Detail: Entwurf

- Zweck: Der Auftraggeber beschreibt seine Idee im Dialog mit dem Agenten. Am Ende entsteht eine Userstory.
- Form: interaktiver Dialog im Terminal. Der Gesprächsverlauf bleibt nur innerhalb dieser Phase erhalten. Beendet wird mit `übernehmen`, danach folgt die übliche Freigabe.
- Die Story-Datei wird bei jeder Fassung neu geschrieben, damit sie im Editor verfolgt werden kann.
- Die Nummer vergibt die Engine (`neu`). Der Branch `story/NN-slug` entsteht beim ersten Speichern der Story-Datei.
- Schreibrechte: nur die Story-Datei dieser Nummer.
- Der Dialogverlauf wird im Log `.workflow/logs/NN.jsonl` festgehalten.

## Phase 1 im Detail

- Zweck: Die Userstory technisch so festlegen, dass Test und Implementierung ohne weitere Designentscheidung möglich sind. Die Phase liefert zugleich die gesamte Projektdokumentation, die durch die Story entsteht.
- Eingabe ist die Userstory aus Phase 0.
- Ablage der Userstories: zentral in `docs/stories/NN-slug.md`, die Nummerierung ist global und fortlaufend. Jede Story nennt im Kopf die betroffenen Pakete, z. B. `pakete: [backend, game, controller]`. So lassen sich Stories pro Modul filtern, ohne sie zu verschieben.
- Die Dokumentation beschreibt den Soll-Stand nach der Umsetzung: Architektur, Schnittstellen (API), Datenmodell und das für Nutzer relevante Verhalten. Sie wird, soweit bekannt, vollständig in dieser Phase erstellt oder aktualisiert.
- Nicht Teil der Dokumentation sind Implementierungsdetails. Diese werden als Docs-as-Code direkt im Code dokumentiert.
- Ablage der Dokumentation: an den bestehenden Orten (`ARCHITECTURE.md`, `packages/*/ARCHITECTURE.md`).

## Rücksprünge

- Nur definierte Rücksprünge sind zulässig: Von Test oder Implementierung zurück zur Spezifikation, wenn die Tests an der falschen Stelle stehen oder die Spezifikation fehlerhaft ist. Von der Implementierung zurück zur Test-Phase ist nicht vorgesehen; Änderungen an Tests laufen über die Spezifikation.
- Rücksprünge löst ein Mensch aus (`workflow back NN <phase>`). Sie setzen die genannte Phase und alle späteren auf `offen`. Die Historie bleibt erhalten, der Rücksprung erzeugt einen eigenen Commit.
- Es gibt kein Schleifenlimit.

## Offene Punkte

- Eine Review-Phase (Abgleich Umsetzung gegen Story, Spezifikation, Dokumentation und Architekturregeln) ist aus dem Ablauf herausgenommen. Ob und wann sie wieder aufgenommen wird, ist offen.
- Eine End-to-End-Phase für Browser- und Handy-Verifikation kommt später.
- Automatische Prüfungen pro Phase (Tests, Typprüfung, Lint, semantischer Prüf-Agent) kommen später. Bis dahin entscheidet der Mensch allein.

## Nachbessern und Entscheidungsprotokoll

- In der Pause kann eine wartende Phase nachgebessert werden (`nachbessern`). Der Agent setzt dabei seine Session fort und kennt seine früheren Entscheidungen.
- Ist die Session nicht mehr verfügbar, bekommt der Agent das Entscheidungsprotokoll als Kontext.
- Das Protokoll liegt unter `.tmp/` im Projekt-Root und ist ignoriert. Es wird bei der Freigabe oder beim Verwerfen gelöscht.

## Änderungsvermerk

- **Phase 0 „Entwurf“ eingeführt.** Die Userstory entsteht nun im Dialog mit dem Agenten statt als fertige Eingabe. Die frühere Aussage, die Erstellung von Userstories sei nicht Teil des Modells, entfällt. Abnahme und Ablauf der übrigen Phasen bleiben unverändert.

## Folgeschritte

1. **Vorgehensmodell** (dieses Dokument): abgestimmt, bevor der nächste Schritt beginnt.
2. **Umsetzung als Code:** Das Modell wird später als Code formuliert. Der Code ist Dokumentation im Sinne von Docs-as-Code: Die Phasen, Rollen und Abnahmen liegen als versionierte Beschreibung im Projekt und erzeugen den Ablauf, statt ihn nur zu beschreiben.
3. **Rollen:** Die Beschreibung der einzelnen Rollen folgt, nachdem das Modell steht. Es gibt drei Rollen (Architekt, Testentwickler, Entwickler).
