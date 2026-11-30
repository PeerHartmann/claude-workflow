export type RoleId = "entwurf" | "architekt" | "testentwickler" | "entwickler";

/** `auftrag`: ein Agentenlauf. `dialog`: interaktive Schleife mit dem Auftraggeber. */
export type PhaseModus = "auftrag" | "dialog";

export interface PhaseDef {
  id: string;
  rolle: RoleId;
  modus: PhaseModus;
  eingabe: string;
  ergebnis: string;
  abnahme: string[];
  /** Optional: Modell für diese Phase. Ohne Angabe gilt der SDK-Standard. */
  model?: string;
}

/** Einzige ausführbare Quelle der Phasen. docs/phasen.md beschreibt sie für Menschen. */
export const PHASES: readonly PhaseDef[] = [
  {
    id: "entwurf",
    rolle: "entwurf",
    modus: "dialog",
    eingabe: "Idee des Auftraggebers im Dialog",
    ergebnis: "docs/stories/NN-slug.md als Userstory",
    abnahme: [
      "Die Story hat die Form „Als … möchte ich … damit …“",
      "Jedes Akzeptanzkriterium ist überprüfbar formuliert",
      "Offene Fragen stehen im Abschnitt „Offene Fragen“",
    ],
  },
  {
    id: "spezifikation",
    rolle: "architekt",
    modus: "auftrag",
    eingabe: "Userstory, ARCHITECTURE.md, Paket-Dokumentation",
    ergebnis:
      "docs/specs/NN-slug.md mit Testplan je Akzeptanzkriterium, aktualisierte Soll-Dokumentation",
    abnahme: [
      "Jedes Akzeptanzkriterium ist durch mindestens einen geplanten Test abgedeckt",
      "Architekturregeln sind eingehalten",
      "Dokumentation beschreibt den geplanten Stand und widerspricht weder Story noch Architekturregeln",
    ],
  },
  {
    id: "test",
    rolle: "testentwickler",
    modus: "auftrag",
    eingabe: "Spezifikation",
    ergebnis: "Tests, die zu diesem Zeitpunkt fehlschlagen",
    abnahme: [
      "Tests sind vorhanden",
      "Sie schlagen aus fachlichen Gründen fehl, nicht wegen Syntaxfehlern",
    ],
  },
  {
    id: "implementierung",
    rolle: "entwickler",
    modus: "auftrag",
    eingabe: "Spezifikation, Tests",
    ergebnis: "Umsetzung der Spezifikation",
    abnahme: ["Alle Tests sind grün", "Typprüfung und Linting sind ohne Fehler"],
  },
];

export function phaseDef(id: string): PhaseDef {
  const def = PHASES.find((p) => p.id === id);
  if (!def) throw new Error(`Unbekannte Phase: ${id}`);
  return def;
}
