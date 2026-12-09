import { getTableColumns, getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { cloudSchemaModules } from './cloud-schema';

export type TablePrivilege = 'select' | 'insert' | 'update' | 'delete';
export type RuntimePrivilegeLimits = readonly (readonly [PgTable, readonly TablePrivilege[]])[];
export type TableGrant = { table: string; privileges: readonly TablePrivilege[]; sequences: string[] };

export class RuntimePrivileges {
  static readonly unlimited: readonly TablePrivilege[] = ['select', 'insert', 'update', 'delete'];
  static readonly journal = 'drizzle.__drizzle_migrations';
  static readonly functions = ['remote_delete_team(uuid, text, text)', 'remote_delete_account(text, uuid[], boolean)'];

  static tables(): TableGrant[] {
    return cloudSchemaModules
      .flatMap(({ RUNTIME_PRIVILEGES: limits, ...entries }) =>
        Object.values(entries)
          .filter((entry): entry is PgTable => is(entry, PgTable))
          .map((table) =>
            RuntimePrivileges.grant(
              table,
              limits?.find(([limited]) => limited === table)?.[1] ?? RuntimePrivileges.unlimited,
            ),
          ),
      )
      .sort((left, right) => left.table.localeCompare(right.table));
  }

  private static grant(table: PgTable, privileges: readonly TablePrivilege[]): TableGrant {
    const sequences = Object.values(getTableColumns(table)).flatMap((column) =>
      privileges.includes('insert') && column.generatedIdentity?.sequenceName
        ? [column.generatedIdentity.sequenceName]
        : [],
    );
    return { table: getTableName(table), privileges, sequences };
  }
}
