import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { config } from '../config.js';

const { Pool } = pg;

export interface QueryResultRow {
  [column: string]: any;
}

export interface QueryResult<T extends QueryResultRow = QueryResultRow> {
  rows: T[];
  rowCount: number;
}

export interface QueryExecutor {
  query<T extends QueryResultRow = QueryResultRow>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
}

export interface Database extends QueryExecutor {
  mode: 'postgres' | 'pglite';
  withTransaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

let dbInstance: Database | null = null;

function createPgDatabase(connectionString: string): Database {
  const pool = new Pool({
    connectionString,
    max: 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });

  return {
    mode: 'postgres',
    async query<T extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
      const res = await pool.query<T>(sql, params);
      return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
    },
    async withTransaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const tx: QueryExecutor = {
          async query<R extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []) {
            const res = await client.query<R>(sql, params);
            return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
          },
        };
        const result = await fn(tx);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },
    async close(): Promise<void> {
      await pool.end();
    },
  };
}

async function createPgliteDatabase(): Promise<Database> {
  const { PGlite } = await import('@electric-sql/pglite');
  const dataDir = process.env.PGLITE_DATA_DIR?.trim();
  const instance = dataDir ? new PGlite(dataDir) : new PGlite();
  await instance.waitReady;

  // Serialize transactions because PGlite is a single-connection embedded Postgres WASM instance.
  let txChain: Promise<void> = Promise.resolve();
  const runExclusive = async <T>(work: () => Promise<T>): Promise<T> => {
    let release!: () => void;
    const prev = txChain;
    txChain = new Promise<void>((res) => {
      release = res;
    });
    await prev;
    try {
      return await work();
    } finally {
      release();
    }
  };

  return {
    mode: 'pglite',
    async query<T extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
      return runExclusive(async () => {
        const res = await instance.query<T>(sql, params);
        return { rows: res.rows as T[], rowCount: res.affectedRows ?? res.rows.length };
      });
    },
    async withTransaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T> {
      return runExclusive(async () => {
        await instance.exec('BEGIN');
        const tx: QueryExecutor = {
          async query<R extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []) {
            const res = await instance.query<R>(sql, params);
            return { rows: res.rows as R[], rowCount: res.affectedRows ?? res.rows.length };
          },
        };
        try {
          const result = await fn(tx);
          await instance.exec('COMMIT');
          return result;
        } catch (err) {
          await instance.exec('ROLLBACK');
          throw err;
        }
      });
    },
    async close(): Promise<void> {
      await instance.close();
    },
  };
}

export async function getDb(): Promise<Database> {
  if (dbInstance) return dbInstance;

  if (config.databaseUrl && !config.databaseUrl.startsWith('pglite://')) {
    console.log('[db] Connecting to PostgreSQL via pg Pool');
    dbInstance = createPgDatabase(config.databaseUrl);
    // Verify connectivity early
    await dbInstance.query('SELECT 1');
  } else {
    console.warn('[db] DATABASE_URL not set — using embedded real PostgreSQL WASM (PGlite) for local dev/CI');
    dbInstance = await createPgliteDatabase();
  }

  return dbInstance;
}

export async function runMigrationsAndSeed(): Promise<Database> {
  const db = await getDb();
  const __dirname = dirname(fileURLToPath(import.meta.url));
  const migrationsDir = resolve(__dirname, 'migrations');
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  for (const file of files) {
    const sql = readFileSync(join(migrationsDir, file), 'utf8');
    // Execute each statement cleanly so both pg and PGlite handle multi-statement SQL files reliably.
    const statements = sql
      .split(/;\s*\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    for (const stmt of statements) {
      await db.query(stmt);
    }
    console.log(`[db] Applied migration: ${file}`);
  }

  // Idempotently seed admin account
  const adminHash = await bcrypt.hash(config.adminPassword, 10);
  await db.query(
    `INSERT INTO users (id, email, password_hash, name, role)
     VALUES ($1, $2, $3, $4, 'admin')
     ON CONFLICT (email) DO NOTHING`,
    [crypto.randomUUID(), config.adminEmail, adminHash, config.adminName],
  );

  // Idempotently seed 'demo' match
  await db.query(
    `INSERT INTO matches (
       id, title, team_a, team_b, status, max_overs,
       current_innings, current_over, batting_team, bowling_team, target, loop_count, last_seq
     )
     VALUES ($1, $2, $3, $4, 'live', $5, 1, 0, $3, $4, NULL, 1, 0)
     ON CONFLICT (id) DO NOTHING`,
    ['demo', 'Mumbai Mavericks vs Bengaluru Royals', 'Mumbai Mavericks', 'Bengaluru Royals', config.demoMaxOvers],
  );

  return db;
}

export async function closeDb(): Promise<void> {
  if (dbInstance) {
    await dbInstance.close();
    dbInstance = null;
  }
}
