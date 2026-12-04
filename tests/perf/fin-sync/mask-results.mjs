// Before results go into the public repository: keep a statement's text only when the same text is already public
// (supabase/migrations, db/, these lab scripts). Anything else (the private financial functions copied from production) becomes "(非公開の関数の中の文)".
// node mask-results.mjs <repo> <result.json>...   (rewrites the files in place)
import fs from 'node:fs'; import path from 'node:path';
const [repo, ...files] = process.argv.slice(2);
const base = s => s.toLowerCase().replace(/\\\\/g, '\\').replace(/\$\d+/g, '').replace(/\d+/g, '').replace(/\s+/g, '');
const skel = s => base(s.replace(/'(?:[^']|'')*'/g, ''));   // SQL files: constants become $n in pg_stat_statements
const srcs = [];
for (const d of ['supabase/migrations', 'db', 'tests/perf/fin-sync']) for (const f of fs.readdirSync(path.join(repo, d))) if (/\.(sql|mjs)$/.test(f)) srcs.push(fs.readFileSync(path.join(repo, d, f), 'utf8'));
const all = srcs.join('\n'), pub = [skel(all), base(all)];   // the lab scripts keep their SQL inside JS quotes, so also compare without removing quotes
let kept = 0, masked = 0;
const walk = v => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') for (const k of Object.keys(v)) { if (k === 'q' && typeof v[k] === 'string') { const s = base(v[k]).slice(0, -6); if (s.length > 10 && pub.some(p => p.includes(s))) kept++; else { v[k] = '(非公開の関数の中の文)'; masked++; } } else walk(v[k]); } };
for (const f of files) { const j = JSON.parse(fs.readFileSync(f, 'utf8')); walk(j); fs.writeFileSync(f, JSON.stringify(j, null, 1) + '\n'); }
console.log({ kept, masked });
