const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const MaiProfile = require('../src/shared/profile.js');

const RATING_URL = 'https://wmapi.cloud.finall1008.top:7999/v1/rating';
const CATALOG_URL = 'https://miruku.dxrating.net/api/v1/dxdata';

function background({ accountId = 'acct-123', response, catalog = [], catalogCache = {}, saveSnapshot } = {}) {
  const calls = [], snapshots = [], files = [];
  let profile = { account: accountId, name: '缓存玩家', rating: 14000, playCount: 12, iconId: 7, plateId: 8, frameId: 9, title: '称号', fullUpdatedAt: 100 };
  const bridge = {
    config: { async get() { return { accountId, autoRefresh: false, refreshIntervalMinutes: 120 }; } },
    storage: {
      async get(key) {
        if (key === 'cardPage') return 2;
        if (key === 'ratingToken') return accountId ? 'v1.background-token' : '';
        return profile;
      },
      async set(key, value) { assert.equal(key, 'profile'); profile = value; }
    },
    files: { async readText(path) {
      files.push(path);
      if (path === 'cache/catalog-slim.json') return JSON.stringify(catalogCache);
      assert.match(path, /^cache\/images\/(icon-7|plate-8|frame-9|glass-profile-v2-9|glass-score-v2-9)\.txt$|^cache\/display-acct-123\.json$|^cache\/catalog\/[0-7]\.json$/);
      return 'data:image/png;base64,' + path;
    } },
    net: { async request(request) {
      calls.push(request);
      if (request.url === RATING_URL) {
        return response || { status: 200, body: JSON.stringify({ userRating: { rating: 0, ratingList: [], newRatingList: [], nextRatingList: [], nextNewRatingList: [], udemae: {} } }) };
      }
      if (request.url === CATALOG_URL) return { status: 200, body: JSON.stringify(catalog) };
      throw new Error('unexpected URL ' + request.url);
    } },
    card: { async saveSnapshot(snapshot) {
      if (saveSnapshot) await saveSnapshot(snapshot);
      snapshots.push(snapshot);
    } }
  };
  const context = vm.createContext({ bridge, MaiProfile });
  vm.runInContext(readFileSync('src/background.js', 'utf8'), context);
  return { refresh: context.refresh, calls, snapshots, files, get profile() { return profile; } };
}

test('background refresh uses the saved rating token and waits for a snapshot retaining cached images', async () => {
  let finishSave;
  const saved = new Promise(resolve => { finishSave = resolve; });
  const b = background({ saveSnapshot: () => saved });
  let done = false;
  const pending = b.refresh().then(() => { done = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(done, false, '快照保存完成前不能结束后台任务');
  finishSave();
  await pending;
  assert.deepEqual(b.calls.map(call => call.url), [RATING_URL]);
  assert.equal(b.snapshots.length, 1);
  const snapshot = b.snapshots[0];
  assert.equal(snapshot.page, 2, '后台刷新保留上次翻页位置');
  assert.equal(snapshot.profile.name, '缓存玩家');
  assert.equal(snapshot.profile.playCount, 12);
  assert.equal(snapshot.profile.title, '称号');
  assert.equal(snapshot.profile.fullUpdatedAt, 100);
  assert.deepEqual(Object.keys(snapshot.images).sort(), ['frame', 'glassProfile', 'glassScore', 'icon', 'plate']);
  assert.ok(snapshot.images.icon.endsWith('icon-7.txt'));
  assert.ok(snapshot.images.plate.endsWith('plate-8.txt'));
  assert.ok(snapshot.images.frame.endsWith('frame-9.txt'));
  assert.equal(b.files.length, 14, '后台读取旧缓存探测、8 个曲库分片、三张资料图片与两块玻璃，不逐首读曲绘文件');
  assert.deepEqual(snapshot.profile, b.profile);
});


test('背屏快速刷新只读精简曲目缓存，不再把 717KB 曲目库塞过桥', async () => {
  const b = background({ catalogCache: { '1': { title: '歌', type: 'DX', level: ['1'], ds: [1] } } });
  await b.refresh();
  assert.deepEqual(b.calls.map(call => call.url), [RATING_URL]);
  assert.ok(b.files.includes('cache/catalog-slim.json'));
});

test('background without a binding skips network and snapshot writes', async () => {
  const b = background({ accountId: '' });
  await b.refresh();
  assert.equal(b.calls.length, 0);
  assert.equal(b.snapshots.length, 0);
});

test('failed background rating preserves cached data and snapshots without retrying', async () => {
  const b = background({ response: { status: 503, body: '' } });
  await assert.rejects(b.refresh(), /503/);
  assert.equal(b.calls.length, 1);
  assert.equal(b.profile.name, '缓存玩家');
  assert.equal(b.snapshots.length, 0);
});
