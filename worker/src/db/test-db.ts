import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

const migration = readFileSync(new URL("./migrations/0001_init.sql", import.meta.url), "utf8");

export function createTestDb() {
  const sql = new DatabaseSync(":memory:");
  sql.exec(migration);
  function prepare(query: string) {
    function bind(...values: SQLInputValue[]) {
      return {
        first: async () => sql.prepare(query).get(...values) ?? null,
        all: async () => ({ results: sql.prepare(query).all(...values), success: true }),
        run: async () => {
          const { changes } = sql.prepare(query).run(...values);
          return { meta: { changes: Number(changes) }, success: true };
        },
      };
    }
    return { bind, ...bind() };
  }
  const db = {
    prepare,
    async batch(statements: Array<{ run: () => Promise<unknown> }>) {
      sql.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        sql.exec("COMMIT");
        return results;
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;
  return { sql, db };
}
