/* Offline support and the "Install app" button, shared by the map and the lab. */
(() => {
  'use strict';
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(err => console.warn('JSCEP: offline mode is off,', err));
  }
  const btn = document.getElementById('install');
  if (!btn) return;
  let prompt = null;
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); prompt = e; btn.hidden = false; });
  addEventListener('appinstalled', () => { btn.hidden = true; prompt = null; });
  btn.addEventListener('click', async () => {
    if (!prompt) return;
    prompt.prompt();
    await prompt.userChoice;
    prompt = null; btn.hidden = true;
  });
})();
