// Compile-time check that every sandbox global in src/host.d.ts can be used the way the docs describe.
// Never executed: it only has to type-check (the SDK's tests run tsc over src and examples).
export async function useEveryGlobal(): Promise<string> {
  const res = await http.request({ url: 'https://fixture.example.invalid/a', method: 'POST', headers: { Accept: 'text/html' }, body: 'x' });
  const doc = await html.parse(res.body);
  const first = (await doc.select('a'))[0];
  const href: string | null = first ? await first.attr('href') : null;
  const text: string = first ? await first.text() : '';
  const inner: string = first ? await first.html() : '';
  const hash: string = await crypto.sha256Hex(text);
  const md5: string = await crypto.md5Hex(text);
  const b64: string = await crypto.base64Encode(inner);
  const back: string = await crypto.base64Decode(b64);
  const saved: string | null = await storage.get('k');
  await storage.set('k', hash + md5 + back);
  await storage.remove('k');
  await log.write('info', `${res.status} ${res.url} ${Object.keys(res.headers).length} ${href ?? ''} ${saved ?? ''}`);
  return res.headers['content-type']?.[0] ?? '';
}
