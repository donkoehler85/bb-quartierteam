import type { Pool } from 'pg';
import type { Config } from './config.ts';

export interface Deps {
  pool: Pool;
  config: Config;
  /** Feld-Schlüssel nach Schlüssel-ID (Rotation). Aktuell: 1. */
  fieldKeys: Record<number, Buffer>;
}

export const CURRENT_KEY_ID = 1;
