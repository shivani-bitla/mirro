import { migrate, openPool } from '@mirro/shared/node';
const pool = openPool();
await migrate(pool);
await pool.end();
console.log('migrated');
