/**
 * Guest-side wrapper evaluated inside the sandbox when the `html` host namespace exists. The host functions work on
 * opaque handle strings; this turns them into small frozen objects whose methods return promises, and removes the raw
 * functions from the guest (they stay in this closure only). No dependencies, so the sandbox can import it freely.
 */
export const HTML_GUEST_PRELUDE = `(() => {
  const raw = globalThis.html;
  const wrap = (h) => Object.freeze({
    async select(css) { return (await raw.select(h, String(css))).map(wrap); },
    async text() { return raw.text(h); },
    async attr(name) { return raw.attr(h, String(name)); },
    async html() { return raw.html(h); },
  });
  globalThis.html = Object.freeze({ async parse(doc) { return wrap(await raw.parse(String(doc))); } });
})();`;
