import { ConflictException, Injectable } from '@nestjs/common';
import { mergeReview, type ReviewComment } from '@pi-kit/protocol';
import { DatabaseService } from './database.service';

/** `review_comments`: the pending batch of review comments. */
@Injectable()
export class ChangesRepository {
  constructor(private readonly database: DatabaseService) {}

  private get db() {
    return this.database.db;
  }

  async mark(thread: string, key: string, reviewed?: boolean) {
    if (reviewed !== undefined)
      await this.db
        .prepare(
          reviewed
            ? 'INSERT OR IGNORE INTO review_marks(thread_id,patch) VALUES (?,?)'
            : 'DELETE FROM review_marks WHERE thread_id=? AND patch=?',
        )
        .run(thread, key);
    return !!(await this.db.prepare('SELECT 1 FROM review_marks WHERE thread_id=? AND patch=?').get(thread, key));
  }

  // ---- pending review comments

  async comments(threadId: string): Promise<ReviewComment[]> {
    const rows = (await this.db
      .prepare(
        'SELECT id, file, side, line, end_line AS endLine, snippet, text FROM review_comments WHERE thread_id = ? ORDER BY position',
      )
      .all(threadId)) as ReviewComment[];
    return rows.map((r) => ({
      id: r.id,
      file: r.file,
      side: r.side,
      line: r.line,
      ...(r.endLine != null ? { endLine: r.endLine } : {}),
      snippet: r.snippet,
      text: r.text,
    }));
  }

  /** Apply only this client's changes against the version it read, under the writer lock. */
  async replaceComments(
    threadId: string,
    comments: readonly ReviewComment[],
    base: readonly ReviewComment[] = [],
  ): Promise<ReviewComment[]> {
    const insert = this.db.prepare(
      'INSERT OR REPLACE INTO review_comments (thread_id, id, position, file, side, line,end_line, snippet, text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    return this.db.transaction(async () => {
      const merged = mergeReview(await this.comments(threadId), base, comments);
      if (merged.conflict) throw new ConflictException(merged.conflict);
      comments = merged.comments;
      if (comments.length > 200) throw new ConflictException('Review limit reached.');
      await this.db.prepare('DELETE FROM review_comments WHERE thread_id = ?').run(threadId);
      for (const [position, c] of comments.entries()) {
        await insert.run(threadId, c.id, position, c.file, c.side, c.line, c.endLine ?? null, c.snippet, c.text);
      }
      return [...comments];
    })();
  }

  async dropFileComments(threadId: string, file: string): Promise<void> {
    await this.db.prepare('DELETE FROM review_comments WHERE thread_id=? AND file=?').run(threadId, file);
  }

  async clearComments(threadId: string, recorded: readonly ReviewComment[]): Promise<void> {
    // A second client can add or edit a comment while this batch is staged.
    const remove = this.db.prepare(
      'DELETE FROM review_comments WHERE thread_id=? AND id=? AND file=? AND side=? AND line=? AND end_line IS ? AND snippet=? AND text=?',
    );
    await this.db.transaction(async () => {
      for (const c of recorded)
        await remove.run(threadId, c.id, c.file, c.side, c.line, c.endLine ?? null, c.snippet, c.text);
    })();
  }
}
