import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';

interface ShimStatement {
  run(...values: unknown[]): { changes: number; lastInsertRowid: number | bigint };
  get(...values: unknown[]): Record<string, unknown> | undefined;
  all(...values: unknown[]): Record<string, unknown>[];
}

interface ShimDatabase {
  prepare(sql: string): ShimStatement;
  exec(sql: string): ShimDatabase;
  pragma(text: string, options?: { simple?: boolean }): unknown;
  transaction<Args extends unknown[]>(work: (...values: Args) => unknown): (...values: Args) => unknown;
  close(): ShimDatabase;
}

class Shim {
  static open(): ShimDatabase {
    const require = createRequire(import.meta.url);
    const Database = require(path.resolve(import.meta.dirname, '../runtime/better-sqlite3/index.cjs')) as new (
      file: string,
    ) => ShimDatabase;
    const db = new Database(':memory:');
    db.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, score INTEGER)');
    return db;
  }
}

test('statements take spread, array and named parameters', () => {
  const db = Shim.open();
  const first = db.prepare('INSERT INTO notes (name, score) VALUES (?, ?)').run('a', 1);
  db.prepare('INSERT INTO notes (name, score) VALUES (?, ?)').run(['b', 2]);
  db.prepare('INSERT INTO notes (name, score) VALUES (@name, @score)').run({ name: 'c', score: 3 });
  assert.equal(first.changes, 1);
  assert.equal(Number(first.lastInsertRowid), 1);
  assert.equal(db.prepare('SELECT score FROM notes WHERE name = ?').get('b')?.['score'], 2);
  assert.equal(db.prepare('SELECT score FROM notes WHERE name = ?').get('missing'), undefined);
  assert.deepEqual(
    db
      .prepare('SELECT name FROM notes ORDER BY id')
      .all()
      .map((row) => row['name']),
    ['a', 'b', 'c'],
  );
  db.close();
});

test('a transaction commits its work and rolls back on a throw, nested too', () => {
  const db = Shim.open();
  const insert = db.prepare('INSERT INTO notes (name) VALUES (?)');
  const count = (): unknown => db.prepare('SELECT count(*) AS total FROM notes').get()?.['total'];
  db.transaction((name: string) => insert.run(name))('kept');
  assert.equal(count(), 1);
  assert.throws(() =>
    db.transaction(() => {
      insert.run('lost');
      insert.run('kept');
    })(),
  );
  assert.equal(count(), 1);
  db.transaction(() => {
    insert.run('outer');
    assert.throws(() =>
      db.transaction(() => {
        insert.run('inner');
        throw new Error('undo the inner one');
      })(),
    );
  })();
  assert.deepEqual(
    db
      .prepare('SELECT name FROM notes ORDER BY id')
      .all()
      .map((row) => row['name']),
    ['kept', 'outer'],
  );
  db.close();
});

test('pragmas answer as rows or as one value, and closing twice is harmless', () => {
  const db = Shim.open();
  db.pragma('foreign_keys = ON');
  assert.equal(db.pragma('foreign_keys', { simple: true }), 1);
  assert.deepEqual(db.pragma('foreign_keys'), [{ foreign_keys: 1 }]);
  db.close();
  db.close();
});
