import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

export type LogEvent = { event: string } & Record<string, unknown>;

export interface Log {
  write(event: LogEvent): Promise<void>;
}

/** JSON Lines: ein Eintrag pro Zeile, Zeitstempel wird ergänzt. */
export function fileLog(file: string): Log {
  return {
    async write(event) {
      await mkdir(dirname(file), { recursive: true });
      await appendFile(file, `${JSON.stringify({ ts: new Date().toISOString(), ...event })}\n`);
    },
  };
}
