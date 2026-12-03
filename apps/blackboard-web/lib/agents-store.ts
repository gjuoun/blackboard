import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Safe } from "@gjuoun/safe-ts";
import { type ApiFailure, failures, type IoFailure, type LockTimeout } from "./errors";
import { gated, writeAtomic } from "./json-file";
import type { Lock } from "./lock";

/**
 * The agent bindings, backed by `<home>/agents.json` under `<file>.lock`: one record per
 * Blackboard session, binding again replaces it. The file is the same shape the app has always
 * read — `{version:1, agents:[…]}` — and the bind/notify contract is unchanged.
 */
export type AgentsFile = { version: 1; agents: AgentRow[] };

export type AgentRow = {
  session: string;
  path: string;
  piSession: string;
  url: string;
  boundAt: string;
  lastSeenAt: string;
};
export type AgentInput = Omit<AgentRow, "boundAt" | "lastSeenAt">;

const now = () => new Date().toISOString();

const fileFor = (home: string): string => join(home, "agents.json");

/** agents.json as a value; missing reads as empty, a file that does not parse is an error. */
export function readAgentsFile(home: string): AgentsFile {
  const p = fileFor(home);
  if (!existsSync(p)) return { version: 1, agents: [] };
  const data = JSON.parse(readFileSync(p, "utf8"));
  if (data?.version !== 1 || !Array.isArray(data.agents)) throw new Error(`unsupported agents file: ${p}`);
  return data as AgentsFile;
}

const failure = (error: unknown): IoFailure =>
  failures.IoFailure(error instanceof Error ? error.message : String(error), 500);

/** The agents store: agents.json, read and written whole under its lock. */
export class AgentsStore {
  constructor(private readonly lock: Lock) {}

  private read(home: string): Safe<AgentsFile, ApiFailure> {
    return Safe.call(() => readAgentsFile(home), failure) as unknown as Safe<AgentsFile, ApiFailure>;
  }

  private mutate<A>(home: string, change: (current: AgentsFile) => A): Safe<A, ApiFailure> {
    const lock = this.lock;
    return Safe.try(function* () {
      yield Safe.call(() => mkdirSync(home, { recursive: true }), failure);
      return (yield gated(fileFor(home), () =>
        lock.withLock(
          fileFor(home),
          () =>
            Safe.try(function* () {
              const current = (yield Safe.call(() => readAgentsFile(home), failure)) as AgentsFile;
              const result = change(current);
              yield Safe.call(() => writeAtomic(fileFor(home), current), failure);
              return result;
            }) as unknown as Safe<A, ApiFailure>,
        ),
      )) as A;
    }) as unknown as Safe<A, ApiFailure>;
  }

  get(home: string, session: string): Safe<AgentRow | null, ApiFailure> {
    const self = this;
    return Safe.try(function* () {
      return ((yield self.read(home)) as AgentsFile).agents.find((a) => a.session === session) ?? null;
    }) as unknown as Safe<AgentRow | null, ApiFailure>;
  }

  bind(home: string, input: AgentInput): Safe<AgentRow, ApiFailure | LockTimeout> {
    return this.mutate(home, (current) => {
      const row: AgentRow = { ...input, boundAt: now(), lastSeenAt: now() };
      const index = current.agents.findIndex((a) => a.session === input.session);
      if (index < 0) current.agents.push(row);
      else current.agents[index] = row;
      return row;
    });
  }

  unbind(home: string, session: string): Safe<AgentRow | null, ApiFailure | LockTimeout> {
    return this.mutate(home, (current) => {
      const index = current.agents.findIndex((a) => a.session === session);
      if (index < 0) return null;
      return current.agents.splice(index, 1)[0];
    });
  }

  touch(home: string, session: string): Safe<void, ApiFailure | LockTimeout> {
    return this.mutate(home, (current) => {
      const held = current.agents.find((a) => a.session === session);
      if (held) held.lastSeenAt = now();
    });
  }

  list(home: string): Safe<AgentRow[], ApiFailure> {
    const self = this;
    return Safe.try(function* () {
      return ((yield self.read(home)) as AgentsFile).agents;
    }) as unknown as Safe<AgentRow[], ApiFailure>;
  }
}
