const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const MaiProfile = require('../src/shared/profile.js');
const settle = () => new Promise(resolve => setImmediate(resolve));

test('settings full update publishes fresh profile images before the rear screen has ever opened', async () => {
  const nodes = new Map(), snapshots = [], operations = [];
  function node(id) {
    if (!nodes.has(id)) nodes.set(id, {
      value: '', hidden: false, textContent: '', listeners: {},
      addEventListener(type, fn) { this.listeners[type] = fn; }, focus() {}
    });
    return nodes.get(id);
  }
  let profile = MaiProfile.emptyProfile(), prepared = false, fullQueries = 0;
  const fresh = { icon: 'new-icon', plate: 'new-plate', frame: 'new-frame', glassScore: 'glass', songInfo: { 1: {} }, covers: 'excluded-atlas' };
  const repository = {
    async getSettings() { return {}; },
    async getProfile() { return profile; },
    async getImages() { return prepared ? fresh : {}; },
    async refreshFull(qr) {
      assert.equal(qr, 'test-qr'); fullQueries++;
      profile = { ...profile, name: '更新玩家', iconId: 1, plateId: 2, frameId: 3, fullUpdatedAt: 123 };
      return profile;
    },
    async prepareImages() { prepared = true; return { images: fresh, warnings: [] }; }
  };
  const bridge = {
    module: {}, config: {}, storage: { async get(key) { assert.equal(key, 'cardPage'); return 2; } },
    card: {
      async saveSnapshot(value) { snapshots.push(JSON.parse(JSON.stringify(value))); operations.push('save'); },
      async requestRefresh() { operations.push('refresh'); }
    }
  };
  const window = {
    bridge, addEventListener() {},
    MaiRenderer: { create() { return { setProfile() {}, setRefreshState() {}, requestDraw() {}, size: {} }; } },
    MaiPullRefresh: { attach() {} },
    MaiPrepareDisplay: { async prepare() { return []; } }
  };
  const document = { readyState: 'complete', getElementById: node, addEventListener() {} };
  vm.runInNewContext(readFileSync('src/webui.js', 'utf8'), {
    window, document, MaiProfile: { ...MaiProfile, createRepository: () => repository }
  });
  await settle();
  node('full-qr').value = 'test-qr'; node('full-confirm').listeners.click();
  await settle();
  assert.equal(fullQueries, 1);
  const saved = snapshots.at(-1);
  assert.equal(saved.profile.name, '更新玩家');
  assert.equal(saved.profile.fullUpdatedAt, 123);
  assert.equal(saved.page, 2);
  assert.deepEqual(saved.images, {
    icon: 'new-icon', plate: 'new-plate', frame: 'new-frame',
    glassScore: 'glass', songInfo: { 1: {} }, covers: 'excluded-atlas'
  }, '首帧快照带上头像、背景、plate、玻璃与曲绘图集');
  assert.deepEqual(operations, ['save', 'refresh', 'save', 'refresh']);
  assert.equal(node('status').textContent, '完整资料已更新');
});
