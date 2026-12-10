import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ModelDefaults } from "../config/schema.js";

const execFileAsync = promisify(execFile);

export interface AgyRunResult {
  ok: boolean;
  conversationId?: string;
  responseText?: string;
  error?: string;
}

export class AgyCliDriver {
  private cachedAvailable: boolean | null = null;
  private cachedAgentApiAvailable: boolean | null = null;

  async isAgyAvailable(): Promise<boolean> {
    if (this.cachedAvailable !== null) return this.cachedAvailable;
    try {
      await execFileAsync("agy", ["--version"], { timeout: 3000 });
      this.cachedAvailable = true;
    } catch {
      this.cachedAvailable = false;
    }
    return this.cachedAvailable;
  }

  async isAgentApiAvailable(): Promise<boolean> {
    if (this.cachedAgentApiAvailable !== null) return this.cachedAgentApiAvailable;
    try {
      await execFileAsync("which", ["agentapi"], { timeout: 2000 });
      this.cachedAgentApiAvailable = true;
    } catch {
      this.cachedAgentApiAvailable = false;
    }
    return this.cachedAgentApiAvailable;
  }

  async sendViaAgentApi(conversationId: string, prompt: string): Promise<boolean> {
    if (!(await this.isAgentApiAvailable())) return false;
    try {
      await execFileAsync("agentapi", ["send-message", conversationId, prompt], {
        timeout: 15000
      });
      return true;
    } catch {
      return false;
    }
  }

  async runPrompt(options: {
    prompt: string;
    conversationId?: string;
    cwd?: string;
    modelDefaults?: ModelDefaults;
  }): Promise<AgyRunResult> {
    if (!(await this.isAgyAvailable())) {
      return { ok: false, error: "agy CLI is not installed on PATH" };
    }

    const args = ["-p", options.prompt, "--output-format", "json"];
    if (options.conversationId) {
      args.push("--conversation", options.conversationId);
    }

    if (options.modelDefaults) {
      if (options.modelDefaults.mode === "orchestrator") {
        const plannerShort = options.modelDefaults.orchestratorPlanner.includes("Carbon")
          ? "Carbon"
          : options.modelDefaults.orchestratorPlanner.includes("Opus")
            ? "Opus"
            : "Neon";
        args.push("--model", `Orchestrator (${plannerShort})`);
      } else {
        args.push("--model", options.modelDefaults.directModel);
        args.push("--effort", options.modelDefaults.directEffort);
      }
    }

    try {
      const { stdout } = await execFileAsync("agy", args, {
        cwd: options.cwd,
        timeout: 5 * 60 * 1000,
        maxBuffer: 10 * 1024 * 1024
      });
      const parsed = JSON.parse(stdout.trim()) as {
        conversation_id?: string;
        status?: string;
        response?: string;
        error?: string;
      };
      if (parsed.status && parsed.status !== "SUCCESS") {
        return {
          ok: false,
          conversationId: parsed.conversation_id,
          error: parsed.error ?? `agy exited with status ${parsed.status}`
        };
      }
      return {
        ok: true,
        conversationId: parsed.conversation_id,
        responseText: parsed.response ?? ""
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }
}
