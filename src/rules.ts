import { isAbsolute, matchesGlob, relative, resolve, sep } from "node:path";
import type { RoleId } from "./phases.js";

interface WriteRule {
  write: string[];
  deny: string[];
}

/** Für alle Rollen erlaubt: das Entscheidungsprotokoll (liegt in .tmp/, nie im Commit). */
export const PROTOCOL_GLOB = ".tmp/workflow/**";

/** Schreibrechte pro Rolle. Lesen ist überall erlaubt. */
export const WRITE_RULES: Record<RoleId, WriteRule> = {
  // Die Story-Datei dieser Nummer kommt zur Laufzeit dazu (extraWrite).
  entwurf: { write: [], deny: [] },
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
const NPM_CONTRACT = /^npm (run )?(test|typecheck|lint|build)$/;
const GIT_READ = /^git (status|diff|log)( [\w\-./:@ ]*)?$/;
const BASH_RULES: Record<RoleId, RegExp[]> = {
  entwurf: [GIT_READ],
  architekt: [GIT_READ],
  testentwickler: [NPM_CONTRACT, GIT_READ],
  entwickler: [NPM_CONTRACT, GIT_READ],
};
const SHELL_META = /[;&|`$<>()\\\n]/;

/**
 * `extraWrite`: zusätzliche Globs, die nur für diesen Lauf gelten
 * (z. B. die Story-Datei der aktuellen Nummer in der Phase Entwurf).
 */
export function isWriteAllowed(role: RoleId, relPath: string, extraWrite: string[] = []): boolean {
  if (matchesGlob(relPath, PROTOCOL_GLOB)) return true;
  const rule = WRITE_RULES[role];
  if (rule.deny.some((g) => matchesGlob(relPath, g))) return false;
  return [...rule.write, ...extraWrite].some((g) => matchesGlob(relPath, g));
}

/** Dateien aus `files`, die die Rolle nicht schreiben darf. */
export function violations(role: RoleId, files: string[], extraWrite: string[] = []): string[] {
  return files.filter((f) => !isWriteAllowed(role, f, extraWrite));
}

/** Ausdrücklich verboten (Deny-Liste). Eine Freigabe hilft hier nicht. */
export function isForbidden(role: RoleId, relPath: string): boolean {
  return WRITE_RULES[role].deny.some((g) => matchesGlob(relPath, g));
}

/** Begründung für Menschen, warum eine Datei nicht geschrieben werden darf. */
export function explainViolation(role: RoleId, relPath: string): string {
  if (isForbidden(role, relPath)) {
    return `ausdrücklich verboten für Rolle "${role}" (Testdateien gehören dem Testentwickler)`;
  }
  const write = WRITE_RULES[role].write;
  const erlaubt = write.length > 0 ? write.join(", ") : "nichts";
  return `nicht in den Schreibrechten der Rolle "${role}" (erlaubt: ${erlaubt})`;
}

/** Dauerhafte Freigaben je Rolle. Liegt im Repo und wird mit dem Phasen-Commit committet. */
export const PERMISSIONS_REL = "packages/workflow/permissions.json";
export type Permissions = Partial<Record<RoleId, string[]>>;

const ROLE_IDS: RoleId[] = ["entwurf", "architekt", "testentwickler", "entwickler"];

export function parsePermissions(text: string): Permissions {
  if (text.trim() === "") return {};
  const data: unknown = JSON.parse(text);
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new Error(`${PERMISSIONS_REL}: erwartet ein Objekt Rolle → Muster.`);
  }
  const result: Permissions = {};
  for (const [role, globs] of Object.entries(data)) {
    if (!ROLE_IDS.includes(role as RoleId)) throw new Error(`${PERMISSIONS_REL}: unbekannte Rolle "${role}".`);
    if (!Array.isArray(globs) || !globs.every((g) => typeof g === "string")) {
      throw new Error(`${PERMISSIONS_REL}: Rolle "${role}" braucht eine Liste von Mustern.`);
    }
    result[role as RoleId] = globs;
  }
  return result;
}

export function isBashAllowed(role: RoleId, command: string): boolean {
  if (!command || SHELL_META.test(command)) return false;
  return BASH_RULES[role].some((re) => re.test(command));
}

export type ToolDecision =
  | { behavior: "allow" }
  | { behavior: "deny"; message: string; /** Bei verweigertem Schreibzugriff: der relative Pfad. */ path?: string };

const READ_TOOLS = new Set(["Read", "Grep", "Glob"]);
const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const ALLOW: ToolDecision = { behavior: "allow" };
const deny = (message: string, path?: string): ToolDecision => ({ behavior: "deny", message, path });

/** Entscheidung für einen Tool-Aufruf des Agenten (Ebene 1 der Pfad-Durchsetzung). */
export function decideTool(
  role: RoleId,
  toolName: string,
  input: Record<string, unknown>,
  root: string,
  extraWrite: string[] = [],
): ToolDecision {
  if (READ_TOOLS.has(toolName)) return ALLOW;

  if (WRITE_TOOLS.has(toolName)) {
    const raw = input.file_path ?? input.notebook_path;
    if (typeof raw !== "string") return deny("Kein Dateipfad angegeben.");
    const rel = relative(root, resolve(root, raw)).split(sep).join("/");
    if (rel === ".." || rel.startsWith("../") || isAbsolute(rel)) {
      return deny(`Schreiben außerhalb des Projekts ist verboten: ${raw}`);
    }
    return isWriteAllowed(role, rel, extraWrite)
      ? ALLOW
      : deny(`Rolle "${role}" darf ${rel} nicht schreiben.`, rel);
  }

  if (toolName === "Bash") {
    const command = typeof input.command === "string" ? input.command.trim() : "";
    return isBashAllowed(role, command)
      ? ALLOW
      : deny(`Befehl nicht erlaubt für Rolle "${role}": ${command}`);
  }

  return deny(`Werkzeug "${toolName}" ist für Rolle "${role}" nicht freigegeben.`);
}
