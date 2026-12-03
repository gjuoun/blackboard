import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Safe } from "@gjuoun/safe-ts";

/**
 * The file store's one write path: serialize to a sibling temp file, then rename over the target.
 * A rename is atomic on the filesystems this app runs on, so a reader never sees a half-written
 * JSON file. Writes always ride inside `Lock.withLock`, shared by every process on the file.
 */
export function writeAtomic(p: string, data: unknown): void {
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  renameSync(tmp, p);
}

/** The gates every mutation on one file takes, one queue per path. */
const gates = new Map<string, Promise<void>>();

/**
 * Run `task` while the file's in-process turn comes up: calls from this process queue on the
 * gate instead of contending on the lock file. The lock's wait blocks the thread, so same-process
 * calls could never pass each other on it — the gate is what serializes them, and the lock is what
 * the other processes (the CLI beside the app) serialize on.
 */
export function gated<A, E>(file: string, task: () => Safe<A, E>): Safe<A, E> {
  const body = async function* (): AsyncGenerator<Safe<A, E>, A, unknown> {
    const held = gates.get(file) ?? Promise.resolve();
    let release!: () => void;
    const turn = new Promise<void>((r) => (release = r));
    gates.set(
      file,
      held.then(() => turn),
    );
    await held;
    try {
      return yield* task();
    } finally {
      release();
    }
  };
  return Safe.try(body) as Safe<A, E>;
}
