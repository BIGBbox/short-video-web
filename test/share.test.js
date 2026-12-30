import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseShare, fileName, validatePart} from '../public/share.js';

test('only the work link is kept from copied text, including Chinese punctuation', () => {
  assert.deepEqual(parseShare('分享给你 https://v.douyin.com/jhdx80rIKdQ/?from=copy。点击打开抖音'),
    {site:'抖音', url:'https://v.douyin.com/jhdx80rIKdQ/'});
  assert.equal(parseShare('看这里！https://v.kuaishou.com/f/X-8dHF9SInRxs1WN，快手').url, 'https://v.kuaishou.com/f/X-8dHF9SInRxs1WN');
  assert.equal(parseShare('复制 b23.tv/Example。').site, 'B站');
  assert.equal(parseShare('https://www.kuaishou.com/short-video/3xb2p974yf35c2k').site, '快手');
});

test('normalizes IDs without rounding, retaining only the Bilibili page selection', () => {
  assert.equal(parseShare('https://www.douyin.com/?modal_id=7723151388767770982').url, parseShare('7723151388767770982').url);
  assert.equal(parseShare('https://m.bilibili.com/video/BV1qo2LzGE4X?spm_id_from=abc&p=2').url, 'https://www.bilibili.com/video/BV1qo2LzGE4X?p=2');
  assert.equal(parseShare('av1234').url,'https://www.bilibili.com/video/av1234');
});

test('does not accept unrelated destinations, playlists or malformed page selectors', () => {
  for (const value of ['', 'https://v.douyin.com.example.org/v/', 'https://example.org/https://b23.tv/test', 'https://b23.tv@other.org/abc','https://b23.tv:8080/abc', 'https://www.bilibili.com/video/av42?p=0','https://www.kuaishou.com/profile/example']) assert.equal(parseShare(value),null,value);
});

test('file names omit unsafe characters and retain a six character identifier', () => {
  assert.equal(fileName({author:'A:B', title:'电影 / 推荐?', id:'123456789'}),'AB_电影 推荐_456789.mp4');
});

test('only appends chunks from the same representation and contiguous range', () => {
  const task = {bytes:12,version:'one',size:40};
  assert.doesNotThrow(()=>validatePart(task,{start:12,version:'one',size:40}));
  for (const change of [{start:0},{size:41},{version:'two'}]) assert.throws(()=>validatePart(task,{start:12,version:'one',size:40,...change}));
});
