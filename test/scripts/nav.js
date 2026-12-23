(function () {
  if (window !== window.top) return;

  var PAGES = [
    { href: '../#benchmark', file: 'benchmark.html', label: 'Ops benchmark' },
    { href: '../#pi', file: 'pi.html', label: 'Pi' },
    { href: '../#pi-infinity', file: 'pi-infinity.html', label: 'Pi infinity' },
    { href: '../#mandelbrot', file: 'mandelbrot.html', label: 'Mandelbrot' },
    { href: '../#unit', file: 'unit.html', label: 'Unit tests' },
    { href: '../#webgpu', file: 'webgpu.html', label: 'WGSL' }
  ];

  var path = location.pathname.split('/').pop() || '';

  var style = document.createElement('style');
  style.textContent =
    '.test-nav{' +
      'display:flex;flex-wrap:wrap;gap:6px;align-items:center;' +
      'font-family:"Open Sans",system-ui,-apple-system,sans-serif;font-size:13px;' +
      'margin:0 0 14px;padding:0 0 10px;border-bottom:1px solid #e5e7eb;' +
    '}' +
    '.test-nav a{' +
      'display:inline-block;padding:4px 10px;border-radius:5px;' +
      'text-decoration:none;color:#1f2937;background:#f3f4f6;border:1px solid #e5e7eb;' +
      'line-height:1.35;' +
    '}' +
    '.test-nav a:hover{background:#e5e7eb;color:#111;}' +
    '.test-nav a[aria-current="page"]{' +
      'background:#111827;color:#fff;border-color:#111827;font-weight:600;' +
    '}' +
    '@media (max-width:720px){' +
      '.test-nav{flex-wrap:nowrap;overflow-x:auto;-webkit-overflow-scrolling:touch;scrollbar-width:thin;}' +
      '.test-nav a{flex:0 0 auto;white-space:nowrap;}' +
    '}';
  document.head.appendChild(style);

  var nav = document.createElement('nav');
  nav.className = 'test-nav';
  nav.setAttribute('aria-label', 'Test pages');

  for (var i = 0; i < PAGES.length; i++) {
    var page = PAGES[i];
    var a = document.createElement('a');
    a.href = page.href;
    a.textContent = page.label;
    if (path === page.file) {
      a.setAttribute('aria-current', 'page');
    }
    nav.appendChild(a);
  }

  document.body.insertBefore(nav, document.body.firstChild);
})();
