import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AgentRequest, AgentRunner, CommandAnswer, CommandQuestion } from "../src/agent.js";
import { Engine } from "../src/engine.js";
import { createGit } from "../src/git.js";
import type { RoleId } from "../src/phases.js";

// Git braucht eine Identität für Commits in den Testrepos.
beforeAll(() => {
  process.env.GIT_AUTHOR_NAME = "test";
  process.env.GIT_AUTHOR_EMAIL = "test@example.invalid";
  process.env.GIT_COMMITTER_NAME = "test";
  process.env.GIT_COMMITTER_EMAIL = "test@example.invalid";
});

const STORY_FILE = "docs/stories/01-test-story.md";
// Story 01 ist bereits entworfen, daher ist Entwurf freigegeben.
const STORY = `---
pakete: [backend]
---

# Userstory 01: Test

## Workflow

- [x] entwurf: freigegeben
- [ ] spezifikation: offen
- [ ] test: offen
- [ ] implementierung: offen
`;

function git(root: string, args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" });
}

function createRepo(): string {
  const root = mkdtempSync(join(tmpdir(), "wf-"));
  git(root, ["init", "-q", "-b", "main"]);
  writeFileSync(join(root, ".gitignore"), ".workflow/\n.tmp/\n");
  mkdirSync(join(root, "docs/stories"), { recursive: true });
  writeFileSync(join(root, STORY_FILE), STORY);
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "init"]);
  return root;
}

function write(root: string, rel: string, content: string): void {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), content);
}

type Action = (req: AgentRequest) => void;

/**
 * Agent-Attrappe: führt pro Rolle eine Aktion im Repo aus und zeichnet die Aufrufe auf.
 * `denials`: Schreibversuche, die beim ersten Lauf der Rolle verweigert werden.
 */
function fakeAgent(actions: Partial<Record<RoleId, Action>>, denials: Partial<Record<RoleId, string[]>> = {}) {
  const calls: AgentRequest[] = [];
  const agent: AgentRunner = {
    async run(req) {
      const firstRun = !calls.some((c) => c.role === req.role);
      calls.push(req);
      actions[req.role]?.(req);
      return {
        text: `Antwort ${calls.length}`,
        sessionId: `s-${calls.length}`,
        costUsd: 0.01,
        durationMs: 1,
        reasoning: req.reasoning ? [`Denkstand ${calls.length}`] : [],
        denied: firstRun ? (denials[req.role] ?? []) : [],
      };
    },
  };
  return { agent, calls };
}

const SPEC: Action = (r) => write(r.cwd, "docs/specs/01-test-story.md", "# Spec\n");
const TEST_OK: Action = (r) => write(r.cwd, "packages/backend/src/room.test.ts", "test\n");

function setup(actions: Partial<Record<RoleId, Action>>, reasoning = false, denials = {}) {
  const root = createRepo();
  const { agent, calls } = fakeAgent(actions, denials);
  const engine = new Engine({ root, git: createGit(root), agent, reasoning });
  return { root, engine, calls };
}

function read(root: string, rel: string): string {
  return readFileSync(join(root, rel), "utf8");
}

describe("Engine: Phasen der Story 01", () => {
  let root: string;
  let engine: Engine;
  let calls: AgentRequest[];

  beforeEach(() => {
    ({ root, engine, calls } = setup({ architekt: SPEC }));
  });

  it("führt die Phase aus, markiert sie als wartend und committet noch nicht", async () => {
    const outcome = await engine.run("01");

    expect(outcome).toEqual({ kind: "wartet", phase: "spezifikation" });
    expect(git(root, ["branch", "--show-current"]).trim()).toBe("story/01-test-story");
    expect(git(root, ["rev-list", "--count", "HEAD"]).trim()).toBe("1");
    expect(read(root, STORY_FILE)).toContain("- [ ] spezifikation: wartet auf Freigabe");
    expect(calls).toHaveLength(1);
    expect(calls[0].role).toBe("architekt");
    expect(calls[0].prompt).toContain("Userstory");
  });

  it("approve committet mit Phasen-Nachricht und markiert die Phase als freigegeben", async () => {
    await engine.run("01");
    await engine.approve("01");

    expect(git(root, ["log", "-1", "--format=%s"]).trim()).toBe("01: spezifikation");
    expect(git(root, ["status", "--porcelain"]).trim()).toBe("");
    expect(read(root, STORY_FILE)).toContain("- [x] spezifikation: freigegeben");
  });

  it("nimmt manuelle Anpassungen in der Pause in den Freigabe-Commit auf", async () => {
    await engine.run("01");
    write(root, "docs/specs/01-test-story.md", "# Spec, von Hand korrigiert\n");
    await engine.approve("01");

    expect(git(root, ["show", "HEAD:docs/specs/01-test-story.md"])).toContain("von Hand korrigiert");
  });

  it("meldet einen Verstoß gegen die Schreibrechte und lässt die Phase offen", async () => {
    ({ root, engine, calls } = setup({
      architekt: (r) => {
        SPEC(r);
        write(r.cwd, "packages/backend/src/room.ts", "// verboten\n");
      },
    }));

    const outcome = await engine.run("01");

    expect(outcome).toEqual({
      kind: "verstoss",
      phase: "spezifikation",
      role: "architekt",
      files: ["packages/backend/src/room.ts"],
      blocked: [],
      forbidden: [],
      reasons: { "packages/backend/src/room.ts": expect.stringContaining("Schreibrechten der Rolle") },
    });
    expect(read(root, STORY_FILE)).toContain("- [ ] spezifikation: offen");
    expect(read(root, STORY_FILE)).not.toContain("wartet auf Freigabe");
  });

  it("verweigert den Start bei unsauberem Arbeitsverzeichnis", async () => {
    await engine.run("01");
    await engine.approve("01");
    write(root, "packages/backend/src/unfertig.ts", "x\n");

    await expect(engine.run("01")).rejects.toThrow("nicht sauber");
  });

  it("approve ohne wartende Phase wirft einen Fehler", async () => {
    await expect(engine.approve("01")).rejects.toThrow("Keine Phase wartet");
  });

  it("redo verwirft Änderungen und gibt den Hinweis an den Agenten weiter", async () => {
    await engine.run("01");
    write(root, "docs/specs/01-test-story.md", "# verworfen\n");

    const outcome = await engine.redo("01", "Bitte Schnittstelle präzisieren");

    expect(outcome).toEqual({ kind: "wartet", phase: "spezifikation" });
    expect(calls).toHaveLength(2);
    expect(calls[1].prompt).toContain("Hinweis des Menschen: Bitte Schnittstelle präzisieren");
    expect(read(root, "docs/specs/01-test-story.md")).toBe("# Spec\n");
  });

  it("läuft alle Phasen bis zum Abschluss durch", async () => {
    ({ root, engine, calls } = setup({
      architekt: SPEC,
      testentwickler: TEST_OK,
      entwickler: (r) => write(r.cwd, "packages/backend/src/room.ts", "export {};\n"),
    }));

    expect(await engine.run("01")).toEqual({ kind: "wartet", phase: "spezifikation" });
    await engine.approve("01");
    expect(await engine.run("01")).toEqual({ kind: "wartet", phase: "test" });
    await engine.approve("01");
    expect(await engine.run("01")).toEqual({ kind: "wartet", phase: "implementierung" });
    await engine.approve("01");
    expect(await engine.run("01")).toEqual({ kind: "abgeschlossen" });

    expect(git(root, ["log", "--format=%s"]).trim().split("\n")).toEqual([
      "01: implementierung",
      "01: test",
      "01: spezifikation",
      "init",
    ]);
  });

  it("back setzt die Phase und spätere zurück und committet nur die Story", async () => {
    await engine.run("01");
    await engine.approve("01");
    await engine.back("01", "spezifikation");

    expect(git(root, ["log", "-1", "--format=%s"]).trim()).toBe("01: zurück zu spezifikation");
    expect(read(root, STORY_FILE)).toContain("- [ ] spezifikation: offen");
    expect(git(root, ["status", "--porcelain"]).trim()).toBe("");
  });

  it("schreibt ein Log im JSON-Lines-Format", async () => {
    await engine.run("01");
    const events = read(root, ".workflow/logs/01.jsonl")
      .trim()
      .split("\n")
      .map((l) => (JSON.parse(l) as { event: string }).event);
    expect(events).toEqual(["phase_start", "agent_fertig", "phase_wartet"]);
  });

  it("schreibt Reasoning nur mit Opt-in in ein eigenes Log", async () => {
    ({ root, engine, calls } = setup({ architekt: SPEC }, true));
    await engine.run("01");

    expect(calls[0].reasoning).toBe(true);
    const entries = read(root, ".workflow/logs/01.reasoning.jsonl")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { event: string; phase: string; blocks: string[] });
    expect(entries).toEqual([
      expect.objectContaining({ event: "reasoning", phase: "spezifikation", blocks: ["Denkstand 1"] }),
    ]);
    // Das Hauptlog bleibt unverändert, Reasoning steht nicht darin.
    expect(read(root, ".workflow/logs/01.jsonl")).not.toContain("Denkstand");
  });

  it("schreibt ohne Opt-in kein Reasoning-Log", async () => {
    await engine.run("01");

    expect(calls[0].reasoning).toBe(false);
    expect(existsSync(join(root, ".workflow/logs/01.reasoning.jsonl"))).toBe(false);
  });

  it("nennt dem Agenten den Protokollpfad und speichert die Session", async () => {
    await engine.run("01");

    expect(calls[0].prompt).toContain(".tmp/workflow/01-spezifikation.md");
    expect(JSON.parse(read(root, ".workflow/sessions/01-spezifikation.json"))).toEqual({ sessionId: "s-1" });
  });

  it("entfernt Protokoll und Session bei approve", async () => {
    await engine.run("01");
    write(root, ".tmp/workflow/01-spezifikation.md", "# Protokoll\n");
    await engine.approve("01");

    expect(existsSync(join(root, ".tmp/workflow/01-spezifikation.md"))).toBe(false);
    expect(existsSync(join(root, ".workflow/sessions/01-spezifikation.json"))).toBe(false);
  });

  it("nachbessern setzt die Session der Phase fort und lässt die Phase wartend", async () => {
    await engine.run("01");
    const outcome = await engine.nachbessern("01", "Bitte die Schnittstelle genauer beschreiben");

    expect(outcome).toEqual({ kind: "wartet", phase: "spezifikation" });
    expect(calls[1].resume).toBe("s-1");
    expect(calls[1].prompt).toContain("Bitte die Schnittstelle genauer beschreiben");
    expect(read(root, STORY_FILE)).toContain("- [ ] spezifikation: wartet auf Freigabe");
  });

  it("nachbessern ohne Session nutzt das Entscheidungsprotokoll als Kontext", async () => {
    await engine.run("01");
    write(root, ".tmp/workflow/01-spezifikation.md", "# Entschieden: REST statt WebSocket\n");
    rmSession(root, "01-spezifikation");

    await engine.nachbessern("01", "Bitte Fehlerfälle ergänzen");

    expect(calls[1].resume).toBeUndefined();
    expect(calls[1].prompt).toContain("Entschieden: REST statt WebSocket");
  });

  it("nachbessern ohne Session und Protokoll wirft einen Fehler", async () => {
    await engine.run("01");
    rmSession(root, "01-spezifikation");

    await expect(engine.nachbessern("01", "x")).rejects.toThrow("Kein Kontext");
  });

  it("nachbessern mit Verstoß setzt die Phase zurück auf offen", async () => {
    await engine.run("01");
    ({ root, engine, calls } = setupExisting(root, {
      architekt: (r) => write(r.cwd, "packages/backend/src/room.ts", "// verboten\n"),
    }));
    await engine.run("01").catch(() => undefined);

    const outcome = await engine.nachbessern("01", "mach was");

    expect(outcome.kind).toBe("verstoss");
    expect(read(root, STORY_FILE)).toContain("- [ ] spezifikation: offen");
  });
});

describe("Engine: Entwurf-Dialog", () => {
  const STORY_02 = `---\npakete: [game]\n---\n\n# Userstory 02: Spiel starten\n\nAls Person am Bildschirm möchte ich das Spiel starten.\n`;

  it("vergibt die nächste freie Nummer", async () => {
    const { engine } = setup({});
    expect(await engine.allocate()).toBe("02");
  });

  it("legt den Branch beim ersten Speichern an und übernimmt die Story", async () => {
    const dialog: Action = (r) => write(r.cwd, "docs/stories/02-spiel-starten.md", STORY_02);
    const { root, engine, calls } = setup({ entwurf: dialog });

    const opening = await engine.dialogOpen("02");
    expect(opening?.reply).toBe("Antwort 1");
    expect(calls[0].extraWrite).toEqual(["docs/stories/02-*.md"]);
    expect(git(root, ["branch", "--show-current"]).trim()).toBe("story/02-spiel-starten");

    await engine.dialogFinish("02");
    expect(read(root, "docs/stories/02-spiel-starten.md")).toContain("- [ ] entwurf: wartet auf Freigabe");

    await engine.approve("02");
    expect(git(root, ["log", "-1", "--format=%s"]).trim()).toBe("02: entwurf");
  });

  it("setzt die Session im Dialog fort", async () => {
    const { engine, calls } = setup({ entwurf: (r) => write(r.cwd, "docs/stories/02-spiel-starten.md", STORY_02) });

    await engine.dialogOpen("02");
    await engine.dialogTurn("02", "Die Story soll Einzelspieler abdecken");

    expect(calls[1].resume).toBe("s-1");
    expect(calls[1].prompt).toContain("Die Story soll Einzelspieler abdecken");
  });

  it("meldet Schreibverstöße des Entwurfs als Warnung", async () => {
    const { engine } = setup({
      entwurf: (r) => write(r.cwd, "packages/backend/src/room.ts", "// verboten\n"),
    });

    const reply = await engine.dialogTurn("02");
    expect(reply.warnings).toEqual(["Schreibrecht verletzt: packages/backend/src/room.ts"]);
  });

  it("redo verwirft den Entwurf, entfernt den leeren Branch und liefert den Dialog zurück", async () => {
    const { root, engine } = setup({ entwurf: (r) => write(r.cwd, "docs/stories/02-spiel-starten.md", STORY_02) });
    await engine.dialogOpen("02");

    const outcome = await engine.redo("02");

    expect(outcome).toEqual({ kind: "dialog", phase: "entwurf" });
    expect(git(root, ["branch", "--show-current"]).trim()).toBe("main");
    expect(git(root, ["branch", "--list", "story/02-spiel-starten"]).trim()).toBe("");
    expect(existsSync(join(root, "docs/stories/02-spiel-starten.md"))).toBe(false);
  });

  it("run für eine unbekannte Nummer ohne Dialog wirft einen Fehler", async () => {
    const { engine } = setup({});
    await expect(engine.run("07")).rejects.toThrow("Keine Story 07");
  });
});

function rmSession(root: string, name: string): void {
  rmSync(join(root, ".workflow/sessions", `${name}.json`), { force: true });
}

/** Erzeugt einen neuen Engine-Lauf auf demselben Repo mit anderer Agent-Attrappe. */
function setupExisting(root: string, actions: Partial<Record<RoleId, Action>>) {
  const { agent, calls } = fakeAgent(actions);
  return { root, engine: new Engine({ root, git: createGit(root), agent }), calls };
}

describe("Engine: Regelverstoß und Freigabe", () => {
  const VERBOTEN: Action = (r) => {
    SPEC(r);
    write(r.cwd, "packages/backend/src/room.ts", "// verboten\n");
  };
  const GRANT_TEMP = "packages/backend/src/**";

  it("hält den Verstoß fest, auch nach erneutem Start", async () => {
    const { root, engine } = setup({ architekt: VERBOTEN });
    await engine.run("01");

    expect(await engine.pending("01")).toEqual(
      expect.objectContaining({ phase: "spezifikation", files: ["packages/backend/src/room.ts"] }),
    );
    expect(await engine.run("01")).toEqual(expect.objectContaining({ kind: "verstoss", phase: "spezifikation" }));
    expect(existsSync(join(root, ".workflow/pending/01.json"))).toBe(true);
  });

  it("temporäre Freigabe lässt die Phase warten, ohne Permissions-Datei", async () => {
    const { root, engine } = setup({ architekt: VERBOTEN });
    await engine.run("01");

    const outcome = await engine.grant("01", [{ pattern: GRANT_TEMP, scope: "temporaer" }]);

    expect(outcome).toEqual({ kind: "wartet", phase: "spezifikation" });
    expect(read(root, STORY_FILE)).toContain("- [ ] spezifikation: wartet auf Freigabe");
    expect(await engine.pending("01")).toBeUndefined();
    expect(existsSync(join(root, "packages/workflow/permissions.json"))).toBe(false);
    expect(JSON.parse(read(root, ".workflow/grants/01-spezifikation.json"))).toEqual({ patterns: [GRANT_TEMP] });
  });

  it("dauerhafte Freigabe steht in permissions.json und geht mit dem Phasen-Commit ein", async () => {
    const { root, engine } = setup({ architekt: VERBOTEN });
    await engine.run("01");
    await engine.grant("01", [{ pattern: GRANT_TEMP, scope: "dauerhaft" }]);

    expect(JSON.parse(read(root, "packages/workflow/permissions.json"))).toEqual({ architekt: [GRANT_TEMP] });
    await engine.approve("01");
    expect(git(root, ["show", "--name-only", "--format=", "HEAD"])).toContain("packages/workflow/permissions.json");
    expect(existsSync(join(root, ".workflow/grants/01-spezifikation.json"))).toBe(false);
  });

  it("Teilfreigabe lässt die übrigen Dateien als Verstoß stehen", async () => {
    const { engine } = setup({
      architekt: (r) => {
        SPEC(r);
        write(r.cwd, "packages/backend/src/room.ts", "x\n");
        write(r.cwd, "packages/game/src/main.ts", "y\n");
      },
    });
    await engine.run("01");

    const outcome = await engine.grant("01", [{ pattern: GRANT_TEMP, scope: "temporaer" }]);

    expect(outcome).toEqual(expect.objectContaining({ kind: "verstoss", files: ["packages/game/src/main.ts"] }));
  });

  it("verweigerter Schreibversuch: nach Freigabe setzt der Agent die Phase fort", async () => {
    const { root, engine, calls } = setup({ architekt: SPEC }, false, { architekt: ["docs/extra.md"] });
    const outcome = await engine.run("01");

    expect(outcome).toEqual(expect.objectContaining({ kind: "verstoss", blocked: ["docs/extra.md"] }));
    expect(read(root, STORY_FILE)).toContain("- [ ] spezifikation: offen");

    const after = await engine.grant("01", [{ pattern: "docs/**", scope: "temporaer" }]);

    expect(after).toEqual({ kind: "wartet", phase: "spezifikation" });
    expect(calls).toHaveLength(2);
    expect(calls[1].resume).toBe("s-1");
    expect(calls[1].prompt).toContain("Die Schreibrechte wurden erweitert (docs/extra.md)");
    expect(calls[1].extraWrite).toContain("docs/**");
    expect(await engine.pending("01")).toBeUndefined();
  });

  it("redo entfernt temporäre Freigaben und den offenen Verstoß", async () => {
    const { root, engine } = setup({ architekt: VERBOTEN });
    await engine.run("01");
    await engine.grant("01", [{ pattern: GRANT_TEMP, scope: "temporaer" }]);

    await engine.redo("01");

    expect(existsSync(join(root, ".workflow/grants/01-spezifikation.json"))).toBe(false);
  });

  it("approve entfernt temporäre Freigaben der Phase", async () => {
    const { root, engine } = setup({ architekt: VERBOTEN });
    await engine.run("01");
    await engine.grant("01", [{ pattern: GRANT_TEMP, scope: "temporaer" }]);

    await engine.approve("01");

    expect(existsSync(join(root, ".workflow/grants/01-spezifikation.json"))).toBe(false);
  });

  it("grant ohne offenen Verstoß wirft einen Fehler", async () => {
    const { engine } = setup({ architekt: SPEC });
    await engine.run("01");
    await expect(engine.grant("01", [{ pattern: "x/**", scope: "temporaer" }])).rejects.toThrow("Kein offener Verstoß");
  });
});

describe("Engine: Befehlsfreigabe", () => {
  /**
   * Agent, der in jedem Lauf den Befehl `command` ausführen will und die Antwort des Menschen
   * über `askCommand` der Engine erhält. `answers` liefert die Antworten der Reihe nach.
   */
  function setupCommand(command: string, answers: CommandAnswer[]) {
    const root = createRepo();
    const calls: AgentRequest[] = [];
    const questions: CommandQuestion[] = [];
    const received: (CommandAnswer | undefined)[] = [];
    const agent: AgentRunner = {
      async run(req) {
        calls.push(req);
        const question: CommandQuestion = {
          role: req.role,
          command,
          name: command.split(" ")[0],
          canPersist: !/[;&|`$<>()\\\n]/.test(command),
        };
        const answer = await req.askCommand?.(question);
        received.push(answer);
        return { text: "ok", sessionId: `s-${calls.length}`, costUsd: 0, durationMs: 1, reasoning: [], denied: [] };
      },
    };
    const engine = new Engine({
      root,
      git: createGit(root),
      agent,
      askCommand: async (q) => {
        questions.push(q);
        return answers.shift() ?? "deny";
      },
    });
    return { root, engine, calls, questions, received };
  }

  it("dauerhaft erlaubt schreibt den Programmnamen in permissions.json und gilt im nächsten Lauf", async () => {
    const { root, engine, calls, questions } = setupCommand("docker compose up -d", ["always"]);
    await engine.run("01");

    expect(questions[0]).toEqual({ role: "architekt", command: "docker compose up -d", name: "docker", canPersist: true });
    expect(JSON.parse(read(root, "packages/workflow/permissions.json"))).toEqual({
      architekt: { write: [], bash: ["docker"] },
    });
    expect(calls[0].extraBash).toEqual([]);

    // Ein weiterer Lauf derselben Rolle bekommt den Programmnamen mit.
    await engine.nachbessern("01", "weiter");
    expect(calls[1].extraBash).toEqual(["docker"]);
  });

  it("redo verwirft die Phase, aber nicht die dauerhafte Freigabe", async () => {
    const { root, engine } = setupCommand("docker ps", ["always"]);
    await engine.run("01");
    await engine.redo("01");

    expect(JSON.parse(read(root, "packages/workflow/permissions.json"))).toEqual({
      architekt: { write: [], bash: ["docker"] },
    });
  });

  it("einmal erlauben speichert nichts", async () => {
    const { root, engine, received } = setupCommand("docker ps", ["once"]);
    await engine.run("01");

    expect(received).toEqual(["once"]);
    expect(existsSync(join(root, "packages/workflow/permissions.json"))).toBe(false);
  });

  it("verbieten speichert nichts und reicht die Antwort an den Agenten", async () => {
    const { root, engine, received } = setupCommand("docker ps", ["deny"]);
    await engine.run("01");

    expect(received).toEqual(["deny"]);
    expect(existsSync(join(root, "packages/workflow/permissions.json"))).toBe(false);
  });

  it("dauerhaft ist bei verketteten Befehlen nicht möglich und wirkt wie einmal", async () => {
    const { root, engine, received } = setupCommand("docker ps && rm -rf x", ["always"]);
    await engine.run("01");

    expect(received).toEqual(["once"]);
    expect(existsSync(join(root, "packages/workflow/permissions.json"))).toBe(false);
  });
});
