import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  findRecentArtifacts,
  readNewAssistantSteps,
  readRecentTurns,
  readTranscript
} from "../src/drivers/transcript-reader.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gb-transcript-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("TranscriptReader", () => {
  it("reads transcript.jsonl and hydrates truncated_fields from transcript_full.jsonl", () => {
    const dir = makeTempDir();
    const compactPath = path.join(dir, "transcript.jsonl");
    const fullPath = path.join(dir, "transcript_full.jsonl");

    const compactLines = [
      JSON.stringify({ type: "USER_INPUT", step_index: 0, content: "Explain architecture" }),
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        step_index: 1,
        model: "gemini-4-neon",
        content: "Truncated...",
        truncated_fields: ["content"]
      })
    ];
    const fullLines = [
      compactLines[0],
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        step_index: 1,
        model: "gemini-4-neon",
        content: "Full detailed untruncated response from transcript_full.jsonl!"
      })
    ];

    fs.writeFileSync(compactPath, compactLines.join("\n") + "\n");
    fs.writeFileSync(fullPath, fullLines.join("\n") + "\n");

    const entries = readTranscript(compactPath);
    expect(entries).toHaveLength(2);
    expect(entries[1]?.content).toBe(
      "Full detailed untruncated response from transcript_full.jsonl!"
    );

    const newSteps = readNewAssistantSteps(compactPath, 0);
    expect(newSteps).toHaveLength(1);
    expect(newSteps[0]?.step_index).toBe(1);

    const turns = readRecentTurns(compactPath, 4);
    expect(turns).toHaveLength(2);
    expect(turns[0]?.role).toBe("user");
    expect(turns[1]?.role).toBe("assistant");
  });

  it("discovers recently generated image and PDF artifacts while ignoring hidden files", () => {
    const dir = makeTempDir();
    const before = Date.now() - 1000;
    fs.writeFileSync(path.join(dir, "diagram.png"), Buffer.from([137, 80, 78, 71]));
    fs.writeFileSync(path.join(dir, ".hidden.png"), Buffer.from([1, 2, 3]));
    fs.writeFileSync(path.join(dir, "report.pdf"), Buffer.from("%PDF-1.4"));

    const artifacts = findRecentArtifacts(dir, before);
    expect(artifacts.map((a) => a.filename).sort()).toEqual(["diagram.png", "report.pdf"]);
    expect(artifacts.find((a) => a.filename === "diagram.png")?.isImage).toBe(true);
    expect(artifacts.find((a) => a.filename === "report.pdf")?.isImage).toBe(false);
  });
});
