import { PHASES, phaseDef } from "./phases.js";

export type PhaseStatus = "offen" | "wartet auf Freigabe" | "freigegeben";
export type Statuses = Record<string, PhaseStatus>;

const HEADING = "## Workflow";
const LINE = /^- \[[ x]\] ([\w-]+): (offen|wartet auf Freigabe|freigegeben)\s*$/;

/** Liest `pakete: [a, b]` aus dem YAML-Kopf der Story. */
export function parsePakete(text: string): string[] {
  const header = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? "";
  const line = header.split("\n").find((l) => l.startsWith("pakete:"));
  if (!line) return [];
  return line
    .slice("pakete:".length)
    .trim()
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Zeilenbereich [start, end) des Abschnitts `## Workflow`, oder undefined. */
function sectionRange(lines: string[]): [number, number] | undefined {
  const start = lines.findIndex((l) => l.trim() === HEADING);
  if (start === -1) return undefined;
  let end = lines.findIndex((l, i) => i > start && /^## /.test(l));
  if (end === -1) end = lines.length;
  return [start, end];
}

/** Status aller Phasen in Definitionsreihenfolge. Fehlende Einträge gelten als `offen`. */
export function getStatuses(text: string): Statuses {
  const lines = text.split("\n");
  const range = sectionRange(lines);
  const found: Statuses = {};
  if (range) {
    for (const line of lines.slice(range[0], range[1])) {
      const m = line.match(LINE);
      if (m) found[m[1]] = m[2] as PhaseStatus;
    }
  }
  return Object.fromEntries(PHASES.map((p) => [p.id, found[p.id] ?? "offen"]));
}

/** Schreibt den Abschnitt `## Workflow` vollständig neu. Alles außerhalb bleibt unverändert. */
export function setStatuses(text: string, statuses: Statuses): string {
  const block = [
    HEADING,
    "",
    ...PHASES.map((p) => {
      const s = statuses[p.id] ?? "offen";
      return `- [${s === "freigegeben" ? "x" : " "}] ${p.id}: ${s}`;
    }),
    "",
  ];
  const lines = text.split("\n");
  const range = sectionRange(lines);
  if (!range) return `${text.replace(/\s+$/, "")}\n\n${block.join("\n")}`;
  const [start, end] = range;
  const after = lines.slice(end);
  return [...lines.slice(0, start), ...block, ...after].join("\n");
}

/** Erste Phase, die nicht freigegeben ist. undefined, wenn alle freigegeben sind. */
export function nextPhase(statuses: Statuses): string | undefined {
  return PHASES.find((p) => statuses[p.id] !== "freigegeben")?.id;
}

/** Setzt die genannte Phase und alle späteren auf `offen`. */
export function resetFrom(statuses: Statuses, phaseId: string): Statuses {
  phaseDef(phaseId); // wirft bei unbekannter Phase
  const from = PHASES.findIndex((p) => p.id === phaseId);
  const result: Statuses = { ...statuses };
  PHASES.forEach((p, i) => {
    if (i >= from) result[p.id] = "offen";
  });
  return result;
}
