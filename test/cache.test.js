import 'fake-indexeddb/auto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openCache} from '../public/cache.js';

const item = {title:'title', author:'author', size:6, version:'v1', url:'https://b23.tv/example', quality:'720P', id:'av123', bytes:0};

test('reopens a committed partial and only assembles complete media, in order',async()=>{
  const db=await openCache('tab-reopen');
  await db.append(item, new Blob(['012']));
  const reopened=await openCache('tab-reopen');
  const pending=await reopened.pending();
  assert.equal(pending.bytes,3);
  await assert.rejects(reopened.video());
  await reopened.append(pending, new Blob(['345']));
  assert.equal(await (await reopened.video()).text(),'012345');
  await reopened.finish();
  assert.equal(await reopened.pending(),undefined);
  assert.equal((await reopened.history())[0].title,'title');
  await reopened.clearHistory();
});

test('cancelling removes only unfinished bytes, and clearing history leaves the current task intact',async()=>{
  const db=await openCache('tab-cancel');
  await db.append({...item,bytes:0},new Blob(['abc']));
  await db.discard();
  assert.equal(await db.pending(),undefined);
  assert.equal((await db.history()).length,0);
  await db.append({...item,bytes:0},new Blob(['ABCDEF']));
  await db.clearHistory();
  assert.equal((await db.history()).length,0);
  assert.equal(await (await db.video()).text(),'ABCDEF');
  await db.discard();
});

test('two tabs keep independent downloads and removing one never touches the other',async()=>{
  const a=await openCache('tab-a');
  const b=await openCache('tab-b');
  const itemA={...item,title:'A',url:'https://b23.tv/a',bytes:0};
  const itemB={...item,title:'B',url:'https://b23.tv/b',bytes:0};
  await a.append(itemA,new Blob(['abc']));
  await b.append(itemB,new Blob(['XYZ']));
  assert.equal((await a.pending()).bytes,3);
  assert.equal((await b.pending()).bytes,3);
  await a.discard();
  assert.equal(await a.pending(),undefined);
  assert.equal((await b.pending()).bytes,3);
  await b.append(await openCache('tab-b').then(x=>x.pending()),new Blob(['123']));
  assert.equal(await (await b.video()).text(),'XYZ123');
});

test('history is shared across tabs and keeps both finished records',async()=>{
  const a=await openCache('tab-h1');
  const b=await openCache('tab-h2');
  await a.clearHistory();
  await a.append({...item,title:'A',url:'https://b23.tv/a',bytes:0},new Blob(['ABCDEF']));
  await a.finish();
  await b.append({...item,title:'B',url:'https://b23.tv/b',bytes:0},new Blob(['ABCDEF']));
  await b.finish();
  const c=await openCache('tab-h3');
  const h=await c.history();
  assert.deepEqual(h.map(x=>x.title),['B','A']);
  await c.clearHistory();
});

test('expired tasks from any tab are purged when opening cache, fresh ones are kept',async t=>{
  const old=await openCache('tab-expired');
  const fresh=await openCache('tab-fresh');
  const now=Date.now();
  t.mock.method(Date,'now',()=>now-86400001);
  await old.append({...item,bytes:0},new Blob(['abc']));
  t.mock.restoreAll();
  await fresh.append({...item,bytes:0},new Blob(['xy']));
  await openCache('tab-observer');
  assert.equal(await (await openCache('tab-expired')).pending(),undefined);
  assert.equal((await (await openCache('tab-fresh')).pending()).bytes,2);
  await (await openCache('tab-fresh')).discard();
});
