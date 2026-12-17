const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

test('initial data, image completion and status only draw inside RAF; disposal stops old images', () => {
  let next = 0, paints = 0;
  const frames = new Map(), images = [];
  const window = {
    requestAnimationFrame(fn) { frames.set(++next, fn); return next; },
    cancelAnimationFrame(id) { frames.delete(id); },
    Image: class { constructor() { images.push(this); this.width = 350; this.height = 69; } }
  };
  const ctx = new Proxy({ measureText: text => ({ width: text.length * 15 }) }, {
    get(target, name) { return name in target ? target[name] : () => { paints++; }; }
  });
  vm.runInNewContext(readFileSync('src/shared/render.js', 'utf8'), { window });
  const renderer = window.MaiRenderer.create({ width: 912, height: 596, getContext: () => ctx });
  renderer.setProfile({ name: '玩家', rating: 15100 }, {});
  renderer.setRefreshState({ message: '刷新完成' });
  assert.equal(paints, 0);
  assert.equal(frames.size, 1);
  const [id, draw] = frames.entries().next().value;
  frames.delete(id); draw();
  assert.ok(paints > 0); // Text can draw before any image has loaded.
  const beforeImage = paints;
  images[0].onload();
  assert.equal(paints, beforeImage);
  assert.equal(frames.size, 1);
  const oldCallback = images[0].onload;
  renderer.dispose();
  oldCallback();
  assert.equal(frames.size, 0);
  assert.equal(paints, beforeImage);
});

test('rating tier and 2027 star badges match CiRCLE thresholds', () => {
  const window = {};
  vm.runInNewContext(readFileSync('src/shared/render.js', 'utf8'), { window });
  assert.equal(window.MaiRenderer.ratingTier(0), 1);
  assert.equal(window.MaiRenderer.ratingTier(14500), 10);
  assert.equal(window.MaiRenderer.ratingTier(15000), 11);
  assert.equal(window.MaiRenderer.ratingTier(15999), 11);
  assert.equal(window.MaiRenderer.ratingTier(16000), 12);
  assert.equal(window.MaiRenderer.ratingStar(13999), 0);
  assert.equal(window.MaiRenderer.ratingStar(14000), 1);
  assert.equal(window.MaiRenderer.ratingStar(14250), 2);
  assert.equal(window.MaiRenderer.ratingStar(14500), 1);
  assert.equal(window.MaiRenderer.ratingStar(14750), 2);
  assert.equal(window.MaiRenderer.ratingStar(15000), 1);
  assert.equal(window.MaiRenderer.ratingStar(15250), 2);
  assert.equal(window.MaiRenderer.ratingStar(15500), 3);
  assert.equal(window.MaiRenderer.ratingStar(15750), 4);
  assert.equal(window.MaiRenderer.ratingStar(16000), 1);
  assert.equal(window.MaiRenderer.ratingStar(16250), 2);
  assert.equal(window.MaiRenderer.ratingStar(16500), 3);
  assert.equal(window.MaiRenderer.ratingStar(16750), 4);
});

test('rating draws 16000+ rainbow kiwami plate with star badge and omits leading zeros below 10000', () => {
  const c = animatedRenderer(0);
  c.renderer.setProfile({ account: '1', name: '极虹玩家', rating: 16520 }, {});
  c.renderer.setPage(1, true);
  c.step();
  assert.ok(c.pictures.some(p => p.source === 'assets/rating-12.png'));
  assert.ok(c.pictures.some(p => p.source === 'assets/rating-star-03.png'));
  const drawnDigits = c.pictures.filter(p => p.source && p.source.startsWith('assets/digit-')).map(p => p.source);
  assert.deepEqual(drawnDigits, [
    'assets/digit-1.png', 'assets/digit-6.png', 'assets/digit-5.png', 'assets/digit-2.png', 'assets/digit-0.png'
  ]);

  c.renderer.setProfile({ account: '1', name: '低分玩家', rating: 9850 }, {});
  c.step();
  assert.ok(c.pictures.some(p => p.source === 'assets/rating-05.png'));
  assert.equal(c.pictures.some(p => p.source && p.source.startsWith('assets/rating-star-')), false);
  const shortDigits = c.pictures.filter(p => p.source && p.source.startsWith('assets/digit-')).map(p => p.source);
  assert.deepEqual(shortDigits, [
    'assets/digit-9.png', 'assets/digit-8.png', 'assets/digit-5.png', 'assets/digit-0.png'
  ]);
  c.renderer.dispose();
});


function animatedRenderer(random, loadCover) {
  const frames = new Map(), texts = [], pictures = [];
  let id = 0, time = 0, choices = 0;
  const ctx = new Proxy({
    measureText: text => ({ width: String(text).length * 15 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    fillText(value, x, y) { texts.push({ value: String(value), x, y, font: this.font }); },
    drawImage(image, ...bounds) { pictures.push({ source: image.src, bounds }); }
  }, { get: (object, key) => key in object ? object[key] : () => {} });
  const window = {
    performance: { now: () => time },
    requestAnimationFrame(fn) { frames.set(++id, fn); return id; },
    cancelAnimationFrame(id) { frames.delete(id); },
    Image: class {
      constructor() { this.width = 720; this.height = 116; }
      set src(value) { this.source = value; this.onload(); }
      get src() { return this.source; }
    }
  };
  const math = Object.create(Math);
  math.random = () => { choices++; return typeof random === 'function' ? random() : random; };
  vm.runInNewContext(readFileSync('src/shared/render.js', 'utf8'), { window, Math: math });
  const changes = [];
  const renderer = window.MaiRenderer.create({ width: 912, height: 596, getContext: () => ctx }, { onPageChange: p => changes.push(p), loadCover });
  function step(ms = 0) {
    time += ms; const pending = [...frames.values()]; frames.clear(); texts.length = pictures.length = 0;
    pending.forEach(fn => fn(time));
  }
  return { renderer, step, frames, texts, pictures, changes, get choices() { return choices; } };
}

test('a wake reselects from the cached pool and publishes only through RAF', () => {
  let random = 0;
  const c = animatedRenderer(() => random);
  const a = { song_id: 1, title: 'B35 song', level_index: 3, ds: 13, achievements: 100, dxScore: 1000, ra: 290 };
  c.renderer.setProfile({ b35: [a], b15: [{ ...a, song_id: 2, title: 'B15 song' }] });
  c.renderer.setPage(2, true); c.step();
  assert.ok(c.texts.some(t => t.value === 'B35 song'));
  random = .999;
  c.renderer.rerollScore();
  assert.equal(c.choices, 2);
  assert.equal(c.renderer.getPage(), 2);
  assert.ok(c.texts.some(t => t.value === 'B35 song'), '重抽不在 RAF 外绘制');
  c.step();
  assert.ok(c.texts.some(t => t.value === 'B15 song'));
  assert.equal(c.frames.size, 0);
  c.renderer.dispose();
});

test('one random B35/B15 selection per wake survives refreshes and page changes; animation stops when settled', () => {
  const a = { song_id: 1, title: 'B35 song', level_index: 3, ds: 13, achievements: 100.1234, dxScore: 1000, ra: 290 };
  const b = { ...a, song_id: 2, title: 'B15 song' };
  const profile = { account: '123', name: '玩家', b35: [a], b15: [b] };
  for (const [random, title] of [[0, a.title], [.999, b.title]]) {
    const c = animatedRenderer(random);
    c.renderer.setProfile(profile, { icon: 'avatar', plate: 'plate', frame: 'frame', covers: 'atlas', coverIds: [1, 2], coverSize: 96 });
    c.renderer.setPage(2, true); c.step();
    assert.ok(c.texts.some(t => t.value === title));
    assert.equal(c.texts.find(t => t.value === '290').font, '900 48px sans-serif');
    const atlas = c.pictures.find(p => p.source === 'atlas');
    assert.ok(atlas && atlas.bounds[2] === 96 && atlas.bounds[4] === 340, '曲绘从同步图集裁切绘制');
    const wallpaper = c.pictures.find(p => p.source === 'frame');
    assert.equal(wallpaper.bounds[0] + wallpaper.bounds[2], 912, '保留上游 v1.0.5 的背景右对齐');
    assert.equal(c.choices, 1);
    c.renderer.setProfile(profile, { icon: 'avatar', plate: 'plate', frame: 'frame', covers: 'atlas', coverIds: [1, 2], coverSize: 96 });
    c.renderer.setPage(1); c.step(340);
    assert.equal(c.frames.size, 1);
    c.step(680);
    assert.equal(c.frames.size, 0);
    assert.ok(c.pictures.some(p => p.source === 'avatar' && p.bounds.join() === '343,191,146,146'));
    assert.ok(c.pictures.some(p => p.source === 'plate' && p.bounds[0] === 320 && p.bounds[1] === 44));
    c.renderer.swipe(-140, false, false); c.step();
    c.renderer.swipe(-140, true, true); c.step(680);
    assert.equal(c.renderer.getPage(), 1, '取消横滑不保存新页码');
    assert.deepEqual(c.changes, [1]);
    c.renderer.setPage(2); c.step(680);
    assert.ok(c.texts.some(t => t.value === title));
    assert.equal(c.choices, 1);
    assert.equal(c.frames.size, 0);
    c.renderer.dispose();
  }
});


test('only the selected cover is read asynchronously; late replies cannot replace a new selection', async () => {
  let random = 0;
  const reads = [], replies = [];
  const c = animatedRenderer(() => random, id => {
    reads.push(id); return new Promise(resolve => replies.push(resolve));
  });
  const a = { song_id: 1, title: 'A', level_index: 3, ds: 13, achievements: 100, dxScore: 1000, ra: 290 };
  const profile = { account: '123', b35: [a], b15: [{ ...a, song_id: 2, title: 'B' }] };
  c.renderer.setProfile(profile); c.renderer.setProfile(profile);
  assert.deepEqual(reads, [1], '同一首正在读取时不重复读取');
  c.renderer.setPage(2, true); c.step();
  random = .999; c.renderer.rerollScore();
  assert.deepEqual(reads, [1, 2]);
  replies[1]('coverB'); await Promise.resolve();
  assert.ok(!c.pictures.some(p => p.source === 'coverB'), '回调不在 RAF 外绘制');
  c.step();
  assert.deepEqual(c.pictures.find(p => p.source === 'coverB').bounds, [340, 174, 156, 156]);
  replies[0]('coverA'); await Promise.resolve();
  c.renderer.requestDraw(); c.step();
  assert.ok(!c.pictures.some(p => p.source === 'coverA'));
  assert.ok(c.pictures.some(p => p.source === 'coverB'));
  c.renderer.setProfile(profile);
  assert.deepEqual(reads, [1, 2]);
  random = 0; c.renderer.rerollScore(); c.step();
  assert.ok(!c.pictures.some(p => p.source === 'coverB'), '切换曲目立即清除上一首曲绘');
  c.renderer.dispose(); replies[2]('coverAfterDispose'); await Promise.resolve();
  assert.equal(c.frames.size, 0);
});
