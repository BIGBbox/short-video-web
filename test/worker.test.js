import {test} from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker.js';

const endpoint = 'https://example.org/api/download';
const granted = {DOWNLOAD_LIMIT:{limit:async()=>({success:true})}};
function post(text, offset=0, extra={}, env=granted) {
  return worker.fetch(new Request(endpoint,{method:'POST',headers:{'content-type':'application/json', ...extra},body:JSON.stringify({text,quality:'720p',offset})}),env);
}
const info = r=>JSON.parse(decodeURIComponent(r.headers.get('x-video')));
const mp4 = (first=0)=>new Response('0123456789'.slice(first),{status:206,headers:{'Content-Type':'video/mp4','Content-Range':`bytes ${first}-9/10`,'Content-length':String(10-first),'Set-Cookie':'example=ignored'}});
const redirect = location=>new Response(null,{status:302,headers:{location}});
const dyID='7723151388767770982';
const dyPage=item=>new Response(`<script>window._ROUTER_DATA = ${JSON.stringify({loaderData:{a:null,b:{videoInfoRes:{item_list:[{aweme_id:dyID,...item}]}}}})};</script>`);

test('rejects invalid inputs, origins and excessive requests before contacting a source',async t=>{
  const network=t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected fetch')});
  assert.equal((await post('https://example.org/test')).status,400);
  assert.equal((await post('av23',-2)).status,400);
  assert.equal((await post('av23',0,{origin:'https://other.org'})).status,403);
  assert.equal((await post('av23',0,{}, {DOWNLOAD_LIMIT:{limit:async()=>({success:false})}})).status,429);
  assert.equal(network.mock.callCount(),0);
});

test('Bilibili resolves the requested page and streams the exact remaining bytes without forwarding cookies',async t=>{
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    const u=new URL(url);
    if(u.hostname==='api.bilibili.com')assert.match(new Headers(options.headers).get('cookie') ?? '', /^buvid3=[\w-]+infoc$/);
    if(u.pathname==='/x/web-interface/view')return Response.json({code:0,data:{bvid:'BV1qo2LzGE4X',title:'Title',owner:{name:'发布者'},pages:[{cid:1},{cid:2,part:'第二集'}]}});
    if(u.pathname==='/x/player/playurl'){
      assert.equal(u.searchParams.get('cid'),'2');
      return Response.json({code:0,data:{quality:64,durl:[{url:'https://other.edge.mountaintoys.cn/a.mp4',backup_url:['https://cdn.bilivideo.com/a.mp4']}]}});
    }
    assert.equal(u.hostname,'cdn.bilivideo.com');
    assert.match(new Headers(options.headers).get('user-agent') ?? '', /Mozilla\/5\.0/);
    assert.equal(new Headers(options.headers).get('referer'),'https://www.bilibili.com/');
    assert.match(new Headers(options.headers).get('cookie') ?? '', /^buvid3=[\w-]+infoc$/);
    assert.equal(new Headers(options.headers).get('range'),'bytes=4-');
    return mp4(4);
  });
  const r=await post('https://www.bilibili.com/video/BV1qo2LzGE4X?p=2',4);
  assert.equal(r.status,200);
  assert.equal(await r.text(),'456789');
  assert.equal(r.headers.get('set-cookie'),null);
  assert.equal(info(r).start,4);
  assert.equal(info(r).size,10);
  assert.equal(info(r).author,'发布者');
  assert.match(info(r).title,/第二集/);
  assert.equal(info(r).quality,'720P');
});

test('relay proxies Bilibili metadata APIs while video CDN streams directly from Cloudflare',async t=>{
  const viaRelay=[], direct=[];
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    const target=new URL(url);
    if(target.hostname==='relay.example.org'){
      assert.equal(options.headers['X-Relay-Token'],'relay-secret-0123456789');
      const real=new URL(target.searchParams.get('url'));
      viaRelay.push(real.hostname+real.pathname);
      if(real.pathname==='/x/web-interface/view')
        return Response.json({code:0,data:{bvid:'BV1qo2LzGE4X',title:'T',owner:{name:'A'},cid:1}});
      if(real.pathname==='/x/player/playurl')
        return Response.json({code:0,data:{quality:64,durl:[{url:'https://cdn.bilivideo.com/a.mp4'}]}});
      throw Error('unexpected relay target '+real.href);
    }
    direct.push(target.hostname+target.pathname);
    assert.equal(target.hostname,'cdn.bilivideo.com');
    assert.equal(options.headers['X-Relay-Token'],undefined);
    assert.equal(new Headers(options.headers).get('range'),'bytes=0-');
    return mp4(0);
  });
  const env={...granted,BILI_RELAY:'https://relay.example.org/',BILI_RELAY_TOKEN:'relay-secret-0123456789'};
  const r=await post('BV1qo2LzGE4X',0,{},env);
  assert.equal(r.status,200);
  assert.equal(await r.text(),'0123456789');
  assert.deepEqual(viaRelay,['api.bilibili.com/x/web-interface/view','api.bilibili.com/x/player/playurl']);
  assert.deepEqual(direct,['cdn.bilivideo.com/a.mp4']);
});

test('resolves Bilibili short links directly from Cloudflare and uses relay only for metadata APIs',async t=>{
  const calls=[];
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    const target=new URL(url);
    calls.push(target.hostname+target.pathname+(target.searchParams.get('url')?('->'+new URL(target.searchParams.get('url')).pathname):''));
    if(target.hostname==='b23.tv'){
      assert.equal(options.headers['X-Relay-Token'],undefined);
      return new Response(null,{status:302,headers:{location:'https://www.bilibili.com/video/BV1qo2LzGE4X'}});
    }
    if(target.hostname==='relay.example.org'){
      const real=new URL(target.searchParams.get('url'));
      if(real.pathname==='/x/web-interface/view')
        return Response.json({code:0,data:{bvid:'BV1qo2LzGE4X',title:'T',owner:{name:'A'},cid:1}});
      if(real.pathname==='/x/player/playurl')
        return Response.json({code:0,data:{quality:64,durl:[{url:'https://cdn.bilivideo.com/a.mp4'}]}});
      throw Error('unexpected relay target '+real.href);
    }
    assert.equal(target.hostname,'cdn.bilivideo.com');
    return mp4(0);
  });
  const env={...granted,BILI_RELAY:'https://relay.example.org/',BILI_RELAY_TOKEN:'relay-secret-0123456789'};
  const r=await post('https://b23.tv/BV1qo2LzGE4X',0,{},env);
  assert.equal(r.status,200);
  assert.equal(await r.text(),'0123456789');
  assert.deepEqual(calls,[
    'b23.tv/BV1qo2LzGE4X',
    'relay.example.org/->/x/web-interface/view',
    'relay.example.org/->/x/player/playurl',
    'cdn.bilivideo.com/a.mp4'
  ]);
});

test('falls back to the relay for Bilibili media when direct CDN access is blocked',async t=>{
  let relayed=false, directHits=0;
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    const target=new URL(url);
    if(target.hostname==='relay.example.org'){
      const real=new URL(target.searchParams.get('url'));
      if(real.hostname==='cdn.bilivideo.com'){ relayed=true; return mp4(0); }
      if(real.pathname==='/x/web-interface/view')
        return Response.json({code:0,data:{bvid:'BV1qo2LzGE4X',title:'T',owner:{name:'A'},cid:1}});
      if(real.pathname==='/x/player/playurl')
        return Response.json({code:0,data:{quality:64,durl:[{url:'https://cdn.bilivideo.com/a.mp4'}]}});
    }
    if(target.hostname==='cdn.bilivideo.com'){ directHits++; return new Response('blocked',{status:412}); }
    throw Error('unexpected '+target.href);
  });
  const env={...granted,BILI_RELAY:'https://relay.example.org/',BILI_RELAY_TOKEN:'relay-secret-0123456789'};
  const r=await post('BV1qo2LzGE4X',0,{},env);
  assert.equal(r.status,200);
  assert.equal(await r.text(),'0123456789');
  assert.equal(directHits,1);
  assert.equal(relayed,true);
});

test('reports relay authentication failure clearly',async t=>{
  t.mock.method(globalThis,'fetch',async()=>new Response('Unauthorized',{status:401}));
  const env={...granted,BILI_RELAY:'https://relay.example.org/',BILI_RELAY_TOKEN:'wrong'};
  const r=await post('BV1qo2LzGE4X',0,{},env);
  assert.equal(r.status,502);
  assert.match((await r.json()).error,/转发代理/);
});

test('ignores invalid BILI_RELAY settings and falls back to direct requests',async t=>{
  const hosts=[];
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    hosts.push(new URL(url).hostname);
    if(options.headers.Range==='bytes=0-')return mp4(0);
    return new Response('x');
  });
  const env={...granted,BILI_RELAY:'not a url'};
  await post('BV1qo2LzGE4X',0,{},env);
  assert.equal(hosts[0],'api.bilibili.com');
});

test('resolves a Douyin short link and switches to the watermark-free play stream',async t=>{
  t.mock.method(globalThis,'fetch',async url=>{
    const u=new URL(url);
    if(u.hostname==='v.douyin.com')return redirect(`https://www.iesdouyin.com/share/video/${dyID}/`);
    if(u.hostname==='www.iesdouyin.com')return dyPage({desc:'标题 } { "',author:{nickname:'作者'},video:{play_addr:{url_list:['https://aweme.snssdk.com/aweme/v1/playwm/?video_id=ab']}}});
    if(u.hostname==='aweme.snssdk.com'){
      assert.equal(u.pathname,'/aweme/v1/play/');
      return redirect('https://abc.ctydoh.cn/example.mp4');
    }
    return mp4();
  });
  const r=await post('https://v.douyin.com/jhdx80rIKdQ/');
  assert.equal(r.status,200);
  assert.equal(info(r).id,dyID);
  assert.equal(info(r).title,'标题 } { "');
});

test('falls back to the watermarked Douyin stream when the watermark-free play URL is unavailable',async t=>{
  const seen=[];
  t.mock.method(globalThis,'fetch',async url=>{
    const u=new URL(url);
    if(u.hostname==='www.iesdouyin.com')return dyPage({video:{play_addr:{url_list:['https://aweme.snssdk.com/aweme/v1/playwm/?video_id=ab&ratio=720p']}}});
    if(u.hostname==='aweme.snssdk.com'){
      seen.push(u.pathname);
      if(u.pathname==='/aweme/v1/play/')return new Response('blocked',{status:412});
      return redirect('https://v3-dy-o.zjcdn.com/fallback.mp4');
    }
    return mp4(0);
  });
  const r=await post(dyID);
  assert.equal(r.status,200);
  assert.equal(await r.text(),'0123456789');
  assert.deepEqual(seen,['/aweme/v1/play/','/aweme/v1/playwm/']);
});

test('Kuaishou nested share data selects video, not a cover',async t=>{
  t.mock.method(globalThis,'fetch', async url=>{
    if(new URL(url).hostname==='v.m.chenzhongtech.com')return new Response(`<script>window.INIT_STATE = ${JSON.stringify({data:JSON.stringify({photoId:'5212635276333585882',photoType:'VIDEO',caption:'...',width:720,height:1280,mainMvUrls:[{url:'//txmov2.a.kwimgs.com/file.mp4'}]})})};</script>`);
    assert.equal(new URL(url).hostname,'txmov2.a.kwimgs.com');
    return mp4();
  });
  const r=await post('https://www.kuaishou.com/short-video/3xb2p974yf35c2k');
  assert.equal(r.status,200);
  assert.equal(info(r).quality,'720P');
  assert.equal(info(r).title,'快手视频');
});

test('rejects private work, disabled downloads, albums and platform blocks',async t=>{
  const net=t.mock.method(globalThis,'fetch');
  for(const item of [{status:{is_private:1}},{video_control:{allow_download:false}},{images:[{}]}]){
    net.mock.mockImplementation(async()=>dyPage({...item,video:{play_addr:{url_list:['https://cdn.douyinvod.com/test']}}}));
    assert.equal((await post(dyID)).status,422);
  }
  net.mock.mockImplementation(async()=>new Response('',{status:412}));
  assert.match((await (await post('av123')).json()).error,/限制|验证/);
  assert.equal(net.mock.callCount(),4);
});

test('does not follow redirects outside the platform or return a mismatched stream',async t=>{
  const net=t.mock.method(globalThis,'fetch',async()=>redirect('https://example.org/video/1'));
  assert.notEqual((await post('https://b23.tv/Example')).status,200);
  assert.equal(net.mock.callCount(),1);
  net.mock.mockImplementation(async url=>new URL(url).hostname==='www.iesdouyin.com'?dyPage({video:{play_addr:{url_list:['https://cdn.douyinvod.com/test']}}}):mp4(0));
  assert.equal((await post(dyID,4)).status,409);
});

test('exposes configured MAX_FILE_MB via /api/config with a 512 MB default', async () => {
  const config = async env => (await worker.fetch(new Request('https://example.org/api/config'), env)).json();
  assert.deepEqual(await config(granted), {maxFileMB: 512});
  assert.deepEqual(await config({...granted, MAX_FILE_MB: '2048'}), {maxFileMB: 2048});
  for (const bad of ['0', '-5', 'abc', '1.5', '99999', '']) assert.deepEqual(await config({...granted, MAX_FILE_MB: bad}), {maxFileMB: 512}, bad);
  const post = await worker.fetch(new Request('https://example.org/api/config', {method: 'POST'}), granted);
  assert.equal(post.status, 405);
});

test('enforces MAX_FILE_MB on download size and reports the configured limit', async t => {
  const total = 600 * 1024 * 1024;
  t.mock.method(globalThis, 'fetch', async url => {
    const u = new URL(url);
    if (u.pathname === '/x/web-interface/view') return Response.json({code:0,data:{bvid:'BV1qo2LzGE4X',title:'T',owner:{name:'A'},cid:1}});
    if (u.pathname === '/x/player/playurl') return Response.json({code:0,data:{quality:64,durl:[{url:'https://cdn.bilivideo.com/a.mp4'}]}});
    return new Response('0123456789', {status: 206, headers: {
      'Content-Type': 'video/mp4', 'Content-Range': `bytes 0-${total - 1}/${total}`, 'Content-Length': '10'
    }});
  });
  const tooBig = await post('BV1qo2LzGE4X');
  assert.equal(tooBig.status, 413);
  assert.match((await tooBig.json()).error, /512 MB/);

  const raised = await post('BV1qo2LzGE4X', 0, {}, {...granted, MAX_FILE_MB: '1024'});
  assert.equal(raised.status, 200);
  assert.equal(info(raised).size, total);
  await raised.body.cancel();

  const lowered = await post('BV1qo2LzGE4X', 0, {}, {...granted, MAX_FILE_MB: '300'});
  assert.equal(lowered.status, 413);
  assert.match((await lowered.json()).error, /300 MB/);
});

test('validates resume offset against the configured limit', async t => {
  const r = await post('BV1qo2LzGE4X', 4 * 1024 * 1024, {}, {...granted, MAX_FILE_MB: '4'});
  assert.equal(r.status, 400);
});

test('serves native GET downloads for mobile with Content-Length', async t => {
  const net = t.mock.method(globalThis, 'fetch', async url => {
    const u = new URL(url);
    if (u.pathname === '/x/web-interface/view') return Response.json({code:0,data:{bvid:'BV1qo2LzGE4X',title:'T',owner:{name:'A'},cid:1}});
    if (u.pathname === '/x/player/playurl') return Response.json({code:0,data:{quality:64,durl:[{url:'https://cdn.bilivideo.com/a.mp4'}]}});
    assert.equal(u.hostname, 'cdn.bilivideo.com');
    return mp4(0);
  });
  const r = await worker.fetch(new Request('https://example.org/api/download?text=BV1qo2LzGE4X&quality=720p', {headers:{'sec-fetch-site':'same-origin'}}), granted);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'video/mp4');
  assert.equal(r.headers.get('content-length'), '10');
  assert.match(r.headers.get('content-disposition'), /^attachment;/);
  assert.equal(info(r).site, 'B站');
  assert.equal(await r.text(), '0123456789');
  assert.equal(net.mock.callCount(), 3);
  const bad = await worker.fetch(new Request('https://example.org/api/download?text=not-a-link'), granted);
  assert.equal(bad.status, 400);
  const wrongMethod = await worker.fetch(new Request('https://example.org/api/download', {method:'PUT'}), granted);
  assert.equal(wrongMethod.status, 405);
});

test('resolves link metadata for mobile preflight without opening the media stream', async t => {
  const net = t.mock.method(globalThis, 'fetch', async url => {
    const u = new URL(url);
    if (u.pathname === '/x/web-interface/view') return Response.json({code:0,data:{bvid:'BV1qo2LzGE4X',title:'T',owner:{name:'A'},cid:1}});
    if (u.pathname === '/x/player/playurl') return Response.json({code:0,data:{quality:64,durl:[{url:'https://cdn.bilivideo.com/a.mp4'}]}});
    throw Error('media must not be opened during resolve: ' + u.href);
  });
  const resolveReq = body => new Request('https://example.org/api/resolve', {method:'POST', headers:{'content-type':'application/json','origin':'https://example.org'}, body:JSON.stringify(body)});
  const r = await worker.fetch(resolveReq({text:'BV1qo2LzGE4X', quality:'720p'}), granted);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), {site:'B站', title:'T', author:'A', quality:'720P', id:'BV1qo2LzGE4X'});
  assert.equal(net.mock.callCount(), 2);
  assert.equal((await worker.fetch(resolveReq({text:'nope'}), granted)).status, 400);
  assert.equal((await worker.fetch(resolveReq({text:'BV1qo2LzGE4X', quality:'4k'}), granted)).status, 400);
  const cross = await worker.fetch(new Request('https://example.org/api/resolve', {method:'POST', headers:{'content-type':'application/json','origin':'https://other.org'}, body:'{}'}), granted);
  assert.equal(cross.status, 403);
});

test('resolve returns the Kuaishou CDN direct url and rejects foreign hosts', async t => {
  const kuaishouPage = url => new Response(`<script>window.INIT_STATE = ${JSON.stringify({data:JSON.stringify({photoId:'5212635276333585882',photoType:'VIDEO',caption:'标题',userName:'作者',mainMvUrls:[{url}]})})};</script>`);
  const net = t.mock.method(globalThis, 'fetch', async url => {
    if (new URL(url).hostname === 'v.m.chenzhongtech.com') return kuaishouPage('//txmov2.a.kwimgs.com/file.mp4');
    throw Error('unexpected ' + url);
  });
  const req = text => new Request('https://example.org/api/resolve', {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({text, quality:'720p'})});
  const k = await worker.fetch(req('https://www.kuaishou.com/short-video/3xb2p974yf35c2k'), granted);
  assert.equal(k.status, 200);
  const body = await k.json();
  assert.equal(body.site, '快手');
  assert.equal(body.id, '3xb2p974yf35c2k');
  assert.equal(body.directUrl, 'https://txmov2.a.kwimgs.com/file.mp4');
  assert.equal(net.mock.callCount(), 1);

  net.mock.mockImplementation(async () => kuaishouPage('https://evil.example/x.mp4'));
  const bad = await worker.fetch(req('https://www.kuaishou.com/short-video/3xb2p974yf35c2k'), granted);
  assert.equal(bad.status, 422);
  assert.match((await bad.json()).error, /不支持的地址/);
});

test('resolve follows Douyin play redirects and exposes the final CDN direct url', async t => {
  const net = t.mock.method(globalThis, 'fetch', async (url, options) => {
    const u = new URL(url);
    if (u.hostname === 'www.iesdouyin.com') return dyPage({desc:'标题',author:{nickname:'作者'},video:{play_addr:{url_list:['https://aweme.snssdk.com/aweme/v1/playwm/?video_id=ab&ratio=720p']}}});
    if (u.hostname === 'aweme.snssdk.com') {
      assert.equal(u.pathname, '/aweme/v1/play/');
      return redirect('https://v95-hzyy-thr-daily-colda.douyinvod.com/abc/video.mp4');
    }
    assert.equal(u.hostname, 'v95-hzyy-thr-daily-colda.douyinvod.com');
    assert.equal(new Headers(options.headers).get('range'), 'bytes=0-0');
    const r = mp4(0);
    Object.defineProperty(r, 'url', {value: u.href});
    return r;
  });
  const r = await worker.fetch(new Request('https://example.org/api/resolve', {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({text:dyID, quality:'720p'})}), granted);
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.site, '抖音');
  assert.equal(body.directUrl, 'https://v95-hzyy-thr-daily-colda.douyinvod.com/abc/video.mp4');
  assert.equal(net.mock.callCount(), 3);
});

test('redirects the legacy domain to the new domain with 301', async () => {
  const r = await worker.fetch(new Request('https://short-video-download.dins.uk/path?a=1'), granted);
  assert.equal(r.status, 301);
  assert.equal(r.headers.get('location'), 'https://vd.dins.uk/path?a=1');
});

test('resolve still succeeds without directUrl when the Douyin CDN probe fails', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    const u = new URL(url);
    if (u.hostname === 'www.iesdouyin.com') return dyPage({desc:'标题',author:{nickname:'作者'},video:{play_addr:{url_list:['https://aweme.snssdk.com/aweme/v1/playwm/?video_id=ab&ratio=720p']}}});
    if (u.hostname === 'aweme.snssdk.com') return redirect('https://v95-hzyy-thr-daily-colda.douyinvod.com/abc/video.mp4');
    return new Response('blocked', {status: 403});
  });
  const r = await worker.fetch(new Request('https://example.org/api/resolve', {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({text:dyID, quality:'720p'})}), granted);
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.site, '抖音');
  assert.equal(body.directUrl, undefined);
});
