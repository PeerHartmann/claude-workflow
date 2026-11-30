#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { createSdkRunner } from "./agent.js";
import { createGit } from "./git.js";
import { Engine, type RunOutcome } from "./engine.js";
import { PHASES } from "./phases.js";
import { nextPhase } from "./story.js";

const USAGE = `Verwendung:
  workflow neu                      neue Story anlegen: Dialog zur Idee, danach Freigabe
  workflow run NN [--hinweis "…"]   nächste offene Phase ausführen (Dialog bei Entwurf)
  workflow approve NN               wartende Phase freigeben (Commit)
  workflow nachbessern NN "…"       wartende Phase mit Anweisung nachbessern
  workflow redo NN [--hinweis "…"]  uncommittete Änderungen verwerfen, Phase neu starten
  workflow back NN <phase>          Phase und spätere auf offen setzen
  workflow status NN                Status aller Phasen

Option für alle Befehle:
  --reasoning                       zusammengefasstes Reasoning nach .workflow/logs/NN.reasoning.jsonl schreiben`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    hinweis: { type: "string" },
    reasoning: { type: "boolean", default: false },
  },
});
const [command, nn, arg] = positionals;

const root = process.cwd();
const engine = new Engine({
  root,
  git: createGit(root),
  agent: createSdkRunner(),
  reasoning: values.reasoning,
});

type Ask = (q: string) => Promise<string>;

function describe(outcome: RunOutcome): string {
  switch (outcome.kind) {
    case "wartet":
      return `Phase "${outcome.phase}" ist gelaufen und wartet auf Freigabe.`;
    case "verstoss":
      return `Phase "${outcome.phase}" verletzt die Schreibrechte, sie bleibt offen:\n  ${outcome.files.join("\n  ")}\nMit \`redo\` verwerfen.`;
    case "dialog":
      return `Phase "${outcome.phase}" ist ein Dialog.`;
    case "abgeschlossen":
      return "Alle Phasen sind freigegeben.";
  }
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
      case "status": {
        requireNn(nn);
        const s = await engine.status(nn);
        for (const p of PHASES) console.log(`- ${p.id}: ${s.statuses[p.id]}`);
        break;
      }
      default:
        console.log(USAGE);
        process.exitCode = 1;
    }
  } finally {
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
