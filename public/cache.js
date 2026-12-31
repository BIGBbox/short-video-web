const result = request => new Promise((resolve,reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

const EXPIRY = 86400000;
const taskKey = tabId => `task:${tabId}`;
// 每个标签的分片用 [tabId, offset] 复合键；数字键排在数组之前，[tabId, []] 可作该标签所有分片的上界。
const partsRange = tabId => IDBKeyRange.bound([tabId], [tabId, []]);

export async function openCache(tabId) {
  if (!tabId) throw new Error('缺少标签标识');
  const key = taskKey(tabId);
  const request = indexedDB.open('video-downloader', 2);
  request.onupgradeneeded = event => {
    const db = request.result;
    if (!db.objectStoreNames.contains('metadata')) db.createObjectStore('metadata');
    if (event.oldVersion < 2) {
      // v1 是全局单任务存储：升级时丢弃旧的全局 pending 与分片，各标签从此独立且从干净状态开始
      request.transaction.objectStore('metadata').delete('pending');
      if (db.objectStoreNames.contains('parts')) db.deleteObjectStore('parts');
    }
    if (!db.objectStoreNames.contains('parts')) db.createObjectStore('parts');
  };
  const db = await result(request);
  db.onversionchange = () => db.close();

  function run(operation) {
    return new Promise((resolve,reject) => {
      const tx = db.transaction(['metadata','parts'],'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      try { operation(tx.objectStore('metadata'),tx.objectStore('parts')); }
      catch (error) { try { tx.abort(); } catch {} reject(error); }
    });
  }
  const get = entry => result(db.transaction('metadata').objectStore('metadata').get(entry));
  const pending = () => get(key);
  const history = async () => (await get('history')) ?? [];

  const discard = () => run((metadata,parts) => {
    parts.delete(partsRange(tabId));
    metadata.delete(key);
  });

  async function append(task, blob) {
    const bytes = task.bytes + blob.size;
    if (bytes > task.size) throw new Error('文件大小与平台提供的信息不一致。');
    await run((metadata,parts) => {
      parts.add(blob,[tabId,task.bytes]);
      metadata.put({...task,bytes,updated:Date.now()},key);
    });
    task.bytes = bytes;
  }

  async function video() {
    const task = await pending();
    if (!task || task.bytes !== task.size) throw new Error('下载中断，请继续下载。');
    const parts = await result(db.transaction('parts').objectStore('parts').getAll(partsRange(tabId)));
    const blob = new Blob(parts,{type:'video/mp4'});
    if (blob.size !== task.size) throw new Error('本地缓存不完整，请取消后重新下载。');
    return blob;
  }

  function finish() {
    return new Promise((resolve,reject) => {
      const tx = db.transaction(['metadata','parts'],'readwrite');
      const metadata = tx.objectStore('metadata');
      const parts = tx.objectStore('parts');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      const taskReq = metadata.get(key);
      taskReq.onsuccess = () => {
        const task = taskReq.result;
        if (!task) return;
        const historyReq = metadata.get('history');
        historyReq.onsuccess = () => {
          // 历史记录全标签共享：在同一个事务里读-改-写，避免多标签同时完成时互相覆盖
          const records = (historyReq.result ?? []).filter(x => x.url !== task.url);
          records.unshift({url:task.url,site:task.site,title:task.title,author:task.author,quality:task.quality,size:task.size,preference:task.preference,updated:Date.now()});
          metadata.put(records.slice(0,20),'history');
          metadata.delete(key);
          parts.delete(partsRange(tabId));
        };
      };
    });
  }

  async function cleanupExpired() {
    const keys = await result(db.transaction('metadata').objectStore('metadata').getAllKeys());
    for (const entry of keys) {
      if (typeof entry !== 'string' || !entry.startsWith('task:')) continue;
      const saved = await get(entry);
      if (saved && Date.now() - saved.updated <= EXPIRY) continue;
      const owner = entry.slice('task:'.length);
      await run((metadata,parts) => {
        metadata.delete(entry);
        parts.delete(partsRange(owner));
      });
    }
  }
  await cleanupExpired();

  return {pending,history,discard,append,video,finish,clearHistory:()=>run(metadata=>metadata.delete('history'))};
}
