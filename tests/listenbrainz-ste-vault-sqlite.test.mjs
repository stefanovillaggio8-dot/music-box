import assert from "node:assert/strict";
import {mkdtemp,readFile,rm,rmdir} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {test} from "node:test";
import {
  listenBrainzSteVaultStatus,listenBrainzSteVaultEpoch,readListenBrainzSteToken,
  setListenBrainzSteToken,revokeListenBrainzSteToken
} from "../cloud/musicbox-sync/listenbrainz-ste-vault.mjs";

function localSQLite(path){
  const db=new DatabaseSync(path);
  db.exec("CREATE TABLE IF NOT EXISTS vault_records (key TEXT PRIMARY KEY, payload TEXT NOT NULL)");
  const query=db.prepare("SELECT payload FROM vault_records WHERE key=?");
  const write=db.prepare("INSERT INTO vault_records (key,payload) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET payload=excluded.payload");
  const remove=db.prepare("DELETE FROM vault_records WHERE key=?");
  let tail=Promise.resolve(),breakNextMarker=false;
  const scoped={
    async get(k){const row=query.get(k);return row?JSON.parse(row.payload):undefined;},
    async put(k,v){
      if(breakNextMarker&&k.endsWith(":epoch")){breakNextMarker=false;throw Error("SQLite commit fixture");}
      write.run(k,JSON.stringify(v));
    },
    async delete(k){remove.run(k);}
  };
  return {
    transaction(fn){
      const step=tail.then(async()=>{
        db.exec("BEGIN IMMEDIATE");
        try{const response=await fn(scoped);db.exec("COMMIT");return response;}
        catch(error){db.exec("ROLLBACK");throw error;}
      });
      tail=step.catch(()=>{});return step;
    },
    close(){db.close();},
    failNextMarker(){breakNextMarker=true;}
  };
}

test("actual SQLite vault survives close/reopen, rolls back a half-write, and persists revocation epoch",async()=>{
  const directory=await mkdtemp(join(tmpdir(),"MusicBox-LB-SQLite-Fixture-"));
  const file=join(directory,"vault.sqlite"), profile="Ste",account="CaseExactFixture";
  const env={LISTENBRAINZ_STE_VAULT_V1:"enabled",LISTENBRAINZ_STE_ACCOUNT:account,
    LISTENBRAINZ_STE_VAULT_KEY:Buffer.alloc(32,11).toString("base64url")};
  const subject={profile,account}, token="fake-ListenBrainz-persistence-credential", next="fake-ListenBrainz-replacement-credential";
  let db;
  try{
    db=localSQLite(file);
    assert.deepEqual(await setListenBrainzSteToken(db,env,{...subject,token,expectedEpoch:0}),{epoch:1});
    db.close();db=localSQLite(file);
    assert.deepEqual(await readListenBrainzSteToken(db,env,subject),{token,epoch:1});
    assert.equal(await db.transaction(tx=>listenBrainzSteVaultEpoch(tx,env,subject)),1);
    db.failNextMarker();
    await assert.rejects(setListenBrainzSteToken(db,env,{...subject,token:next,expectedEpoch:1}),/non disponibile/);
    assert.deepEqual(await readListenBrainzSteToken(db,env,subject),{token,epoch:1});
    assert.deepEqual(await revokeListenBrainzSteToken(db,env,subject),{epoch:2});
    db.close();db=localSQLite(file);
    assert.deepEqual(await listenBrainzSteVaultStatus(db,env,subject),{stored:false,epoch:2});
    assert.equal(await readListenBrainzSteToken(db,env,subject),null);
    assert.equal(await db.transaction(tx=>listenBrainzSteVaultEpoch(tx,env,subject)),null);
    await assert.rejects(setListenBrainzSteToken(db,env,{...subject,token:next,expectedEpoch:1}),{code:"LISTENBRAINZ_VAULT_EPOCH"});
    const disk=await readFile(file);
    for(const secret of [token,next,account])assert.equal(disk.includes(Buffer.from(secret)),false);
  }finally{
    db?.close();
    await rm(file,{force:true});
    await rmdir(directory);
  }
});