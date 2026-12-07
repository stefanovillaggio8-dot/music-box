"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const app=fs.readFileSync("app.js","utf8");
const a=app.indexOf("  function _pcDiagnosticNetwork("),b=app.indexOf("  function _pcShowDiagnosticAction(",a);
assert.ok(a>=0&&b>a);
const describe=new Function(app.slice(a,b)+"\nreturn _pcDiagnosticNetwork;")();
test("the diagnostics distinguish rate limits, timeouts, service failures and connectivity without touching data",()=>{
 assert.match(describe(429,"Il servizio"),/limitando le richieste/);
 assert.match(describe(429,"Il servizio"),/Download|download/);
 assert.match(describe("timeout","Il servizio"),/Tempo scaduto/);
 assert.match(describe(504,"La coda"),/gli originali restano salvati/i);
 assert.match(describe(503,"La coda"),/temporaneamente non disponibile/);
 assert.match(describe(0,"La coda"),/non ha risposto/);
});
