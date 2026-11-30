import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentRunner } from "./agent.js";
import type { Git } from "./git.js";
import { fileLog, type Log } from "./log.js";
import { phaseDef, type PhaseDef, type RoleId } from "./phases.js";
import { violations } from "./rules.js";
import { getStatuses, nextPhase, parsePakete, resetFrom, setStatuses, type Statuses } from "./story.js";

const ROLES_DIR = fileURLToPath(new URL("../roles/", import.meta.url));

export interface EngineOptions {
  /** Repo-Root. Pfade in Story und Git sind relativ dazu. */
  root: string;
  git: Git;
  agent: AgentRunner;
  mainBranch?: string;
  /** Zusammengefasstes Reasoning der Agenten in `.workflow/logs/NN.reasoning.jsonl` schreiben. */
  reasoning?: boolean;
}

/** Zustand einer Story. Vor dem Entwurf gibt es noch keine Datei, dann fehlen file, slug, branch und rel. */
export interface StoryState {
  nn: string;
  text: string;
  pakete: string[];
  statuses: Statuses;
  file?: string;
  slug?: string;
  branch?: string;
  rel?: string;
}

interface ExistingStory extends StoryState {
  file: string;
  slug: string;
  branch: string;
  rel: string;
}

export type RunOutcome =
  | { kind: "wartet"; phase: string }
  | { kind: "verstoss"; phase: string; files: string[] }
  | { kind: "dialog"; phase: string }
  | { kind: "abgeschlossen" };

export interface DialogReply {
  reply: string;
  warnings: string[];
}

const PROTOCOL_DIR = ".tmp/workflow";
const SESSIONS_DIR = ".workflow/sessions";
const LOGS_DIR = ".workflow/logs";

export class Engine {
  private readonly main: string;

  constructor(private readonly opts: EngineOptions) {
    this.main = opts.mainBranch ?? "main";
  }

  private get root(): string {
    return this.opts.root;
  }

  private get git(): Git {
    return this.opts.git;
  }

  async status(nn: string): Promise<StoryState> {
    return this.load(nn);
  }

  /** Vergibt die nächste freie Nummer. Berücksichtigt auch angefangene Entwürfe. */
  async allocate(): Promise<string> {
    if ((await this.git.currentBranch()) !== this.main) {
      throw new Error(`Neue Stories werden von ${this.main} aus angelegt.`);
    }
    await this.requireClean();
    const numbers = [
      ...(await listDir(join(this.root, "docs", "stories"))),
      ...(await listDir(join(this.root, SESSIONS_DIR))),
    ]
      .map((n) => n.match(/^(\d+)-/)?.[1])
      .filter((n): n is string => n !== undefined)
      .map(Number);
    const next = Math.max(0, ...numbers) + 1;
    return String(next).padStart(2, "0");
  }

  /** Führt die nächste offene Phase aus. Dialogphasen liefern `dialog` zurück, der Aufrufer führt den Dialog. */
  async run(nn: string, hinweis?: string): Promise<RunOutcome> {
    const s = await this.load(nn);
    const next = nextPhase(s.statuses);
    if (!next) return { kind: "abgeschlossen" };
    if (s.statuses[next] === "wartet auf Freigabe") return { kind: "wartet", phase: next };

    if (phaseDef(next).modus === "dialog") {
      if (!s.file && !(await this.hasSession(nn, next))) {
        throw new Error(`Keine Story ${nn}. Mit \`neu\` anlegen.`);
      }
      return { kind: "dialog", phase: next };
    }

    const story = existing(s);
    await this.ensureBranch(story);
    const onBranch = existing(await this.load(nn));
    await this.requireClean();

    // Abschnitt `## Workflow` anlegen oder vervollständigen, bevor der Agent startet.
    const ensured = setStatuses(onBranch.text, onBranch.statuses);
    if (ensured !== onBranch.text) await writeFile(onBranch.file, ensured);

    return this.execute({ ...onBranch, text: ensured }, next, hinweis);
  }

  /**
   * Eine Runde im Entwurf-Dialog. Ohne Eingabe eröffnet sie den Dialog.
   * Die Story-Datei legt der Agent selbst an oder ändert sie. Die Engine legt den Branch an,
   * sobald die Datei existiert.
   */
  async dialogTurn(nn: string, input?: string): Promise<DialogReply> {
    const s = await this.load(nn);
    this.requireDialogPhase(s);
    const def = phaseDef("entwurf");
    const storyGlob = `docs/stories/${nn}-*.md`;
    const protocolRel = protocolPath(nn, def.id).rel;
    const session = await this.readSession(nn, def.id);
    const log = this.log(nn);

    if (input) await log.write({ event: "dialog_user", text: input });
    const res = await this.opts.agent.run({
      role: def.rolle,
      systemPrompt: await this.roleprompt(def.rolle),
      prompt: buildDialogPrompt({
        nn,
        input,
        story: s.file ? s.text : undefined,
        storyGlob,
        protocolRel,
        abnahme: def.abnahme,
      }),
      cwd: this.root,
      model: def.model,
      resume: session,
      extraWrite: [storyGlob],
      reasoning: this.opts.reasoning,
    });
    await this.saveSession(nn, def.id, res.sessionId);
    await log.write({
      event: "dialog_agent",
      rolle: def.rolle,
      text: res.text,
      costUsd: res.costUsd,
      durationMs: res.durationMs,
    });
    await this.logReasoning(nn, def, res.reasoning);

    const changed = (await this.git.changedFiles()).filter((f) => !f.startsWith(".tmp/"));
    const bad = violations(def.rolle, changed, [storyGlob]);
    const warnings = bad.map((f) => `Schreibrecht verletzt: ${f}`);
    if (bad.length > 0) await log.write({ event: "verstoss", phase: def.id, files: bad });

    // Branch anlegen, sobald die Story-Datei existiert. Die Datei wird mitgenommen.
    const after = await this.load(nn);
    if (after.branch && (await this.git.currentBranch()) === this.main) {
      await this.git.createBranch(after.branch, this.main);
      await log.write({ event: "branch_angelegt", branch: after.branch });
    }
    return { reply: res.text, warnings };
  }

  /** Eröffnet den Dialog, falls noch keiner läuft. Liefert die Eröffnungsnachricht. */
  async dialogOpen(nn: string): Promise<DialogReply | undefined> {
    if (await this.hasSession(nn, "entwurf")) return undefined;
    return this.dialogTurn(nn);
  }

  /** Beendet den Dialog. Die Phase Entwurf wartet danach auf Freigabe. */
  async dialogFinish(nn: string): Promise<void> {
    const s = await this.load(nn);
    this.requireDialogPhase(s);
    if (!s.file) throw new Error("Noch keine Story-Datei. Beschreibe zuerst deine Idee.");
    const story = existing(s);
    await this.requireBranch(story);
    await writeFile(story.file, setStatuses(story.text, { ...story.statuses, entwurf: "wartet auf Freigabe" }));
    await this.log(nn).write({ event: "dialog_uebernommen" });
  }

  /** Gibt die wartende Phase frei: Status `freigegeben` und ein Commit mit allem Stand. */
  async approve(nn: string): Promise<string> {
    const s = existing(await this.load(nn));
    const phase = waitingPhase(s);
    await this.requireBranch(s);
    await writeFile(s.file, setStatuses(s.text, { ...s.statuses, [phase]: "freigegeben" }));
    await this.git.commit("all", `${nn}: ${phase}`);
    await this.clearArtifacts(nn, phase);
    await this.log(nn).write({ event: "freigegeben", phase });
    return phase;
  }

  /**
   * Bessert eine wartende Phase nach. Der Agent setzt die Session der Phase fort,
   * oder bekommt das Entscheidungsprotokoll als Kontext, wenn die Session nicht mehr existiert.
   */
  async nachbessern(nn: string, text: string): Promise<RunOutcome> {
    const s = existing(await this.load(nn));
    const phase = waitingPhase(s);
    await this.requireBranch(s);
    const def = phaseDef(phase);
    const session = await this.readSession(nn, phase);
    const protocol = protocolPath(nn, phase);
    const protocolText = await readFileOrUndefined(join(this.root, protocol.rel));
    if (!session && !protocolText) {
      throw new Error("Kein Kontext für die Nachbesserung: weder Session noch Entscheidungsprotokoll gefunden.");
    }

    const extraWrite = def.rolle === "entwurf" ? [`docs/stories/${nn}-*.md`] : [];
    const before = await snapshot(this.root, await this.git.changedFiles());
    const context = session
      ? undefined
      : buildPrompt(s, def, { protocolRel: protocol.rel, protocolText });
    const res = await this.opts.agent.run({
      role: def.rolle,
      systemPrompt: await this.roleprompt(def.rolle),
      prompt: [context, `## Nachbesserung durch den Menschen\n${text}`, `Aktualisiere danach das Entscheidungsprotokoll unter ${protocol.rel}.`]
        .filter(Boolean)
        .join("\n\n"),
      cwd: this.root,
      model: def.model,
      resume: session,
      extraWrite,
      reasoning: this.opts.reasoning,
    });
    await this.saveSession(nn, phase, res.sessionId);
    const log = this.log(nn);
    await log.write({ event: "nachbessern", phase, text, costUsd: res.costUsd, durationMs: res.durationMs });
    await this.logReasoning(nn, def, res.reasoning);

    // Nur Dateien, die dieser Lauf verändert hat. Vorher offene Änderungen des Menschen bleiben unberührt.
    const after = await this.git.changedFiles();
    const now = await snapshot(this.root, after);
    const changedByAgent = after.filter((f) => before.get(f) !== now.get(f));
    const bad = violations(def.rolle, changedByAgent, extraWrite);
    if (bad.length > 0) {
      await log.write({ event: "verstoss", phase, files: bad });
      await writeFile(s.file, setStatuses(await readFile(s.file, "utf8"), { ...s.statuses, [phase]: "offen" }));
      return { kind: "verstoss", phase, files: bad };
    }
    const storyNow = await readFile(s.file, "utf8");
    await writeFile(s.file, setStatuses(storyNow, { ...s.statuses, [phase]: "wartet auf Freigabe" }));
    return { kind: "wartet", phase };
  }

  /** Verwirft alle uncommitteten Änderungen, entfernt Protokolle und Sessions und startet neu. */
  async redo(nn: string, hinweis?: string): Promise<RunOutcome> {
    const s = await this.load(nn);
    const next = nextPhase(s.statuses);
    await this.git.discardAll();
    await this.clearArtifacts(nn);
    if (s.branch && (await this.git.currentBranch()) === s.branch && (await this.git.commitsAhead(this.main)) === 0) {
      // Der Branch hat keine Commits: zurück zu main und den leeren Branch entfernen.
      await this.git.checkout(this.main);
      await this.git.deleteBranch(s.branch);
    }
    await this.log(nn).write({ event: "redo", hinweis: hinweis ?? null });
    if (next && phaseDef(next).modus === "dialog") return { kind: "dialog", phase: next };
    return this.run(nn, hinweis);
  }

  /** Setzt die Phase und alle späteren auf `offen`. Der Commit enthält nur die Story-Datei. */
  async back(nn: string, phase: string): Promise<void> {
    const s = existing(await this.load(nn));
    await this.requireBranch(s);
    const text = setStatuses(s.text, resetFrom(s.statuses, phase));
    if (text === s.text) return;
    await writeFile(s.file, text);
    await this.git.commit([s.rel], `${nn}: zurück zu ${phase}`);
    await this.log(nn).write({ event: "zurueck", phase });
  }

  private async execute(s: ExistingStory, phaseId: string, hinweis?: string): Promise<RunOutcome> {
    const def = phaseDef(phaseId);
    const log = this.log(s.nn);
    const protocol = protocolPath(s.nn, phaseId);
    await mkdir(join(this.root, PROTOCOL_DIR), { recursive: true });

    await log.write({ event: "phase_start", phase: phaseId, rolle: def.rolle, hinweis: hinweis ?? null });
    const result = await this.opts.agent.run({
      role: def.rolle,
      systemPrompt: await this.roleprompt(def.rolle),
      prompt: buildPrompt(s, def, { hinweis, protocolRel: protocol.rel }),
      cwd: this.root,
      model: def.model,
      reasoning: this.opts.reasoning,
    });
    await this.saveSession(s.nn, phaseId, result.sessionId);
    await log.write({
      event: "agent_fertig",
      phase: phaseId,
      rolle: def.rolle,
      costUsd: result.costUsd,
      durationMs: result.durationMs,
    });
    await this.logReasoning(s.nn, def, result.reasoning);

    // Die Story-Datei gehört der Engine. Der Agent darf sie nicht verändern.
    const storyNow = await readFile(s.file, "utf8");
    const changed = (await this.git.changedFiles()).filter((f) => f !== s.rel);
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

  private requireDialogPhase(s: StoryState): void {
    const next = nextPhase(s.statuses);
    if (next !== "entwurf" || s.statuses.entwurf !== "offen") {
      throw new Error("Der Dialog ist nur in der Phase Entwurf möglich, solange sie offen ist.");
    }
  }

  private async hasSession(nn: string, phase: string): Promise<boolean> {
    return (await this.readSession(nn, phase)) !== undefined;
  }

  private async readSession(nn: string, phase: string): Promise<string | undefined> {
    const raw = await readFileOrUndefined(join(this.root, SESSIONS_DIR, `${nn}-${phase}.json`));
    if (!raw) return undefined;
    return (JSON.parse(raw) as { sessionId: string }).sessionId;
  }

  private async saveSession(nn: string, phase: string, sessionId: string): Promise<void> {
    if (!sessionId) return;
    const dir = join(this.root, SESSIONS_DIR);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `${nn}-${phase}.json`), JSON.stringify({ sessionId }));
  }

  /** Entfernt Protokolle und Sessions einer Nummer, optional nur für eine Phase. */
  private async clearArtifacts(nn: string, phase?: string): Promise<void> {
    const targets = phase ? [`${nn}-${phase}`] : null;
    const remove = async (dir: string, ext: string) => {
      for (const f of await listDir(join(this.root, dir))) {
        if (!f.startsWith(`${nn}-`) || !f.endsWith(ext)) continue;
        if (targets && !targets.some((t) => f === `${t}${ext}`)) continue;
        await rm(join(this.root, dir, f), { force: true });
      }
    };
    await remove(PROTOCOL_DIR, ".md");
    await remove(SESSIONS_DIR, ".json");
  }

  private async roleprompt(rolle: RoleId): Promise<string> {
    return readFile(join(ROLES_DIR, `${rolle}.md`), "utf8");
  }

  private async ensureBranch(s: ExistingStory): Promise<void> {
    const current = await this.git.currentBranch();
    if (current === s.branch) return;
    await this.requireClean();
    if (await this.git.branchExists(s.branch)) {
      await this.git.checkout(s.branch);
    } else {
      await this.git.createBranch(s.branch, this.main);
    }
  }

  private async requireBranch(s: ExistingStory): Promise<void> {
    const current = await this.git.currentBranch();
    if (current !== s.branch) {
      throw new Error(`Falscher Branch: ${current}. Erwartet: ${s.branch}.`);
    }
  }

  private async requireClean(): Promise<void> {
    if (!(await this.git.isClean())) {
      throw new Error(
        "Arbeitsverzeichnis ist nicht sauber. Änderungen committen oder mit `redo` verwerfen.",
      );
    }
  }

  private log(nn: string): Log {
    return fileLog(join(this.root, LOGS_DIR, `${nn}.jsonl`));
  }

  /** Schreibt das Reasoning eines Agentenlaufs in ein eigenes Log. Ohne Option passiert nichts. */
  private async logReasoning(nn: string, def: PhaseDef, reasoning: string[]): Promise<void> {
    if (!this.opts.reasoning) return;
    await fileLog(join(this.root, LOGS_DIR, `${nn}.reasoning.jsonl`)).write({
      event: "reasoning",
      phase: def.id,
      rolle: def.rolle,
      blocks: reasoning,
    });
  }

  private async load(nn: string): Promise<StoryState> {
    const dir = join(this.root, "docs", "stories");
    const name = (await listDir(dir)).find((f) => new RegExp(`^${nn}-.+\\.md$`).test(f));
    if (!name) return { nn, text: "", pakete: [], statuses: getStatuses("") };
    const file = join(dir, name);
    const text = await readFile(file, "utf8");
    const slug = name.replace(/\.md$/, "");
    return {
      nn,
      file,
      slug,
      branch: `story/${slug}`,
      rel: `docs/stories/${name}`,
      text,
      pakete: parsePakete(text),
      statuses: getStatuses(text),
    };
  }
}

function existing(s: StoryState): ExistingStory {
  if (!s.file || !s.slug || !s.branch || !s.rel) {
    throw new Error(`Keine Story-Datei für ${s.nn}. Mit \`neu\` anlegen.`);
  }
  return s as ExistingStory;
}

function waitingPhase(s: StoryState): string {
  const next = nextPhase(s.statuses);
  if (!next || s.statuses[next] !== "wartet auf Freigabe") {
    throw new Error("Keine Phase wartet auf Freigabe.");
  }
  return next;
}

function protocolPath(nn: string, phase: string): { rel: string } {
  return { rel: `${PROTOCOL_DIR}/${nn}-${phase}.md` };
}

async function listDir(dir: string): Promise<string[]> {
  return readdir(dir).catch(() => [] as string[]);
}

async function readFileOrUndefined(path: string): Promise<string | undefined> {
  return readFile(path, "utf8").catch(() => undefined);
}

/** Hash je Datei, damit erkannt wird, ob ein Lauf sie verändert hat. */
async function snapshot(root: string, files: string[]): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  for (const f of files) {
    const content = await readFile(join(root, f)).catch(() => undefined);
    result.set(f, content ? createHash("sha1").update(content).digest("hex") : "fehlt");
  }
  return result;
}

function buildPrompt(
  s: ExistingStory | StoryState,
  def: PhaseDef,
  opts: { hinweis?: string; protocolRel: string; protocolText?: string },
): string {
  const lines = [
    `# Auftrag: Phase "${def.id}" für Story ${s.nn}`,
    "",
    `Story-Datei (schreibgeschützt): ${s.rel ?? "(fehlt)"}`,
    `Betroffene Pakete: ${s.pakete.join(", ") || "keine angegeben"}`,
  ];
  if (def.id !== "spezifikation" && s.slug) {
    lines.push(`Spezifikation: docs/specs/${s.slug}.md`);
  }
  lines.push(
    `Eingabe: ${def.eingabe}`,
    `Erwartetes Ergebnis: ${def.ergebnis}`,
    "",
    "Abnahmekriterien (prüft der Mensch nach dem Lauf):",
    ...def.abnahme.map((a) => `- ${a}`),
  );
  if (opts.hinweis) lines.push("", `Hinweis des Menschen: ${opts.hinweis}`);
  if (opts.protocolText) lines.push("", "--- Bisheriges Entscheidungsprotokoll ---", opts.protocolText);
  lines.push(
    "",
    `Schreibe am Ende ein kurzes Entscheidungsprotokoll nach ${opts.protocolRel}: Entscheidungen, Annahmen, verworfene Alternativen, offene Punkte. Dieses Protokoll ist nur für die Pause gedacht und wird nicht committet.`,
    "",
    "--- Story ---",
    s.text,
  );
  return lines.join("\n");
}

function buildDialogPrompt(o: {
  nn: string;
  input?: string;
  story?: string;
  storyGlob: string;
  protocolRel: string;
  abnahme: string[];
}): string {
  const parts = [
    `# Entwurf der Story ${o.nn}`,
    "",
    `Lege die Story-Datei an oder ändere sie. Pfad: docs/stories/${o.nn}-<slug>.md, der Slug steht in Kleinbuchstaben mit Bindestrichen. Erlaubt ist nur ${o.storyGlob}.`,
    "Prüfpunkte für die Story:",
    ...o.abnahme.map((a) => `- ${a}`),
    `Aktualisiere nach jeder Antwort das Entscheidungsprotokoll unter ${o.protocolRel}.`,
  ];
  if (o.story) {
    parts.push("", "Aktuelle Fassung der Story-Datei (der Mensch kann sie von Hand geändert haben):", "--- Story ---", o.story);
  }
  parts.push(
    "",
    o.input
      ? `Nachricht des Auftraggebers:\n${o.input}`
      : "Beginne den Dialog: begrüße den Auftraggeber kurz und frage nach seiner Idee.",
  );
  return parts.join("\n");
}
