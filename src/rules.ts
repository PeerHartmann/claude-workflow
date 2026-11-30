import { isAbsolute, matchesGlob, relative, resolve, sep } from "node:path";
import type { RoleId } from "./phases.js";

interface WriteRule {
  write: string[];
  deny: string[];
}

/** Schreibrechte pro Rolle. Lesen ist überall erlaubt. */
export const WRITE_RULES: Record<RoleId, WriteRule> = {
  architekt: {
    write: [
      "docs/specs/**",
      "ARCHITECTURE.md",
      "packages/*/ARCHITECTURE.md",
      "packages/*/docs/**",
    ],
    deny: [],
  },
  testentwickler: {
    write: ["**/*.test.ts", "**/__fixtures__/**", "**/test/**"],
    deny: [],
  },
  entwickler: {
    write: [
      "packages/*/src/**",
      "packages/*/package.json",
      "packages/*/tsconfig*.json",
      "packages/*/vite.config.*",
      "packages/*/vitest.config.*",
    ],
    deny: ["**/*.test.ts", "**/__fixtures__/**", "**/test/**"],
  },
};

/** Vertragsbefehle und lesendes Git. Git-Schreiboperationen führt allein die Engine aus. */
const NPM_CONTRACT = /^npm (run )?(test|typecheck|lint)$/;
const GIT_READ = /^git (status|diff|log)( [\w\-./:@ ]*)?$/;
const BASH_RULES: Record<RoleId, RegExp[]> = {
  architekt: [GIT_READ],
  testentwickler: [NPM_CONTRACT, GIT_READ],
  entwickler: [NPM_CONTRACT, GIT_READ],
};
const SHELL_META = /[;&|`$<>()\\\n]/;

export function isWriteAllowed(role: RoleId, relPath: string): boolean {
  const rule = WRITE_RULES[role];
  if (rule.deny.some((g) => matchesGlob(relPath, g))) return false;
  return rule.write.some((g) => matchesGlob(relPath, g));
}

/** Dateien aus `files`, die die Rolle nicht schreiben darf. */
export function violations(role: RoleId, files: string[]): string[] {
  return files.filter((f) => !isWriteAllowed(role, f));
}

export function isBashAllowed(role: RoleId, command: string): boolean {
  if (!command || SHELL_META.test(command)) return false;
  return BASH_RULES[role].some((re) => re.test(command));
}

export type ToolDecision = { behavior: "allow" } | { behavior: "deny"; message: string };

const READ_TOOLS = new Set(["Read", "Grep", "Glob"]);
const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const ALLOW: ToolDecision = { behavior: "allow" };
const deny = (message: string): ToolDecision => ({ behavior: "deny", message });

/** Entscheidung für einen Tool-Aufruf des Agenten (Ebene 1 der Pfad-Durchsetzung). */
export function decideTool(
  role: RoleId,
  toolName: string,
  input: Record<string, unknown>,
  root: string,
): ToolDecision {
  if (READ_TOOLS.has(toolName)) return ALLOW;

  if (WRITE_TOOLS.has(toolName)) {
    const raw = input.file_path ?? input.notebook_path;
    if (typeof raw !== "string") return deny("Kein Dateipfad angegeben.");
    const rel = relative(root, resolve(root, raw)).split(sep).join("/");
    if (rel === ".." || rel.startsWith("../") || isAbsolute(rel)) {
      return deny(`Schreiben außerhalb des Projekts ist verboten: ${raw}`);
    }
    return isWriteAllowed(role, rel)
      ? ALLOW
      : deny(`Rolle "${role}" darf ${rel} nicht schreiben.`);
  }

  if (toolName === "Bash") {
    const command = typeof input.command === "string" ? input.command.trim() : "";
    return isBashAllowed(role, command)
      ? ALLOW
      : deny(`Befehl nicht erlaubt für Rolle "${role}": ${command}`);
  }

  return deny(`Werkzeug "${toolName}" ist für Rolle "${role}" nicht freigegeben.`);
}
