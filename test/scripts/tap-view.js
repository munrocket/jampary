(function () {
  var origLog = console.log.bind(console);
  var rawLines = [];
  var views = [];
  var mode = 'all';
  var renderTimer = 0;

  function isSummary(comment) {
    return comment === 'ok' ||
      comment === 'not ok' ||
      comment.indexOf('success:') === 0 ||
      comment.indexOf('skipped:') === 0 ||
      comment.indexOf('failure:') === 0;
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
  }

  View.prototype.line = function (line) {
    var trimmed = line.trim();

    if (trimmed === '---') {
      this.inDiag = true;
      return;
    }
    if (trimmed === '...') {
      this.inDiag = false;
      return;
    }
    if (this.inDiag) {
      if (this.last) this.last.diag.push(line);
      return;
    }

    if (line.indexOf('# ') === 0) {
      var comment = line.slice(2);
      if (isSummary(comment)) return;
      this.last = null;
      if (this.accept(comment)) {
        this.current = { name: comment, items: [], pass: 0, fail: 0, skip: 0 };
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
      diag: []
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

  View.prototype.render = function () {
    var root = this.root;
    root.textContent = '';

    var shown = 0;
    for (var i = 0; i < this.suites.length; i++) {
      var s = this.suites[i];
      if (mode === 'fail' && s.fail === 0) continue;
      shown++;

      var details = document.createElement('details');
      details.className = 'suite' + (s.fail > 0 ? ' has-fail' : '');
      if (s.fail > 0) details.open = true;

      var summary = document.createElement('summary');
      var titleSpan = document.createElement('span');
      titleSpan.textContent = s.name;
      var countSpan = document.createElement('span');
      countSpan.className = 'suite-count ' + (s.fail > 0 ? 'bad' : s.skip === s.items.length ? 'skip' : 'ok');
      countSpan.textContent = s.fail > 0
        ? (s.fail + ' failed / ' + (s.pass + s.fail))
        : s.skip === s.items.length
          ? 'skipped'
          : s.pass + '/' + (s.pass + s.skip) + ' passed';
      summary.appendChild(titleSpan);
      summary.appendChild(countSpan);
      details.appendChild(summary);

      var ul = document.createElement('ul');
      ul.className = 'assertions';
      for (var j = 0; j < s.items.length; j++) {
        var item = s.items[j];
        if (mode === 'fail' && item.ok) continue;
        var li = document.createElement('li');
        li.className = item.skip ? 'skip' : (item.ok ? 'ok' : 'fail');
        li.textContent = item.text;
        if (item.diag.length) {
          var pre = document.createElement('pre');
          pre.className = 'diag';
          pre.textContent = item.diag.join('\n');
          li.appendChild(pre);
        }
        ul.appendChild(li);
      }
      details.appendChild(ul);
      root.appendChild(details);
    }

    if (shown === 0 && mode === 'fail') {
      var empty = document.createElement('p');
      empty.className = 'empty';
      empty.textContent = 'No failing assertions.';
      root.appendChild(empty);
    }
  };

  function scheduleRender() {
    if (renderTimer) return;
    renderTimer = setTimeout(function () {
      renderTimer = 0;
      render();
    }, 0);
  }

  function render() {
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

  function setBadge(id, text, state) {
    var el = document.getElementById(id);
    if (!el) return;
    el.textContent = text;
    el.className = 'badge' + (state ? ' ' + state : '');
  }

  function finish() {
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
    for (var i = 0; i < views.length; i++) views[i].line(line);
    if (line.trim().indexOf('# failure:') === 0) finish();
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
    views.push(new View(cpuRoot, gpuRoot
      ? function (name) { return name.indexOf('WGSL') !== 0; }
      : function () { return true; }));
  }
  if (gpuRoot) {
    views.push(new View(gpuRoot, function (name) { return name.indexOf('WGSL') === 0; }));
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
