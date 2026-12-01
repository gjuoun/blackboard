import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Pipe, Safe } from "@gjuoun/safe-ts";
import type { CommentsStore } from "./comments-store";
import { type DocMeta, docMeta } from "./doc-meta";
import { type ApiFailure, errorMessage, failures, type IoFailure, type LockTimeout } from "./errors";
import { gated, writeAtomic } from "./json-file";
import type { Lock } from "./lock";
import { checkDoc, realDoc, type Session, SessionError, sessionCommentsPath, tildify } from "./session-model";

export {
  realDoc,
  type Session,
  SessionError,
  servablePath,
  sessionCommentsPath,
  tildify,
} from "./session-model";

/**
 * The session registry, backed by `<home>/sessions.json` under `<file>.lock`. The file rules a
 * session must pass live in `session-model.ts`: no storage there, so the UI can import them
 * without reaching the registry.
 */
export type Registry = { version: 1; sessions: Session[] };
// A session id is the sha1-derived hex `sessionId` produces; a wider pattern admits past shapes.
const ID = /^[A-Za-z0-9-]{1,40}$/;

const failure = (error: unknown) => failures.IoFailure(errorMessage(error), 500);

const registryPath = (home: string) => join(home, "sessions.json");

/** sessions.json as a value; a file that does not parse is an error, never silently replaced. */
export function readRegistry(home: string): Registry {
  const p = registryPath(home);
  if (!existsSync(p)) return { version: 1, sessions: [] };
  const data = JSON.parse(readFileSync(p, "utf8"));
  if (data?.version !== 1 || !Array.isArray(data.sessions))
    throw new SessionError(`unsupported session registry: ${p}`);
  return data as Registry;
}

/** Stable per file: opening the same file again finds the same session. */
export const sessionId = (realPath: string) => createHash("sha1").update(realPath).digest("hex").slice(0, 10);

/** The session row as the store keeps it. `srcMtime` is internal: it never leaves the process. See toWire. */
export type SessionRow = Session &
  Pick<DocMeta, "title" | "repo" | "branch" | "detached" | "worktree" | "project" | "missing" | "stats"> & {
    /** "repo/rel/path.md" inside git, the absolute path outside it. */
    location: string;
    updatedAt: string;
    /** Open comments. */
    open: number;
    /** The doc file's mtime (ms); null when the file is missing. */
    srcMtime: number | null;
  };

/**
 * A session row as the wire and the CLI show it. The mtime the store keeps for staleness stays
 * inside the process, so every response keeps the shape it always had.
 */
export function toWire<R extends { srcMtime?: number | null }>(row: R): Omit<R, "srcMtime"> {
  const { srcMtime: _omit, ...rest } = row;
  return rest;
}

/** The later of two ISO times, either of which may be missing. */
function latestOf(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

const srcMtimeOf = (path: string): number | null => {
  try {
    return Math.floor(statSync(path).mtimeMs);
  } catch {
    return null;
  }
};

/** The session registry: sessions.json, read and written whole under its lock. */
export class SessionsStore {
  constructor(
    private readonly lock: Lock,
    private readonly comments: CommentsStore,
  ) {}

  private registry(home: string): Safe<Registry, IoFailure> {
    return Safe.call(() => readRegistry(home), failure) as unknown as Safe<Registry, IoFailure>;
  }

  /** Read, change and write the registry under sessions.json.lock. */
  private mutate<A>(home: string, change: (current: Registry) => Safe<A, ApiFailure>): Safe<A, ApiFailure> {
    const lock = this.lock;
    return Safe.try(function* () {
      // The lock file lives in the home, so the folder must exist before it is taken.
      yield Safe.call(() => mkdirSync(home, { recursive: true }), failure);
      return (yield gated(registryPath(home), () =>
        lock.withLock(
          registryPath(home),
          () =>
            Safe.try(function* () {
              const current = (yield Safe.call(() => readRegistry(home), failure)) as Registry;
              const result = (yield change(current)) as A;
              yield Safe.call(() => writeAtomic(registryPath(home), current), failure);
              return result;
            }) as unknown as Safe<A, ApiFailure>,
        ),
      )) as A;
    }) as unknown as Safe<A, ApiFailure>;
  }

  list(home: string): Safe<Session[], IoFailure> {
    const self = this;
    return Safe.try(function* () {
      return ((yield self.registry(home)) as Registry).sessions;
    }) as unknown as Safe<Session[], IoFailure>;
  }

  get(home: string, id: string): Safe<Session | null, IoFailure> {
    if (!ID.test(id)) return Safe.ok(null);
    const self = this;
    return Safe.try(function* () {
      return ((yield self.registry(home)) as Registry).sessions.find((s) => s.id === id) ?? null;
    }) as unknown as Safe<Session | null, IoFailure>;
  }

  open(home: string, file: string, cwd: string = process.cwd()): Safe<Session, IoFailure | LockTimeout> {
    const self = this;
    return Safe.try(function* () {
      const real = (yield Safe.call(() => realDoc(file, cwd), failure)) as string;
      const id = sessionId(real);
      return (yield self.mutate(
        home,
        (current) =>
          Safe.try(function* () {
            const held = current.sessions.find((s) => s.id === id);
            if (held) {
              held.path = real;
              held.openedAt = new Date().toISOString();
              return held;
            }
            const t = new Date().toISOString();
            const session: Session = { id, path: real, createdAt: t, openedAt: t };
            current.sessions.push(session);
            return session;
          }) as unknown as Safe<Session, ApiFailure>,
      )) as Session;
    }) as unknown as Safe<Session, IoFailure | LockTimeout>;
  }

  close(home: string, id: string): Safe<Session, IoFailure | LockTimeout> {
    const self = this;
    return Safe.try(function* () {
      return (yield self.mutate(
        home,
        (current) =>
          Safe.try(function* () {
            const index = current.sessions.findIndex((s) => s.id === id);
            if (index < 0) return (yield Safe.err(failures.IoFailure(`no session ${id}`, 500))) as never;
            return current.sessions.splice(index, 1)[0];
          }) as unknown as Safe<Session, ApiFailure>,
      )) as Session;
    }) as unknown as Safe<Session, IoFailure | LockTimeout>;
  }

  resolve(
    home: string,
    idOrPath: string,
    cwd: string = process.cwd(),
  ): Safe<Session | null, IoFailure | LockTimeout> {
    const self = this;
    return Safe.try(function* () {
      const byId = (yield self.get(home, idOrPath)) as Session | null;
      if (byId) return byId;
      const checked = checkDoc(idOrPath, cwd);
      if (!checked.ok) return null;
      return (yield self.get(home, sessionId(checked.path))) as Session | null;
    });
  }

  row(home: string, s: Session): Safe<SessionRow, IoFailure> {
    const self = this;
    return Safe.try(function* () {
      // The metadata is a live read of the file and its checkout; the open count and the latest
      // comment time come from the session's comments file. Nothing is cached — the disk file
      // is the source of truth.
      const commentsFile = sessionCommentsPath(home, s.id);
      const m = docMeta(s.path, commentsFile);
      const open = (yield self.comments
        .countOpen(home, s.id)
        .pipe(Pipe.catchTag("IoFailure", () => Safe.ok(0)))) as number;
      const latestCommentAt = (yield self.comments
        .latestAt(home, s.id)
        .pipe(Pipe.catchTag("IoFailure", () => Safe.ok(null as string | null)))) as string | null;
      return {
        ...s,
        title: m.title,
        repo: m.repo,
        branch: m.branch,
        detached: m.detached,
        worktree: m.worktree,
        project: m.project,
        missing: m.missing,
        stats: m.stats,
        location: m.repo ? `${m.repo.name}/${m.repo.relPath}` : tildify(s.path),
        updatedAt: latestOf(m.updatedAt, latestCommentAt) ?? s.openedAt,
        open,
        srcMtime: srcMtimeOf(s.path),
      };
    }) as unknown as Safe<SessionRow, IoFailure>;
  }

  rows(home: string): Safe<SessionRow[], IoFailure | LockTimeout> {
    const self = this;
    return Safe.try(function* () {
      const sessions = (yield self.list(home)) as Session[];
      const rows: SessionRow[] = [];
      for (const s of sessions) rows.push((yield self.row(home, s)) as SessionRow);
      return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    });
  }

  /** The markdown the session's file holds right now, or null when there is none to read. */
  body(home: string, id: string): Safe<string | null, IoFailure> {
    const self = this;
    return Safe.try(function* () {
      const s = (yield self.get(home, id)) as Session | null;
      if (!s) return null;
      return (yield Safe.call(() => (existsSync(s.path) ? readFileSync(s.path, "utf8") : null), failure)) as
        | string
        | null;
    }) as unknown as Safe<string | null, IoFailure>;
  }
}
