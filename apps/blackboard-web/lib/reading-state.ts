import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Safe } from "@gjuoun/safe-ts";
import { type ApiFailure, failures, type IoFailure, type LockTimeout } from "./errors";
import { gated, writeAtomic } from "./json-file";
import type { Lock } from "./lock";
import { clampProgress, isReadingStatus, type ReadingEntry } from "./reading-model";

/**
 * Reading state lives in `<home>/reading-state.json`, one entry per document id, read and
 * written whole under `<file>.lock`. The `ReadingFile`/`ReadingEntry` shapes are the wire
 * format — `effectiveEntry` and the workspace model consume them unchanged.
 */
export type ReadingFile = { version: 1; docs: Record<string, ReadingEntry> };

const isTime = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));

/** One stored record, or null when it is not a record this version understands. */
function entryOf(v: unknown): ReadingEntry | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  // A record written before the third state retired still says "reading": migrate it as read, never
  // drop it, or a reader loses every document they had started.
  const status = o.status === "reading" ? "read" : o.status;
  if (!isReadingStatus(status)) return null;
  return {
    status,
    progress: clampProgress(o.progress),
    readAt: isTime(o.readAt) ? o.readAt : new Date(0).toISOString(),
    sourceMtime: typeof o.sourceMtime === "number" && Number.isFinite(o.sourceMtime) ? o.sourceMtime : 0,
  };
}

/** The state file as a value — a missing file is empty, one that does not parse is an error. */
export function readReadingState(p: string): ReadingFile {
  if (!existsSync(p)) return { version: 1, docs: {} };
  const data = JSON.parse(readFileSync(p, "utf8"));
  if (data?.version !== 1 || typeof data.docs !== "object" || data.docs === null)
    throw new Error(`unsupported reading state: ${p}`);
  const docs: Record<string, ReadingEntry> = {};
  for (const [id, raw] of Object.entries(data.docs)) {
    const entry = entryOf(raw);
    if (entry) docs[id] = entry;
  }
  return { version: 1, docs };
}

const failure = (error: unknown): IoFailure =>
  failures.IoFailure(error instanceof Error ? error.message : String(error), 500);

const fileFor = (home: string): string => join(home, "reading-state.json");

/** The reading state store: reading-state.json under its lock. */
export class ReadingStateStore {
  constructor(private readonly lock: Lock) {}

  /** Every stored entry as a ReadingFile-shaped map. */
  read(home: string): Safe<ReadingFile, ApiFailure> {
    return Safe.call(() => readReadingState(fileFor(home)), failure) as unknown as Safe<
      ReadingFile,
      ApiFailure
    >;
  }

  /** Upsert one document's entry under the file lock. */
  set(home: string, documentId: string, entry: ReadingEntry): Safe<void, ApiFailure | LockTimeout> {
    const lock = this.lock;
    return Safe.try(function* () {
      yield Safe.call(() => mkdirSync(home, { recursive: true }), failure);
      yield gated(fileFor(home), () =>
        lock.withLock(
          fileFor(home),
          () =>
            Safe.try(function* () {
              const current = (yield Safe.call(
                () => readReadingState(fileFor(home)),
                failure,
              )) as ReadingFile;
              current.docs[documentId] = entry;
              yield Safe.call(() => writeAtomic(fileFor(home), current), failure);
            }) as unknown as Safe<void, ApiFailure>,
        ),
      );
    }) as unknown as Safe<void, ApiFailure | LockTimeout>;
  }
}
