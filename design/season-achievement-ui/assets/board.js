/* board.js —— 仅用于设计稿演示：导航高亮、动效重播、数字滚动、标签切换 */
(function () {
  'use strict';

  /* 1. 顶部导航高亮 */
  var here = location.pathname.split('/').pop() || 'index.html';
  document.querySelectorAll('.nav a').forEach(function (a) {
    var href = a.getAttribute('href') || '';
    if (href === here) a.classList.add('on');
  });

  /* 2. 数字滚动：<b data-count-from="0" data-count-to="24" data-count-fmt="+{v}"> */
  function countUp(root) {
    root.querySelectorAll('[data-count-to]').forEach(function (el) {
      var from = parseFloat(el.getAttribute('data-count-from') || '0');
      var to = parseFloat(el.getAttribute('data-count-to') || '0');
      var fmt = el.getAttribute('data-count-fmt') || '{v}';
      var dur = parseInt(el.getAttribute('data-count-dur') || '900', 10);
      var t0 = performance.now();
      function step(now) {
        var p = Math.min(1, (now - t0) / dur);
        var e = 1 - Math.pow(1 - p, 3);              /* easeOutCubic */
        var v = Math.round(from + (to - from) * e);
        el.textContent = fmt.replace('{v}', v);
        if (p < 1) requestAnimationFrame(step);
      }
      requestAnimationFrame(step);
    });
  }

  /* 3. 动效重播：<button data-play="#sec1-stage"> */
  document.querySelectorAll('[data-play]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var sel = btn.getAttribute('data-play');
      var target = document.querySelector(sel);
      if (!target) return;
      target.classList.remove('play');
      void target.offsetWidth;                      /* 强制重排以重启动画 */
      target.classList.add('play');
      countUp(target);
    });
  });

  /* 4. 演示用标签切换：<div data-tabs> 内 .p90-tab / .p90-chip 单选 */
  document.querySelectorAll('[data-tabs]').forEach(function (group) {
    var sel = group.getAttribute('data-tabs') || '.p90-tab';
    group.querySelectorAll(sel).forEach(function (item) {
      item.addEventListener('click', function () {
        group.querySelectorAll(sel).forEach(function (o) { o.classList.remove('on'); });
        item.classList.add('on');
      });
    });
  });

  /* 5. 演示用开关：.p90-switch */
  document.querySelectorAll('.p90-switch').forEach(function (sw) {
    sw.addEventListener('click', function () { sw.classList.toggle('on'); });
  });

  /* 6. 复盘/结算面板：进入页面自动播一次 */
  document.querySelectorAll('.g[data-autoplay]').forEach(function (g) {
    setTimeout(function () {
      g.classList.add('play');
      countUp(g);
    }, 320);
  });
})();
