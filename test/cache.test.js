import 'fake-indexeddb/auto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openCache} from '../public/cache.js';

const item = {title:'title', author:'author', size:6, version:'v1', url:'https://b23.tv/example', quality:'720P', id:'av123', bytes:0};

test('reopens a committed partial and only assembles complete media, in order',async()=>{
  const db=await openCache();
  await db.append(item, new Blob(['012']));
  const reopened=await openCache();
  const pending=await reopened.pending();
  assert.equal(pending.bytes,3);
  await assert.rejects(reopened.video());
  await reopened.append(pending, new Blob(['345']));
  assert.equal(await (await reopened.video()).text(),'012345');
  await reopened.finish();
  assert.equal(await reopened.pending(),undefined);
  assert.equal((await reopened.history())[0].title,'title');
});

test('cancelling removes only unfinished bytes, and clearing history leaves the current task intact',async()=>{
  const db=await openCache();
  await db.append({...item,bytes:0},new Blob(['abc']));
  await db.discard();
  assert.equal(await db.pending(),undefined);
  assert.equal((await db.history()).length,1);
  await db.append({...item,bytes:0},new Blob(['ABCDEF']));
  await db.clearHistory();
  assert.equal((await db.history()).length,0);
  assert.equal(await (await db.video()).text(),'ABCDEF');
  await db.discard();
});

test('a cache older than 24 hours expires on reopening', async t=>{
  const db=await openCache();
  const now=Date.now();
  t.mock.method(Date,'now',()=>now-86400001);
  await db.append({...item,bytes:0},new Blob(['abc']));
  t.mock.restoreAll();
  const reopened=await openCache();
  assert.equal(await reopened.pending(),undefined);
});
