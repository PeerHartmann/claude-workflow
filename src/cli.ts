#!/usr/bin/env node
import { dirname } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { type CommandAnswer, type CommandQuestion, createSdkRunner } from "./agent.js";
import { createGit } from "./git.js";
import { Engine, type Grant, type RunOutcome } from "./engine.js";
import { PHASES } from "./phases.js";
import { consoleProgress } from "./progress.js";
import { PERMISSIONS_REL } from "./rules.js";
import { nextPhase } from "./story.js";

type Verstoss = Extract<RunOutcome, { kind: "verstoss" }>;

const USAGE = `Verwendung:
  workflow neu                      neue Story anlegen: Dialog zur Idee, danach Freigabe
  workflow run NN [--hinweis "…"]   nächste offene Phase ausführen (Dialog bei Entwurf)
  workflow approve NN               wartende Phase freigeben (Commit)
  workflow nachbessern NN "…"       wartende Phase mit Anweisung nachbessern
  workflow redo NN [--hinweis "…"]  uncommittete Änderungen verwerfen, Phase neu starten
  workflow back NN <phase>          Phase und spätere auf offen setzen
  workflow grant NN "<muster>" [--dauerhaft]
                                    Schreibrecht für einen offenen Verstoß freigeben
  workflow status NN                Status aller Phasen und offener Verstöße

Option für alle Befehle:
  --reasoning                       zusammengefasstes Reasoning nach .workflow/logs/NN.reasoning.jsonl schreiben
  --leise                           Schritte des Agenten nicht live anzeigen, nur die Zusammenfassung`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    hinweis: { type: "string" },
    dauerhaft: { type: "boolean", default: false },
    reasoning: { type: "boolean", default: false },
    leise: { type: "boolean", default: false },
  },
});
const [command, nn, arg] = positionals;

type Ask = (q: string) => Promise<string>;

/** Das Eingabefenster; existiert nur während eines Befehls (siehe main). */
let prompt: Ask | undefined;

const root = process.cwd();
const engine = new Engine({
  root,
  git: createGit(root),
  agent: createSdkRunner(),
  reasoning: values.reasoning,
  progress: consoleProgress({ live: !values.leise }),
  // Ohne Terminal (z. B. Pipe) gibt es niemanden zum Fragen: dann wird abgelehnt.
  askCommand: process.stdin.isTTY ? askCommand : undefined,
});

/**
 * Zeigt dem Menschen einen Befehl, den ein Agent ausführen will. Antworten:
 * e = einmal erlauben, d = dauerhaft erlauben (nur bei einfachen Befehlen), n = verbieten.
 */
async function askCommand(q: CommandQuestion): Promise<CommandAnswer> {
  if (!prompt) return "deny";
  console.log(`\nRolle "${q.role}" will diesen Befehl ausführen:\n  ${q.command}`);
  if (!q.canPersist) {
    const answer = (await prompt("  [e] einmal erlauben, [n] verbieten (dauerhaft nicht möglich, Verkettung/Umleitung): "))
      .trim()
      .toLowerCase();
    return answer === "e" ? "once" : "deny";
  }
  const answer = (
    await prompt(`  [e] einmal erlauben, [d] dauerhaft erlauben ("${q.name}" mit allen Argumenten), [n] verbieten: `)
  )
    .trim()
    .toLowerCase();
  if (answer === "e") return "once";
  if (answer === "d") {
    console.log(`Dauerhaft: "${q.name}" steht ab jetzt in ${PERMISSIONS_REL}.`);
    return "always";
  }
  return "deny";
}

function describe(outcome: RunOutcome): string {
  switch (outcome.kind) {
    case "wartet":
      return `Phase "${outcome.phase}" ist gelaufen und wartet auf Freigabe.`;
    case "verstoss":
      return describeViolation(outcome);
    case "dialog":
      return `Phase "${outcome.phase}" ist ein Dialog.`;
    case "abgeschlossen":
      return "Alle Phasen sind freigegeben.";
  }
}

function describeViolation(v: Verstoss): string {
  const lines = [`Phase "${v.phase}" verletzt die Schreibrechte (Rolle "${v.role}"), sie bleibt offen:`];
  for (const f of v.files) {
    const flag = v.blocked.includes(f) ? "  [vom Agenten verweigert]" : "";
    lines.push(`  ${f}${flag}`, `      ${v.reasons[f]}`);
  }
  lines.push("", "Die Dateien liegen noch im Arbeitsverzeichnis (`git status`).");
  return lines.join("\n");
}

/** Vorschlag für das Muster einer Freigabe: der Ordner der Datei, im Projekt-Root die Datei selbst. */
function suggestPattern(file: string): string {
  const dir = dirname(file);
  return dir === "." ? file : `${dir}/**`;
}

/**
 * Fragt den Menschen zu einem offenen Verstoß: temporär, dauerhaft oder nein.
 * Liefert die neue Phasenlage, oder undefined, wenn der Mensch die Entscheidung vertagt.
 */
async function resolveViolation(ask: Ask, nn: string, v: Verstoss): Promise<RunOutcome | undefined> {
  if (v.files.every((f) => v.forbidden.includes(f))) {
    console.log("Für diese Dateien ist keine Freigabe möglich. Mit `redo` verwerfen und neu starten.");
  }
  const grants: Grant[] = [];
  for (const file of v.files) {
    if (v.forbidden.includes(file)) continue;
    const answer = (await ask(`  ${file}: [t] temporär, [d] dauerhaft, [n] nein: `)).trim().toLowerCase();
    if (answer !== "t" && answer !== "d") continue;
    const suggestion = suggestPattern(file);
    const pattern = (await ask(`    Muster [${suggestion}]: `)).trim() || suggestion;
    grants.push({ pattern, scope: answer === "d" ? "dauerhaft" : "temporaer" });
  }
  if (grants.length === 0) {
    const confirm = (await ask("Keine Freigabe. Änderungen verwerfen und Phase neu starten? [j/n] "))
      .trim()
      .toLowerCase();
    if (confirm !== "j") return undefined;
    const hint = (await ask("Hinweis für den Agenten (leer = keiner): ")).trim();
    return engine.redo(nn, hint || undefined);
  }
  if (grants.some((g) => g.scope === "dauerhaft")) {
    console.log("Dauerhafte Freigaben stehen in packages/workflow/permissions.json und gehen mit dem Phasen-Commit ein.");
  }
  return engine.grant(nn, grants);
}

/** Dialog mit dem Auftraggeber. Liefert true, wenn er übernommen wurde, sonst false. */
async function dialogLoop(ask: Ask, nn: string): Promise<boolean> {
  const opening = await engine.dialogOpen(nn);
  if (opening) printReply(opening.reply, opening.warnings);
  else console.log("Dialog wird fortgesetzt. Mit `übernehmen` beenden oder mit `beenden` pausieren.");

  for (;;) {
    const input = (await ask("Du> ")).trim();
    if (!input) continue;
    if (input === "beenden") {
      console.log("Pausiert. Mit `run " + nn + "` geht es weiter.");
      return false;
    }
    if (input === "übernehmen") {
      await engine.dialogFinish(nn);
      console.log("Story übernommen. Die Phase wartet auf Freigabe.");
      return true;
    }
    const turn = await engine.dialogTurn(nn, input);
    printReply(turn.reply, turn.warnings);
  }
}

function printReply(reply: string, warnings: string[]): void {
  console.log(`\nKI> ${reply}\n`);
  for (const w of warnings) console.log(`! ${w}`);
}

/** Wartet auf Freigaben und führt die nächsten Schritte aus, bis nichts mehr zu tun ist. */
async function runLoop(ask: Ask, nn: string, initial: RunOutcome): Promise<void> {
  let outcome = initial;
  for (;;) {
    if (outcome.kind === "dialog") {
      const done = await dialogLoop(ask, nn);
      if (!done) return;
      outcome = { kind: "wartet", phase: outcome.phase };
      continue;
    }
    console.log(describe(outcome));
    if (outcome.kind === "verstoss") {
      const next = await resolveViolation(ask, nn, outcome);
      if (!next) return;
      outcome = next;
      continue;
    }
    if (outcome.kind !== "wartet") return;

    const answer = (
      await ask(`Phase "${outcome.phase}" freigeben? [j/n/nachbessern/später] `)
    )
      .trim()
      .toLowerCase();
    if (answer === "j") {
      const phase = await engine.approve(nn);
      console.log(`Phase "${phase}" freigegeben und committet.`);
      if (!nextPhase((await engine.status(nn)).statuses)) {
        console.log(describe({ kind: "abgeschlossen" }));
        return;
      }
      const more = (await ask("Nächste Phase starten? [j/n] ")).trim().toLowerCase();
      if (more !== "j") return;
      outcome = await engine.run(nn);
    } else if (answer === "n") {
      const confirm = (await ask("Uncommittete Änderungen verwerfen und Phase neu starten? [j/n] "))
        .trim()
        .toLowerCase();
      if (confirm !== "j") continue;
      const hint = (await ask("Hinweis für den Agenten (leer = keiner): ")).trim();
      outcome = await engine.redo(nn, hint || undefined);
    } else if (answer === "nachbessern") {
      const text = (await ask("Anweisung für die Nachbesserung: ")).trim();
      if (text) outcome = await engine.nachbessern(nn, text);
    } else {
      console.log("Später. Der Status bleibt erhalten.");
      return;
    }
  }
}

async function main(): Promise<void> {
  if (!command) {
    console.log(USAGE);
    process.exitCode = 1;
    return;
  }

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask: Ask = (q) => rl.question(q);
  prompt = ask;
  try {
    switch (command) {
      case "neu": {
        const number = await engine.allocate();
        console.log(`Neue Story ${number}.`);
        await runLoop(ask, number, { kind: "dialog", phase: "entwurf" });
        break;
      }
      case "run":
        requireNn(nn);
        await runLoop(ask, nn, await engine.run(nn, values.hinweis));
        break;
      case "approve": {
        requireNn(nn);
        const phase = await engine.approve(nn);
        console.log(`Phase "${phase}" freigegeben und committet.`);
        break;
      }
      case "nachbessern": {
        requireNn(nn);
        if (!arg) throw new Error('Anweisung angeben: workflow nachbessern NN "…"');
        await runLoop(ask, nn, await engine.nachbessern(nn, arg));
        break;
      }
      case "redo": {
        requireNn(nn);
        const confirm = (await ask("Uncommittete Änderungen verwerfen? [j/n] ")).trim().toLowerCase();
        if (confirm !== "j") {
          console.log("Abgebrochen.");
          break;
        }
        await runLoop(ask, nn, await engine.redo(nn, values.hinweis));
        break;
      }
      case "back": {
        requireNn(nn);
        if (!arg || !PHASES.some((p) => p.id === arg)) {
          throw new Error(`Phase angeben: ${PHASES.map((p) => p.id).join(" | ")}`);
        }
        await engine.back(nn, arg);
        console.log(`Ab Phase "${arg}" auf offen gesetzt.`);
        break;
      }
      case "grant": {
        requireNn(nn);
        if (!arg) throw new Error('Muster angeben: workflow grant NN "container/**" [--dauerhaft]');
        const outcome = await engine.grant(nn, [
          { pattern: arg, scope: values.dauerhaft ? "dauerhaft" : "temporaer" },
        ]);
        console.log(describe(outcome));
        break;
      }
      case "status": {
        requireNn(nn);
        const s = await engine.status(nn);
        for (const p of PHASES) console.log(`- ${p.id}: ${s.statuses[p.id]}`);
        const pending = await engine.pending(nn);
        if (pending) console.log(`\n${describeViolation({ kind: "verstoss", ...pending })}`);
        break;
      }
      default:
        console.log(USAGE);
        process.exitCode = 1;
    }
  } finally {
    prompt = undefined;
    rl.close();
  }
}

function requireNn(value: string | undefined): asserts value is string {
  if (!value) throw new Error("Story-Nummer angeben, z. B. 05.");
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
