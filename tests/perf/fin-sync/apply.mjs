import pg from 'pg'; import fs from 'node:fs';
const c = new pg.Client({ host: '127.0.0.1', port: 55432, user: 'postgres', database: process.env.DB || 'lab' }); await c.connect();
for (const f of process.argv.slice(2)) { await c.query('begin'); const t = Date.now(); await c.query(fs.readFileSync(f, 'utf8')); await c.query('commit'); console.log('applied', f, Date.now() - t, 'ms'); }
await c.end();
