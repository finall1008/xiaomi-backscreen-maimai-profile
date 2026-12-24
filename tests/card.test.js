const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');

const settle = () => new Promise(resolve => setImmediate(resolve));
function card({ snapshot = null, local = new Map() } = {}) {
  let requests = 0, reads = 0, finish, saved = snapshot, saveCount = 0;
  const drawn = [];
  const listeners = {}, timers = new Map();
  let timerId = 0, pull, renderOptions, page, rerolls = 0;
  const storage = {};
  const repository = {
    async getProfile() { reads++; return { name: '缓存玩家', publicUpdatedAt: 0 }; },
    async getImages() { return { icon: 'cached-icon', plate: 'cached-plate', frame: 'cached-frame', covers: 'cached-atlas' }; },
    refreshFast() { requests++; return new Promise(resolve => { finish = resolve; }); }
  };
  const document = { hidden: false };
  const window = {
    document,
    localStorage: { getItem: k => local.get(k) ?? null, setItem: (k, v) => local.set(k, v) },
    addEventListener(type, fn) { listeners[type] = fn; },
    removeEventListener(type, fn) { if (listeners[type] === fn) delete listeners[type]; },
    MaiProfile: { createRepository: () => repository, normalizePage: require('../src/shared/profile.js').normalizePage, snapshotImages: require('../src/shared/profile.js').snapshotImages },
    MaiRenderer: { create: (canvas, options) => {
      renderOptions = options; page = options.page;
      return { setPage(value) { page = value; }, rerollScore() { rerolls++; }, swipe() {}, tap() {},
        setProfile(profile, images) { drawn.push({ profile, images }); }, setRefreshState() {}, dispose() {}, size: { width: 912, height: 596 } };
    } },
    MaiPullRefresh: { attach: (canvas, options) => { pull = options; return () => {}; } },
    setInterval(fn) { timers.set(++timerId, fn); return timerId; },
    clearInterval(id) { timers.delete(id); },
    setTimeout(fn) { timers.set(++timerId, fn); return timerId; },
    clearTimeout(id) { timers.delete(id); }
  };
  const context = { window, module: { exports: {} } };
  vm.runInNewContext(readFileSync('src/card.js', 'utf8'), context);
  const instance = context.module.exports.start({}, {
    card: {
      onRefresh(fn) { listeners.refresh = fn; },
      readSnapshot() { return saved; },
      saveSnapshot(value) { saveCount++; saved = value; }
    },
    config: { onChange(fn) { listeners.config = fn; } },
    storage: { async get(key) { return storage[key]; }, async set(key, value) { storage[key] = value; } }
  });
  return { instance, listeners, timers, drawn, pull, storage, local, document,
    get rerolls() { return rerolls; }, get page() { return page; },
    flip(value) { page = value; renderOptions.onPageChange(value); }, get saved() { return saved; },
    get saveCount() { return saveCount; },
    get requests() { return requests; }, get reads() { return reads; },
    complete: () => finish() };
}

test('refresh notifications reread cached data without requesting the fast or paid API', async () => {
  const c = card();
  await settle();
  const reads = c.reads;
  c.listeners.refresh();
  await settle();
  assert.ok(c.reads > reads);
  assert.equal(c.requests, 0);
  c.instance.dispose();
  assert.equal(c.timers.size, 0);
});

test('startup and config changes only load cache, without scheduling automatic requests', async () => {
  const c = card();
  await settle();
  assert.equal(c.requests, 0);
  assert.equal(c.timers.size, 0);
  const reads = c.reads;
  c.listeners.config();
  await settle();
  assert.ok(c.reads > reads);
  assert.equal(c.requests, 0);
  assert.equal(c.timers.size, 0);
  c.instance.dispose();
});

test('manual pull refreshes rating data and blocks duplicate in-flight requests', async () => {
  const c = card();
  await settle();
  const reads = c.reads;
  const pending = c.pull.onRefresh();
  assert.equal(c.requests, 1);
  assert.equal(c.pull.canRefresh(), false);
  await c.pull.onRefresh();
  assert.equal(c.requests, 1);
  c.complete();
  await pending;
  assert.ok(c.reads > reads);
  assert.equal(c.pull.canRefresh(), true);
  c.instance.dispose();
  assert.equal(c.timers.size, 0);
});

test('startup draws the saved snapshot synchronously and saves the loaded profile', async () => {
  const c = card({ snapshot: { profile: { name: '快照玩家' }, images: { icon: 'data:image/png;base64,AA', plate: 'saved-plate', frame: 'saved-frame', covers: 'old-atlas' } } });
  assert.equal(c.drawn[0].profile.name, '快照玩家');
  assert.equal(c.drawn[0].images.icon, 'data:image/png;base64,AA');
  assert.equal(c.drawn[0].images.plate, 'saved-plate');
  assert.equal(c.drawn[0].images.frame, 'saved-frame');
  assert.equal(c.drawn[0].images.covers, 'old-atlas', '图集随快照进入首帧');
  await settle();
  assert.equal(c.saved.profile.name, '缓存玩家');
  assert.deepEqual(Object.keys(c.saved.images).sort(), ['covers', 'frame', 'icon', 'plate']);
  assert.equal(c.saved.images.frame, 'cached-frame');
  c.instance.dispose();
});


test('a retained runtime reselects on visible notifications even when the host dropped hide, without network or page changes', async () => {
  const c = card({ snapshot: { page: 2, profile: { name: '快照玩家' }, images: {} } });
  await settle();
  const reads = c.reads;
  c.listeners.visibilitychange();
  assert.equal(c.rerolls, 1, '宿主可能只送达亮屏通知');
  c.document.hidden = true; c.listeners.visibilitychange();
  assert.equal(c.rerolls, 1, '息屏不重抽');
  c.document.hidden = false; c.listeners.visibilitychange();
  assert.equal(c.rerolls, 2);
  assert.equal(c.page, 2);
  assert.equal(c.requests, 0);
  assert.equal(c.reads, reads);
  assert.equal(c.timers.size, 0);
  c.instance.dispose();
  assert.equal(c.listeners.visibilitychange, undefined);
});

test('wake restores the page synchronously from localStorage/snapshot; flip avoids heavy snapshot upload', async () => {
  const c = card({ snapshot: { page: 2, profile: { name: '快照玩家' }, images: {} } });
  assert.equal(c.page, 2);
  c.flip(1);
  assert.equal(c.local.get('maiProfile.localPage'), '1', '页码同步写入轻量 localStorage');
  assert.equal(c.storage.cardPage, 1);
  assert.equal(c.saveCount, 0, '翻页不重传含图片的大快照');
  await settle();
  c.listeners.refresh();
  await settle();
  assert.equal(c.saved.page, 1, '后续资料刷新保存快照时沿用当前页码');
  assert.equal(c.requests, 0);
  c.instance.dispose();
});
