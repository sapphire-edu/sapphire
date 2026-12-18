// The product page's theme: applied before first paint, then wired to the header toggle.
// Kept in a file rather than inline so the site's Content-Security-Policy can be script-src 'self'.
(function () {
  var root = document.documentElement;
  try {
    var forced = new URLSearchParams(location.search).get('theme');
    var saved = localStorage.getItem('sapphire-product-theme');
    var theme = forced === 'light' || forced === 'dark' ? forced : saved;
    if (theme !== 'light' && theme !== 'dark') {
      theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    root.dataset.theme = theme;
  } catch (error) {}

  function bindToggle() {
    var toggle = document.getElementById('theme-toggle');
    if (!toggle) return;
    function label() {
      var dark = root.dataset.theme === 'dark';
      toggle.setAttribute('aria-label', dark ? 'Switch to the light theme' : 'Switch to the dark theme');
      toggle.setAttribute('aria-pressed', String(dark));
    }
    toggle.addEventListener('click', function () {
      var next = root.dataset.theme === 'dark' ? 'light' : 'dark';
      root.dataset.theme = next;
      try {
        localStorage.setItem('sapphire-product-theme', next);
      } catch (error) {}
      label();
    });
    label();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindToggle);
  } else {
    bindToggle();
  }
})();
