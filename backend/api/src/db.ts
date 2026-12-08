import pg from 'pg';
import type { Pool, PoolClient } from 'pg';

// bigint (int8) als JavaScript-Zahl lesen. IDs bleiben weit unter 2^53.
pg.types.setTypeParser(20, (v) => Number(v));

export function createPool(connectionString: string): Pool {
  return new pg.Pool({ connectionString, max: 10, idleTimeoutMillis: 30_000 });
}

export type Queryable = Pick<Pool, 'query'>;

/**
 * Führt `fn` in einer Transaktion aus, in der Nutzer und Rolle für die Row-Level Security gesetzt sind.
 * Die Werte stammen aus der Datenbank (Sitzung/Nutzer), nie aus der Anfrage.
 * `set_config(..., true)` gilt nur für diese Transaktion, so gibt es keinen Übertrag auf Pool-Verbindungen.
 */
export async function withActor<T>(
  pool: Pool,
  who: { userId: number; role: string },
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.user_id', $1, true), set_config('app.role', $2, true)`, [
      String(who.userId),
      who.role,
    ]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

/** Für öffentliche Aufrufe (QR-Meldung): Rolle "public" sieht über RLS nichts, nur die eng begrenzten Funktionen laufen. */
export async function withPublic<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  return withActor(pool, { userId: 0, role: 'public' }, fn);
}
