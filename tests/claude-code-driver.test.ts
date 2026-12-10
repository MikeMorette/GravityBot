import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ClaudeCodeDriver } from "../src/drivers/claude-code-driver.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("ClaudeCodeDriver", () => {
  it("lists sessions from project jsonl files, skips t3code dirs, and prefers customTitle > summary > first user prompt", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gb-claude-"));
    tempDirs.push(root);

    const projA = path.join(root, "-Users-mike-projA");
    const projT3 = path.join(root, "-Users-mike-t3code-temp");
    fs.mkdirSync(projA, { recursive: true });
    fs.mkdirSync(projT3, { recursive: true });

    const sess1Path = path.join(projA, "11111111-1111-1111-1111-111111111111.jsonl");
    fs.writeFileSync(
      sess1Path,
      [
        JSON.stringify({
          type: "user",
          sessionId: "11111111-1111-1111-1111-111111111111",
          cwd: "/Users/mike/projA",
          message: { role: "user", content: "Refactor auth middleware" }
        }),
        JSON.stringify({
          type: "assistant",
          sessionId: "11111111-1111-1111-1111-111111111111",
          message: {
            role: "assistant",
            model: "claude-sonnet-4-6",
            content: [{ type: "text", text: "Done refactoring." }]
          }
        }),
        JSON.stringify({
          type: "summary",
          summary: "Auth Middleware Refactor"
        }),
        JSON.stringify({
          type: "custom-title",
          customTitle: "Auth Cleanup Sprint"
        })
      ].join("\n") + "\n"
    );

    const sess2Path = path.join(projA, "22222222-2222-2222-2222-222222222222.jsonl");
    fs.writeFileSync(
      sess2Path,
      [
        JSON.stringify({
          type: "user",
          isMeta: true,
          sessionId: "22222222-2222-2222-2222-222222222222",
          cwd: "/Users/mike/projA",
          message: { role: "user", content: "<local-command-caveat>ignore</local-command-caveat>" }
        }),
        JSON.stringify({
          type: "user",
          sessionId: "22222222-2222-2222-2222-222222222222",
          cwd: "/Users/mike/projA",
          message: {
            role: "user",
            content: [{ type: "text", text: "Explain SQLite WAL mode" }]
          }
        })
      ].join("\n") + "\n"
    );

    // Should be skipped because dir contains -t3code-
    fs.writeFileSync(
      path.join(projT3, "33333333-3333-3333-3333-333333333333.jsonl"),
      JSON.stringify({
        type: "user",
        sessionId: "33333333-3333-3333-3333-333333333333",
        message: { role: "user", content: "Temp session" }
      }) + "\n"
    );

    const driver = new ClaudeCodeDriver();
    const sessions = driver.listSessions(root);

    expect(sessions).toHaveLength(2);
    const s1 = sessions.find((s) => s.id === "11111111-1111-1111-1111-111111111111");
    const s2 = sessions.find((s) => s.id === "22222222-2222-2222-2222-222222222222");

    expect(s1?.engine).toBe("claude");
    expect(s1?.title).toBe("Auth Cleanup Sprint");
    expect(s1?.workspacePath).toBe("/Users/mike/projA");

    expect(s2?.engine).toBe("claude");
    expect(s2?.title).toBe("Explain SQLite WAL mode");

    const turns = driver.readRecentTurns(sess1Path, 4);
    expect(turns).toHaveLength(2);
    expect(turns[0]).toMatchObject({ role: "user", text: "Refactor auth middleware" });
    expect(turns[1]).toMatchObject({
      role: "assistant",
      text: "Done refactoring.",
      model: "claude-sonnet-4-6"
    });
  });

  it("filters sessions by query string", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gb-claude-q-"));
    tempDirs.push(root);
    const proj = path.join(root, "-Users-mike-app");
    fs.mkdirSync(proj, { recursive: true });

    fs.writeFileSync(
      path.join(proj, "aaaa1111-1111-1111-1111-111111111111.jsonl"),
      JSON.stringify({
        type: "user",
        sessionId: "aaaa1111-1111-1111-1111-111111111111",
        message: { role: "user", content: "Stripe webhook handler" }
      }) + "\n"
    );
    fs.writeFileSync(
      path.join(proj, "bbbb2222-2222-2222-2222-222222222222.jsonl"),
      JSON.stringify({
        type: "user",
        sessionId: "bbbb2222-2222-2222-2222-222222222222",
        message: { role: "user", content: "CSS grid layout" }
      }) + "\n"
    );

    const driver = new ClaudeCodeDriver();
    const filtered = driver.listSessions(root, { query: "stripe" });
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.id).toBe("aaaa1111-1111-1111-1111-111111111111");
  });
});
