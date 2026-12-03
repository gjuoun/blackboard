import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../test/app";
import { dbToJson } from "./db-to-json";
import { Lock } from "./lock";

/** A home with a sqlite-era blackboard.db holding one of everything. */
function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bb-revert-")));
  const db = new Database(join(home, "blackboard.db"));
  db.exec(`CREATE TABLE documents (
    id TEXT PRIMARY KEY, path TEXT, created_at TEXT NOT NULL, opened_at TEXT NOT NULL,
    kind TEXT, closed_at TEXT, body TEXT, title TEXT, sections INTEGER, diagrams INTEGER,
    branch TEXT, detached INTEGER, repo_name TEXT, repo_root TEXT, rel_path TEXT,
    worktree_name TEXT, worktree_path TEXT, project_name TEXT, project_root TEXT,
    src_mtime INTEGER, src_size INTEGER, indexed_at TEXT, body_rev INTEGER)`);
  db.exec(`CREATE TABLE comments (
    id TEXT PRIMARY KEY, document_id TEXT NOT NULL, doc TEXT NOT NULL,
    anchor_kind TEXT NOT NULL, quote TEXT, body TEXT NOT NULL, images TEXT, author TEXT NOT NULL,
    created_at TEXT NOT NULL, edited_at TEXT, status TEXT NOT NULL,
    resolved_at TEXT, resolved_by TEXT, reopened_at TEXT, reopened_by TEXT,
    block_id TEXT, block_rev INTEGER, replies TEXT NOT NULL)`);
  db.exec(`CREATE TABLE reading_state (
    document_id TEXT PRIMARY KEY, status TEXT NOT NULL, progress REAL NOT NULL,
    read_at TEXT NOT NULL, source_mtime INTEGER NOT NULL)`);
  db.exec(`CREATE TABLE agents (
    session TEXT PRIMARY KEY, path TEXT NOT NULL, pi_session TEXT NOT NULL,
    url TEXT NOT NULL, bound_at TEXT NOT NULL, last_seen_at TEXT NOT NULL)`);
  db.run(
    `INSERT INTO documents (id, path, created_at, opened_at, closed_at) VALUES ('abc123', '/docs/design.md', '2026-11-10T00:00:00Z', '2026-11-10T01:00:00Z', NULL), ('gone99', '/docs/old.md', '2026-11-10T00:00:00Z', '2026-11-10T01:00:00Z', '2026-11-11T00:00:00Z')`,
  );
  db.run(
    `INSERT INTO comments (id, document_id, doc, anchor_kind, quote, body, author, created_at, status, replies) VALUES
     ('c_a1', 'abc123', 'design.md', 'quote', '{"exact":"Later text.","prefix":"p","suffix":"s"}', 'why?', 'jun', '2026-11-10T02:00:00Z', 'open', '[]'),
     ('c_a2', 'abc123', 'design.md', 'general', NULL, 'note', 'agent', '2026-11-10T03:00:00Z', 'resolved', '[{"id":"r_1","body":"done","author":"agent","createdAt":"2026-11-10T03:30:00Z"}]')`,
  );
  db.run(
    `INSERT INTO reading_state (document_id, status, progress, read_at, source_mtime) VALUES ('abc123', 'reading', 0.4, '2026-11-10T04:00:00Z', 999)`,
  );
  db.run(
    `INSERT INTO agents (session, path, pi_session, url, bound_at, last_seen_at) VALUES ('abc123', '/docs/design.md', 'pi-1', 'http://127.0.0.1:9', '2026-11-10T05:00:00Z', '2026-11-10T05:00:00Z')`,
  );
  db.close();
  return { home };
}

const migrate = (home: string) => run(dbToJson(new Lock(), home));

describe("db → json migration", () => {
  test("folds the four tables into the JSON stores and renames the database", async () => {
    const { home } = fixture();
    const r = await migrate(home);
    expect(r).toMatchObject({ migrated: true, documents: 1, comments: 2, readingState: 1, agents: 1 });

    const registry = JSON.parse(readFileSync(join(home, "sessions.json"), "utf8"));
    expect(registry.sessions).toEqual([
      {
        id: "abc123",
        path: "/docs/design.md",
        createdAt: "2026-11-10T00:00:00Z",
        openedAt: "2026-11-10T01:00:00Z",
      },
    ]);

    const file = JSON.parse(readFileSync(join(home, "sessions", "abc123", "comments.json"), "utf8"));
    expect(file.version).toBe(1);
    expect(file.docs["design.md"].map((c: { id: string }) => c.id)).toEqual(["c_a1", "c_a2"]);
    expect(file.docs["design.md"][0].quote.exact).toBe("Later text.");
    expect(file.docs["design.md"][1].status).toBe("resolved");
    expect(file.docs["design.md"][1].replies).toHaveLength(1);

    const reading = JSON.parse(readFileSync(join(home, "reading-state.json"), "utf8"));
    // A "reading" row lands as "read" — the third state retired long ago.
    expect(reading.docs.abc123).toEqual({
      status: "read",
      progress: 0.4,
      readAt: "2026-11-10T04:00:00Z",
      sourceMtime: 999,
    });

    const agents = JSON.parse(readFileSync(join(home, "agents.json"), "utf8"));
    expect(agents.agents).toEqual([
      {
        session: "abc123",
        path: "/docs/design.md",
        piSession: "pi-1",
        url: "http://127.0.0.1:9",
        boundAt: "2026-11-10T05:00:00Z",
        lastSeenAt: "2026-11-10T05:00:00Z",
      },
    ]);

    expect(existsSync(join(home, "blackboard.db"))).toBe(false);
    expect(existsSync(join(home, "blackboard.db.migrated"))).toBe(true);
  });

  test("a second run is a no-op: nothing duplicated, nothing renamed again", async () => {
    const { home } = fixture();
    await migrate(home);
    const r = await migrate(home);
    expect(r.migrated).toBe(false);
    const file = JSON.parse(readFileSync(join(home, "sessions", "abc123", "comments.json"), "utf8"));
    expect(file.docs["design.md"]).toHaveLength(2);
  });

  test("merges into JSON stores the app already wrote, never losing them", async () => {
    const { home } = fixture();
    // Pre-existing JSON content the migration must keep.
    mkdirSync(join(home, "sessions", "abc123"), { recursive: true });
    const held = {
      version: 1,
      docs: {
        "design.md": [
          {
            id: "c_kept",
            general: true,
            body: "newer",
            author: "jun",
            createdAt: "2026-12-01T00:00:00Z",
            status: "open",
            replies: [],
          },
        ],
      },
    };
    const file = join(home, "sessions", "abc123", "comments.json");
    await import("node:fs").then((fs) => fs.writeFileSync(file, JSON.stringify(held)));
    await migrate(home);
    const back = JSON.parse(readFileSync(file, "utf8"));
    expect(back.docs["design.md"].map((c: { id: string }) => c.id).sort()).toEqual([
      "c_a1",
      "c_a2",
      "c_kept",
    ]);
  });

  test("a home without a database answers not-migrated", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "bb-revert-none-")));
    expect(await migrate(home)).toMatchObject({ migrated: false });
    expect(existsSync(join(home, "sessions.json"))).toBe(false);
  });
});
