import { describe, expect, it } from "vitest";
import { getStatuses, nextPhase, parsePakete, resetFrom, setStatuses } from "../src/story.js";

const STORY = `---
pakete: [backend, game]
---

# Userstory 01: Test

Text.
`;

const ALL_FREI = {
  entwurf: "freigegeben",
  spezifikation: "freigegeben",
  test: "freigegeben",
  implementierung: "freigegeben",
} as const;

describe("parsePakete", () => {
  it("liest die Pakete aus dem YAML-Kopf", () => {
    expect(parsePakete(STORY)).toEqual(["backend", "game"]);
  });

  it("liefert eine leere Liste ohne Kopf", () => {
    expect(parsePakete("# Story")).toEqual([]);
  });
});

describe("getStatuses", () => {
  it("setzt alle Phasen ohne Abschnitt auf offen", () => {
    expect(getStatuses(STORY)).toEqual({
      entwurf: "offen",
      spezifikation: "offen",
      test: "offen",
      implementierung: "offen",
    });
  });

  it("liest den Abschnitt Workflow", () => {
    const text = `${STORY}\n## Workflow\n\n- [x] entwurf: freigegeben\n- [x] spezifikation: freigegeben\n- [ ] test: wartet auf Freigabe\n- [ ] implementierung: offen\n`;
    expect(getStatuses(text)).toEqual({
      entwurf: "freigegeben",
      spezifikation: "freigegeben",
      test: "wartet auf Freigabe",
      implementierung: "offen",
    });
  });
});

describe("setStatuses", () => {
  it("hängt den Abschnitt ans Ende an, wenn er fehlt", () => {
    const text = setStatuses(STORY, getStatuses(STORY));
    expect(text.startsWith(STORY.trimEnd())).toBe(true);
    expect(text).toContain(
      "## Workflow\n\n- [ ] entwurf: offen\n- [ ] spezifikation: offen\n- [ ] test: offen\n- [ ] implementierung: offen\n",
    );
  });

  it("ersetzt den bestehenden Abschnitt und lässt den Rest unverändert", () => {
    const withSection = `# Titel\n\n## Workflow\n\n- [ ] spezifikation: offen\n\n## Notizen\n\nBleibt.\n`;
    const text = setStatuses(withSection, { ...getStatuses(""), spezifikation: "freigegeben" });
    expect(text).toBe(
      `# Titel\n\n## Workflow\n\n- [ ] entwurf: offen\n- [x] spezifikation: freigegeben\n- [ ] test: offen\n- [ ] implementierung: offen\n\n## Notizen\n\nBleibt.\n`,
    );
  });

  it("ist idempotent", () => {
    const once = setStatuses(STORY, getStatuses(STORY));
    expect(setStatuses(once, getStatuses(once))).toBe(once);
  });
});

describe("nextPhase", () => {
  it("ist die erste nicht freigegebene Phase", () => {
    expect(
      nextPhase({ ...ALL_FREI, spezifikation: "wartet auf Freigabe", test: "offen", implementierung: "offen" }),
    ).toBe("spezifikation");
  });

  it("ist undefined, wenn alle freigegeben sind", () => {
    expect(nextPhase({ ...ALL_FREI })).toBeUndefined();
  });
});

describe("resetFrom", () => {
  it("setzt die Phase und alle späteren auf offen, frühere bleiben", () => {
    expect(
      resetFrom({ ...ALL_FREI, test: "wartet auf Freigabe", implementierung: "offen" }, "spezifikation"),
    ).toEqual({
      entwurf: "freigegeben",
      spezifikation: "offen",
      test: "offen",
      implementierung: "offen",
    });
  });

  it("wirft bei unbekannter Phase", () => {
    expect(() => resetFrom(getStatuses(STORY), "unbekannt")).toThrow();
  });
});
