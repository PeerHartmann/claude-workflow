import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentRunner } from "./agent.js";
import type { Git } from "./git.js";
import { fileLog, type Log } from "./log.js";
import { phaseDef, type PhaseDef } from "./phases.js";
import { violations } from "./rules.js";
import { getStatuses, nextPhase, parsePakete, resetFrom, setStatuses, type Statuses } from "./story.js";

const ROLES_DIR = fileURLToPath(new URL("../roles/", import.meta.url));

export interface EngineOptions {
  /** Repo-Root. Pfade in Story und Git sind relativ dazu. */
  root: string;
  git: Git;
  agent: AgentRunner;
  mainBranch?: string;
}

export interface StoryState {
  nn: string;
  slug: string;
  branch: string;
  file: string;
  rel: string;
  text: string;
  pakete: string[];
  statuses: Statuses;
}

export type RunOutcome =
  | { kind: "wartet"; phase: string }
  | { kind: "verstoss"; phase: string; files: string[] }
  | { kind: "abgeschlossen" };

export class Engine {
  private readonly mainBranch: string;

  constructor(private readonly opts: EngineOptions) {
    this.mainBranch = opts.mainBranch ?? "main";
  }

  async status(nn: string): Promise<StoryState> {
    return this.load(nn);
  }

  /** Führt die nächste offene Phase aus. Eine bereits wartende Phase wird nicht erneut ausgeführt. */
  async run(nn: string, hinweis?: string): Promise<RunOutcome> {
    const first = await this.load(nn);
    const next = nextPhase(first.statuses);
    if (!next) return { kind: "abgeschlossen" };
    if (first.statuses[next] === "wartet auf Freigabe") return { kind: "wartet", phase: next };

    await this.ensureBranch(first);
    const onBranch = await this.load(nn);
    await this.requireClean();

    // Abschnitt `## Workflow` anlegen oder vervollständigen, bevor der Agent startet.
    const ensured = setStatuses(onBranch.text, onBranch.statuses);
    if (ensured !== onBranch.text) await writeFile(onBranch.file, ensured);
    const story: StoryState = { ...onBranch, text: ensured };

    return this.execute(story, next, hinweis);
  }

  /** Gibt die wartende Phase frei: Status `freigegeben` und ein Commit mit allem Stand. */
  async approve(nn: string): Promise<string> {
    const s = await this.load(nn);
    const phase = this.waitingPhase(s);
    await this.requireBranch(s);
    await writeFile(s.file, setStatuses(s.text, { ...s.statuses, [phase]: "freigegeben" }));
    await this.opts.git.commit("all", `${nn}: ${phase}`);
    await this.log(s).write({ event: "freigegeben", phase });
    return phase;
  }

  /** Verwirft alle uncommitteten Änderungen und startet die Phase erneut. */
  async redo(nn: string, hinweis?: string): Promise<RunOutcome> {
    await this.opts.git.discardAll();
    const s = await this.load(nn);
    await this.log(s).write({ event: "redo", hinweis: hinweis ?? null });
    return this.run(nn, hinweis);
  }

  /** Setzt die Phase und alle späteren auf `offen`. Der Commit enthält nur die Story-Datei. */
  async back(nn: string, phase: string): Promise<void> {
    const s = await this.load(nn);
    await this.requireBranch(s);
    const text = setStatuses(s.text, resetFrom(s.statuses, phase));
    if (text === s.text) return;
    await writeFile(s.file, text);
    await this.opts.git.commit([s.rel], `${nn}: zurück zu ${phase}`);
    await this.log(s).write({ event: "zurueck", phase });
  }

  private async execute(s: StoryState, phaseId: string, hinweis?: string): Promise<RunOutcome> {
    const def = phaseDef(phaseId);
    const log = this.log(s);
    const systemPrompt = await readFile(join(ROLES_DIR, `${def.rolle}.md`), "utf8");

    await log.write({ event: "phase_start", phase: phaseId, rolle: def.rolle, hinweis: hinweis ?? null });
    const result = await this.opts.agent.run({
      role: def.rolle,
      systemPrompt,
      prompt: buildPrompt(s, def, hinweis),
      cwd: this.opts.root,
      model: def.model,
    });
    await log.write({
      event: "agent_fertig",
      phase: phaseId,
      rolle: def.rolle,
      costUsd: result.costUsd,
      durationMs: result.durationMs,
    });

    // Die Story-Datei gehört der Engine. Der Agent darf sie nicht verändern.
    const storyNow = await readFile(s.file, "utf8");
    const changed = (await this.opts.git.changedFiles()).filter((f) => f !== s.rel);
    const bad = violations(def.rolle, changed);
    if (storyNow !== s.text) bad.unshift(s.rel);
    if (bad.length > 0) {
      await log.write({ event: "verstoss", phase: phaseId, files: bad });
      return { kind: "verstoss", phase: phaseId, files: bad };
    }

    await writeFile(s.file, setStatuses(storyNow, { ...s.statuses, [phaseId]: "wartet auf Freigabe" }));
    await log.write({ event: "phase_wartet", phase: phaseId });
    return { kind: "wartet", phase: phaseId };
  }

  private waitingPhase(s: StoryState): string {
    const next = nextPhase(s.statuses);
    if (!next || s.statuses[next] !== "wartet auf Freigabe") {
      throw new Error("Keine Phase wartet auf Freigabe.");
    }
    return next;
  }

  private async ensureBranch(s: StoryState): Promise<void> {
    const current = await this.opts.git.currentBranch();
    if (current === s.branch) return;
    await this.requireClean();
    if (await this.opts.git.branchExists(s.branch)) {
      await this.opts.git.checkout(s.branch);
    } else {
      await this.opts.git.createBranch(s.branch, this.mainBranch);
    }
  }

  private async requireBranch(s: StoryState): Promise<void> {
    const current = await this.opts.git.currentBranch();
    if (current !== s.branch) {
      throw new Error(`Falscher Branch: ${current}. Erwartet: ${s.branch}.`);
    }
  }

  private async requireClean(): Promise<void> {
    if (!(await this.opts.git.isClean())) {
      throw new Error(
        "Arbeitsverzeichnis ist nicht sauber. Änderungen committen oder mit `redo` verwerfen.",
      );
    }
  }

  private log(s: StoryState): Log {
    return fileLog(join(this.opts.root, ".workflow", "logs", `${s.slug}.jsonl`));
  }

  private async load(nn: string): Promise<StoryState> {
    const dir = join(this.opts.root, "docs", "stories");
    const name = (await readdir(dir)).find((f) => new RegExp(`^${nn}-.+\\.md$`).test(f));
    if (!name) throw new Error(`Keine Story mit Nummer ${nn} in docs/stories/.`);
    const file = join(dir, name);
    const text = await readFile(file, "utf8");
    const slug = name.replace(/\.md$/, "");
    return {
      nn,
      slug,
      branch: `story/${slug}`,
      file,
      rel: `docs/stories/${name}`,
      text,
      pakete: parsePakete(text),
      statuses: getStatuses(text),
    };
  }
}

function buildPrompt(s: StoryState, def: PhaseDef, hinweis?: string): string {
  const lines = [
    `# Auftrag: Phase "${def.id}" für Story ${s.nn}`,
    "",
    `Story-Datei (schreibgeschützt): ${s.rel}`,
    `Betroffene Pakete: ${s.pakete.join(", ") || "keine angegeben"}`,
  ];
  if (def.id !== "spezifikation") {
    lines.push(`Spezifikation: docs/specs/${s.slug}.md`);
  }
  lines.push(
    `Eingabe: ${def.eingabe}`,
    `Erwartetes Ergebnis: ${def.ergebnis}`,
    "",
    "Abnahmekriterien (prüft der Mensch nach dem Lauf):",
    ...def.abnahme.map((a) => `- ${a}`),
  );
  if (hinweis) {
    lines.push("", `Hinweis des Menschen: ${hinweis}`);
  }
  lines.push("", "--- Story ---", s.text);
  return lines.join("\n");
}
