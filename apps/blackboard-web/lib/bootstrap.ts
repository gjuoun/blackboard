import { AgentsStore } from "./agents-store";
import { ChangeBus } from "./change-bus";
import { CommentsStore } from "./comments-store";
import { Lock } from "./lock";
import { ReadingStateStore } from "./reading-state";
import { SessionsStore } from "./sessions";

/**
 * Every dependency the API and the CLI build, constructed once, in one place, in dependency order.
 *
 * Nothing here is a container: `new X(dep)` is the whole wiring, and a class that needs something new
 * takes it as a constructor argument in this file. The routes never reach for a global — they are
 * handed what they use, so a test can build the same graph against a temp home.
 */
export type Services = ReturnType<typeof bootstrap>;

export function bootstrap() {
  const lock = new Lock();
  const bus = new ChangeBus();

  const comments = new CommentsStore(lock, bus);
  const sessions = new SessionsStore(lock, comments);
  const reading = new ReadingStateStore(lock);
  const agents = new AgentsStore(lock);

  return {
    lock,
    bus,
    comments,
    sessions,
    reading,
    agents,
  };
}
