export type RoleId = "architekt" | "testentwickler" | "entwickler";

export interface PhaseDef {
  id: string;
  rolle: RoleId;
  eingabe: string;
  ergebnis: string;
  abnahme: string[];
  /** Optional: Modell für diese Phase. Ohne Angabe gilt der SDK-Standard. */
  model?: string;
}

/** Einzige ausführbare Quelle der Phasen. docs/phasen.md beschreibt sie für Menschen. */
export const PHASES: readonly PhaseDef[] = [
  {
    id: "spezifikation",
    rolle: "architekt",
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
