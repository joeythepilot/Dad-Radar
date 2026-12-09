(function (root) {
  'use strict';
  // The server's inline mobile-only veil exists before any remote JS or CSS.
  var stateReady = false, running = false, done = false, started = Date.now();
  function tick() {return new Promise(function(resolve){root.requestAnimationFrame(resolve);});}
  function imageReady(node) {
    return new Promise(function(resolve,reject) {
      function loaded() {
        cleanup();
        if (!node.naturalWidth) return reject(new Error('Artwork unavailable'));
        if (node.decode) node.decode().then(resolve,reject); else resolve();
      }
      function failed() {cleanup();reject(new Error('Artwork unavailable'));}
      function cleanup() {node.removeEventListener('load',loaded);node.removeEventListener('error',failed);}
      if (node.complete) return loaded();
      node.addEventListener('load',loaded);node.addEventListener('error',failed);
    });
  }
  function urlsForDashboard(dashboard) {
    var urls = new Set();
    dashboard.querySelectorAll('*').forEach(function(node) {
      var background = root.getComputedStyle(node).backgroundImage || '';
      background.replace(/url\(["']?([^"')]+)["']?\)/g,function(_,url){urls.add(url);return _;});
      if (node.tagName && node.tagName.toLowerCase() === 'image') {
        // Radar is optional live data, not a prerequisite for finished hardware.
        var href = node.getAttribute('href') || node.getAttribute('xlink:href');
        if (href && !href.startsWith('#') && !href.includes('/api/')) urls.add(href);
      }
    });
    return Array.from(urls);
  }
  async function prepare() {
    if (running || done || !stateReady) return;
    var dashboard = document.getElementById('dashboard');
    if (!dashboard || dashboard.hidden || !document.querySelector('.family-photo-mounted')) return;
    running = true;
    try {
      var before = dashboard.querySelector('#destination-poster')?.getAttribute('src');
      await Promise.all(Array.from(dashboard.querySelectorAll('img')).filter(function(node) {
        return node.getAttribute('src') && (node.id === 'destination-poster' || (!node.hidden && root.getComputedStyle(node).display !== 'none'));
      }).map(imageReady));
      await Promise.all(urlsForDashboard(dashboard).map(function(url) {
        var image = new root.Image();image.src=url;return imageReady(image);
      }));
      if (document.fonts) await document.fonts.ready;
      await tick();await tick();
      // A fresh state can choose another poster while the previous one decodes.
      if (before !== dashboard.querySelector('#destination-poster')?.getAttribute('src')) return;
      if (!document.querySelector('.family-photo-mounted')) return;
      document.documentElement.removeAttribute('data-family-loading');
      document.getElementById('family-loading-cover').hidden = true;
      document.querySelector('.display-viewer').removeAttribute('inert');
      done = true;
      root.dispatchEvent(new CustomEvent('homing-beacon:mobile-ready'));
    } catch (_) {
      // Never uncover broken hardware as a timeout fallback. The retry control
      // remains outside the veiled dashboard and needs no provider requests.
    } finally {running = false;}
  }
  root.addEventListener('dad-radar:calendar-sync',function(event) {
    if (event.detail?.resolved?.state) stateReady=true;
  });
  function mount() {
    document.querySelector('.display-viewer').setAttribute('inert','');
    document.getElementById('family-loading-retry').addEventListener('click',function(){root.location.reload();});
    var timer=root.setInterval(function() {
      if (done) {root.clearInterval(timer);return;}
      prepare();
      if (Date.now()-started>20000) {
        document.getElementById('family-loading-status').textContent='Still preparing your display. Check your connection or try again.';
        document.getElementById('family-loading-retry').hidden=false;
      }
    },100);
  }
  if (document.readyState==='loading') document.addEventListener('DOMContentLoaded',mount);else mount();
})(window);
