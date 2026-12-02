import { query } from "@anthropic-ai/claude-agent-sdk";
import type { RoleId } from "./phases.js";
import type { ProgressEvent } from "./progress.js";
import { commandName, decideTool, isPlainCommand, type ProjectRules } from "./rules.js";

/** Ausschnitt eines Inhaltsblocks aus einer Assistenten-Nachricht. */
interface ContentBlock {
  type: string;
  text?: string;
  thinking?: string;
  name?: string;
  input?: Record<string, unknown>;
}

/** Frage an den Menschen, wenn der Agent einen nicht freigegebenen Befehl ausführen will. */
export interface CommandQuestion {
  role: RoleId;
  /** Der vollständige Befehl, so wie der Agent ihn schicken will. */
  command: string;
  /** Programmname für eine dauerhafte Freigabe. */
  name: string;
  /** Ob eine dauerhafte Freigabe sinnvoll ist. Bei Verkettung oder Umleitung nicht. */
  canPersist: boolean;
}

/** Antwort des Menschen: verbieten, einmal erlauben oder dauerhaft erlauben. */
export type CommandAnswer = "deny" | "once" | "always";

export interface AgentRequest {
  role: RoleId;
  systemPrompt: string;
  prompt: string;
  cwd: string;
  model?: string;
  /** Session-ID einer früheren Phase oder eines früheren Dialogschritts, die fortgesetzt wird. */
  resume?: string;
  /** Zusätzliche Schreib-Globs für diesen Lauf. */
  extraWrite?: string[];
  /** Programmnamen, die diese Rolle schon dauerhaft ausführen darf. */
  extraBash?: string[];
  /** Schreibregeln des Zielprojekts (`workflow.json`). Ohne Angabe gelten die Standardregeln. */
  rules?: ProjectRules;
  /**
   * Rückfrage an den Menschen bei einem nicht freigegebenen Befehl.
   * Ohne Rückfrage wird der Befehl abgelehnt.
   */
  askCommand?: (question: CommandQuestion) => Promise<CommandAnswer>;
  /** Reasoning der Antworten zusammenfassen und zurückgeben. */
  reasoning?: boolean;
  /** Wird aufgerufen, sobald der Agent einen Text, Denkschritt, Tool-Aufruf oder verweigerten Schreibversuch meldet. */
  onEvent?: (event: ProgressEvent) => void;
}

export interface AgentResult {
  /** Letzte Antwort des Agenten als Text. */
  text: string;
  sessionId: string;
  costUsd: number;
  durationMs: number;
  /** Zusammengefasstes Reasoning, nur wenn `reasoning` angefordert war. */
  reasoning: string[];
  /** Schreibversuche, die die Rollenregeln verweigert haben (relative Pfade). */
  denied: string[];
}

/** Schnittstelle zum Agenten. Tests verwenden eine Attrappe. */
export interface AgentRunner {
  run(req: AgentRequest): Promise<AgentResult>;
}

/** Echte Anbindung über das Claude Agent SDK. Schreibrechte werden pro Tool-Aufruf geprüft. */
export function createSdkRunner(): AgentRunner {
  return {
    async run(req) {
      const started = Date.now();
      let text = "";
      let sessionId = "";
      let costUsd = 0;
      const reasoning: string[] = [];
      const denied: string[] = [];
      // Befehle, die der Mensch in diesem Lauf erlaubt hat (einmal oder dauerhaft).
      const approved = new Set<string>(req.extraBash ?? []);
      // Rückfragen laufen nacheinander: der Agent kann mehrere Werkzeuge parallel anfragen.
      let askQueue: Promise<unknown> = Promise.resolve();
      const askHuman = (question: CommandQuestion): Promise<CommandAnswer> => {
        const next = askQueue.then(() => req.askCommand!(question));
        askQueue = next.catch(() => undefined);
        return next;
      };
      const stream = query({
        prompt: req.prompt,
        options: {
          cwd: req.cwd,
          systemPrompt: req.systemPrompt,
          model: req.model,
          resume: req.resume,
          // Zusammengefasstes Denken anfordern. Das rohe Denken liefert die API nicht.
          thinking: req.reasoning ? { type: "adaptive", display: "summarized" } : undefined,
          permissionMode: "default",
          allowedTools: ["Read", "Grep", "Glob"],
          canUseTool: async (toolName, input) => {
            const decision = decideTool(req.role, toolName, input, req.cwd, req.extraWrite, [...approved], req.rules);
            if (decision.behavior === "allow") return decision;
            if (decision.path) {
              req.onEvent?.({ kind: "denied", path: decision.path });
              if (!denied.includes(decision.path)) denied.push(decision.path);
              return decision;
            }
            if (decision.command !== undefined && req.askCommand) {
              const command = decision.command;
              const name = commandName(command);
              const answer = await askHuman({
                role: req.role,
                command,
                name,
                canPersist: isPlainCommand(command),
              });
              if (answer === "deny") {
                req.onEvent?.({ kind: "command-denied", command });
                return {
                  behavior: "deny",
                  message: `Der Mensch hat den Befehl abgelehnt: ${command}. Suche eine andere Lösung ohne diesen Befehl.`,
                };
              }
              // "dauerhaft" gilt für den Rest des Laufs. "einmal" nur für diesen Aufruf.
              if (answer === "always") approved.add(name);
              return { behavior: "allow" };
            }
            return { behavior: "deny", message: decision.message, path: decision.path };
          },
        },
      });
      for await (const message of stream) {
        if (message.type === "assistant") {
          for (const block of message.message.content as ContentBlock[]) {
            if (block.type === "text" && block.text?.trim()) {
              req.onEvent?.({ kind: "text", text: block.text });
            }
            if (block.type === "thinking" && typeof block.thinking === "string" && req.reasoning) {
              reasoning.push(block.thinking);
              req.onEvent?.({ kind: "thinking", text: block.thinking });
            }
            if (block.type === "tool_use") {
              req.onEvent?.({ kind: "tool", name: block.name ?? "?", detail: describeInput(block.input, req.cwd) });
            }
          }
        }
        if (message.type === "result") {
          sessionId = message.session_id;
          if ("result" in message) text = message.result;
          if ("total_cost_usd" in message) costUsd = message.total_cost_usd;
        }
      }
      return { text, sessionId, costUsd, durationMs: Date.now() - started, reasoning, denied };
    },
  };
}

/** Die wichtigste Angabe eines Tool-Aufrufs, z. B. der Dateipfad oder der Befehl. Pfade relativ zum Repo. */
function describeInput(input: Record<string, unknown> | undefined, cwd: string): string {
  if (!input) return "";
  const value = input.file_path ?? input.path ?? input.pattern ?? input.command ?? input.query ?? input.url;
  if (typeof value !== "string") return "";
  const text = value.startsWith(`${cwd}/`) ? value.slice(cwd.length + 1) : value;
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > 160 ? `${oneLine.slice(0, 160)} …` : oneLine;
}
