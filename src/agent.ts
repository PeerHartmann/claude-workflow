import { query } from "@anthropic-ai/claude-agent-sdk";
import type { RoleId } from "./phases.js";
import { decideTool } from "./rules.js";

export interface AgentRequest {
  role: RoleId;
  systemPrompt: string;
  prompt: string;
  cwd: string;
  model?: string;
}

export interface AgentResult {
  costUsd: number;
  durationMs: number;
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
      let costUsd = 0;
      const stream = query({
        prompt: req.prompt,
        options: {
          cwd: req.cwd,
          systemPrompt: req.systemPrompt,
          model: req.model,
          permissionMode: "default",
          allowedTools: ["Read", "Grep", "Glob"],
          canUseTool: async (toolName, input) => decideTool(req.role, toolName, input, req.cwd),
        },
      });
      for await (const message of stream) {
        if (message.type === "result" && "total_cost_usd" in message) {
          costUsd = message.total_cost_usd;
        }
      }
      return { costUsd, durationMs: Date.now() - started };
    },
  };
}
