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
const loadPreference = () => { try { return localStorage.getItem('video-quality'); } catch { return null; } };
const savePreference = value => { try { localStorage.setItem('video-quality', value); } catch {} };
const date = new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
let cache;
let task;
let controller;
let state = 'idle';
let maxFileMB = 512;
let pendingSave = null;
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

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
    detail.className = 'meta';
    for (const value of [item.author, item.quality, item.size ? bytes(item.size) : '', date.format(item.updated)].filter(Boolean)) {
      const span = document.createElement('span');
      span.textContent = value;
      detail.append(span);
    }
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

function saveAsFile(blob, name) {
  const anchor = document.createElement('a');
  anchor.href = URL.createObjectURL(blob);
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(()=>URL.revokeObjectURL(anchor.href),60000);
}

function canShareVideo(blob, name) {
  if (!isIOS || typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') return false;
  try { return navigator.canShare({files:[new File([blob], name, {type:'video/mp4'})]}); } catch { return false; }
}

// iOS Safari 保存到相册只能经系统保存面板（网页无法静默写入相册，share 也需要用户手势）。
function openSaveDialog(hint = '') {
  byId('save-dialog-name').textContent = pendingSave?.name || '';
  const tip = byId('save-dialog-hint');
  tip.textContent = hint;
  tip.hidden = !hint;
  const dialog = byId('save-dialog');
  if (!dialog.open) dialog.showModal();
}

function closeSaveDialog(keepPending = false) {
  const dialog = byId('save-dialog');
  if (dialog.open) dialog.close();
  if (!keepPending) pendingSave = null;
}

async function finishAfterSave(message = '', keepPending = false) {
  await cache.finish();
  task = null;
  source.value = '';
  refreshLink();
  render('idle');
  if (!keepPending) pendingSave = null;
  await history();
  if (message) notice(message, true);
}

async function save() {
  render('saving');
  const blob = await cache.video();
  const name = fileName(task);
  if (canShareVideo(blob, name)) {
    pendingSave = {blob, name};
    // 进度条刚走完立刻调起系统保存面板，尽量落在本次点击的手势有效期内，直接弹出无需再点
    try {
      await navigator.share({files:[new File([blob], name, {type:'video/mp4'})]});
    } catch (error) {
      if (error?.name === 'AbortError') {
        await finishAfterSave('已取消保存，可重新下载。');
        return;
      }
      // 系统判断手势已过期：自动弹出保存弹窗，点一次即可打开系统面板
      await finishAfterSave('', true);
      openSaveDialog('系统需要一次点击确认，点击“打开系统保存面板”后选择「存储视频」。');
      return;
    }
    await finishAfterSave('已打开系统保存界面，选择「存储视频」即可保存到相册。');
    return;
  }
  saveAsFile(blob, name);
  await finishAfterSave('视频已交给浏览器保存，请查看浏览器的下载记录。');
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

form.onsubmit = event => {
  event.preventDefault();
  if (state !== 'idle' || !cache) return;
  const ref = parseShare(source.value);
  if (!ref) {
    source.setAttribute('aria-invalid','true');
    source.focus();
    return notice('请粘贴有效的抖音、B站或快手视频分享链接。');
  }
  closeSaveDialog();
  task = {...ref,bytes:0,preference:quality.value};
  source.value = ref.url;
  refreshLink();
  download();
};

byId('save-share-btn').onclick = async () => {
  if (!pendingSave) return closeSaveDialog();
  byId('save-dialog-hint').hidden = true;
  try {
    await navigator.share({files:[new File([pendingSave.blob], pendingSave.name, {type:'video/mp4'})]});
  } catch (error) {
    if (error?.name !== 'AbortError') {
      const tip = byId('save-dialog-hint');
      tip.textContent = '无法打开系统保存面板，请点击“下载到文件”保存。';
      tip.hidden = false;
    }
    return;
  }
  closeSaveDialog();
  notice('已打开系统保存界面，选择「存储视频」即可保存到相册。', true);
};
byId('save-file-btn').onclick = () => {
  if (pendingSave) saveAsFile(pendingSave.blob, pendingSave.name);
  closeSaveDialog();
  notice('已开始下载到文件，请查看浏览器的下载记录。', true);
};
byId('close-save').onclick = () => {
  closeSaveDialog();
  notice('已取消保存，可重新下载。');
};
byId('save-dialog').oncancel = () => {
  pendingSave = null;
  notice('已取消保存，可重新下载。');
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
for (const input of form.querySelectorAll('input[name=quality]')) {
  input.addEventListener('change', () => savePreference(quality.value));
}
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

const newTabId = () => typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2);

function loadTabId() {
  try {
    let id = sessionStorage.getItem('download-tab-id');
    if (!id) { id = newTabId(); sessionStorage.setItem('download-tab-id', id); }
    return id;
  } catch { return newTabId(); }
}

async function init() {
  const preference = loadPreference();
  if (['720p','1080p','original'].includes(preference)) quality.value = preference;
  if (!navigator.locks) throw new Error('需要安全的浏览环境');
  let tabId = loadTabId();
  const hold = async () => {
    notice();
    byId('controls').disabled = false;
    cache = await openCache(tabId);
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
  // 每个标签独立下载：锁按标签 ID 命名，标签间互不阻塞；仅用于识别“复制标签”带来的重复 ID，冲突时换新 ID。
  for (;;) {
    let acquired = false;
    await navigator.locks.request('download-tab-' + tabId,{ifAvailable:true},async lock => {
      if (!lock) return;
      acquired = true;
      await hold();
    });
    if (acquired) return;
    tabId = newTabId();
    try { sessionStorage.setItem('download-tab-id', tabId); } catch {}
  }
}
fetch('/api/config').then(r=>r.ok?r.json():null).then(cfg=>{
  if (Number.isInteger(cfg?.maxFileMB)) { maxFileMB = cfg.maxFileMB; byId('max-file-mb').textContent = cfg.maxFileMB; }
}).catch(()=>{});
// 清理旧版本注册过的 Service Worker（现已统一使用页面内进度 + 浏览器保存）
if ('serviceWorker' in navigator) navigator.serviceWorker.getRegistrations?.().then(list => list.forEach(reg => reg.unregister())).catch(()=>{});
window.addEventListener('pageshow',event=>{ if (event.persisted) location.reload(); });
init().catch(()=>notice('浏览器无法使用本地缓存，请允许此网站存储数据后刷新。'));
