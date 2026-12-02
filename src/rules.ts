import { isAbsolute, matchesGlob, relative, resolve, sep } from "node:path";
import type { RoleId } from "./phases.js";

export interface WriteRule {
  write: string[];
  deny: string[];
}

/** Schreibrechte pro Rolle. Lesen ist überall erlaubt. */
export type ProjectRules = Record<RoleId, WriteRule>;

/** Für alle Rollen erlaubt: das Entscheidungsprotokoll (liegt in .tmp/, nie im Commit). */
export const PROTOCOL_GLOB = ".tmp/workflow/**";

/** Projektspezifische Regeln liegen im Zielprojekt in dieser Datei. Fehlt sie, gelten die Standardregeln. */
export const PROJECT_RULES_REL = "workflow.json";

/** Generische Standardregeln für ein Projekt mit Repo-Root-Aufbau. Ein Projekt überschreibt sie in `workflow.json`. */
export const DEFAULT_RULES: ProjectRules = {
  // Die Story-Datei dieser Nummer kommt zur Laufzeit dazu (extraWrite).
  entwurf: { write: [], deny: [] },
  architekt: { write: ["docs/specs/**", "ARCHITECTURE.md"], deny: [] },
  testentwickler: { write: ["**/*.test.*", "**/__fixtures__/**", "**/test/**"], deny: [] },
  entwickler: {
    write: ["src/**", "package.json", "tsconfig*.json"],
    deny: ["**/*.test.*", "**/__fixtures__/**", "**/test/**"],
  },
};

const ROLE_IDS_ALL: RoleId[] = ["entwurf", "architekt", "testentwickler", "entwickler"];

/**
 * Liest `workflow.json`. Angegebene Felder einer Rolle ersetzen die Standardregeln dieser Rolle,
 * nicht angegebene Felder bleiben beim Standard. Form: `{ "rollen": { "<rolle>": { "write": [...], "deny": [...] } } }`.
 */
export function parseProjectRules(text: string): ProjectRules {
  const rules: ProjectRules = structuredClone(DEFAULT_RULES);
  if (text.trim() === "") return rules;
  const data: unknown = JSON.parse(text);
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new Error(`${PROJECT_RULES_REL}: erwartet ein Objekt.`);
  }
  const rollen = (data as Record<string, unknown>).rollen;
  if (rollen === undefined) return rules;
  if (typeof rollen !== "object" || rollen === null || Array.isArray(rollen)) {
    throw new Error(`${PROJECT_RULES_REL}: "rollen" erwartet ein Objekt Rolle → Regeln.`);
  }
  for (const [role, value] of Object.entries(rollen)) {
    if (!ROLE_IDS_ALL.includes(role as RoleId)) throw new Error(`${PROJECT_RULES_REL}: unbekannte Rolle "${role}".`);
    const where = `${PROJECT_RULES_REL}: Rolle "${role}"`;
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new Error(`${where} erwartet ein Objekt mit "write" und/oder "deny".`);
    }
    const obj = value as Record<string, unknown>;
    for (const key of ["write", "deny"] as const) {
      if (obj[key] === undefined) continue;
      if (!Array.isArray(obj[key]) || !(obj[key] as unknown[]).every((v) => typeof v === "string")) {
        throw new Error(`${where} (${key}) braucht eine Liste von Zeichenketten.`);
      }
      rules[role as RoleId][key] = obj[key] as string[];
    }
  }
  return rules;
}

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
export function isWriteAllowed(
  role: RoleId,
  relPath: string,
  extraWrite: string[] = [],
  rules: ProjectRules = DEFAULT_RULES,
): boolean {
  if (matchesGlob(relPath, PROTOCOL_GLOB)) return true;
  const rule = rules[role];
  if (rule.deny.some((g) => matchesGlob(relPath, g))) return false;
  return [...rule.write, ...extraWrite].some((g) => matchesGlob(relPath, g));
}

/** Dateien aus `files`, die die Rolle nicht schreiben darf. */
export function violations(
  role: RoleId,
  files: string[],
  extraWrite: string[] = [],
  rules: ProjectRules = DEFAULT_RULES,
): string[] {
  return files.filter((f) => !isWriteAllowed(role, f, extraWrite, rules));
}

/** Ausdrücklich verboten (Deny-Liste). Eine Freigabe hilft hier nicht. */
export function isForbidden(role: RoleId, relPath: string, rules: ProjectRules = DEFAULT_RULES): boolean {
  return rules[role].deny.some((g) => matchesGlob(relPath, g));
}

/** Begründung für Menschen, warum eine Datei nicht geschrieben werden darf. */
export function explainViolation(role: RoleId, relPath: string, rules: ProjectRules = DEFAULT_RULES): string {
  if (isForbidden(role, relPath, rules)) {
    return `ausdrücklich verboten für Rolle "${role}" (Testdateien gehören dem Testentwickler)`;
  }
  const write = rules[role].write;
  const erlaubt = write.length > 0 ? write.join(", ") : "nichts";
  return `nicht in den Schreibrechten der Rolle "${role}" (erlaubt: ${erlaubt})`;
}

/**
 * Dauerhafte Freigaben je Rolle. Liegt im Repo und wird mit dem Phasen-Commit committet.
 * Pro Rolle: Schreib-Globs (`write`) und Programmnamen für Bash-Befehle (`bash`).
 */
export const PERMISSIONS_REL = "permissions.json";

export interface RolePermissions {
  /** Glob-Muster relativ zum Projekt-Root, die die Rolle zusätzlich schreiben darf. */
  write: string[];
  /** Programmnamen (ohne Argumente), die die Rolle zusätzlich ausführen darf, z. B. `docker`. */
  bash: string[];
}
export type Permissions = Partial<Record<RoleId, RolePermissions>>;

const ROLE_IDS: RoleId[] = ["entwurf", "architekt", "testentwickler", "entwickler"];

/**
 * Liest permissions.json. Pro Rolle gibt es zwei Formen:
 * - Liste: `["docs/glossar.md"]` nur Schreibrechte (ältere Form, bleibt gültig)
 * - Objekt: `{ "write": [...], "bash": [...] }`, beide Schlüssel optional
 */
export function parsePermissions(text: string): Permissions {
  if (text.trim() === "") return {};
  const data: unknown = JSON.parse(text);
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new Error(`${PERMISSIONS_REL}: erwartet ein Objekt Rolle → Freigaben.`);
  }
  const result: Permissions = {};
  for (const [role, value] of Object.entries(data)) {
    if (!ROLE_IDS.includes(role as RoleId)) throw new Error(`${PERMISSIONS_REL}: unbekannte Rolle "${role}".`);
    const where = `${PERMISSIONS_REL}: Rolle "${role}"`;
    if (Array.isArray(value)) {
      result[role as RoleId] = { write: stringList(value, `${where} (write)`), bash: [] };
      continue;
    }
    if (typeof value !== "object" || value === null) {
      throw new Error(`${where} braucht eine Liste von Mustern oder ein Objekt mit "write" und/oder "bash".`);
    }
    const allowedKeys = ["write", "bash"];
    const unknown = Object.keys(value).find((k) => !allowedKeys.includes(k));
    if (unknown) throw new Error(`${where}: unbekannter Schlüssel "${unknown}" (erlaubt: write, bash).`);
    const obj = value as Record<string, unknown>;
    result[role as RoleId] = {
      write: obj.write === undefined ? [] : stringList(obj.write, `${where} (write)`),
      bash: obj.bash === undefined ? [] : stringList(obj.bash, `${where} (bash)`),
    };
  }
  return result;
}

function stringList(value: unknown, where: string): string[] {
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) {
    throw new Error(`${where} braucht eine Liste von Zeichenketten.`);
  }
  return value;
}

/**
 * Schreibt permissions.json. Rollen ohne Bash-Freigabe bleiben in der Listenform,
 * damit die Datei bei reinen Schreibfreigaben so aussieht wie bisher.
 */
export function serializePermissions(perms: Permissions): string {
  const out: Record<string, string[] | RolePermissions> = {};
  for (const role of ROLE_IDS) {
    const p = perms[role];
    if (!p) continue;
    out[role] = p.bash.length === 0 ? p.write : { write: p.write, bash: p.bash };
  }
  return `${JSON.stringify(out, null, 2)}\n`;
}

/**
 * Befehle, die kein Agent ausführen darf, auch nicht nach einer Freigabe.
 * Keine Rückfrage, keine Freigabe: `git push` bleibt verboten.
 */
const NEVER_ALLOWED: RegExp[] = [/^git\b.*\bpush\b/];

export function isNeverAllowed(command: string): boolean {
  const trimmed = command.trim();
  return NEVER_ALLOWED.some((re) => re.test(trimmed));
}

/** Ein Befehl ohne Verkettung, Umleitung oder Substitution. Nur solche Befehle lassen sich dauerhaft freigeben. */
export function isPlainCommand(command: string): boolean {
  return command !== "" && !SHELL_META.test(command);
}

/** Programmname eines Befehls: das erste Wort. */
export function commandName(command: string): string {
  return command.trim().split(/\s+/)[0] ?? "";
}

/**
 * Erlaubt ist, was die Vertragsregeln der Rolle abdecken oder was der Mensch
 * als Programm (`extraBash`) freigegeben hat. Verkettungen bleiben immer verboten.
 */
export function isBashAllowed(role: RoleId, command: string, extraBash: string[] = []): boolean {
  if (!isPlainCommand(command) || isNeverAllowed(command)) return false;
  if (BASH_RULES[role].some((re) => re.test(command))) return true;
  return extraBash.includes(commandName(command));
}

export type ToolDecision =
  | { behavior: "allow" }
  | {
      behavior: "deny";
      message: string;
      /** Bei verweigertem Schreibzugriff: der relative Pfad. */
      path?: string;
      /** Bei verweigertem Bash-Befehl: der vollständige Befehl, damit der Mensch entscheiden kann. */
      command?: string;
    };

const READ_TOOLS = new Set(["Read", "Grep", "Glob"]);
const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const ALLOW: ToolDecision = { behavior: "allow" };
const deny = (message: string, extra: { path?: string; command?: string } = {}): ToolDecision => ({
  behavior: "deny",
  message,
  ...extra,
});

/** Entscheidung für einen Tool-Aufruf des Agenten (Ebene 1 der Pfad-Durchsetzung). */
export function decideTool(
  role: RoleId,
  toolName: string,
  input: Record<string, unknown>,
  root: string,
  extraWrite: string[] = [],
  extraBash: string[] = [],
  rules: ProjectRules = DEFAULT_RULES,
): ToolDecision {
  if (READ_TOOLS.has(toolName)) return ALLOW;

  if (WRITE_TOOLS.has(toolName)) {
    const raw = input.file_path ?? input.notebook_path;
    if (typeof raw !== "string") return deny("Kein Dateipfad angegeben.");
    const rel = relative(root, resolve(root, raw)).split(sep).join("/");
    if (rel === ".." || rel.startsWith("../") || isAbsolute(rel)) {
      return deny(`Schreiben außerhalb des Projekts ist verboten: ${raw}`);
    }
    return isWriteAllowed(role, rel, extraWrite, rules)
      ? ALLOW
      : deny(`Rolle "${role}" darf ${rel} nicht schreiben.`, { path: rel });
  }

  if (toolName === "Bash") {
    const command = typeof input.command === "string" ? input.command.trim() : "";
    if (isBashAllowed(role, command, extraBash)) return ALLOW;
    // Grundsätzlich verbotene Befehle gehen nicht in die Rückfrage.
    if (isNeverAllowed(command)) return deny(`Befehl ist für Agenten grundsätzlich verboten: ${command}`);
    return deny(`Befehl nicht erlaubt für Rolle "${role}": ${command}`, { command });
  }

  return deny(`Werkzeug "${toolName}" ist für Rolle "${role}" nicht freigegeben.`);
}
