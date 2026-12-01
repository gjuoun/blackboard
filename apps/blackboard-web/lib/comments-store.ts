import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { Safe } from "@gjuoun/safe-ts";
import type { QuoteSelector } from "./anchor";
import type { ChangeBus } from "./change-bus";
import { type Comment, type CommentFile, commentId, readComments, replyId } from "./comments-file";
import { type ApiFailure, failures, type IoFailure, type LockTimeout } from "./errors";
import { gated, writeAtomic } from "./json-file";
import type { Lock } from "./lock";
import { sessionCommentsPath } from "./session-model";

export type { Comment, CommentFile, Reply } from "./comments-file";
export { readComments } from "./comments-file";

/**
 * The comment store, backed by `sessions/<id>/comments.json` under `<home>`. The public model is
 * the `CommentFile` shape — `docs`-keyed comment lists — so nothing on the wire or in the CLI
 * output moves. Reads and writes are whole-file: a comment's reply thread lives in its `replies`
 * array and is always fetched, patched and stored as one.
 */

const now = () => new Date().toISOString();

export type Anchor = { quote: QuoteSelector } | { general: true };

const notFound = (id: string, doc?: string) =>
  failures.IoFailure(`comment ${id} not found${doc ? ` in ${doc}` : ""}`, 404);
const replyNotFound = (id: string, cId: string) => failures.IoFailure(`reply ${id} not found on ${cId}`, 404);
const failure = (error: unknown): IoFailure =>
  failures.IoFailure(error instanceof Error ? error.message : String(error), 500);

/** The comment file for one session: `sessions/<id>/comments.json` under the home. */
const fileFor = (home: string, sessionId: string): string => sessionCommentsPath(home, sessionId);

/** The comment store: one document's review surface, read and written whole under the file lock. */
export class CommentsStore {
  constructor(
    private readonly lock: Lock,
    private readonly bus?: ChangeBus,
  ) {}

  private mark(documentId: string): void {
    this.bus?.publish(documentId);
  }

  /** Read, change and write a comment file under `<file>.lock`, shared by every process. */
  private mutate<A>(
    file: string,
    change: (current: CommentFile) => Safe<A, ApiFailure>,
  ): Safe<A, ApiFailure> {
    const lock = this.lock;
    return Safe.try(function* () {
      // The lock file lives in the same folder, so the folder must exist before it is taken.
      yield Safe.call(() => mkdirSync(dirname(file), { recursive: true }), failure);
      return (yield gated(file, () =>
        lock.withLock(
          file,
          () =>
            Safe.try(function* () {
              const current = (yield Safe.call(() => readComments(file), failure)) as CommentFile;
              const result = (yield change(current)) as A;
              yield Safe.call(() => writeAtomic(file, current), failure);
              return result;
            }) as unknown as Safe<A, ApiFailure>,
        ),
      )) as A;
    }) as unknown as Safe<A, ApiFailure>;
  }

  private readFile(home: string, sessionId: string): Safe<CommentFile, ApiFailure> {
    const file = fileFor(home, sessionId);
    return Safe.call(() => readComments(file), failure) as unknown as Safe<CommentFile, ApiFailure>;
  }

  /** The session's comments as a CommentFile: `docs` keyed by doc basename. */
  read(home: string, sessionId: string): Safe<CommentFile, ApiFailure> {
    return this.readFile(home, sessionId);
  }

  /** Open comments across the session — the session row's count. */
  countOpen(home: string, sessionId: string): Safe<number, ApiFailure> {
    const self = this;
    return Safe.try(function* () {
      const file = (yield self.readFile(home, sessionId)) as CommentFile;
      let n = 0;
      for (const list of Object.values(file.docs)) n += list.filter((c) => c.status === "open").length;
      return n;
    }) as unknown as Safe<number, ApiFailure>;
  }

  /** The newest timestamp any comment carries — the session row's comment-side update time. */
  latestAt(home: string, sessionId: string): Safe<string | null, ApiFailure> {
    const self = this;
    return Safe.try(function* () {
      const file = (yield self.readFile(home, sessionId)) as CommentFile;
      let latest: string | null = null;
      for (const list of Object.values(file.docs))
        for (const c of list)
          for (const at of [c.createdAt, c.editedAt, c.resolvedAt, c.reopenedAt])
            if (at && (!latest || at > latest)) latest = at;
      return latest;
    }) as unknown as Safe<string | null, ApiFailure>;
  }

  /** Every comment on the session with its doc key, in creation order. */
  list(home: string, sessionId: string): Safe<(Comment & { doc: string })[], ApiFailure> {
    const self = this;
    return Safe.try(function* () {
      const file = (yield self.readFile(home, sessionId)) as CommentFile;
      const out: (Comment & { doc: string })[] = [];
      for (const [doc, list] of Object.entries(file.docs)) for (const c of list) out.push({ ...c, doc });
      out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      return out;
    }) as unknown as Safe<(Comment & { doc: string })[], ApiFailure>;
  }

  add(
    home: string,
    sessionId: string,
    doc: string,
    input: Anchor & { body: string; author: string; images?: string[] },
  ): Safe<Comment, ApiFailure> {
    const self = this;
    return Safe.try(function* () {
      const c = (yield self.mutate(fileFor(home, sessionId), (current) => {
        const comment: Comment = { id: commentId() } as Comment;
        if ("quote" in input) comment.quote = input.quote;
        else comment.general = true;
        comment.body = input.body;
        if (input.images?.length) comment.images = input.images;
        comment.author = input.author;
        comment.createdAt = now();
        comment.status = "open";
        comment.replies = [];
        (current.docs[doc] ??= []).push(comment);
        return Safe.ok(comment);
      })) as Comment;
      self.mark(sessionId);
      return c;
    });
  }

  reply(
    home: string,
    sessionId: string,
    id: string,
    doc: string,
    input: { body: string; author: string; joinReplyId?: string },
  ): Safe<Comment, ApiFailure> {
    const self = this;
    return Safe.try(function* () {
      const c = (yield self.mutate(
        fileFor(home, sessionId),
        (current) =>
          Safe.try(function* () {
            const comment = current.docs[doc]?.find((x) => x.id === id);
            if (!comment) return (yield Safe.err(notFound(id, doc))) as never;
            if (input.joinReplyId !== undefined && !comment.replies.some((r) => r.id === input.joinReplyId))
              return (yield Safe.err(replyNotFound(input.joinReplyId, id))) as never;
            comment.replies.push({ id: replyId(), body: input.body, author: input.author, createdAt: now() });
            return comment;
          }) as unknown as Safe<Comment, ApiFailure>,
      )) as Comment;
      self.mark(sessionId);
      return c;
    });
  }

  edit(home: string, sessionId: string, id: string, doc: string, body: string): Safe<Comment, ApiFailure> {
    const self = this;
    return Safe.try(function* () {
      const c = (yield self.mutate(
        fileFor(home, sessionId),
        (current) =>
          Safe.try(function* () {
            const comment = current.docs[doc]?.find((x) => x.id === id);
            if (!comment) return (yield Safe.err(notFound(id, doc))) as never;
            comment.body = body;
            comment.editedAt = now();
            return comment;
          }) as unknown as Safe<Comment, ApiFailure>,
      )) as Comment;
      self.mark(sessionId);
      return c;
    });
  }

  remove(home: string, sessionId: string, id: string, doc: string): Safe<Comment, ApiFailure> {
    const self = this;
    return Safe.try(function* () {
      const c = (yield self.mutate(
        fileFor(home, sessionId),
        (current) =>
          Safe.try(function* () {
            const list = current.docs[doc] ?? [];
            const index = list.findIndex((x) => x.id === id);
            if (index < 0) return (yield Safe.err(notFound(id, doc))) as never;
            const removed = list.splice(index, 1)[0];
            if (list.length === 0) delete current.docs[doc];
            return removed;
          }) as unknown as Safe<Comment, ApiFailure>,
      )) as Comment;
      self.mark(sessionId);
      return c;
    });
  }

  editReply(
    home: string,
    sessionId: string,
    id: string,
    rId: string,
    doc: string,
    body: string,
  ): Safe<Comment, ApiFailure> {
    const self = this;
    return Safe.try(function* () {
      const c = (yield self.mutate(
        fileFor(home, sessionId),
        (current) =>
          Safe.try(function* () {
            const comment = current.docs[doc]?.find((x) => x.id === id);
            if (!comment) return (yield Safe.err(notFound(id, doc))) as never;
            if (!comment.replies.some((r) => r.id === rId))
              return (yield Safe.err(replyNotFound(rId, id))) as never;
            comment.replies = comment.replies.map((r) =>
              r.id === rId ? { ...r, body, editedAt: now() } : r,
            );
            return comment;
          }) as unknown as Safe<Comment, ApiFailure>,
      )) as Comment;
      self.mark(sessionId);
      return c;
    });
  }

  deleteReply(
    home: string,
    sessionId: string,
    id: string,
    rId: string,
    doc: string,
  ): Safe<Comment, ApiFailure> {
    const self = this;
    return Safe.try(function* () {
      const c = (yield self.mutate(
        fileFor(home, sessionId),
        (current) =>
          Safe.try(function* () {
            const comment = current.docs[doc]?.find((x) => x.id === id);
            if (!comment) return (yield Safe.err(notFound(id, doc))) as never;
            if (!comment.replies.some((r) => r.id === rId))
              return (yield Safe.err(replyNotFound(rId, id))) as never;
            comment.replies = comment.replies.filter((r) => r.id !== rId);
            return comment;
          }) as unknown as Safe<Comment, ApiFailure>,
      )) as Comment;
      self.mark(sessionId);
      return c;
    });
  }

  setStatus(
    home: string,
    sessionId: string,
    id: string,
    doc: string,
    status: "open" | "resolved",
    by: string,
  ): Safe<Comment, ApiFailure> {
    const self = this;
    return Safe.try(function* () {
      const c = (yield self.mutate(
        fileFor(home, sessionId),
        (current) =>
          Safe.try(function* () {
            const comment = current.docs[doc]?.find((x) => x.id === id);
            if (!comment) return (yield Safe.err(notFound(id, doc))) as never;
            if (status === "resolved") {
              comment.status = "resolved";
              comment.resolvedAt = now();
              comment.resolvedBy = by;
            } else {
              const wasResolved = comment.resolvedAt !== undefined;
              comment.status = "open";
              delete comment.resolvedAt;
              delete comment.resolvedBy;
              if (wasResolved) {
                comment.reopenedAt = now();
                comment.reopenedBy = by;
              }
            }
            return comment;
          }) as unknown as Safe<Comment, ApiFailure>,
      )) as Comment;
      self.mark(sessionId);
      return c;
    });
  }
}
