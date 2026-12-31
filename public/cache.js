const result = request => new Promise((resolve,reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export async function openCache() {
  const request = indexedDB.open('short-video-web', 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore('metadata');
    request.result.createObjectStore('parts');
  };
  const db = await result(request);
  db.onversionchange = () => db.close();
  function write(operation) {
    return new Promise((resolve,reject) => {
      const tx = db.transaction(['metadata','parts'],'readwrite');
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
      operation(tx.objectStore('metadata'),tx.objectStore('parts'));
    });
  }
  const get = key => result(db.transaction('metadata').objectStore('metadata').get(key));
  const pending = () => get('pending');
  const history = async () => (await get('history')) ?? [];
  const discard = () => write((metadata,parts) => {
    parts.clear();
    metadata.delete('pending');
  });
  async function append(task, blob) {
    const bytes = task.bytes + blob.size;
    if (bytes > task.size) throw new Error('文件大小与平台提供的信息不一致。');
    await write((metadata,parts) => {
      parts.add(blob,task.bytes);
      metadata.put({...task,bytes,updated:Date.now()},'pending');
    });
    task.bytes = bytes;
  }
  async function video() {
    const task = await pending();
    if (!task || task.bytes !== task.size) throw new Error('下载中断，请继续下载。');
    const parts = await result(db.transaction('parts').objectStore('parts').getAll());
    const blob = new Blob(parts,{type:'video/mp4'});
    if (blob.size !== task.size) throw new Error('本地缓存不完整，请取消后重新下载。');
    return blob;
  }
  async function finish() {
    const {url,site,title,author,quality,size,preference} = await pending();
    const records = (await history()).filter(x => x.url !== url);
    records.unshift({url,site,title,author,quality,size,preference,updated:Date.now()});
    await write((metadata,parts) => {
      metadata.put(records.slice(0,20),'history');
      metadata.delete('pending');
      parts.clear();
    });
  }
  async function remember(record) {
    const records = (await history()).filter(x => x.url !== record.url);
    records.unshift({...record, size:record.size || 0, updated:Date.now()});
    await write(metadata => metadata.put(records.slice(0,20),'history'));
  }
  const task = await pending();
  if (task && Date.now() - task.updated > 86400000) await discard();
  return {pending,history,remember,discard,append,video,finish,clearHistory:()=>write(metadata=>metadata.delete('history'))};
}
