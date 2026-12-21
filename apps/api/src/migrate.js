import pg from 'pg';
import { migrate, poolConfig } from '@mirro/shared/node';
const pool = new pg.Pool(poolConfig());
await migrate(pool);
await pool.end();
console.log('migrated');
