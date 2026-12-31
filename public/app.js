import {parseShare, fileName, validatePart} from './share.js';
import {openCache} from './cache.js';

const byId = id => document.getElementById(id);
const form = byId('form');
const source = byId('source');
const quality = form.elements.quality;
const pause = byId('pause');
const cancel = byId('cancel');
const progress = byId('progress');
const submit = byId('submit');
const bytes = n => n < 1048576 ? `${(n/1024).toFixed(1)} KB` : `${(n/1048576).toFixed(1)} MB`;
const nativeDownloadDevice = matchMedia('(pointer: coarse)').matches;
const date = new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
let cache;
let task;
let controller;
let state = 'idle';
let maxFileMB = 512;

function notice(message = '', success = false) {
  const el = byId('notice');
  el.textContent = message;
  el.classList.toggle('success', success);
  el.hidden = !message;
}

function refreshLink() {
  const site = parseShare(source.value)?.site;
  for (const el of document.querySelectorAll('[data-site]')) el.classList.toggle('matched',el.dataset.site === site);
  byId('clear').hidden = !source.value;
  byId('hint').textContent = site === '快手' ? '快手使用分享页画质' : site === 'B站' ? 'B站使用免登录画质' : '以平台提供的画质为准';
  source.removeAttribute('aria-invalid');
  notice();
}

function render(next) {
  state = next;
  const busy = next !== 'idle';
  const resolving = next === 'resolving';
  byId('controls').disabled = busy;
  byId('transfer').hidden = !busy;
  submit.hidden = busy;
  byId('clear-log').disabled = busy;
  for (const button of byId('history').querySelectorAll('button')) button.disabled = busy;
  if (!busy) return;
  cancel.disabled = next === 'saving';
  pause.disabled = resolving || next === 'saving';
  pause.textContent = next === 'paused' ? '继续' : '暂停';
  byId('video-title').textContent = task.title || `正在解析${task.site}链接…`;
  byId('speed').textContent = {resolving:'连接中',paused:'已暂停',saving:'正在保存'}[next] || '';
  updateProgress(task.bytes);
}

function updateProgress(received, speed) {
  if (task.size) {
    progress.value = received/task.size * 100;
    byId('percent').textContent = `${Math.floor(progress.value)}%`;
    byId('detail').textContent = `${task.quality} · ${bytes(received)} / ${bytes(task.size)}`;
    if (speed) byId('speed').textContent = bytes(speed) + '/s';
  } else {
    progress.removeAttribute('value');
    byId('percent').textContent = '';
    byId('detail').textContent = '正在读取公开作品信息';
  }
}

function selectTask(item) {
  source.value = item.url;
  quality.value = item.preference;
  refreshLink();
}

async function history() {
  const items = await cache.history();
  const list = byId('history');
  list.replaceChildren();
  list.hidden = byId('clear-log').hidden = !items.length;
  byId('empty').hidden = !!items.length;
  for (const item of items) {
    const li = document.createElement('li');
    const logo = document.querySelector(`[data-site="${item.site}"] svg`).cloneNode(true);
    const meta = document.createElement('div');
    meta.className = 'metadata';
    const title = document.createElement('strong');
    title.textContent = title.title = item.title;
    const detail = document.createElement('p');
    detail.textContent = [item.author, item.quality, item.size ? bytes(item.size) : '', date.format(item.updated)].filter(Boolean).join(' · ');
    meta.append(title,detail);
    const again = document.createElement('button');
    again.type = 'button';
    again.className = 'icon';
    again.title = '重新下载';
    again.setAttribute('aria-label', `重新下载：${item.title}`);
    again.append(submit.querySelector('svg').cloneNode(true));
    again.onclick = () => {
      selectTask(item);
      form.scrollIntoView({block:'nearest'});
      form.requestSubmit();
    };
    li.append(logo, meta, again);
    list.append(li);
  }
}

// 电脑端抖音/快手：浏览器跨域直连国内 CDN（CDN 允许 CORS 与 Range），视频数据不经过 Cloudflare。
async function openDirect(signal) {
  if (!task.directUrl) {
    const pre = await fetch('/api/resolve', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({text:task.url, quality:task.preference}), signal});
    const data = await pre.json().catch(()=>null);
    if (!pre.ok || !data?.title) throw Object.assign(new Error(data?.error || `服务暂不可用（${pre.status}）。`), {fatal:true});
    if (!data.directUrl) throw new Error('该平台暂不支持直连');
    Object.assign(task, {title:data.title, author:data.author, quality:data.quality, id:data.id, directUrl:data.directUrl});
  }
  const offset = task.bytes;
  const response = await fetch(task.directUrl, {headers:{Range:`bytes=${offset}-`}, credentials:'omit', referrerPolicy:'no-referrer', signal});
  if (!response.ok) throw new Error('直连响应异常');
  const cr = response.headers.get('content-range')?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
  let size;
  if (cr) {
    if (Number(cr[1]) !== offset || Number(cr[2]) !== Number(cr[3]) - 1) throw new Error('直连响应范围异常');
    size = Number(cr[3]);
  } else {
    if (offset && response.status !== 206) throw new Error('视频源不支持续传');
    const len = Number(response.headers.get('content-length'));
    if (!Number.isSafeInteger(len) || len <= 0) throw new Error('直连响应缺少文件大小');
    size = offset + len;
  }
  if (!Number.isSafeInteger(size) || size <= offset) throw new Error('直连响应缺少文件大小');
  if (size > maxFileMB * 1024 * 1024) throw Object.assign(new Error(`单次最多下载 ${maxFileMB} MB，请选择较低画质。`), {fatal:true});
  const info = {site:task.site, id:task.id, title:task.title, author:task.author, quality:task.quality, size, start:offset,
    version:[task.site, task.id, task.quality, size].join(':')};
  return {response, info};
}

async function receive() {
  const signal = controller.signal;
  let response, info;
  if (task.site !== 'B站') {
    try {
      ({response, info} = await openDirect(signal));
    } catch (error) {
      if (signal.aborted || error.fatal) throw error;
    }
  }
  if (!response) {
    response = await fetch('/api/download', {
      method:'POST', headers:{'Content-Type':'application/json'}, signal,
      body:JSON.stringify({text:task.url, quality:task.preference, offset:task.bytes})
    });
    if (!response.ok) {
      const body = await response.json().catch(()=>null);
      throw new Error(body?.error || `下载服务暂不可用（${response.status}）。`);
    }
    info = JSON.parse(decodeURIComponent(response.headers.get('X-Video')));
  }
  validatePart(task,info);
  Object.assign(task,info);
  render('receiving');
  const reader = response.body.getReader();
  let chunks = [], received = task.bytes, sampleBytes = received, sampleTime = performance.now();
  try {
    while (!signal.aborted) {
      const {value,done} = await reader.read();
      if (done) break;
      received += value.length;
      chunks.push(value);
      if (received - task.bytes >= 2 * 1024 * 1024) {
        await cache.append(task,new Blob(chunks));
        chunks = [];
      }
      const now = performance.now();
      if (now - sampleTime > 250) {
        updateProgress(received,(received-sampleBytes)*1000/(now-sampleTime));
        sampleBytes = received;
        sampleTime = now;
      }
    }
  } finally {
    if (chunks.length && signal.reason !== 'cancel' && received-task.bytes < 2 * 1024 * 1024) await cache.append(task,new Blob(chunks));
  }
  if (received !== task.size && !signal.aborted) throw new Error('网络中断，已保留下载进度。');
}

async function save() {
  render('saving');
  const blob = await cache.video();
  const anchor = document.createElement('a');
  anchor.href = URL.createObjectURL(blob);
  anchor.download = fileName(task);
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(()=>URL.revokeObjectURL(anchor.href),60000);
  await cache.finish();
  task = null;
  source.value = '';
  refreshLink();
  render('idle');
  notice('视频已交给浏览器保存，请查看浏览器的下载记录。',true);
  await history();
}

async function discard() {
  await cache.discard();
  task = null;
  render('idle');
  notice('已取消下载并清除缓存。',true);
}

async function download() {
  notice();
  controller = new AbortController();
  render('resolving');
  let message = '';
  try {
    if (!task.size || task.bytes !== task.size) await receive();
    if (!controller.signal.aborted) return await save();
  } catch (error) {
    if (!controller.signal.aborted) {
      controller.abort();
      message = error.name === 'QuotaExceededError' ? '浏览器存储空间不足，请清理空间后继续。' :
        error instanceof TypeError ? '连接中断，请检查网络后重试。' : error.message;
    }
  }
  if (controller.signal.reason === 'cancel') return discard();
  if (task?.bytes || controller.signal.reason === 'pause') {
    render('paused');
  } else {
    task = null;
    render('idle');
  }
  notice(message);
}

// 手机端浏览器原生下载（单一系统进度）。抖音、快手通过 Service Worker 直连国内 CDN 保存；B站或 SW 未就绪时回退中转。
async function nativeDownload(ref) {
  const preference = quality.value;
  const direct = ref.site !== 'B站';
  submit.disabled = true;
  notice('正在解析视频信息…');
  try {
    const response = await fetch('/api/resolve', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({text:ref.url, quality:preference})});
    const data = await response.json().catch(()=>null);
    if (!response.ok || !data?.title) throw new Error(data?.error || `服务暂不可用（${response.status}）。`);
    const name = fileName({author:data.author, title:data.title, id:data.id});
    let href = '/api/download?' + new URLSearchParams({text:ref.url, quality:preference});
    if (direct && data.directUrl) {
      if (!navigator.serviceWorker?.controller && navigator.serviceWorker?.ready) {
        await Promise.race([navigator.serviceWorker.ready.catch(()=>{}), new Promise(r=>setTimeout(r,1500))]);
      }
      if (navigator.serviceWorker?.controller) {
        href = '/__save?' + new URLSearchParams({u:data.directUrl, n:name});
      }
    }
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.download = name;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    source.value = '';
    refreshLink();
    if (cache) {
      try {
        await cache.remember({url:ref.url, site:ref.site, title:data.title, author:data.author, quality:data.quality, preference});
        await history();
      } catch {}
    }
    notice(`已开始下载「${Array.from(data.title).slice(0,24).join('')}」${href.startsWith('/__save') ? '（直连）' : ''}，请在浏览器下载列表中查看进度。`, true);
  } catch (error) {
    notice(error.message || '暂时无法解析该链接，请稍后重试。');
  } finally {
    submit.disabled = false;
  }
}

form.onsubmit = event => {
  event.preventDefault();
  if (state !== 'idle' || !cache) return;
  const ref = parseShare(source.value);
  if (!ref) {
    source.setAttribute('aria-invalid','true');
    source.focus();
    return notice('请粘贴有效的抖音、B站或快手视频分享链接。');
  }
  if (nativeDownloadDevice) return nativeDownload(ref);
  task = {...ref,bytes:0,preference:quality.value};
  source.value = ref.url;
  refreshLink();
  download();
};

pause.onclick = () => {
  if (state === 'paused') return download();
  pause.disabled = cancel.disabled = true;
  controller.abort('pause');
};
cancel.onclick = () => {
  pause.disabled = cancel.disabled = true;
  if (state === 'paused') return discard();
  controller.abort('cancel');
};
source.oninput = refreshLink;
byId('clear').onclick = () => { source.value = ''; refreshLink(); source.focus(); };
byId('paste').onclick = async () => {
  if (state !== 'idle') return;
  let text = null;
  try {
    if (navigator.clipboard?.readText) text = await navigator.clipboard.readText();
  } catch {}
  if (text === null) {
    // 部分手机浏览器不支持或拒绝自动读取剪贴板：尝试旧式粘贴，失败则引导使用系统粘贴
    const before = source.value;
    source.select();
    let ok = false;
    try { ok = document.execCommand('paste'); } catch {}
    if (!ok) {
      source.value = before;
      notice('当前浏览器限制了自动读取剪贴板，请长按输入框选择「粘贴」。');
      return;
    }
    text = source.value;
  } else if (!text.trim()) {
    notice('剪贴板为空，请先复制视频链接。');
    return;
  }
  if (state !== 'idle') return;
  source.value = text.slice(0,4096);
  refreshLink();
  // 手机等触屏设备粘贴后不再聚焦输入框，避免弹出键盘和系统“粘贴”浮层；桌面端保留聚焦方便直接回车
  if (matchMedia('(pointer: fine)').matches) source.focus();
};
form.onchange = event => {
  if (event.target.name === 'quality') localStorage.setItem('video-quality',quality.value);
};
byId('guide').onclick = () => byId('help-dialog').showModal();
byId('close-help').onclick = () => byId('help-dialog').close();
byId('clear-log').onclick = () => {
  byId('clear-dialog').returnValue = '';
  byId('clear-dialog').showModal();
};
byId('clear-dialog').onclose = async event => {
  if (event.target.returnValue === 'confirm') {
    await cache.clearHistory();
    await history();
  }
};

async function init() {
  const preference = localStorage.getItem('video-quality');
  if (['720p','1080p','original'].includes(preference)) quality.value = preference;
  if (!navigator.locks) throw new Error('需要安全的浏览环境');
  const hold = async () => {
    notice();
    byId('controls').disabled = false;
    cache = await openCache();
    task = await cache.pending();
    await history();
    if (task) {
      selectTask(task);
      render('paused');
    }
    submit.disabled = false;
    await new Promise(resolve=>window.addEventListener('pagehide',resolve,{once:true}));
  };
  byId('controls').disabled = true;
  await navigator.locks.request('short-video-cache',{ifAvailable:true},async lock=>{
    if (lock) return hold();
    notice('下载器已在其他标签页打开，关闭该页面后将自动启用。');
    await navigator.locks.request('short-video-cache',hold);
  });
}
fetch('/api/config').then(r=>r.ok?r.json():null).then(cfg=>{
  if (Number.isInteger(cfg?.maxFileMB)) { maxFileMB = cfg.maxFileMB; byId('max-file-mb').textContent = cfg.maxFileMB; }
}).catch(()=>{});
if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('/sw.js').catch(()=>{});
window.addEventListener('pageshow',event=>{ if (event.persisted) location.reload(); });
init().catch(()=>notice('浏览器无法使用本地缓存，请允许此网站存储数据后刷新。'));
