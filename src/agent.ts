import { query } from "@anthropic-ai/claude-agent-sdk";
import type { RoleId } from "./phases.js";
import type { ProgressEvent } from "./progress.js";
import { decideTool } from "./rules.js";

/** Ausschnitt eines Inhaltsblocks aus einer Assistenten-Nachricht. */
interface ContentBlock {
  type: string;
  text?: string;
  thinking?: string;
  name?: string;
  input?: Record<string, unknown>;
}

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
            const decision = decideTool(req.role, toolName, input, req.cwd, req.extraWrite);
            if (decision.behavior === "deny" && decision.path) {
              req.onEvent?.({ kind: "denied", path: decision.path });
              if (!denied.includes(decision.path)) denied.push(decision.path);
            }
            return decision;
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
