// No permitir que otra página muestre Jaque dentro de un marco (evita engaños con clics ocultos)
if (window.top !== window.self) {
  document.documentElement.style.display = 'none';
  try { window.top.location.replace(window.location.href); } catch (_) {}
}
// Registro de errores con Sentry. Solo en la app publicada, sin datos personales.
(function () {
  var S = window.Sentry;
  if (!S || location.hostname !== 'jorgearayal.github.io') return;
  S.init({
    dsn: 'https://1a509ee514f066479957f6ab3ba6b4fb@o4512573164814336.ingest.us.sentry.io/4512573171433473',
    release: 'jaque@66',
    environment: 'production',
    sendDefaultPii: false,
    sampleRate: 1.0,
    maxBreadcrumbs: 30,
    ignoreErrors: [
      'ResizeObserver loop',
      'Non-Error promise rejection captured',
      'Load failed',
      'Failed to fetch',
      'NetworkError when attempting to fetch resource',
      'AbortError',
    ],
    denyUrls: [/extensions\//i, /^chrome:\/\//i, /^moz-extension:\/\//i, /^safari-extension:\/\//i],
    beforeSend: function (ev) {
      // Quitar datos que pudieran identificar a la persona
      if (ev.user) delete ev.user;
      if (ev.request) { delete ev.request.cookies; if (ev.request.url) ev.request.url = ev.request.url.split(/[?#]/)[0]; }
      return ev;
    },
    beforeBreadcrumb: function (b) {
      if (b.category === 'console' && b.level !== 'error' && b.level !== 'warning') return null;
      if (b.data && b.data.url) b.data.url = String(b.data.url).split('?')[0];
      if (b.data && b.data.to) b.data.to = String(b.data.to).split(/[?#]/)[0];
      if (b.data && b.data.from) b.data.from = String(b.data.from).split(/[?#]/)[0];
      return b;
    },
  });
  S.setTag('standalone', String(matchMedia('(display-mode: standalone)').matches || !!navigator.standalone));
})();
window.jqReport = function (err, ctx) {
  try { if (window.Sentry && location.hostname === 'jorgearayal.github.io') window.Sentry.captureException(err, ctx ? { extra: ctx } : undefined); } catch (_) {}
};
