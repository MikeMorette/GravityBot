import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  parseAnnotationPbtxt,
  readLocalAntigravitySessions
} from "../src/drivers/local-store-reader.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gb-local-store-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Local Antigravity SQLite & Annotations Reader", () => {
  it("parses UTF-8 Cyrillic titles, octal escapes, pinned, and archived flags from .pbtxt", () => {
    const direct = parseAnnotationPbtxt(
      'title:"Slicer Фото-студия"  archived:false  pinned:true  starred:true  plan_execute:true'
    );
    expect(direct).toEqual({
      title: "Slicer Фото-студия",
      archived: false,
      pinned: true,
      starred: true
    });

    // Octal UTF-8 for "Привет"
    const octal = parseAnnotationPbtxt(
      'title:"\\320\\237\\321\\200\\320\\270\\320\\262\\320\\265\\321\\202" archived:true pinned:false'
    );
    expect(octal.title).toBe("Привет");
    expect(octal.archived).toBe(true);
    expect(octal.pinned).toBe(false);
  });

  it("reads top-level sessions from conversation_summaries.db merged with annotations/*.pbtxt", () => {
    const appDir = makeTempDir();
    const annDir = path.join(appDir, "annotations");
    fs.mkdirSync(annDir, { recursive: true });

    const dbPath = path.join(appDir, "conversation_summaries.db");
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id text PRIMARY KEY,
        title text NOT NULL DEFAULT "",
        preview text NOT NULL DEFAULT "",
        step_count integer NOT NULL DEFAULT 0,
        last_modified_time datetime NOT NULL,
        workspace_uris text NOT NULL,
        status text NOT NULL DEFAULT "",
        source text NOT NULL DEFAULT "",
        project_id text NOT NULL DEFAULT "",
        agent_name text NOT NULL DEFAULT "",
        parent_conversation_id text NOT NULL DEFAULT "",
        nesting_depth integer NOT NULL DEFAULT 0,
        not_fully_idle numeric NOT NULL DEFAULT false,
        killed numeric NOT NULL DEFAULT false,
        last_user_input_time datetime NOT NULL
      );
    `);

    const insert = db.prepare(`
      INSERT INTO conversation_summaries (
        conversation_id, title, preview, step_count, last_modified_time,
        workspace_uris, status, project_id, parent_conversation_id, nesting_depth,
        not_fully_idle, killed, last_user_input_time
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    // 1. Pinned conversation with custom renamed title in annotation
    insert.run(
      "conv-1",
      "Auto summary title",
      "Preview 1",
      20,
      "2026-12-10 16:40:00+00:00",
      '["file:///Users/mike/MXROOT/SecretWork/Slicer"]',
      "CASCADE_RUN_STATUS_RUNNING",
      "proj-1",
      "",
      0,
      0,
      0,
      "2026-12-10 16:40:00+00:00"
    );
    // 2. Regular conversation
    insert.run(
      "conv-2",
      "ПЛЮС Геймификация",
      "Preview 2",
      15,
      "2026-12-10 15:00:00+00:00",
      '["file:///Users/mike/MXROOT/Projects/nx_PLUS"]',
      "CASCADE_RUN_STATUS_IDLE",
      "proj-2",
      "",
      0,
      0,
      0,
      "2026-12-10 15:00:00+00:00"
    );
    // 3. Archived conversation (should be filtered out by default)
    insert.run(
      "conv-3",
      "Old archived chat",
      "Preview 3",
      5,
      "2026-12-01 10:00:00+00:00",
      "[]",
      "CASCADE_RUN_STATUS_IDLE",
      "",
      "",
      0,
      0,
      0,
      "2026-12-01 10:00:00+00:00"
    );
    // 4. Child subagent conversation (must ALWAYS be ignored)
    insert.run(
      "conv-child",
      "Internal subagent",
      "Preview child",
      3,
      "2026-12-10 16:45:00+00:00",
      "[]",
      "CASCADE_RUN_STATUS_IDLE",
      "",
      "conv-1",
      1,
      0,
      0,
      "2026-12-10 16:45:00+00:00"
    );
    db.close();

    fs.writeFileSync(
      path.join(annDir, "conv-1.pbtxt"),
      'title:"Slicer Мобильное приложение" archived:false pinned:true'
    );
    fs.writeFileSync(
      path.join(annDir, "conv-3.pbtxt"),
      'title:"Old archived chat" archived:true pinned:true'
    );

    const active = readLocalAntigravitySessions([appDir], { includeArchived: false });
    expect(active).toHaveLength(2);
    expect(active[0]?.id).toBe("conv-1");
    expect(active[0]?.title).toBe("Slicer Мобильное приложение");
    expect(active[0]?.pinned).toBe(true);
    expect(active[0]?.runState).toBe("RUN_STATE_RUNNING");
    expect(active[0]?.workspacePath).toBe("/Users/mike/MXROOT/SecretWork/Slicer");

    expect(active[1]?.id).toBe("conv-2");
    expect(active[1]?.title).toBe("ПЛЮС Геймификация");
    expect(active[1]?.pinned).toBe(false);

    const withArchived = readLocalAntigravitySessions([appDir], { includeArchived: true });
    expect(withArchived).toHaveLength(3);
  });
});
