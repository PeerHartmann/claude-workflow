import { describe, expect, it } from "vitest";
import {
  commandName,
  decideTool,
  explainViolation,
  isBashAllowed,
  isForbidden,
  isNeverAllowed,
  isPlainCommand,
  parsePermissions,
  serializePermissions,
  violations,
} from "../src/rules.js";

const ROOT = "/repo";

describe("violations", () => {
  it("lässt den Architekten nur Dokumentation schreiben", () => {
    expect(
      violations("architekt", [
        "docs/specs/01-x.md",
        "ARCHITECTURE.md",
        "packages/backend/ARCHITECTURE.md",
        "packages/backend/src/a.ts",
        "docs/stories/01-x.md",
      ]),
    ).toEqual(["packages/backend/src/a.ts", "docs/stories/01-x.md"]);
  });

  it("lässt den Testentwickler nur Testdateien schreiben", () => {
    expect(
      violations("testentwickler", ["packages/backend/src/room.test.ts", "packages/backend/src/room.ts"]),
    ).toEqual(["packages/backend/src/room.ts"]);
  });

  it("verbietet dem Entwickler Testdateien, erlaubt Produktcode", () => {
    expect(
      violations("entwickler", [
        "packages/backend/src/room.ts",
        "packages/backend/src/room.test.ts",
        "packages/backend/package.json",
        "packages/backend/test/helper.ts",
        "docs/specs/01-x.md",
      ]),
    ).toEqual([
      "packages/backend/src/room.test.ts",
      "packages/backend/test/helper.ts",
      "docs/specs/01-x.md",
    ]);
  });
});

describe("Entwurf und Protokoll", () => {
  it("erlaubt jeder Rolle das Entscheidungsprotokoll unter .tmp/workflow", () => {
    expect(violations("entwickler", [".tmp/workflow/01-implementierung.md"])).toEqual([]);
    expect(violations("entwurf", [".tmp/workflow/01-entwurf.md"])).toEqual([]);
  });

  it("erlaubt dem Entwurf nur die Story-Datei seiner Nummer", () => {
    expect(violations("entwurf", ["docs/stories/02-spiel.md"], ["docs/stories/02-*.md"])).toEqual([]);
    expect(violations("entwurf", ["docs/stories/01-anderes.md"], ["docs/stories/02-*.md"])).toEqual([
      "docs/stories/01-anderes.md",
    ]);
    expect(violations("entwurf", ["docs/specs/02-spiel.md"], ["docs/stories/02-*.md"])).toEqual([
      "docs/specs/02-spiel.md",
    ]);
  });
});

describe("isBashAllowed", () => {
  it("erlaubt die Vertragsbefehle und lesendes Git", () => {
    expect(isBashAllowed("entwickler", "npm test")).toBe(true);
    expect(isBashAllowed("entwickler", "npm run typecheck")).toBe(true);
    expect(isBashAllowed("testentwickler", "git status")).toBe(true);
    expect(isBashAllowed("architekt", "git log")).toBe(true);
  });

  it("verbietet Schreib-Git, Shell-Verkettung und npm-Fremdbefehle", () => {
    expect(isBashAllowed("entwickler", "git commit -m x")).toBe(false);
    expect(isBashAllowed("entwickler", "rm -rf packages")).toBe(false);
    expect(isBashAllowed("entwickler", "npm test && rm -rf x")).toBe(false);
    expect(isBashAllowed("entwickler", "git diff --output=/tmp/x")).toBe(false);
    expect(isBashAllowed("architekt", "npm test")).toBe(false);
  });
});

describe("Befehlsfreigaben", () => {
  it("erlaubt einen freigegebenen Programmnamen mit beliebigen Argumenten", () => {
    expect(isBashAllowed("entwickler", "docker compose up -d", ["docker"])).toBe(true);
    expect(isBashAllowed("entwickler", "docker", ["docker"])).toBe(true);
    expect(isBashAllowed("entwickler", "podman ps", ["docker"])).toBe(false);
  });

  it("lässt Verkettung auch bei freigegebenem Programm nicht zu", () => {
    expect(isBashAllowed("entwickler", "docker ps; rm -rf x", ["docker"])).toBe(false);
    expect(isBashAllowed("entwickler", "docker ps > out.txt", ["docker"])).toBe(false);
    expect(isBashAllowed("entwickler", "docker $(id)", ["docker"])).toBe(false);
  });

  it("git push bleibt auch mit Freigabe verboten und wird nicht erfragt", () => {
    expect(isBashAllowed("entwickler", "git push", ["git"])).toBe(false);
    expect(isBashAllowed("entwickler", "git -C packages/x push origin main", ["git"])).toBe(false);
    expect(decideTool("entwickler", "Bash", { command: "git push" }, ROOT, [], ["git"])).toEqual({
      behavior: "deny",
      message: "Befehl ist für Agenten grundsätzlich verboten: git push",
    });
    expect(isNeverAllowed("git log --oneline")).toBe(false);
  });

  it("Freigabe gilt pro Rolle, nicht für andere", () => {
    expect(isBashAllowed("architekt", "docker ps", [])).toBe(false);
  });

  it("commandName nimmt das erste Wort, isPlainCommand erkennt Shell-Metazeichen", () => {
    expect(commandName("  docker compose up -d ")).toBe("docker");
    expect(isPlainCommand("docker compose up -d")).toBe(true);
    expect(isPlainCommand("docker ps && x")).toBe(false);
  });

  it("decideTool liefert den Befehl im Deny, damit der Mensch entscheiden kann", () => {
    expect(decideTool("entwickler", "Bash", { command: "docker ps" }, ROOT)).toEqual({
      behavior: "deny",
      message: 'Befehl nicht erlaubt für Rolle "entwickler": docker ps',
      command: "docker ps",
    });
    expect(decideTool("entwickler", "Bash", { command: "docker ps" }, ROOT, [], ["docker"])).toEqual({
      behavior: "allow",
    });
  });

  it("decideTool meldet verweigerte Schreibzugriffe weiterhin über den Pfad", () => {
    expect(decideTool("entwickler", "Write", { file_path: "a.test.ts" }, ROOT)).toMatchObject({ path: "a.test.ts" });
  });
});

describe("decideTool", () => {
  it("erlaubt Lesezugriffe überall", () => {
    expect(decideTool("architekt", "Read", { file_path: "packages/backend/src/a.ts" }, ROOT)).toEqual({
      behavior: "allow",
    });
  });

  it("prüft Schreibzugriffe gegen die Rollenregeln", () => {
    expect(
      decideTool("entwickler", "Edit", { file_path: `${ROOT}/packages/backend/src/a.ts` }, ROOT).behavior,
    ).toBe("allow");
    expect(
      decideTool("entwickler", "Write", { file_path: "packages/backend/src/a.test.ts" }, ROOT).behavior,
    ).toBe("deny");
  });

  it("verweigert Schreibzugriffe außerhalb des Projekts", () => {
    expect(decideTool("entwickler", "Write", { file_path: "/etc/hosts" }, ROOT).behavior).toBe("deny");
    expect(decideTool("entwickler", "Write", { file_path: "../other/a.ts" }, ROOT).behavior).toBe("deny");
  });

  it("verweigert unbekannte Werkzeuge", () => {
    expect(decideTool("entwickler", "WebFetch", { url: "https://x" }, ROOT).behavior).toBe("deny");
  });
});

describe("dauerhafte Freigaben", () => {
  it("parsePermissions liest Rollen und Muster, leerer Text ist leer", () => {
    expect(parsePermissions("")).toEqual({});
    expect(parsePermissions('{"entwickler":["container/**"]}')).toEqual({
      entwickler: { write: ["container/**"], bash: [] },
    });
  });

  it("parsePermissions liest die Objektform mit write und bash, beide Schlüssel optional", () => {
    expect(
      parsePermissions('{"entwickler":{"write":["container/**"],"bash":["docker"]},"architekt":{"bash":["make"]}}'),
    ).toEqual({
      entwickler: { write: ["container/**"], bash: ["docker"] },
      architekt: { write: [], bash: ["make"] },
    });
  });

  it("parsePermissions lehnt unbekannte Schlüssel im Objekt ab", () => {
    expect(() => parsePermissions('{"entwickler":{"shell":["x"]}}')).toThrow('unbekannter Schlüssel "shell"');
  });

  it("serializePermissions schreibt reine Schreibrechte als Liste, Bash-Freigaben als Objekt", () => {
    const text = serializePermissions({
      architekt: { write: ["docs/glossar.md"], bash: [] },
      entwickler: { write: ["container/**"], bash: ["docker"] },
    });
    expect(JSON.parse(text)).toEqual({
      architekt: ["docs/glossar.md"],
      entwickler: { write: ["container/**"], bash: ["docker"] },
    });
    expect(parsePermissions(text)).toEqual({
      architekt: { write: ["docs/glossar.md"], bash: [] },
      entwickler: { write: ["container/**"], bash: ["docker"] },
    });
  });

  it("parsePermissions lehnt unbekannte Rollen und falsche Typen ab", () => {
    expect(() => parsePermissions('{"hacker":["x"]}')).toThrow("unbekannte Rolle");
    expect(() => parsePermissions('{"entwickler":"x"}')).toThrow("Liste von Mustern");
    expect(() => parsePermissions("[]")).toThrow("erwartet ein Objekt");
  });

  it("erweitert die Schreibrechte um die Freigabe", () => {
    const freigabe = ["container/**", ".dockerignore"];
    expect(violations("entwickler", ["container/Dockerfile", ".dockerignore"], freigabe)).toEqual([]);
    expect(violations("entwickler", ["container/Dockerfile"])).toEqual(["container/Dockerfile"]);
  });

  it("Deny-Liste bleibt auch mit Freigabe hart", () => {
    expect(violations("entwickler", ["container/test/build.test.mjs"], ["container/**"])).toEqual([
      "container/test/build.test.mjs",
    ]);
    expect(isForbidden("entwickler", "packages/backend/src/a.test.ts")).toBe(true);
    expect(isForbidden("entwickler", "container/Dockerfile")).toBe(false);
  });

  it("explainViolation nennt Grund und erlaubte Pfade", () => {
    expect(explainViolation("entwickler", "container/Dockerfile")).toContain('nicht in den Schreibrechten der Rolle "entwickler"');
    expect(explainViolation("entwickler", "packages/backend/src/a.test.ts")).toContain("ausdrücklich verboten");
  });
});

describe("Build und Schreibverweigerung", () => {
  it("erlaubt npm run build im Vertrag", () => {
    expect(isBashAllowed("entwickler", "npm run build")).toBe(true);
    expect(isBashAllowed("testentwickler", "npm run build")).toBe(true);
  });

  it("gibt den Pfad bei verweigertem Schreibzugriff zurück", () => {
    expect(decideTool("entwickler", "Write", { file_path: "container/Dockerfile" }, ROOT)).toEqual({
      behavior: "deny",
      message: 'Rolle "entwickler" darf container/Dockerfile nicht schreiben.',
      path: "container/Dockerfile",
    });
    expect(decideTool("entwickler", "Write", { file_path: "container/Dockerfile" }, ROOT, ["container/**"])).toEqual({
      behavior: "allow",
    });
  });
});
