// A service worker keeps the content security policy it was installed with, so it would block
// a server that a later version starts to use. Requests to other sites never go through it.
self.addEventListener('fetch', (event) => {
  if (new URL(event.request.url).origin !== self.location.origin) event.stopImmediatePropagation();
});
importScripts('./ngsw-worker.js');
