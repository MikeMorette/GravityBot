export interface HookToolCall {
  id?: string;
  name?: string;
  args?: Record<string, unknown>;
}

export interface HookPayload {
  conversationId?: string;
  workspacePaths?: string[];
  transcriptPath?: string;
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
  cwd?: string;
  stepIdx?: number;
  toolCall?: HookToolCall;
  error?: string;
  invocationNum?: number;
  executionNum?: number;
  terminationReason?: string;
  fullyIdle?: boolean;
}
