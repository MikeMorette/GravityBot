import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { CodexDriver } from "../src/drivers/codex-driver.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("CodexDriver", () => {
  it("reads active threads read-only from codex.db local_thread_catalog and skips missing_candidate=1", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gb-codex-db-"));
    tempDirs.push(dir);
    const dbPath = path.join(dir, "codex.db");

    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE local_thread_catalog (
        host_id TEXT,
        thread_id TEXT,
        display_title TEXT,
        source_created_at REAL,
        source_updated_at REAL,
        cwd TEXT,
        source_kind TEXT,
        git_branch TEXT,
        missing_candidate INTEGER
      );
    `);
    db.prepare(
      `INSERT INTO local_thread_catalog VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      "local",
      "019c0000-0000-7000-8000-000000000001",
      "Fix Docker Compose Healthcheck",
      1765000000,
      1765001000,
      "/Users/mike/my-app",
      "cli",
      "main",
      0
    );
    db.prepare(
      `INSERT INTO local_thread_catalog VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      "local",
      "019c0000-0000-7000-8000-000000000002",
      "Deleted Thread",
      1765000000,
      1765002000,
      "/Users/mike/my-app",
      "vscode",
      "feat/old",
      1
    );
    db.close();

    const driver = new CodexDriver();
    const sessions = driver.listSessions(dbPath, path.join(dir, "sessions"));

    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      id: "019c0000-0000-7000-8000-000000000001",
      engine: "codex",
      title: "Fix Docker Compose Healthcheck",
      workspacePath: "/Users/mike/my-app",
      source: "codex"
    });
    expect(sessions[0]?.tags).toEqual(["cli", "main"]);
  });

  it("falls back to rollout jsonl files and reads deduplicated recent turns", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gb-codex-rollout-"));
    tempDirs.push(dir);
    const dayDir = path.join(dir, "2026", "12", "11");
    fs.mkdirSync(dayDir, { recursive: true });

    const threadId = "019c0000-0000-7000-8000-000000000099";
    const rolloutPath = path.join(dayDir, `rollout-2026-12-11T00-00-00-${threadId}.jsonl`);
    fs.writeFileSync(
      rolloutPath,
      [
        JSON.stringify({
          type: "session_meta",
          payload: { id: threadId, cwd: "/Users/mike/demo" }
        }),
        JSON.stringify({
          type: "event_msg",
          payload: { type: "user_message", message: "Write a vitest test" }
        }),
        JSON.stringify({
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "Write a vitest test" }]
          }
        }),
        JSON.stringify({
          type: "event_msg",
          payload: { type: "agent_message", message: "Here is your test suite." }
        })
      ].join("\n") + "\n"
    );

    const driver = new CodexDriver();
    const sessions = driver.listSessions(path.join(dir, "missing.db"), dir);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.id).toBe(threadId);
    expect(sessions[0]?.title).toBe("Write a vitest test");

    const turns = driver.readRecentTurns(dir, threadId, 6);
    expect(turns).toHaveLength(2);
    expect(turns[0]).toMatchObject({ role: "user", text: "Write a vitest test" });
    expect(turns[1]).toMatchObject({ role: "assistant", text: "Here is your test suite." });
  });
});
