import type { SttProviderName } from "../config/schema.js";

export interface SttResult {
  provider: Exclude<SttProviderName, "auto">;
  mode: "transcribed" | "agent-attachment";
  text?: string;
  audioPath: string;
  promptForAgent: string;
}

export interface SttProvider {
  readonly name: Exclude<SttProviderName, "auto">;
  isAvailable(): Promise<boolean>;
  transcribe(audioPath: string, options?: { language?: string }): Promise<SttResult>;
}
