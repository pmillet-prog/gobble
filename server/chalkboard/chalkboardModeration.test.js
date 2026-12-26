import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { createRunDirectory } from "../tests/helpers/createRunDirectory.js";
import { openChalkboardRepository } from "./chalkboardRepository.js";
import { createPersistentChalkboard } from "./chalkboardRuntime.js";
import { canContributeToChalkboard, registerChalkboardRoutes } from "./registerChalkboardRoutes.js";
import { applyPendingRemoval } from "./pendingRemoval.js";

test("ten full days, no age supplied by the caller, including erasure and unchanged polls", async () => {
  const since = 10 * 86400000;
  const player = { userId: 17, user: { createdAt: Date.now() } };
  assert.equal(canContributeToChalkboard(player, player.user.createdAt + since - 1), false);
  assert.equal(canContributeToChalkboard(player, player.user.createdAt + since), true);
  assert.equal(canContributeToChalkboard({ userId: 17 }), false);
  const routes = new Map();
  let writes = 0;
  registerChalkboardRoutes({
    app: Object.fromEntries(["get","post","delete"].map(method=>[method,(route,handler)=>routes.set(route,handler)])),
    getRequestIdentity: () => player, requireRequestIdentity: () => player, isModerator: () => false,
    service: { getSnapshot: () => ({ ok:true, revision:1, weekId:"2026-12-21" }), addIntervention: () => { writes++; return { ok:true }; } },
  });
  const read = routes.get("/api/chalkboard/:board"), post = routes.get("/api/chalkboard/:board/interventions");
  const req = { params:{board:"free"}, query:{revision:1,weekId:"2026-12-21"},
    body:{removeIds:["a"], elements:[{type:"erase"}], createdAt:1, canContribute:true} };
  const res = { set(){}, status(code){this.code=code;return this;}, json(body){this.body=body;} };
  await read(req,res);
  assert.ok(res.body.unchanged && !res.body.canContribute);
  await post(req,res);
  assert.equal(res.code,403);assert.equal(res.body.error,"chalkboard_account_too_new");assert.equal(writes,0);
  player.user.createdAt -= since;
  await read(req,res);
  assert.ok(res.body.unchanged && res.body.canContribute);
  await post(req,res);
  assert.equal(res.code,201);assert.equal(writes,1);
});

test("startup preserves evidence before removal and never reinstates the target via undo", async () => {
  const { directory:dataDir, cleanup } = await createRunDirectory("board-moderation");
  const now = () => Date.parse("2026-12-26T14:00:00Z");
  const folder = path.join(dataDir, "chalkboard-moderation");
  const request = { weekId:"2026-12-21", userId:7, banId:15 };
  const permanentBans = { get:id=> id===7 ? { userId:7,id:15,nick:"Test",createdAt:now()-1 } : null };
  const entry = (id,ownerId,z)=>({id,ownerId,z,board:"free",elements:[],bounds:{minX:10,maxX:30},createdAt:now()});
  const target=entry("a","7",1), other=entry("b","77",2), later=entry("c","7",3);
  const state={version:1,weekId:request.weekId,revision:8,zSequence:5,boards:{ free:[target,other,later] },
    lastDeletions:[["1:free",entry("d","7",4)],["2:free",entry("e","77",5)]]};
  let db, runtime;
  try {
    await mkdir(folder);
    const enqueue = spec => writeFile(path.join(folder, "pending.json"), JSON.stringify(spec),{flag:"wx"});
    for (const stale of [{...request,banId:14},{...request,weekId:"2026-12-14"}]){
      await enqueue(stale);
      assert.equal(await applyPendingRemoval({dataDir,permanentBans,state,now}),state);
    }
    db=await openChalkboardRepository(path.join(dataDir,"chalkboard.sqlite"));
    await db.save(null,state,now());
    await db.close();db=null;
    await enqueue(request);
    runtime=await createPersistentChalkboard({dataDir,permanentBans,now});
    const snapshot=await runtime.getSnapshot("free");
    assert.deepEqual(snapshot.interventions.map(e=>e.id),["b"]);
    assert.equal(snapshot.revision,9);
    assert.equal(await runtime.canUndoDeletion("free",{userId:1}),false);
    assert.equal(await runtime.canUndoDeletion("free",{userId:2}),true);
    await runtime.close();runtime=null;
    const evidence=path.join(folder,"evidence");
    const files=await readdir(evidence);
    assert.equal(files.length,1);
    const bytes=await readFile(path.join(evidence,files[0]));
    assert.equal(files[0],request.weekId+"-"+createHash("sha256").update(bytes).digest("hex")+".json");
    assert.deepEqual(JSON.parse(bytes).interventions,[target,later]);
    db=await openChalkboardRepository(path.join(dataDir,"chalkboard.sqlite"));
    const saved=await db.load();
    assert.deepEqual(saved.boards.free,[other]);
    assert.equal(saved.zSequence,5);
    assert.equal(await applyPendingRemoval({dataDir,permanentBans,state:saved,now}),saved);
  } finally {
    await runtime?.close();
    await db?.close();
    await cleanup();
  }
});
