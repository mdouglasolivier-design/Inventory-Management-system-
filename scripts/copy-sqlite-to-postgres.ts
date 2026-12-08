import { access } from "node:fs/promises";
import path from "node:path";
import { createClient } from "@libsql/client";
import { compare } from "bcryptjs";
import { Pool, type PoolClient } from "pg";

const targetDatabase = process.env.COPY_TARGET_DATABASE ?? "restaurant_db";
const targetRole = process.env.COPY_TARGET_ROLE ?? "neondb_owner";
const confirmation = `--confirm-target=${targetDatabase}/${targetRole}`;
const batchSize = 100;

function quoteIdentifier(identifier: string) {
  return `"${identifier.replace(/"/g, '""')}"`;
}

function recordsFrom(result: { columns: string[]; rows: Array<{ [index: number]: unknown }> }) {
  return result.rows.map((row) =>
    Object.fromEntries(result.columns.map((column, index) => [column, row[index]])),
  );
}

function topologicalSort(tables: string[], dependencies: Map<string, Set<string>>) {
  const remaining = new Set(tables);
  const sorted: string[] = [];

  while (remaining.size > 0) {
    const ready = [...remaining].filter((table) =>
      [...(dependencies.get(table) ?? [])].every((dependency) => !remaining.has(dependency)),
    );

    if (ready.length === 0) {
      throw new Error("The SQLite schema has circular foreign-key dependencies and cannot be copied safely.");
    }

    for (const table of ready) {
      remaining.delete(table);
      sorted.push(table);
    }
  }

  return sorted;
}

function convertValue(value: unknown, dataType: string) {
  if (value === null || value === undefined) return null;
  if (dataType === "boolean") {
    return value === true || value === 1 || value === "1" || value === "true";
  }
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  return value;
}

async function main() {
  if (!process.argv.includes(confirmation)) {
    throw new Error(`Pass ${confirmation} after verifying the configured Neon target.`);
  }

  const sqliteUrl = process.env.SQLITE_DATABASE_URL ?? "file:./prisma/dev.db";
  if (!sqliteUrl.startsWith("file:")) {
    throw new Error("SQLITE_DATABASE_URL must point to a local SQLite file.");
  }

  const sqlitePath = path.resolve(
    process.cwd(),
    decodeURIComponent(sqliteUrl.slice("file:".length).split("?")[0]),
  );
  await access(sqlitePath);

  const postgresUrl = process.env.DATABASE_URL_UNPOOLED;
  if (!postgresUrl) {
    throw new Error("DATABASE_URL_UNPOOLED must contain the direct PostgreSQL connection string.");
  }

  const parsedPostgresUrl = new URL(postgresUrl);
  if (parsedPostgresUrl.hostname.toLowerCase().includes("pooler")) {
    throw new Error("Use the direct, unpooled PostgreSQL connection for data copying.");
  }

  const sqlite = createClient({ url: sqliteUrl });
  const pool = new Pool({ connectionString: postgresUrl });
  let postgres: PoolClient | undefined;

  try {
    postgres = await pool.connect();
    const identity = await postgres.query<{ database: string; role: string }>(
      "SELECT current_database() AS database, current_user AS role",
    );
    if (identity.rows[0]?.database !== targetDatabase || identity.rows[0]?.role !== targetRole) {
      throw new Error(`The connected PostgreSQL database or role does not match ${targetDatabase}/${targetRole}.`);
    }

    const sourceTableResult = await sqlite.execute(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != '_prisma_migrations' ORDER BY name",
    );
    const sourceTables = sourceTableResult.rows.map((row) => String(row[0]));
    if (sourceTables.length === 0) {
      throw new Error("No application tables were found in the SQLite source.");
    }

    if (sourceTables.includes("User")) {
      const users = await sqlite.execute(
        `SELECT username, password FROM ${quoteIdentifier("User")}`,
      );
      for (const user of recordsFrom(users)) {
        if (await compare("admin123", String(user.password))) {
          throw new Error("The SQLite source contains a built-in demo password. Change it in the local app before copying; no target data was written.");
        }
      }
    }

    const targetTableResult = await postgres.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> '_prisma_migrations'",
    );
    const targetTables = targetTableResult.rows.map((row) => row.table_name);
    const missingTables = sourceTables.filter((table) => !targetTables.includes(table));
    if (missingTables.length > 0) {
      throw new Error(`The PostgreSQL baseline is incomplete; missing tables: ${missingTables.join(", ")}.`);
    }

    for (const table of targetTables) {
      const existingRows = await postgres.query(
        `SELECT 1 FROM ${quoteIdentifier("public")}.${quoteIdentifier(table)} LIMIT 1`,
      );
      if (existingRows.rowCount !== 0) {
        throw new Error(`Target table ${table} is not empty. No SQLite data was copied.`);
      }
    }

    const columnResult = await postgres.query<{
      table_name: string;
      column_name: string;
      data_type: string;
      column_default: string | null;
    }>(
      "SELECT table_name, column_name, data_type, column_default FROM information_schema.columns WHERE table_schema = 'public'",
    );
    const targetColumns = new Map<string, Map<string, { dataType: string; defaultValue: string | null }>>();
    for (const column of columnResult.rows) {
      const columns = targetColumns.get(column.table_name) ?? new Map();
      columns.set(column.column_name, {
        dataType: column.data_type,
        defaultValue: column.column_default,
      });
      targetColumns.set(column.table_name, columns);
    }

    const dependencies = new Map<string, Set<string>>();
    for (const table of sourceTables) {
      const foreignKeys = await sqlite.execute(`PRAGMA foreign_key_list(${quoteIdentifier(table)})`);
      const parents = new Set<string>();
      for (const foreignKey of recordsFrom(foreignKeys)) {
        const parent = String(foreignKey.table);
        if (parent === table) {
          const column = String(foreignKey.from);
          const selfReferences = await sqlite.execute(
            `SELECT 1 FROM ${quoteIdentifier(table)} WHERE ${quoteIdentifier(column)} IS NOT NULL LIMIT 1`,
          );
          if (selfReferences.rows.length > 0) {
            throw new Error(`Table ${table} contains self-referencing rows that require manual migration.`);
          }
        } else if (sourceTables.includes(parent)) {
          parents.add(parent);
        }
      }
      dependencies.set(table, parents);
    }
    const orderedTables = topologicalSort(sourceTables, dependencies);

    await postgres.query("BEGIN");
    const copiedRows: Array<{ table: string; count: number }> = [];
    try {
      for (const table of orderedTables) {
        const expectedColumns = targetColumns.get(table);
        if (!expectedColumns) {
          throw new Error(`Target schema is missing table metadata for ${table}.`);
        }

        let offset = 0;
        let copied = 0;
        while (true) {
          const result = await sqlite.execute(
            `SELECT * FROM ${quoteIdentifier(table)} LIMIT ${batchSize} OFFSET ${offset}`,
          );
          if (result.rows.length === 0) break;

          const columns = result.columns;
          const missingColumns = columns.filter((column) => !expectedColumns.has(column));
          if (missingColumns.length > 0) {
            throw new Error(`Target table ${table} is missing columns: ${missingColumns.join(", ")}.`);
          }

          const quotedColumns = columns.map(quoteIdentifier).join(", ");
          const rowPlaceholders = result.rows.map((_, rowIndex) => {
            const placeholders = columns.map((_, columnIndex) => `$${rowIndex * columns.length + columnIndex + 1}`);
            return `(${placeholders.join(", ")})`;
          });
          const values = result.rows.flatMap((row) =>
            columns.map((column, index) =>
              convertValue(row[index], expectedColumns.get(column)!.dataType),
            ),
          );
          await postgres.query(
            `INSERT INTO ${quoteIdentifier("public")}.${quoteIdentifier(table)} (${quotedColumns}) VALUES ${rowPlaceholders.join(", ")}`,
            values,
          );

          copied += result.rows.length;
          offset += result.rows.length;
          if (result.rows.length < batchSize) break;
        }
        copiedRows.push({ table, count: copied });
      }

      for (const table of orderedTables) {
        for (const [column, metadata] of targetColumns.get(table) ?? []) {
          if (!metadata.defaultValue?.includes("nextval(")) continue;
          const sequence = await postgres.query<{ sequence: string | null }>(
            "SELECT pg_get_serial_sequence($1, $2) AS sequence",
            [`public.${table}`, column],
          );
          if (!sequence.rows[0]?.sequence) continue;

          await postgres.query(
            `SELECT setval($1, COALESCE(MAX(${quoteIdentifier(column)}), 1), MAX(${quoteIdentifier(column)}) IS NOT NULL) FROM ${quoteIdentifier("public")}.${quoteIdentifier(table)}`,
            [sequence.rows[0].sequence],
          );
        }
      }

      await postgres.query("COMMIT");
    } catch (error) {
      await postgres.query("ROLLBACK");
      throw error;
    }

    console.info("SQLite data copy completed:");
    for (const { table, count } of copiedRows) {
      console.info(`  ${table}: ${count} rows`);
    }
  } finally {
    postgres?.release();
    await pool.end();
    sqlite.close();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown migration error";
  console.error(message.replace(/(?:postgres(?:ql)?|file):\/\/\S+/gi, "[redacted connection string]"));
  process.exitCode = 1;
});
