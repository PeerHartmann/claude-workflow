import { describe, expect, it } from "vitest";
import { DEFAULT_RULES, explainViolation, parseProjectRules, violations } from "../src/rules.js";

/** Beispiel einer `workflow.json` für ein Monorepo mit `packages/*`. */
const MONOREPO = JSON.stringify({
  rollen: {
    architekt: { write: ["docs/specs/**", "ARCHITECTURE.md", "packages/*/ARCHITECTURE.md"] },
    entwickler: { write: ["packages/*/src/**", "packages/*/package.json"], deny: ["**/*.test.*"] },
  },
});

describe("parseProjectRules", () => {
  it("ohne Datei gelten die Standardregeln", () => {
    expect(parseProjectRules("")).toEqual(DEFAULT_RULES);
  });

  it("überschreibt nur die angegebenen Felder einer Rolle", () => {
    const rules = parseProjectRules(JSON.stringify({ rollen: { entwickler: { write: ["app/**"] } } }));
    expect(rules.entwickler.write).toEqual(["app/**"]);
    expect(rules.entwickler.deny).toEqual(DEFAULT_RULES.entwickler.deny);
    expect(rules.architekt).toEqual(DEFAULT_RULES.architekt);
  });

  it("Monorepo-Beispiel: Architekt darf Package-Doku, Entwickler Package-Quellcode", () => {
    const rules = parseProjectRules(MONOREPO);
    expect(violations("architekt", ["packages/a/ARCHITECTURE.md", "src/x.ts"], [], rules)).toEqual(["src/x.ts"]);
    expect(violations("entwickler", ["packages/a/src/room.ts", "src/room.ts"], [], rules)).toEqual(["src/room.ts"]);
    expect(explainViolation("entwickler", "packages/a/src/room.test.ts", rules)).toContain("ausdrücklich verboten");
  });

  it("lehnt unbekannte Rollen und falsche Typen ab", () => {
    expect(() => parseProjectRules(JSON.stringify({ rollen: { hausmeister: {} } }))).toThrow(/unbekannte Rolle/);
    expect(() => parseProjectRules(JSON.stringify({ rollen: { entwickler: { write: "src/**" } } }))).toThrow(
      /Liste von Zeichenketten/,
    );
  });
});
