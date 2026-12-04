// Create the lab database from a private copy of the production objects (FIN_LAB_SCHEMA=/path/prod-schema.sql; "\i file" lines are read next to it).
// The copy is not in this public repository: export it read-only from production (README_JA.md) and keep it on your own machine.
import pg from 'pg'; import fs from 'node:fs'; import path from 'node:path';
const file = process.env.FIN_LAB_SCHEMA; if (!file) { console.error('FIN_LAB_SCHEMA=/path/to/prod-schema.sql'); process.exit(2); }
const sql = fs.readFileSync(file, 'utf8').replace(/^\\i\s+(\S+)\s*$/mg, (_, f) => fs.readFileSync(path.join(path.dirname(file), f), 'utf8'));
const base = { host: '127.0.0.1', port: Number(process.env.PGPORT || 55432), user: 'postgres' };
const a = new pg.Client({ ...base, database: 'postgres' }); await a.connect();
await a.query('drop database if exists lab'); await a.query('create database lab'); await a.end();
const c = new pg.Client({ ...base, database: 'lab' }); await c.connect(); await c.query(sql); await c.end();
console.log('lab ready');
