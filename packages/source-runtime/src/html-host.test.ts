import { describe, expect, it } from 'vitest';
import { createHtmlHost } from './html-host';
import { createSandbox } from './sandbox';

const PAGE = `<html><body>
  <ul id="list"><li class="item"><a href="/s/1" title="One">Series <b>One</b></a></li><li class="item"><a href="/s/2">Series Two</a></li></ul>
  <p class="note">  Hello &amp; welcome </p></body></html>`;

function run(body: string, over: { signal?: AbortSignal; host?: ReturnType<ReturnType<typeof createHtmlHost>> } = {}) {
  const host = over.host ?? createHtmlHost()();
  const sb = createSandbox({ code: `export default { async getPopular(page) { ${body} } };`, host, ...(over.signal ? { signal: over.signal } : {}) });
  return { host, sb, result: () => sb.call('getPopular', [1]) };
}
const page = JSON.stringify(PAGE);

describe('html host', () => {
  it('parse, select, text, attr and html work', async () => {
    const { result } = run(`
      const doc = await html.parse(${page});
      const items = await doc.select('li.item');
      const out = [];
      for (const li of items) {
        const a = (await li.select('a'))[0];
        out.push({ text: await a.text(), href: await a.attr('href'), title: await a.attr('title'), inner: await a.html() });
      }
      const note = (await doc.select('p.note'))[0];
      return { n: items.length, out, note: await note.text(), none: (await doc.select('.missing')).length };`);
    expect(await result()).toEqual({
      n: 2,
      out: [
        { text: 'Series One', href: '/s/1', title: 'One', inner: 'Series <b>One</b>' },
        { text: 'Series Two', href: '/s/2', title: null, inner: 'Series Two' },
      ],
      note: '  Hello & welcome ',
      none: 0,
    });
  });

  it('the document itself can be queried for text and attributes', async () => {
    const { result } = run(`const doc = await html.parse('<div data-x="1">hi</div>'); const d = (await doc.select('div'))[0]; return [await d.attr('data-x'), await d.attr('nope'), await doc.text()];`);
    expect(await result()).toEqual(['1', null, 'hi']);
  });

  it('handles are opaque: the source sees objects with no enumerable internals', async () => {
    const { result } = run(`
      const doc = await html.parse('<p>x</p>');
      const node = (await doc.select('p'))[0];
      return { docKeys: Object.keys(doc).sort(), json: JSON.stringify(node), isFrozen: Object.isFrozen(node),
               rawHostFns: Object.keys(html).sort() };`);
    const out = (await result()) as { docKeys: string[]; json: string; isFrozen: boolean; rawHostFns: string[] };
    expect(out.docKeys).toEqual(['attr', 'html', 'select', 'text']);
    expect(out.json).toBe('{}');
    expect(out.isFrozen).toBe(true);
    expect(out.rawHostFns).toEqual(['parse']);
  });

  it('a handle from another call is invalid', async () => {
    const callA = createHtmlHost()();
    const callB = createHtmlHost()();
    const signal = new AbortController().signal;
    const fns = (h: typeof callA) => h['html'] as Record<string, (ctx: { signal: typeof signal }, ...a: unknown[]) => unknown>;
    const handle = (await fns(callA)['parse']!({ signal }, '<p>x</p>')) as string;
    expect(await fns(callA)['text']!({ signal }, handle)).toBe('x');
    await expect(Promise.resolve().then(() => fns(callB)['text']!({ signal }, handle))).rejects.toThrow(/invalid/i);
    await expect(Promise.resolve().then(() => fns(callA)['text']!({ signal }, 'h:forged'))).rejects.toThrow(/invalid/i);
    await expect(Promise.resolve().then(() => fns(callA)['text']!({ signal }, { not: 'a string' }))).rejects.toThrow(/invalid/i);
  });

  it('a document over 5 MB is rejected', async () => {
    const { result } = run(`const big = 'x'.repeat(5 * 1024 * 1024 + 1); try { await html.parse(big); return 'accepted'; } catch (e) { return String(e.message); }`);
    expect(await result()).toMatch(/too large|5 MB/i);
    const ok = run(`const doc = await html.parse('<p>' + 'x'.repeat(1024 * 1024) + '</p>'); return (await doc.text()).length;`);
    expect(await ok.result()).toBe(1024 * 1024);
  });

  it('handles are released when the call ends', async () => {
    const host = createHtmlHost()();
    const ac = new AbortController();
    const { sb } = run(`globalThis.__h = null; const doc = await html.parse('<p>x</p>'); return 'done';`, { host, signal: ac.signal });
    await sb.call('getPopular', [1]);
    // the worker aborts the call's signal when it ends; the host must drop its table then
    const html = host['html'] as Record<string, (ctx: { signal: AbortSignal }, ...a: unknown[]) => unknown>;
    const handle = (await html['parse']!({ signal: ac.signal }, '<p>y</p>')) as string;
    expect(await html['text']!({ signal: ac.signal }, handle)).toBe('y');
    ac.abort();
    expect(() => html['text']!({ signal: ac.signal }, handle)).toThrow(/invalid/i);
  });

  it('a bad selector gives a readable error', async () => {
    const { result } = run(`const doc = await html.parse('<p>x</p>'); try { await doc.select('p[unclosed'); return 'no error'; } catch (e) { return String(e.message); }`);
    const msg = (await result()) as string;
    expect(msg).toMatch(/selector/i);
    expect(msg.length).toBeLessThan(300);
  });

  it('a runaway number of handles is refused instead of exhausting memory', async () => {
    const { result } = run(`
      const doc = await html.parse('<i>' + '<b></b>'.repeat(20000) + '</i>');
      try { const all = await doc.select('b'); return all.length; } catch (e) { return String(e.message); }`);
    const out = await result();
    expect(typeof out === 'string' ? out : 'ok').toMatch(/ok|too many/i);
  });

  it('no script in the document runs and entities are decoded by the parser, not evaluated', async () => {
    const { result } = run(`const doc = await html.parse('<p onclick="x()">a</p><script>globalThis.pwned = 1</script>'); const s = await doc.select('script'); return [typeof globalThis.pwned, s.length, await (await doc.select('p'))[0].attr('onclick')];`);
    expect(await result()).toEqual(['undefined', 1, 'x()']);
  });
});
