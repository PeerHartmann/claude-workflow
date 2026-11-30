import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AgentRequest, AgentRunner } from "../src/agent.js";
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
const STORY = `---\npakete: [backend]\n---\n\n# Userstory 01: Test\n`;

function git(root: string, args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" });
}

function createRepo(): string {
  const root = mkdtempSync(join(tmpdir(), "wf-"));
  git(root, ["init", "-q", "-b", "main"]);
  writeFileSync(join(root, ".gitignore"), ".workflow/\n");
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

/** Agent-Attrappe: führt pro Rolle eine Aktion im Repo aus und zeichnet die Aufrufe auf. */
function fakeAgent(root: string, actions: Partial<Record<RoleId, (req: AgentRequest) => void>>) {
  const calls: AgentRequest[] = [];
  const agent: AgentRunner = {
    async run(req) {
      calls.push(req);
      actions[req.role]?.(req);
      return { costUsd: 0.01, durationMs: 1 };
    },
  };
  return { agent, calls, root };
}

const SPEC = (root: string) => () => write(root, "docs/specs/01-test-story.md", "# Spec\n");
const TEST_OK = (root: string) => () => write(root, "packages/backend/src/room.test.ts", "test\n");

function setup(actions: Partial<Record<RoleId, (req: AgentRequest) => void>>) {
  const root = createRepo();
  const fake = fakeAgent(root, actions);
  const engine = new Engine({ root, git: createGit(root), agent: fake.agent });
  return { root, engine, calls: fake.calls };
}

function storyText(root: string): string {
  return readFileSync(join(root, STORY_FILE), "utf8");
}

describe("Engine", () => {
  let root: string;
  let engine: Engine;
  let calls: AgentRequest[];

  beforeEach(() => {
    ({ root, engine, calls } = setup({ architekt: (r) => SPEC(r.cwd)() }));
  });

  it("führt die Phase aus, markiert sie als wartend und committet noch nicht", async () => {
    const outcome = await engine.run("01");

    expect(outcome).toEqual({ kind: "wartet", phase: "spezifikation" });
    expect(git(root, ["branch", "--show-current"]).trim()).toBe("story/01-test-story");
    expect(git(root, ["rev-list", "--count", "HEAD"]).trim()).toBe("1");
    expect(storyText(root)).toContain("- [ ] spezifikation: wartet auf Freigabe");
    expect(calls).toHaveLength(1);
    expect(calls[0].role).toBe("architekt");
    expect(calls[0].prompt).toContain("Userstory");
  });

  it("approve committet mit Phasen-Nachricht und markiert die Phase als freigegeben", async () => {
    await engine.run("01");
    await engine.approve("01");

    expect(git(root, ["log", "-1", "--format=%s"]).trim()).toBe("01: spezifikation");
    expect(git(root, ["status", "--porcelain"]).trim()).toBe("");
    expect(storyText(root)).toContain("- [x] spezifikation: freigegeben");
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
        SPEC(r.cwd)();
        write(r.cwd, "packages/backend/src/room.ts", "// verboten\n");
      },
    }));

    const outcome = await engine.run("01");

    expect(outcome).toEqual({
      kind: "verstoss",
      phase: "spezifikation",
      files: ["packages/backend/src/room.ts"],
    });
    expect(storyText(root)).toContain("- [ ] spezifikation: offen");
    expect(storyText(root)).not.toContain("wartet auf Freigabe");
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

  it("gibt einen Hinweis an den Agenten weiter und redo verwirft Änderungen vor dem Neustart", async () => {
    await engine.run("01");
    write(root, "docs/specs/01-test-story.md", "# verworfen\n");

    const outcome = await engine.redo("01", "Bitte Schnittstelle präzisieren");

    expect(outcome).toEqual({ kind: "wartet", phase: "spezifikation" });
    expect(calls).toHaveLength(2);
    expect(calls[1].prompt).toContain("Hinweis des Menschen: Bitte Schnittstelle präzisieren");
    // Die manuelle Änderung ist weg, der Agent hat die Datei neu geschrieben.
    expect(readFileSync(join(root, "docs/specs/01-test-story.md"), "utf8")).toBe("# Spec\n");
  });

  it("läuft Phasen nacheinander durch bis zum Abschluss", async () => {
    ({ root, engine, calls } = setup({
      architekt: (r) => SPEC(r.cwd)(),
      testentwickler: (r) => TEST_OK(r.cwd)(),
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
    expect(storyText(root)).toContain("- [ ] spezifikation: offen");
    expect(git(root, ["status", "--porcelain"]).trim()).toBe("");
  });

  it("schreibt ein Log im JSON-Lines-Format", async () => {
    await engine.run("01");
    const lines = readFileSync(join(root, ".workflow/logs/01-test-story.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { event: string });
    expect(lines.map((l) => l.event)).toEqual(["phase_start", "agent_fertig", "phase_wartet"]);
  });
});
