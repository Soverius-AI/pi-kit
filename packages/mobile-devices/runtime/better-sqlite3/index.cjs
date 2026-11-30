'use strict';
const { DatabaseSync } = require('node:sqlite');

class Statement {
  constructor(statement) {
    this.statement = statement;
    this.bound = undefined;
  }
  args(values) {
    if (values.length === 0 && this.bound) return this.bound;
    if (values.length === 1 && Array.isArray(values[0])) return values[0];
    return values;
  }
  run(...values) {
    const result = this.statement.run(...this.args(values));
    return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid };
  }
  get(...values) {
    const row = this.statement.get(...this.args(values));
    return row === undefined ? undefined : { ...row };
  }
  all(...values) {
    return this.statement.all(...this.args(values)).map((row) => ({ ...row }));
  }
  iterate(...values) {
    return this.all(...values)[Symbol.iterator]();
  }
  bind(...values) {
    this.bound = this.args(values);
    return this;
  }
}

class Database {
  constructor(file) {
    this.db = new DatabaseSync(file);
    this.depth = 0;
    this.open = true;
  }
  prepare(sql) {
    return new Statement(this.db.prepare(sql));
  }
  exec(sql) {
    this.db.exec(sql);
    return this;
  }
  pragma(text, options) {
    const rows = this.db
      .prepare(`PRAGMA ${text}`)
      .all()
      .map((row) => ({ ...row }));
    if (options && options.simple) return rows.length ? Object.values(rows[0])[0] : undefined;
    return rows;
  }
  transaction(work) {
    const run = (...values) => {
      const name = `shim_${this.depth}`;
      this.db.exec(this.depth === 0 ? 'BEGIN' : `SAVEPOINT ${name}`);
      this.depth += 1;
      try {
        const result = work(...values);
        this.depth -= 1;
        this.db.exec(this.depth === 0 ? 'COMMIT' : `RELEASE ${name}`);
        return result;
      } catch (error) {
        this.depth -= 1;
        this.db.exec(this.depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${name}; RELEASE ${name}`);
        throw error;
      }
    };
    run.deferred = run;
    run.immediate = run;
    run.exclusive = run;
    return run;
  }
  close() {
    if (this.open) this.db.close();
    this.open = false;
    return this;
  }
}

module.exports = Database;
module.exports.default = Database;
