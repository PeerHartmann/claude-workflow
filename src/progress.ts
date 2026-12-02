import type { RoleId } from "./phases.js";

/** Ereignis während eines Agentenlaufs, für die Live-Anzeige. */
export type ProgressEvent =
  | { kind: "text"; text: string }
  | { kind: "thinking"; text: string }
  | { kind: "tool"; name: string; detail: string }
  | { kind: "denied"; path: string }
  | { kind: "command-denied"; command: string };

/** Kurzfassung eines abgeschlossenen Agentenlaufs. */
export interface RunSummary {
  phase: string;
  rolle: RoleId;
  durationMs: number;
  costUsd: number;
  /** Anzahl der Tool-Aufrufe je Werkzeug. */
  tools: Record<string, number>;
  /** Verweigerte Schreibversuche (relative Pfade). */
  denied: string[];
  /** Letzte Antwort des Agenten. */
  text: string;
}

export interface Progress {
  start(phase: string, rolle: RoleId): void;
  event(phase: string, rolle: RoleId, event: ProgressEvent): void;
  summary(summary: RunSummary): void;
}

/** Ohne Anzeige, z. B. in Tests. */
export const silentProgress: Progress = {
  start() {},
  event() {},
  summary() {},
};

/**
 * Gibt Fortschritt und Zusammenfassung auf der Konsole aus.
 * Mit `live: false` entfallen die einzelnen Schritte, die Zusammenfassung bleibt.
 */
export function consoleProgress(opts: { live?: boolean } = {}): Progress {
  const live = opts.live ?? true;
  return {
    start(phase, rolle) {
      console.log(`\n▶ Phase "${phase}" (Rolle ${rolle}) läuft …`);
    },
    event(_phase, _rolle, event) {
      if (!live) return;
      switch (event.kind) {
        case "text":
          console.log(indent(event.text.trim()));
          break;
        case "thinking":
          console.log(indent(`· ${event.text.trim()}`));
          break;
        case "tool":
          console.log(`  → ${event.name}${event.detail ? ` ${event.detail}` : ""}`);
          break;
        case "denied":
          console.log(`  ! Schreibversuch verweigert: ${event.path}`);
          break;
        case "command-denied":
          console.log(`  ! Befehl vom Menschen verboten: ${event.command}`);
          break;
      }
    },
    summary(s) {
      const tools = Object.entries(s.tools).map(([name, n]) => `${name} ×${n}`);
      const lines = [
        `── Zusammenfassung: Phase "${s.phase}" ──`,
        `  Dauer: ${(s.durationMs / 1000).toFixed(1)} s · Kosten: $${s.costUsd.toFixed(4)}`,
        `  Werkzeuge: ${tools.length > 0 ? tools.join(", ") : "keine"}`,
      ];
      if (s.denied.length > 0) lines.push(`  Verweigert: ${s.denied.join(", ")}`);
      lines.push(`  Ergebnis: ${excerpt(s.text)}`);
      console.log(`\n${lines.join("\n")}\n`);
    },
  };
}

function indent(text: string): string {
  return text
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
}

/** Erste Zeilen der Antwort, gekürzt. */
function excerpt(text: string, maxLines = 4, maxChars = 400): string {
  const trimmed = text.trim();
  if (!trimmed) return "(keine Antwort)";
  const lines = trimmed.split("\n").slice(0, maxLines).join("\n");
  const cut = lines.length > maxChars ? `${lines.slice(0, maxChars)} …` : lines;
  return cut.split("\n").join("\n              ");
}
