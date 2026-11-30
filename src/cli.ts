#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { createSdkRunner } from "./agent.js";
import { createGit } from "./git.js";
import { Engine, type RunOutcome } from "./engine.js";
import { PHASES } from "./phases.js";

const USAGE = `Verwendung:
  workflow run NN [--hinweis "…"]   nächste Phase ausführen, danach Freigabe abfragen
  workflow approve NN               wartende Phase freigeben (Commit)
  workflow redo NN [--hinweis "…"]  uncommittete Änderungen verwerfen, Phase neu starten
  workflow back NN <phase>          Phase und spätere auf offen setzen
  workflow status NN                Status anzeigen`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { hinweis: { type: "string" } },
});
const [command, nn, arg] = positionals;

const root = process.cwd();
const engine = new Engine({ root, git: createGit(root), agent: createSdkRunner() });

function describe(outcome: RunOutcome): string {
  switch (outcome.kind) {
    case "wartet":
      return `Phase "${outcome.phase}" ist gelaufen und wartet auf Freigabe.`;
    case "verstoss":
      return `Phase "${outcome.phase}" verletzt die Schreibrechte, Phase bleibt offen:\n  ${outcome.files.join("\n  ")}\nMit \`workflow redo\` verwerfen.`;
    case "abgeschlossen":
      return "Alle Phasen sind freigegeben.";
  }
}

/** Wartet auf Freigaben und fährt bei Bestätigung mit der nächsten Phase fort. */
async function runLoop(
  ask: (q: string) => Promise<string>,
  nn: string,
  initial: RunOutcome,
): Promise<void> {
  let outcome = initial;
  for (;;) {
    console.log(describe(outcome));
    if (outcome.kind !== "wartet") return;

    const answer = (await ask(`Phase "${outcome.phase}" freigeben? [j/n/später] `)).trim().toLowerCase();
    if (answer === "j") {
      const phase = await engine.approve(nn);
      console.log(`Phase "${phase}" freigegeben und committet.`);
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
    } else {
      console.log("Später. Der Status bleibt erhalten.");
      return;
    }
  }
}

async function main(): Promise<void> {
  if (!command || !nn) {
    console.log(USAGE);
    process.exitCode = 1;
    return;
  }

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q: string) => rl.question(q);
  try {
    switch (command) {
      case "run":
        await runLoop(ask, nn, await engine.run(nn, values.hinweis));
        break;
      case "approve": {
        const phase = await engine.approve(nn);
        console.log(`Phase "${phase}" freigegeben und committet.`);
        break;
      }
      case "redo": {
        const confirm = (await ask("Uncommittete Änderungen verwerfen? [j/n] ")).trim().toLowerCase();
        if (confirm !== "j") {
          console.log("Abgebrochen.");
          break;
        }
        await runLoop(ask, nn, await engine.redo(nn, values.hinweis));
        break;
      }
      case "back": {
        if (!arg || !PHASES.some((p) => p.id === arg)) {
          throw new Error(`Phase angeben: ${PHASES.map((p) => p.id).join(" | ")}`);
        }
        await engine.back(nn, arg);
        console.log(`Ab Phase "${arg}" auf offen gesetzt.`);
        break;
      }
      case "status": {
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

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
