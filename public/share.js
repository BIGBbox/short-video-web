const work = (site, url) => ({site, url});
const douyin = id => work('抖音', `https://www.douyin.com/video/${id}`);
const bili = (id, page = '1') => /^[1-9]\d{0,3}$/.test(page)
  ? work('B站', `https://www.bilibili.com/video/${id}${page === '1' ? '' : '?p=' + page}`) : null;
const biliID = /^(?:BV[a-zA-Z0-9]{10}|av[1-9]\d{0,18})$/;
const dyID = /^\d{16,20}$/;

export function parseShare(text) {
  if (typeof text !== 'string' || text.length > 4096) return null;
  text = text.trim();
  if (dyID.test(text)) return douyin(text);
  if (biliID.test(text)) return bili(text);
  const match = text.match(/(?:https?:\/\/|\b(?:[\w.-]+\.)?(?:douyin\.com|iesdouyin\.com|kuaishou\.com|chenzhongtech\.com|bilibili\.com|b23\.tv|bili2233\.cn)\/)[\x21-\x7e]+/i);
  if (!match) return null;
  const raw = match[0].replace(/[.,!;:)'"\]>]+$/, '');
  if (raw.includes('\\') || !URL.canParse(/^https?:/i.test(raw) ? raw : 'https://' + raw)) return null;
  const url = new URL(/^https?:/i.test(raw) ? raw : 'https://' + raw);
  if (url.username || url.password || url.port) return null;
  const {hostname: host, pathname: path, searchParams: params} = url;
  const shortPath = /^\/(?:f\/)?[\w-]{2,96}\/?$/;
  if (host === 'v.douyin.com' && shortPath.test(path)) return work('抖音', 'https://' + host + path);
  if (/^(?:www\.|m\.)?(?:ies)?douyin\.com$/.test(host)) {
    const id = path.match(/^\/(?:share\/)?video\/(\d+)\/?$/)?.[1] ?? params.get('modal_id');
    if (dyID.test(id)) return douyin(id);
  }
  if (/^(?:www\.|m\.)?bilibili\.com$/.test(host)) {
    const id = path.match(/^\/video\/(\w+)\/?$/)?.[1];
    if (biliID.test(id)) return bili(id, params.get('p') ?? '1');
  }
  if (['b23.tv','bili2233.cn'].includes(host) && shortPath.test(path)) return work('B站', 'https://' + host + path);
  if (/^(?:(?:www|v|m)\.)?kuaishou\.com$/.test(host) || host === 'v.m.chenzhongtech.com') {
    const id = path.match(/^\/(?:short-video|fw\/photo|photo)\/([\w-]{3,64})\/?$/)?.[1];
    if (id) return work('快手', 'https://www.kuaishou.com/short-video/' + id);
    if (host === 'v.kuaishou.com' && shortPath.test(path)) return work('快手', 'https://' + host + path);
  }
  return null;
}

export function fileName({author, title, id}) {
  const safe = (s, n) => Array.from(String(s).replace(/[\\/:*?"<>|\u0000-\u001f\u202a-\u202e]/g, '').replace(/\s+/g, ' ').trim()).slice(0, n).join('');
  return `${safe(author, 20) || '用户'}_${safe(title, 30) || '未命名'}_${safe(id, 32).slice(-6)}.mp4`;
}

export function validatePart(task, next) {
  if (task.bytes !== next.start || (task.bytes && (task.version !== next.version || task.size !== next.size))) {
    throw new Error('视频源已变化，无法续传。请取消后重新下载。');
  }
}
