import { convertToMp3 } from "./ffmpeg.js";
import type { SttProvider, SttResult } from "./types.js";

/**
 * Zero-dependency fallback: converts .ogg -> .mp3 when ffmpeg is installed
 * and instructs Antigravity to listen to the audio file natively via `read_file`.
 */
export class AgentNativeSttProvider implements SttProvider {
  readonly name = "agent-native" as const;

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async transcribe(audioPath: string): Promise<SttResult> {
    const mp3Path = await convertToMp3(audioPath);
    const finalPath = mp3Path ?? audioPath;

    return {
      provider: "agent-native",
      mode: "agent-attachment",
      audioPath: finalPath,
      promptForAgent: `[Пользователь прислал голосовое сообщение из Telegram: ${finalPath}. Прослушай этот аудиофайл с помощью инструмента read_file, кратко подтверди суть запроса и выполни его.]`
    };
  }
}
