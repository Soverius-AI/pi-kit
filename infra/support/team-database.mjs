export class TeamDatabase {
  constructor(stack) {
    this.stack = stack;
  }

  fact(sql, { role = 'remote_runtime', plainTcp = false } = {}) {
    return this.stack.run(
      'exec',
      '-T',
      ...(plainTcp ? ['-e', 'PGSSLMODE=disable'] : []),
      'team-postgres',
      'psql',
      '-XAt',
      '-v',
      'ON_ERROR_STOP=1',
      ...(plainTcp ? ['-h', '127.0.0.1'] : []),
      '-U',
      role,
      '-d',
      'remote',
      '-c',
      sql,
    );
  }
}
