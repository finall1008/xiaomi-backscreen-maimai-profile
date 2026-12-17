/* Shared rear-host / main-screen Canvas renderer. Every paint runs inside RAF. */
(function (root) {
  'use strict';
  var tiers = [1000, 2000, 4000, 7000, 10000, 12000, 13000, 14000, 14500, 15000, 16000];
  var labels = ['BASIC', 'ADVANCED', 'EXPERT', 'MASTER', 'Re:MASTER'];
  var colors = ['#168a48', '#d68a12', '#d53b53', '#853cc4', '#9958ad'];
  var tints = ['#dff9e8', '#fff2d8', '#ffe4e9', '#f0e2ff', '#f6ecff'];
  var grades = ['sssp', 'sss', 'ssp', 'ss', 'sp', 's', 'aaa', 'aa', 'a', 'bbb', 'bb', 'b', 'c', 'd'];
  function ratingTier(rating) {
    for (var i = 0; i < tiers.length; i++) if (rating < tiers[i]) return i + 1;
    return 12;
  }
  function ratingStar(rating) {
    if (rating >= 16750) return 4;
    if (rating >= 16500) return 3;
    if (rating >= 16250) return 2;
    if (rating >= 16000) return 1;
    if (rating >= 15750) return 4;
    if (rating >= 15500) return 3;
    if (rating >= 15250) return 2;
    if (rating >= 15000) return 1;
    if (rating >= 14750) return 2;
    if (rating >= 14500) return 1;
    if (rating >= 14250) return 2;
    if (rating >= 14000) return 1;
    return 0;
  }
  function mix(a, b, t) { return a + (b - a) * t; }
  function pageState(index) { return { expanded: index === 1 ? 1 : 0, score: index === 2 ? 1 : 0 }; }
  function ease(progress) {
    if (progress <= 0 || progress >= 1) return progress;
    var low = 0, high = 1, t = progress;
    for (var i = 0; i < 14; i++) {
      t = (low + high) / 2;
      var x = 3 * (1 - t) * (1 - t) * t * .4 + 3 * (1 - t) * t * t * .2 + t * t * t;
      if (x < progress) low = t; else high = t;
    }
    return 3 * (1 - t) * t * t + t * t * t;
  }
  function create(canvas, options) {
    options = options || {};
    var ctx = canvas.getContext('2d'), W = root.CANVAS_W || canvas.width || 912, H = root.CANVAS_H || canvas.height || 596;
    var assetBase = options.assetBase || 'assets/';
    var profile = {}, dynamic = {}, images = {}, sources = {}, pending = {}, dead = false, frame = null;
    var page = options.page === 1 || options.page === 2 ? options.page : 0;
    var state = pageState(page), animation = null, drag = null, selected = null, selectedAccount = null;
    var coverSong = null, coverRequest = 0, coverPending = false;
    var refresh = { pull: 0, busy: false, message: '' };
    var reduced = root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches;
    function clock() { return root.performance && root.performance.now ? root.performance.now() : Date.now(); }
    function requestDraw() {
      if (dead || frame !== null) return;
      frame = root.requestAnimationFrame(function () { frame = null; if (!dead) draw(clock()); });
    }
    function image(key, source) {
      if (sources[key] === source) return;
      sources[key] = source; delete images[key];
      if (pending[key]) pending[key].onload = pending[key].onerror = null;
      delete pending[key];
      if (!source) return;
      var item = new root.Image(); pending[key] = item;
      item.onload = function () {
        if (dead || pending[key] !== item) return;
        images[key] = item; delete pending[key]; requestDraw();
      };
      item.onerror = function () { if (!dead && pending[key] === item) { delete pending[key]; requestDraw(); } };
      item.src = source;
    }
    function loadScoreCover() {
      var id = selected && selected.song_id;
      // 图集已随快照送达时不需要再单独读这张曲绘。
      if (id && images.covers && (dynamic.coverIds || []).indexOf(id) >= 0) return;
      if (id === coverSong && (sources.cover || coverPending)) return;
      if (id !== coverSong) image('cover', '');
      coverSong = id;
      var revision = ++coverRequest;
      coverPending = false;
      if (!id || !options.loadCover) return;
      coverPending = true;
      options.loadCover(id).then(function (source) {
        if (dead || revision !== coverRequest) return;
        coverPending = false; image('cover', source || ''); requestDraw();
      }, function () {
        if (!dead && revision === coverRequest) coverPending = false;
      });
    }
    function round(x, y, w, h, r) {
      ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
    }
    function text(value, size, x, y, width, color, weight, align) {
      value = String(value); ctx.textBaseline = 'middle'; ctx.textAlign = align || 'left';
      // The rear host accepts classic CSS weights, not arbitrary numeric weights.
      weight = Math.round((weight || 600) / 100) * 100;
      ctx.font = weight + ' ' + size + 'px sans-serif';
      while (size > 10 && ctx.measureText(value).width > width) { size--; ctx.font = weight + ' ' + size + 'px sans-serif'; }
      ctx.fillStyle = color; ctx.fillText(value, x, y);
    }
    function paint(key, x, y, w, h) { if (images[key]) ctx.drawImage(images[key], x, y, w, h); }
    function rating(x, y, w) {
      var scale = w / 664;
      var raw = Math.max(0, Math.floor(profile.rating || 0));
      var textValue = String(raw);
      if (!images.rating || textValue.length > 5) { text(raw, w / 10, x, y + w * .1, w, '#252233'); return; }
      var digits = textValue.padStart(5, ' ');
      paint('rating', x, y, w, 130 * scale);
      for (var i = 0; i < 5; i++) {
        if (digits[i] === ' ') continue;
        paint('d' + digits[i],
          x + (308 + i * 53.6 + (53.6 - 58) / 2) * scale,
          y + 31 * scale, 58 * scale, 68 * scale);
      }
      if (images.ratingStar) paint('ratingStar', x + 592.5 * scale, y, 78 * scale, 130 * scale);
    }
    function glassPanel(key, y, h, r, tint) {
      var x = 320, w = 568;
      ctx.save(); ctx.shadowColor = '#192d4540'; ctx.shadowBlur = 18; ctx.shadowOffsetY = 7;
      ctx.fillStyle = '#ffffff70'; round(x, y, w, h, r); ctx.fill(); ctx.restore();
      ctx.save(); round(x, y, w, h, r); ctx.clip();
      paint(key, x, y, w, h);
      var wash = ctx.createLinearGradient(x, y, x + w, y + h);
      wash.addColorStop(0, '#ffffff66'); wash.addColorStop(.45, '#ffffff12'); wash.addColorStop(1, tint + '55');
      ctx.fillStyle = wash; ctx.fillRect(x, y, w, h); ctx.restore();
      var rim = ctx.createLinearGradient(x, y, x + w, y + h);
      rim.addColorStop(0, '#ffffffe0'); rim.addColorStop(.35, '#ffffff65'); rim.addColorStop(.65, '#ffffff25'); rim.addColorStop(1, '#ffffff90');
      ctx.strokeStyle = rim; ctx.lineWidth = 1; round(x + .5, y + .5, w - 1, h - 1, r); ctx.stroke();
    }
    function sharedProfile(t) {
      var bend = Math.sin(Math.PI * t);
      ctx.save(); ctx.globalAlpha = t * t;
      if (t > 0) glassPanel('glassProfile', 169, 190, 17, '#f6ecff');
      ctx.restore();
      var x = mix(330, 343, t), y = mix(52, 191, t), size = mix(76, 146, t), radius = mix(4, 11, t);
      ctx.save(); round(x, y, size, size, radius); ctx.clip(); paint('icon', x, y, size, size); ctx.restore();
      ctx.save(); ctx.globalAlpha = 1 - t; ctx.strokeStyle = '#ffffffda'; ctx.lineWidth = 2;
      round(x, y, size, size, radius); ctx.stroke(); ctx.restore();
      var nameX = mix(416, 512, t), nameY = mix(93, 220, t) - 20 * bend;
      ctx.save(); ctx.globalAlpha = Math.pow(1 - t, 2); ctx.fillStyle = '#fff'; ctx.strokeStyle = 'rgba(93,101,78,.42)'; ctx.lineWidth = .8;
      round(nameX - 8, nameY - 17, mix(228, 358, t), 34, 3); ctx.fill(); ctx.stroke(); ctx.restore();
      text(profile.name || '舞萌背屏', mix(25.5, 38, t), nameX, nameY, mix(212, 342, t), '#252233', mix(500, 600, t));
      var u = 1 - t;
      var ratingX = u * u * u * 408 + 3 * u * u * t * 920 + 3 * u * t * t * 640 + t * t * t * 511;
      rating(ratingX, mix(52, 260, t) - 30 * bend * u, mix(112, 350, t * t));
      if (profile.title) {
        var titleX = mix(408, 320, t), titleY = mix(112, 381, t), titleWidth = mix(228, 568, t), titleHeight = mix(16, 53, t);
        paint('title', titleX, titleY, titleWidth, titleHeight);
        text(profile.title, mix(9.2, 23, t), titleX + titleWidth / 2, mix(120, 407, t), mix(212, 530, t), '#28272d', 600, 'center');
      }
      // Keep the existing full-profile rank decorations on page two.
      if (t > 0 && profile.fullUpdatedAt) {
        ctx.save(); ctx.globalAlpha = t * t;
        var bx = 512;
        if (profile.courseRank && images.course) { paint('course', bx, 444, 112, 45); bx += 128; }
        if (profile.classRank) paint('class', bx, 435, 92, 55);
        ctx.restore();
      }
    }
    function achievement(value, size, x, y, width) {
      ctx.save(); ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
      ctx.font = '900 ' + size + 'px "Arial Black", sans-serif';
      while (size > 10 && ctx.measureText(value).width > width) { size--; ctx.font = '900 ' + size + 'px "Arial Black", sans-serif'; }
      var measured = ctx.measureText(value).width;
      ctx.strokeStyle = '#fffdf0'; ctx.lineWidth = size * .15; ctx.strokeText(value, x, y);
      ctx.strokeStyle = '#ef8610'; ctx.lineWidth = size * .085; ctx.strokeText(value, x, y);
      var gold = ctx.createLinearGradient(0, y - size / 2, 0, y + size / 2);
      gold.addColorStop(0, '#fff99b'); gold.addColorStop(.48, '#ffe746'); gold.addColorStop(1, '#ffd01a');
      ctx.fillStyle = gold; ctx.fillText(value, x, y); ctx.restore(); return measured;
    }
    function scoreCard() {
      var s = selected, index = s ? s.level_index : 3;
      glassPanel('glassScore', 154, 394, 22, tints[index]);
      if (!s) { text('尚无 B35 / B15 成绩', 30, 604, 315, 510, '#51405f', 700, 'center'); return; }
      var info = (dynamic.songInfo || {})[s.song_id] || {}, cover = (dynamic.coverIds || []).indexOf(s.song_id);
      ctx.save(); round(340, 174, 156, 156, 10); ctx.clip();
      var cell = dynamic.coverSize || 96;
      if (cover >= 0 && images.covers) ctx.drawImage(images.covers, (cover % 10) * cell, Math.floor(cover / 10) * cell, cell, cell, 340, 174, 156, 156);
      else paint('cover', 340, 174, 156, 156);
      ctx.restore();
      text(s.title, 34, 518, 193, 350, '#252331', 800);
      text(info.artist || '', 19, 519, 235, 347, '#5f576c', 550);
      ctx.fillStyle = colors[index]; round(518, 261, 170, 32, 7); ctx.fill();
      text(labels[index], 18, 603, 277, 154, '#fff', 800, 'center');
      text(s.level, 48, 518, 322, 105, colors[index], 850);
      var ds = Number(s.ds);
      text('/ ' + (isFinite(ds) ? ds.toFixed(1) : '—'), 20, 632, 326, 100, '#766880');
      ctx.fillStyle = '#fff4d9'; round(819, 304, 49, 28, 7); ctx.fill();
      text(s.type, 17, 843.5, 318, 40, '#e99512', 850, 'center');
      ctx.strokeStyle = '#ffffffb0'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(340, 350); ctx.lineTo(868, 350); ctx.stroke();
      text('ACHIEVEMENT', 12, 340, 373, 250, '#73657e', 750);
      var percentX = 337 + achievement(Number(s.achievements).toFixed(4), 54, 337, 419, 331) + 5;
      achievement('%', 26, percentX, 429, 32);
      paint('grade', 725, 366, 130, 130 * 31 / 68);
      paint('fc', 779, 423, 40, 40 * 47 / 42); paint('fs', 828, 423, 40, 40 * 47 / 42);
      ctx.strokeStyle = '#ffffff90'; ctx.beginPath(); ctx.moveTo(340, 468); ctx.lineTo(868, 468); ctx.stroke();
      text('DX SCORE', 12, 340, 486, 120, '#73657e', 750);
      var max = info.maxDx && info.maxDx[index];
      text(s.dxScore === null || s.dxScore === undefined ? '—' : s.dxScore + (max ? ' / ' + max : ''), 25, 340, 516, 345, '#3c344d', 750);
      text('RA', 12, 709, 485, 50, '#716174', 800); text(s.ra === null || s.ra === undefined ? '—' : s.ra, 48, 863, 514, 150, '#51405f', 850, 'right');
    }
    function sample(now) {
      if (!animation) return;
      var progress = Math.min(1, Math.max(0, (now - animation.start) / animation.duration)), t = ease(progress);
      state = { expanded: mix(animation.from.expanded, animation.to.expanded, t), score: mix(animation.from.score, animation.to.score, t) };
      if (progress === 1) { state = animation.to; animation = null; }
    }
    function animateTo(target) {
      var now = clock(); sample(now);
      var distance = Math.max(Math.abs(target.expanded - state.expanded), Math.abs(target.score - state.score));
      animation = distance && !reduced ? { from: state, to: target, start: now, duration: 680 * Math.max(.35, Math.sqrt(distance)) } : null;
      if (!animation) state = target;
      requestDraw();
    }
    function setPage(value, immediate) {
      var next = Math.max(0, Math.min(2, Math.round(value))), changed = next !== page;
      page = next; drag = null;
      if (immediate) { animation = null; state = pageState(page); requestDraw(); }
      else animateTo(pageState(page));
      if (changed && !immediate && options.onPageChange) options.onPageChange(page);
    }
    function swipe(dx, finish, cancel) {
      if (!drag) { sample(clock()); drag = { page: page, from: state }; }
      var origin = drag.page, next = Math.max(0, Math.min(2, origin + (dx < 0 ? 1 : -1)));
      if (finish) { setPage(!cancel && Math.abs(dx) >= 60 ? next : origin); return; }
      if (reduced) return;
      var t = Math.min(1, Math.abs(dx) / 240), a = drag.from, b = pageState(next);
      animation = null; state = { expanded: mix(a.expanded, b.expanded, t), score: mix(a.score, b.score, t) }; requestDraw();
    }
    function tap(x, y) {
      if (y >= 552 && y <= 596 && x >= 562 && x <= 646) setPage(Math.max(0, Math.min(2, Math.round((x - 580) / 24))));
    }
    function draw(now) {
      sample(now); ctx.save();
      if (ctx.setTransform) ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1; ctx.clearRect(0, 0, W, H); ctx.fillStyle = '#f5f3f7'; ctx.fillRect(0, 0, W, H);
      if (images.frame) {
        var bgScale = Math.max(W / images.frame.width, H / images.frame.height);
        var bw = images.frame.width * bgScale, bh = images.frame.height * bgScale;
        ctx.drawImage(images.frame, W - bw, (H - bh) / 2, bw, bh);
      }
      var fit = Math.min(W / 912, H / 596); ctx.translate(W - 912 * fit, (H - 596 * fit) / 2); ctx.scale(fit, fit);
      ctx.save(); ctx.translate(0, refresh.pull * .35);
      if (images.plate) paint('plate', 320, 44, 568, 568 * images.plate.height / images.plate.width);
      if (state.score > 0) { ctx.save(); ctx.globalAlpha = state.score; scoreCard(); ctx.restore(); }
      sharedProfile(state.expanded); ctx.restore();
      for (var d = 0; d < 3; d++) {
        ctx.fillStyle = d === page ? '#ffffff' : 'rgba(255,255,255,.45)'; ctx.beginPath(); ctx.arc(580 + 24 * d, 573, d === page ? 4 : 3, 0, Math.PI * 2); ctx.fill();
      }
      var status = refresh.busy ? (refresh.message || '正在快速刷新…') : refresh.message;
      if (refresh.pull > 0) status = refresh.pull >= 64 ? '松手刷新 · 免费' : '下拉刷新 · 免费';
      if (status) {
        ctx.fillStyle = 'rgba(255,255,255,.94)'; round(352, 518, 504, 48, 16); ctx.fill();
        text(status, 22, 604, 542, 470, '#51456b', 600, 'center');
      }
      ctx.restore(); if (animation) requestDraw();
    }
    function setProfile(value, dynamicImages) {
      profile = value || {}; dynamic = dynamicImages || {};
      var color = String(profile.titleColor || 'normal').toLowerCase();
      if (['normal', 'bronze', 'silver', 'gold', 'rainbow'].indexOf(color) < 0) color = 'normal';
      var ratingValue = profile.rating || 0;
      var star = ratingStar(ratingValue);
      image('rating', assetBase + 'rating-' + String(ratingTier(ratingValue)).padStart(2, '0') + '.png');
      image('ratingStar', star ? assetBase + 'rating-star-0' + star + '.png' : '');
      image('title', assetBase + 'title-' + color + '.png');
      ['icon', 'plate', 'frame', 'course', 'class', 'glassProfile', 'glassScore', 'covers'].forEach(function (key) { image(key, dynamic[key]); });
      var pool = (profile.b35 || []).concat(profile.b15 || []);
      var current = selected && selectedAccount === profile.account && pool.filter(function (s) { return s.song_id === selected.song_id && s.level_index === selected.level_index; })[0];
      selected = current || (pool.length ? pool[Math.floor(Math.random() * pool.length)] : null); selectedAccount = profile.account;
      loadScoreCover();
      var grade = selected && selected.rate, fc = selected && selected.fc, fs = selected && selected.fs;
      image('grade', grades.indexOf(grade) >= 0 ? assetBase + 'music_icon_' + grade + '.png' : '');
      image('fc', ['fc', 'fcp', 'ap', 'app'].indexOf(fc) >= 0 ? assetBase + 'music_icon_' + fc + '.png' : '');
      fs = fs === 'fsd' ? 'fdx' : fs === 'fsdp' ? 'fdxp' : fs;
      image('fs', ['sync', 'fs', 'fsp', 'fdx', 'fdxp'].indexOf(fs) >= 0 ? assetBase + 'music_icon_' + fs + '.png' : '');
      requestDraw();
    }
    function dispose() {
      dead = true; if (frame !== null) root.cancelAnimationFrame(frame);
      Object.keys(pending).forEach(function (key) { pending[key].onload = pending[key].onerror = null; });
    }
    for (var i = 0; i < 10; i++) image('d' + i, assetBase + 'digit-' + i + '.png');
    setProfile({});
    return { setProfile: setProfile, rerollScore: function () { selected = null; setProfile(profile, dynamic); },
      setPage: setPage, getPage: function () { return page; }, swipe: swipe, tap: tap,
      setRefreshState: function (value) { Object.keys(value).forEach(function (key) { refresh[key] = value[key]; }); requestDraw(); },
      requestDraw: requestDraw, dispose: dispose, size: { width: W, height: H } };
  }
  root.MaiRenderer = { create: create, ratingTier: ratingTier, ratingStar: ratingStar };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.MaiRenderer;
})(typeof window !== 'undefined' ? window : globalThis);
