import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
const mod=process.env.BOT_PGLITE_MODULE || "./runtime/node_modules/@electric-sql/pglite/dist/index.js";
const {PGlite}=await import(mod);
const migration=await readFile(new URL("../supabase/migrations/20261224090000_ftm_personal_login.sql",import.meta.url),"utf8");
test("Postgres consumes proof once and keeps short-lived mark revocation records", async()=>{
  const pg=new PGlite();
  try{
    await pg.exec(`create role anon; create role authenticated; create role service_role;
      create table test_staff(id text,name text,absent boolean,manager boolean);
      insert into test_staff values('e','Fixture',false,false);
      create function public.dl_emp(p text) returns jsonb language sql stable as $$ select jsonb_build_object('name',name,'out',absent) from public.test_staff where id=p $$;
      create function public.dl_pk_is_mgr(p text) returns boolean language sql stable as $$ select manager from public.test_staff where id=p $$;
      create table public.manager_auth(user_id uuid primary key, emp_id text, role text);
      insert into test_staff values('g','Fixture GM',false,true);
      insert into public.manager_auth values('11111111-2222-3333-4444-555555555555','g','gm'),('11111111-2222-3333-4444-666666666666',null,'office');`);
    await pg.exec(migration);await pg.exec(migration);
    const op=async(a,p)=>(await pg.query("select public.ftm_login_op($1,$2::jsonb) as x",[a,JSON.stringify(p)])).rows[0].x;
    for(const role of ["anon","authenticated"]){
      await pg.exec("set role "+role);
      await assert.rejects(op("employee",{employee:"e"}));
      await assert.rejects(pg.query("select * from ftm_login_private.sessions"));
      await pg.exec("reset role");
    }
    await pg.exec("set role service_role");
    const until=Date.now()+120000;
    await op("begin",{receipt:"hash",state:"s",verifier:"secret",expires:until});
    assert.equal(await op("take",{receipt:"wrong",state:"s"}),null);
    assert.deepEqual(await op("take",{receipt:"hash",state:"s"}),{verifier:"secret"});
    assert.equal(await op("take",{receipt:"hash",state:"s"}),null);
    assert.deepEqual(await op("employee",{employee:"e"}),{kind:"staff",name:"Fixture"});
    assert.equal(await op("employee",{employee:"missing"}),null);
    await op("session_new",{hash:"h",subject:"ftm-01",employee:"e",binding:"b",expires:until});
    await op("mark",{mark:"m",hash:"h",expires:until});
    assert.equal((await op("mark_lookup",{mark:"m"})).active,true);
    await op("logout",{hash:"h"});
    assert.equal((await op("mark_lookup",{mark:"m"})).active,false);
    await assert.rejects(op("mark",{mark:"new",hash:"h",expires:until}));
    assert.equal(await op("mark_lookup",{mark:"native-mark"}),null);
    assert.deepEqual(await op("manager",{user:"11111111-2222-3333-4444-555555555555"}),{role:"gm",emp:"g"});
    assert.deepEqual(await op("manager",{user:"11111111-2222-3333-4444-666666666666"}),{role:"office",emp:null});
    assert.equal(await op("manager",{user:"11111111-2222-3333-4444-777777777777"}),null);
    assert.equal(await op("manager",{user:"not-a-uuid' or true --"}),null);
    // The connection key lives in Vault (a stand-in view here). Only the service role reads it.
    assert.deepEqual(await op("client_key",{}).catch(()=>"no_vault"),"no_vault","without Vault the key is not made up");
    await pg.exec(`reset role; create schema vault; create table vault.decrypted_secrets(name text, decrypted_secret text);
      insert into vault.decrypted_secrets values('ftm_master_sync_v1','not-this-one');`);
    await pg.exec("set role service_role");
    assert.deepEqual(await op("client_key",{}),{key:null},"another FTM key is never used");
    await pg.exec(`reset role; insert into vault.decrypted_secrets values('ftm_plus_login_v1','${"a".repeat(64)}'); set role service_role;`);
    assert.deepEqual(await op("client_key",{}),{key:"a".repeat(64)});
    for(const role of ["anon","authenticated"]){ await pg.exec("reset role; set role "+role); await assert.rejects(op("client_key",{})); }
    await pg.exec("reset role; update test_staff set absent=true where id='g'; set role service_role;");
    assert.equal(await op("manager",{user:"11111111-2222-3333-4444-555555555555"}),null,"a manager whose employee left is refused");
    await pg.exec("reset role; update test_staff set manager=true;");
    assert.equal((await op("employee",{employee:"e"})).kind,"manager");
    await pg.exec("update test_staff set absent=true;");
    assert.equal(await op("employee",{employee:"e"}),null);
  } finally {await pg.close();}
});
