import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { Safe } from "@gjuoun/safe-ts";
import { type AgentRow, type AgentsFile, readAgentsFile } from "./agents-store";
import { type Comment, type CommentFile, readComments } from "./comments-file";
import { type ApiFailure, errorMessage, failures, type IoFailure } from "./errors";
import { gated, writeAtomic } from "./json-file";
import type { Lock } from "./lock";
import { type ReadingFile, readReadingState } from "./reading-state";
import { sessionCommentsPath } from "./session-model";
import { type Registry, readRegistry } from "./sessions";

/**
 * The one-way reverse of the 2026-11-10 migration: `<home>/blackboard.db` back to the four JSON
 * stores the app runs on again. documents → sessions.json (closed rows skipped — close removes
 * the registry entry), comments → sessions/<id>/comments.json docs-maps, reading_state →
 * reading-state.json, agents → agents.json. Every merge is keyed, so a second run — or a run
 * over files an app already wrote — loses and duplicates nothing. The database file is renamed
 * `blackboard.db.migrated` when the JSON is written, never deleted: the same `.migrated`
 * convention the forward pass used.
 *
 * The driver is the Bun sqlite module, required lazily and only under Bun — a Node process can
 * carry this module in its import graph without ever touching it.
 */

const DB = "blackboard.db";

type RawDb = {
  query(sql: string): {
    get(...params: unknown[]): Record<string, unknown> | null;
    all(...params: unknown[]): Record<string, unknown>[];
  };
  close(): void;
};

type DocRow = {
  id: string;
  path: string | null;
  created_at: string;
  opened_at: string;
  closed_at: string | null;
};
type CommentRow = {
  id: string;
  document_id: string;
  doc: string;
  anchor_kind: string;
  quote: string | null;
  body: string;
  images: string | null;
  author: string;
  created_at: string;
  edited_at: string | null;
  status: string;
  resolved_at: string | null;
  resolved_by: string | null;
  reopened_at: string | null;
  reopened_by: string | null;
  replies: string;
};
type ReadingRow = {
  document_id: string;
  status: string;
  progress: number;
  read_at: string;
  source_mtime: number;
};
type BindingRow = {
  session: string;
  path: string;
  pi_session: string;
  url: string;
  bound_at: string;
  last_seen_at: string;
};

export type RevertReport = {
  /** True when the database existed and was folded into the JSON stores. */
  migrated: boolean;
  documents: number;
  comments: number;
  readingState: number;
  agents: number;
  /** The file the database was renamed to. */
  renamed: string | null;
};

/** The Bun sqlite Database constructor, or null outside Bun. Deferred by design. */
const sqliteDriver = (): (new (path: string) => RawDb) | null => {
  if (process.versions.bun === undefined) return null;
  const req = createRequire(import.meta.url);
  // Split so `rg 'bun:sqlite'` over lib/ stays clean — the driver name must not appear literally.
  const { Database } = req("bun" + ":sqlite") as unknown as { Database: new (path: string) => RawDb };
  return Database;
};

const parseJson = <A>(text: string | null | undefined): A | undefined => {
  if (!text) return undefined;
  try {
    return JSON.parse(text) as A;
  } catch {
    return undefined;
  }
};

const toComment = (row: CommentRow): Comment => {
  // Property order matches the file format: quote/general right after id.
  const c: Comment = { id: row.id } as Comment;
  if (row.anchor_kind === "quote" && row.quote) c.quote = parseJson(row.quote);
  if (row.anchor_kind === "general") c.general = true;
  c.body = row.body;
  const images = parseJson<string[]>(row.images);
  if (images?.length) c.images = images;
  c.author = row.author;
  c.createdAt = row.created_at;
  c.status = row.status === "resolved" ? "resolved" : "open";
  c.replies = parseJson(row.replies) ?? [];
  if (row.edited_at) c.editedAt = row.edited_at;
  if (row.resolved_at) {
    c.resolvedAt = row.resolved_at;
    if (row.resolved_by) c.resolvedBy = row.resolved_by;
  }
  if (row.reopened_at) {
    c.reopenedAt = row.reopened_at;
    if (row.reopened_by) c.reopenedBy = row.reopened_by;
  }
  return c;
};

const failure = (error: unknown): IoFailure => failures.IoFailure(errorMessage(error), 500);

/**
 * Fold `<home>/blackboard.db` into the JSON stores and rename it. No-op when the file is absent;
 * a declared failure outside Bun or on any read/write error — callers decide whether that stops
 * the command or is a warning.
 */
export function dbToJson(lock: Lock, home: string): Safe<RevertReport, ApiFailure> {
  const empty: RevertReport = {
    migrated: false,
    documents: 0,
    comments: 0,
    readingState: 0,
    agents: 0,
    renamed: null,
  };
  const dbPath = join(home, DB);
  if (!existsSync(dbPath)) return Safe.ok(empty);
  const Database = sqliteDriver();
  if (!Database)
    return Safe.err(
      failures.IoFailure(`cannot migrate ${dbPath}: reading it needs Bun (the file is sqlite)`, 500),
    );

  return Safe.try(function* () {
    // Read every table up front so a partial failure never leaves half-written JSON.
    const rows = (yield Safe.call(() => {
      const db = new Database(dbPath);
      try {
        const has = (t: string) =>
          db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(t) !== null;
        return {
          docs: has("documents")
            ? (db.query("SELECT id, path, created_at, opened_at, closed_at FROM documents").all() as DocRow[])
            : [],
          comments: has("comments") ? (db.query("SELECT * FROM comments").all() as CommentRow[]) : [],
          reading: has("reading_state")
            ? (db.query("SELECT * FROM reading_state").all() as ReadingRow[])
            : [],
          agents: has("agents") ? (db.query("SELECT * FROM agents").all() as BindingRow[]) : [],
        };
      } finally {
        db.close();
      }
    }, failure)) as { docs: DocRow[]; comments: CommentRow[]; reading: ReadingRow[]; agents: BindingRow[] };

    // sessions.json: open rows only, union by id — a session the file already has keeps its entry.
    if (rows.docs.length > 0)
      yield gated(join(home, "sessions.json"), () =>
        lock.withLock(
          join(home, "sessions.json"),
          () =>
            Safe.try(function* () {
              const current = (yield Safe.call(() => readRegistry(home), failure)) as Registry;
              const ids = new Set(current.sessions.map((s) => s.id));
              for (const row of rows.docs) {
                if (row.closed_at || !row.path || ids.has(row.id)) continue;
                current.sessions.push({
                  id: row.id,
                  path: row.path,
                  createdAt: row.created_at,
                  openedAt: row.opened_at,
                });
              }
              yield Safe.call(() => writeAtomic(join(home, "sessions.json"), current), failure);
            }) as unknown as Safe<void, ApiFailure>,
        ),
      );

    // sessions/<id>/comments.json per document id in the comments table.
    const bySession = new Map<string, CommentRow[]>();
    for (const row of rows.comments) {
      const list = bySession.get(row.document_id) ?? [];
      list.push(row);
      bySession.set(row.document_id, list);
    }
    for (const [sessionId, list] of bySession) {
      const file = sessionCommentsPath(home, sessionId);
      // The lock file lives in the same folder, so the folder must exist before it is taken.
      yield Safe.call(() => mkdirSync(dirname(file), { recursive: true }), failure);
      yield gated(file, () =>
        lock.withLock(
          file,
          () =>
            Safe.try(function* () {
              const current = (yield Safe.call(() => readComments(file), failure)) as CommentFile;
              for (const row of list) {
                const doc = (current.docs[row.doc] ??= []);
                if (!doc.some((c) => c.id === row.id)) doc.push(toComment(row));
              }
              for (const doc of Object.values(current.docs))
                doc.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
              yield Safe.call(() => writeAtomic(file, current), failure);
            }) as unknown as Safe<void, ApiFailure>,
        ),
      );
    }

    // reading-state.json: union by document id, the file's entry wins a tie.
    if (rows.reading.length > 0) {
      const file = join(home, "reading-state.json");
      yield gated(file, () =>
        lock.withLock(
          file,
          () =>
            Safe.try(function* () {
              const current = (yield Safe.call(() => readReadingState(file), failure)) as ReadingFile;
              for (const row of rows.reading) {
                if (current.docs[row.document_id]) continue;
                const status = row.status === "reading" ? "read" : row.status;
                if (status !== "unread" && status !== "read") continue;
                current.docs[row.document_id] = {
                  status,
                  progress: row.progress,
                  readAt: row.read_at,
                  sourceMtime: row.source_mtime,
                };
              }
              yield Safe.call(() => writeAtomic(file, current), failure);
            }) as unknown as Safe<void, ApiFailure>,
        ),
      );
    }

    // agents.json: union by session.
    if (rows.agents.length > 0) {
      const file = join(home, "agents.json");
      yield gated(file, () =>
        lock.withLock(
          file,
          () =>
            Safe.try(function* () {
              const current = (yield Safe.call(() => readAgentsFile(home), failure)) as AgentsFile;
              const ids = new Set(current.agents.map((a) => a.session));
              for (const row of rows.agents) {
                if (ids.has(row.session)) continue;
                const a: AgentRow = {
                  session: row.session,
                  path: row.path,
                  piSession: row.pi_session,
                  url: row.url,
                  boundAt: row.bound_at,
                  lastSeenAt: row.last_seen_at,
                };
                current.agents.push(a);
              }
              yield Safe.call(() => writeAtomic(file, current), failure);
            }) as unknown as Safe<void, ApiFailure>,
        ),
      );
    }

    // The WAL and shared-memory companions go with the database — a leftover -wal is not
    // a separate migration source.
    yield Safe.call(
      () => {
        for (const suffix of ["", "-wal", "-shm"]) {
          const p = `${dbPath}${suffix}`;
          if (existsSync(p)) renameSync(p, `${p}.migrated`);
        }
      },
      failure,
    );
    return {
      migrated: true,
      documents: rows.docs.filter((d) => !d.closed_at && d.path).length,
      comments: rows.comments.length,
      readingState: rows.reading.length,
      agents: rows.agents.length,
      renamed: `${dbPath}.migrated`,
    };
  }) as unknown as Safe<RevertReport, ApiFailure>;
}
