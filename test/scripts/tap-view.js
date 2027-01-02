(function () {
  var origLog = console.log.bind(console);
  var rawLines = [];
  var views = [];
  var cpuView = null;
  var gpuView = null;
  var cpuDone = false;
  var finished = false;
  var mode = 'all';
  var renderTimer = 0;

  function isSummary(comment) {
    return comment === 'ok' ||
      comment === 'not ok' ||
      comment.indexOf('success:') === 0 ||
      comment.indexOf('skipped:') === 0 ||
      comment.indexOf('failure:') === 0 ||
      /^(?:tests|pass|fail|skip)\s+\d+$/.test(comment);
  }

  function View(root, accept) {
    this.root = root;
    this.accept = accept;
    this.suites = [];
    this.current = null;
    this.last = null;
    this.inDiag = false;
    this.pass = 0;
    this.fail = 0;
    this.skip = 0;
    this.renderedMode = mode;
    this.emptyEl = null;
  }

  View.prototype.line = function (line) {
    var trimmed = line.trim();

    if (trimmed === '---') {
      this.inDiag = true;
      return;
    }
    if (trimmed === '...') {
      this.inDiag = false;
      if (this.last) this.last.dirty = true;
      scheduleRender();
      return;
    }
    if (this.inDiag) {
      if (this.last) {
        this.last.diag.push(line);
        this.last.dirty = true;
      }
      return;
    }

    if (line.indexOf('# ') === 0) {
      var comment = line.slice(2);
      if (isSummary(comment)) return;
      this.last = null;
      if (this.accept(comment)) {
        this.current = {
          name: comment,
          items: [],
          pass: 0,
          fail: 0,
          skip: 0,
          el: null,
          countEl: null,
          ulEl: null,
          renderedItems: 0,
          autoOpened: 0
        };
        this.suites.push(this.current);
      } else {
        this.current = null;
      }
      scheduleRender();
      return;
    }

    var ok = line.indexOf('ok ') === 0;
    var bad = line.indexOf('not ok ') === 0;
    if (!ok && !bad) return;
    if (!this.current) return;

    var skipped = ok && /#\s*SKIP\s*$/.test(trimmed);
    this.last = {
      ok: ok,
      skip: skipped,
      text: line.replace(/^(?:not )?ok \d+\s*-?\s*/, '').replace(/\s*#\s*SKIP\s*$/, ''),
      diag: [],
      li: null,
      dirty: false
    };
    this.current.items.push(this.last);
    if (skipped) {
      this.skip++;
      this.current.skip++;
    } else if (ok) {
      this.pass++;
      this.current.pass++;
    } else {
      this.fail++;
      this.current.fail++;
    }
    scheduleRender();
  };

  View.prototype.resetDom = function () {
    this.root.textContent = '';
    this.emptyEl = null;
    for (var i = 0; i < this.suites.length; i++) {
      var s = this.suites[i];
      s.el = null;
      s.countEl = null;
      s.ulEl = null;
      s.renderedItems = 0;
      s.autoOpened = 0;
      for (var j = 0; j < s.items.length; j++) {
        s.items[j].li = null;
        s.items[j].dirty = false;
      }
    }
  };

  View.prototype.render = function () {
    var root = this.root;
    if (this.renderedMode !== mode) {
      this.renderedMode = mode;
      this.resetDom();
    }

    var shown = 0;
    for (var i = 0; i < this.suites.length; i++) {
      var s = this.suites[i];
      if (mode === 'fail' && s.fail === 0) {
        if (s.el && s.el.parentNode === root) root.removeChild(s.el);
        continue;
      }
      shown++;

      if (!s.el) {
        var details = document.createElement('details');
        var summary = document.createElement('summary');
        var titleSpan = document.createElement('span');
        titleSpan.textContent = s.name;
        var countSpan = document.createElement('span');
        summary.appendChild(titleSpan);
        summary.appendChild(countSpan);
        details.appendChild(summary);
        var ul = document.createElement('ul');
        ul.className = 'assertions';
        details.appendChild(ul);
        s.el = details;
        s.countEl = countSpan;
        s.ulEl = ul;
      }
      if (s.el.parentNode !== root) root.appendChild(s.el);

      s.el.className = 'suite' + (s.fail > 0 ? ' has-fail' : '');
      // Open a group when a test in it starts failing, and again on every new
      // failure. A collapse the user did by hand stays collapsed while the
      // group's fail count does not move.
      if (s.fail > s.autoOpened) {
        s.el.open = true;
        s.autoOpened = s.fail;
      }

      var allSkipped = s.items.length > 0 && s.skip === s.items.length;
      s.countEl.className = 'suite-count ' + (s.fail > 0 ? 'bad' : allSkipped ? 'skip' : 'ok');
      s.countEl.textContent = s.fail > 0
        ? (s.fail + ' failed / ' + (s.pass + s.fail))
        : allSkipped
          ? 'skipped'
          : s.pass + '/' + (s.pass + s.skip) + ' passed';

      for (var j = s.renderedItems; j < s.items.length; j++) {
        var item = s.items[j];
        if (mode === 'fail' && item.ok) continue;
        var li = document.createElement('li');
        li.className = item.skip ? 'skip' : (item.ok ? 'ok' : 'fail');
        li.textContent = item.text;
        item.li = li;
        if (item.diag.length) {
          var pre = document.createElement('pre');
          pre.className = 'diag';
          pre.textContent = item.diag.join('\n');
          li.appendChild(pre);
          item.dirty = false;
        }
        s.ulEl.appendChild(li);
      }
      for (var d = 0; d < s.renderedItems; d++) {
        var prev = s.items[d];
        if (prev.dirty && prev.li) {
          prev.dirty = false;
          var existingPre = prev.li.querySelector('pre.diag');
          if (!existingPre) {
            existingPre = document.createElement('pre');
            existingPre.className = 'diag';
            prev.li.appendChild(existingPre);
          }
          existingPre.textContent = prev.diag.join('\n');
        }
      }
      s.renderedItems = s.items.length;
    }

    if (shown === 0 && mode === 'fail') {
      if (!this.emptyEl) {
        this.emptyEl = document.createElement('p');
        this.emptyEl.className = 'empty';
        this.emptyEl.textContent = 'No failing assertions.';
        root.appendChild(this.emptyEl);
      }
    } else if (this.emptyEl && this.emptyEl.parentNode === root) {
      root.removeChild(this.emptyEl);
      this.emptyEl = null;
    }
  };

  function setBadge(id, text, state) {
    var el = document.getElementById(id);
    if (!el) return;
    el.textContent = text;
    el.className = 'badge' + (state ? ' ' + state : '');
  }

  function updateLiveBadges() {
    if (finished) return;
    var pass = 0;
    var fail = 0;
    for (var i = 0; i < views.length; i++) {
      pass += views[i].pass;
      fail += views[i].fail;
    }
    setBadge('badge-pass', 'Passed: ' + pass, pass > 0 ? 'pass' : '');
    setBadge('badge-fail', 'Failed: ' + fail, fail > 0 ? 'fail' : '');

    if (cpuDone && cpuView) {
      var label = document.body.getAttribute('data-title') || 'Unit Tests';
      var titleEl = document.getElementById('title');
      if (titleEl) {
        titleEl.textContent = cpuView.fail === 0
          ? label + ': CPU Passed (running GPU...)'
          : (label + ': ' + cpuView.fail + ' Failed');
      }
      setBadge('badge-status', cpuView.fail === 0 ? 'PASS' : 'FAIL', cpuView.fail === 0 ? 'pass' : 'fail');
    }

    if (gpuView) {
      var suffix = gpuView.root.getAttribute('data-badge') || '';
      if (suffix && (gpuView.pass + gpuView.fail > 0)) {
        setBadge(
          'view-count-' + suffix,
          gpuView.fail === 0
            ? gpuView.pass + ' passed'
            : gpuView.fail + ' failed / ' + (gpuView.pass + gpuView.fail),
          gpuView.fail === 0 ? 'pass' : 'fail'
        );
      }
    }
  }

  function scheduleRender() {
    if (renderTimer) return;
    renderTimer = setTimeout(function () {
      renderTimer = 0;
      render();
    }, 0);
  }

  function render() {
    updateLiveBadges();
    var rawEl = document.getElementById('raw-tap');

    if (mode === 'raw' && rawEl) {
      for (var i = 0; i < views.length; i++) views[i].root.style.display = 'none';
      rawEl.style.display = 'block';
      rawEl.textContent = rawLines.join('\n');
      return;
    }

    if (rawEl) {
      rawEl.style.display = 'none';
      rawEl.textContent = '';
    }
    for (var k = 0; k < views.length; k++) {
      views[k].root.style.display = 'flex';
      views[k].render();
    }
  }

  function finish() {
    finished = true;
    var pass = 0;
    var fail = 0;
    for (var i = 0; i < views.length; i++) {
      pass += views[i].pass;
      fail += views[i].fail;
    }

    var label = document.body.getAttribute('data-title') || 'Unit Tests';
    var titleEl = document.getElementById('title');
    if (titleEl) {
      titleEl.textContent = fail === 0
        ? label + ': All Passed'
        : (label + ': ' + fail + ' Failed');
    }
    setBadge('badge-status', fail === 0 ? 'PASS' : 'FAIL', fail === 0 ? 'pass' : 'fail');
    setBadge('badge-pass', 'Passed: ' + pass, 'pass');
    setBadge('badge-fail', 'Failed: ' + fail, fail > 0 ? 'fail' : '');

    for (var k = 0; k < views.length; k++) {
      var view = views[k];
      var suffix = view.root.getAttribute('data-badge') || '';
      if (!suffix) continue;
      var empty = view.root.getAttribute('data-empty');
      if (empty && view.pass + view.fail === 0) {
        setBadge('view-status-' + suffix, 'SKIP', 'skip');
        setBadge('view-count-' + suffix, empty, 'skip');
        continue;
      }
      setBadge('view-status-' + suffix, view.fail === 0 ? 'PASS' : 'FAIL', view.fail === 0 ? 'pass' : 'fail');
      setBadge(
        'view-count-' + suffix,
        view.fail === 0 ? view.pass + ' passed' : view.fail + ' failed / ' + (view.pass + view.fail),
        view.fail === 0 ? 'pass' : 'fail'
      );
    }

    document.body.setAttribute('data-status', fail === 0 ? 'pass' : 'fail');
    render();
  }

  function feed(line) {
    rawLines.push(line);
    if (!cpuDone && gpuView && line.indexOf('# ') === 0) {
      var comment = line.slice(2);
      if (!isSummary(comment) && gpuView.accept(comment)) {
        cpuDone = true;
      }
    }
    for (var i = 0; i < views.length; i++) views[i].line(line);
    var trimmed = line.trim();
    if (trimmed.indexOf('# failure:') === 0 || /^# skip\s+\d+$/.test(trimmed)) finish();
    else if (!finished && trimmed.indexOf('Bail out!') === 0) {
      if (gpuView) gpuView.fail++;
      else if (cpuView) cpuView.fail++;
      finish();
    }
  }

  function setMode(next) {
    mode = next;
    var all = document.getElementById('btn-all');
    var fail = document.getElementById('btn-fail');
    var raw = document.getElementById('btn-raw');
    if (all) all.className = next === 'all' ? 'active' : '';
    if (fail) fail.className = next === 'fail' ? 'active' : '';
    if (raw) raw.className = next === 'raw' ? 'active' : '';
    render();
  }

  function bind(id, handler) {
    var el = document.getElementById(id);
    if (el) el.addEventListener('click', handler);
  }

  var cpuRoot = document.getElementById('cpu-suites');
  var gpuRoot = document.getElementById('gpu-suites');

  if (cpuRoot) {
    cpuView = new View(cpuRoot, gpuRoot
      ? function (name) { return name.indexOf('WGSL') !== 0; }
      : function () { return true; });
    views.push(cpuView);
  }
  if (gpuRoot) {
    gpuView = new View(gpuRoot, function (name) { return name.indexOf('WGSL') === 0; });
    views.push(gpuView);
  }

  bind('btn-all', function () { setMode('all'); });
  bind('btn-fail', function () { setMode('fail'); });
  bind('btn-raw', function () { setMode('raw'); });
  bind('btn-rerun', function () { location.reload(); });

  console.log = function () {
    origLog.apply(console, arguments);
    var text = Array.prototype.map.call(arguments, String).join(' ');
    var lines = text.split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) feed(lines[i]);
  };
})();
