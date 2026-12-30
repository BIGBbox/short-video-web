const origin = new URL(process.argv[2]);
for (const text of process.argv.slice(3)) {
  const r = await fetch(new URL('/api/download',origin), {
    method:'POST',headers:{'Content-Type':'application/json', Origin:origin.origin},
    body:JSON.stringify({text}), signal:AbortSignal.timeout(40000)
  });
  if (!r.ok) {
    console.log(text, r.status, (await r.text()).slice(0,180));
    process.exitCode = 1;
    continue;
  }
  const {site,quality,size} = JSON.parse(decodeURIComponent(r.headers.get('X-Video')));
  const reader = r.body.getReader();
  const {value} = await reader.read();
  const box = Buffer.from(value).subarray(4,8).toString();
  console.log(site,r.status,quality,size,box);
  if (box !== 'ftyp') process.exitCode = 1;
  await reader.cancel();
}
