/** A credential-free bootstrap. Generated code only arrives through postMessage into an opaque-origin iframe. */
export const GENUI_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net https://unpkg.com",
  "style-src 'unsafe-inline' https://cdn.jsdelivr.net https://unpkg.com",
  'img-src data: blob: https:',
  'font-src data: https://cdn.jsdelivr.net https://unpkg.com',
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

export const GENUI_SANDBOX_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Generated UI sandbox</title></head><body><script>
if (window.parent !== window) {
  window.addEventListener('message', function load(event) {
    if (event.source !== window.parent || event.data?.type !== 'pi-kit:genui-document' || typeof event.data.html !== 'string') return;
    window.removeEventListener('message', load);
    document.open(); document.write(event.data.html); document.close();
  });
  window.parent.postMessage({ type: 'pi-kit:genui-ready' }, '*');
}
</script></body></html>`;
