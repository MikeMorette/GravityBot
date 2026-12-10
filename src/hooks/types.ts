import type { EngineId } from "../config/schema.js";

export interface HookToolCall {
  id?: string;
  name?: string;
  args?: Record<string, unknown>;
}

export interface HookPayload {
  host?: EngineId;
  conversationId?: string;
  session_id?: string;
  workspacePaths?: string[];
  transcriptPath?: string;
  transcript_path?: string;
  artifactDirectoryPath?: string;
  modelName?: string;
  lastUserInput?: string;
  hookEventName?:
    | "SessionStart"
    | "PreToolUse"
    | "PostToolUse"
    | "PreInvocation"
    | "PostInvocation"
    | "Stop"
    | string;
  hook_event_name?: string;
  cwd?: string;
  stepIdx?: number;
  toolCall?: HookToolCall;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  error?: string;
  invocationNum?: number;
  executionNum?: number;
  terminationReason?: string;
  fullyIdle?: boolean;
}
