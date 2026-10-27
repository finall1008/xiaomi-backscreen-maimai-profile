const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const MaiProfile = require('../src/shared/profile.js');
const settle = () => new Promise(resolve => setImmediate(resolve));

const ORIGIN = 'https://wmapi.cloud.finall1008.top:7999';
const CHALLENGE = ORIGIN + '/challenge';

function bootWebui(repository) {
  const nodes = new Map();
  const snapshots = [];
  function node(id) {
    if (!nodes.has(id)) {
      nodes.set(id, {
        value: '', hidden: false, textContent: '', disabled: false, listeners: {},
        contentWindow: {}, src: '',
        addEventListener(type, fn) { this.listeners[type] = fn; },
        focus() { this.focused = true; },
        blur() { this.focused = false; },
        scrollIntoView() { this.scrolled = true; }
      });
    }
    return nodes.get(id);
  }
  const listeners = {};
  const timers = [];
  const storageValues = {};
  const bridge = {
    module: {}, config: {},
    storage: {
      async get(key) { return key === 'cardPage' ? 2 : (key in storageValues ? storageValues[key] : null); },
      async set(key, value) { storageValues[key] = value; return true; }
    },
    card: {
      async saveSnapshot(value) { snapshots.push(JSON.parse(JSON.stringify(value))); },
      async requestRefresh() {}
    }
  };
  const window = {
    bridge,
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    removeEventListener(type, fn) {
      if (!listeners[type]) return;
      listeners[type] = listeners[type].filter(item => item !== fn);
    },
    setTimeout(fn) { timers.push(fn); return timers.length; },
    clearTimeout() {},
    MaiRenderer: { create() { return { setProfile() {}, setRefreshState() {}, requestDraw() {}, size: {} }; } },
    MaiPullRefresh: { attach() {} },
    MaiPrepareDisplay: { async prepare() { return []; } }
  };
  const document = { readyState: 'complete', getElementById: node, addEventListener() {}, visibilityState: 'visible' };
  const api = { ...MaiProfile, challengeUrl: CHALLENGE, createRepository: () => repository };
  vm.runInNewContext(readFileSync('src/webui.js', 'utf8'), {
    window, document, MaiProfile: api
  });
  function emitTurnstile(token) {
    const frame = node('turnstile-frame');
    (listeners.message || []).forEach(fn => fn({
      source: frame.contentWindow,
      origin: ORIGIN,
      data: { type: 'maimai-turnstile', token: token }
    }));
  }
  return { node, snapshots, emitTurnstile, listeners, window, storageValues };
}

function pageText(node) {
  return ['status', 'error', 'notice', 'fast-user', 'fast-unbound', 'fact-name', 'fact-fast', 'fact-title']
    .map(id => node(id).textContent).join('\n');
}

test('full update performs Turnstile before one userdata request and publishes images', async () => {
  let profile = MaiProfile.emptyProfile();
  let prepared = false;
  const calls = [];
  const fresh = {
    icon: 'new-icon', plate: 'new-plate', frame: 'new-frame',
    glassScore: 'glass', songInfo: { 1: {} }, covers: 'excluded-atlas'
  };
  const repository = {
    async getSettings() { return { accountId: 'acct-1' }; },
    async getProfile() { return profile; },
    async getImages() { return prepared ? fresh : {}; },
    async refreshFull(qr, token) {
      calls.push({ qr, token });
      profile = { ...profile, name: '更新玩家', iconId: 1, plateId: 2, frameId: 3, fullUpdatedAt: 123, account: 'acct-1' };
      return profile;
    },
    async prepareImages() { prepared = true; return { images: fresh, warnings: [] }; }
  };
  const { node, snapshots, emitTurnstile } = bootWebui(repository);
  await settle();
  node('full-qr').value = 'test-qr';
  node('full-confirm').listeners.click();
  await settle();
  assert.equal(node('turnstile-panel').hidden, false);
  assert.equal(node('turnstile-frame').src.startsWith(CHALLENGE + '?v='), true);
  assert.equal(calls.length, 0, 'Turnstile 完成前不得请求资料');
  emitTurnstile('turnstile-full');
  await settle();
  await settle();
  assert.deepEqual(calls, [{ qr: 'test-qr', token: 'turnstile-full' }]);
  const saved = snapshots.at(-1);
  assert.equal(saved.profile.name, '更新玩家');
  assert.equal(saved.profile.fullUpdatedAt, 123);
  assert.equal(saved.page, 2);
  assert.deepEqual(saved.images, fresh);
  assert.equal(node('turnstile-panel').hidden, true);
  assert.equal(node('status').textContent, '完整资料已更新');
});

test('settings page uses self-hosted bind and no Salt/AWMC fields', () => {
  const html = readFileSync('webroot/index.html', 'utf8');
  const source = readFileSync('src/webui.js', 'utf8');
  assert.match(html, /id="turnstile-panel"/);
  assert.match(html, /id="turnstile-frame"/);
  assert.match(html, /id="bind-fast"/);
  assert.match(html, /id="refresh-fast"/);
  assert.doesNotMatch(html, /AWMC|Salt|网关令牌|签到|2 Token|id="set-token"|id="check-in"/);
  assert.match(html, /DXRating/);
  assert.doesNotMatch(source, /saltUserId|gatewayToken|checkIn|saveSettings/);
  assert.match(source, /acquireTurnstile/);
  assert.match(readFileSync('src/shared/profile.js', 'utf8'), /CF-Turnstile-Response/);
});

test('bind parses one official image URL and waits for Turnstile token, then stores only local account state', async () => {
  const maid = 'MAID' + 'A'.repeat(76);
  const secret = ' https://wq.wahlap.net/qrcode/img/' + maid + '.png?v=1 ';
  const parsed = MaiProfile.parseOfficialQr(secret);
  assert.equal(parsed, 'SGWC' + maid);
  const bindInputs = [];
  let settings = { accountId: '' };
  let profile = { ...MaiProfile.emptyProfile(), account: '' };
  const repository = {
    async getSettings() { return { ...settings }; },
    async getProfile() { return profile; },
    async getImages() { return { icon: 'cached-icon' }; },
    async bindFast(qr, token) {
      bindInputs.push({ qr, token });
      settings = { accountId: 'acct-new' };
      profile = { ...profile, account: 'acct-new', name: '新玩家' };
      return { accountId: 'acct-new' };
    },
    async prepareImages() { return { images: { icon: 'cached-icon' }, warnings: [] }; }
  };
  const { node, snapshots, emitTurnstile } = bootWebui(repository);
  await settle();
  assert.equal(node('fast-unbound').hidden, false);
  assert.match(node('fast-unbound').textContent, /尚未绑定账号/);
  assert.equal(node('fast-qr-field').hidden, false);

  node('refresh-fast').listeners.click();
  await settle();
  assert.equal(node('status').textContent, '请先在主屏绑定账号');
  assert.equal(node('fast-qr').focused, true);
  assert.equal(node('error').hidden, true);

  node('fast-qr').value = '   ';
  node('bind-fast').listeners.click();
  assert.equal(node('fast-qr').value, '');
  assert.match(node('error').textContent, /请输入二维码内容或网页地址/);

  node('fast-qr').value = secret;
  node('bind-fast').listeners.click();
  await settle();
  assert.equal(node('fast-qr').value, '');
  assert.equal(node('turnstile-panel').hidden, false);
  assert.equal(bindInputs.length, 0);
  emitTurnstile('turnstile-bind');
  await settle();
  await settle();
  assert.deepEqual(bindInputs, [{ qr: parsed, token: 'turnstile-bind' }]);
  assert.equal(node('fast-user').hidden, false);
  assert.equal(node('fast-user').textContent, '已绑定本机账号');
  assert.equal(node('fast-unbound').hidden, true);
  assert.equal(node('fast-qr-field').hidden, true);
  assert.equal(node('bind-fast').hidden, true);
  assert.equal(node('rebind-fast').hidden, false);
  assert.equal(node('status').textContent, '账号已绑定，完整资料已更新');
  assert.equal(snapshots.at(-1).profile.account, 'acct-new');
  assert.equal(snapshots.at(-1).images.icon, 'cached-icon');
  const leaked = JSON.stringify(snapshots) + '\n' + pageText(node);
  for (const fragment of ['wahlap', 'SGWC', 'MAID', secret.trim(), 'turnstile-bind']) {
    assert.equal(leaked.includes(fragment), false, fragment);
  }
});

test('failed rebind keeps the previous binding and does not retry', async () => {
  const bindInputs = [];
  let fastCalls = 0;
  const settings = { accountId: 'acct-old' };
  const repository = {
    async getSettings() { return { ...settings }; },
    async getProfile() { return { ...MaiProfile.emptyProfile(), account: 'acct-old', publicUpdatedAt: 10 }; },
    async getImages() { return {}; },
    async bindFast(qr, token) { bindInputs.push({ qr, token }); throw new Error('账号绑定失败'); },
    async refreshFast() { fastCalls++; }
  };
  const { node, snapshots, emitTurnstile } = bootWebui(repository);
  await settle();
  assert.equal(node('fast-user').textContent, '已绑定本机账号');
  assert.equal(node('fast-qr-field').hidden, true);
  assert.equal(node('rebind-fast').hidden, false);

  node('rebind-fast').listeners.click();
  assert.equal(node('fast-qr').value, '');
  assert.equal(node('fast-qr-field').hidden, false);
  node('fast-qr').value = 'SGWCexpired';
  node('bind-fast').listeners.click();
  await settle();
  assert.equal(node('fast-qr').value, '');
  emitTurnstile('token-failed');
  await settle();
  await settle();
  assert.deepEqual(bindInputs, [{ qr: 'SGWCexpired', token: 'token-failed' }]);
  assert.equal(fastCalls, 0);
  assert.equal(snapshots.length, 0);
  assert.equal(settings.accountId, 'acct-old');
  assert.equal(node('fast-user').textContent, '已绑定本机账号');
  assert.equal(node('status').textContent, '操作失败');
  assert.equal(node('error').textContent, '账号绑定失败');
  assert.equal(node('error').textContent.includes('SGWCexpired'), false);
});

test('fast refresh uses saved token directly without opening Turnstile', async () => {
  let fastCalls = 0;
  let profile = { ...MaiProfile.emptyProfile(), account: 'acct-1', name: '快速玩家', publicUpdatedAt: 10 };
  const repository = {
    async getSettings() { return { accountId: 'acct-1' }; },
    async getProfile() { return profile; },
    async getImages() { return { icon: 'icon' }; },
    async refreshFast() {
      fastCalls++;
      profile = { ...profile, rating: 15200, publicUpdatedAt: 20 };
      return profile;
    },
    async prepareImages() { return { images: { icon: 'icon' }, warnings: [] }; }
  };
  const { node } = bootWebui(repository);
  await settle();
  node('refresh-fast').listeners.click();
  await settle();
  await settle();
  assert.equal(fastCalls, 1);
  assert.equal(node('turnstile-panel').hidden, true);
  assert.equal(node('status').textContent, '快速刷新已完成');
  assert.equal(node('fact-name').textContent, '快速玩家');
});

test('first QR focus shows legal notice; cancel does not remember, accept with never-check persists', async () => {
  const repository = {
    async getSettings() { return { accountId: '' }; },
    async getProfile() { return MaiProfile.emptyProfile(); },
    async getImages() { return {}; },
    async prepareImages() { return { images: {}, warnings: [] }; }
  };
  const { node, storageValues } = bootWebui(repository);
  await settle();
  node('fast-qr').listeners.focus();
  await settle();
  assert.equal(node('qr-notice').hidden, false);
  node('qr-notice-cancel').listeners.click();
  await settle();
  assert.equal(node('qr-notice').hidden, true);
  assert.equal(storageValues.qrNoticeAcknowledged, undefined);

  node('fast-qr').listeners.focus();
  await settle();
  assert.equal(node('qr-notice').hidden, false);
  node('qr-notice-never').checked = true;
  node('qr-notice-accept').listeners.click();
  await settle();
  assert.equal(node('qr-notice').hidden, true);
  assert.equal(storageValues.qrNoticeAcknowledged, true);
  node('fast-qr').listeners.focus();
  await settle();
  assert.equal(node('qr-notice').hidden, true);
});

test('quick refresh releases buttons before long asset preparation finishes', async () => {
  let resolveImages;
  let profile = { ...MaiProfile.emptyProfile(), account: 'acct-1', name: '快速玩家' };
  const repository = {
    async getSettings() { return { accountId: 'acct-1' }; },
    async getProfile() { return profile; },
    async getImages() { return {}; },
    async refreshFast() { profile = { ...profile, rating: 15200 }; return profile; },
    prepareImages() { return new Promise(resolve => { resolveImages = resolve; }); }
  };
  const { node } = bootWebui(repository);
  await settle();
  node('refresh-fast').listeners.click();
  await settle();
  await settle();
  assert.equal(node('refresh-fast').disabled, false, '数据刷新完成后按钮必须恢复');
  assert.match(node('status').textContent, /正在准备|快速刷新完成/);
  assert.notEqual(node('status').textContent, '资料已加载');
  resolveImages({ images: {}, warnings: [] });
  await settle();
  await settle();
  assert.equal(node('status').textContent, '快速刷新已完成');
});

test('disclaimer uses required red emphasis and no AWMC credit', () => {
  const html = readFileSync('webroot/index.html', 'utf8');
  assert.match(html, /class="status disclaimer"/);
  assert.match(html, /本服务需要连接至华立科技 AIME/);
  assert.match(html, /notice-red">舞萌DX二维码/);
  assert.match(html, /notice-red">加密/);
  assert.match(html, /notice-red">在您的手机之外保存/);
  assert.match(html, /id="qr-notice"/);
  assert.match(html, /下次不再提示/);
  assert.match(html, /本服务禁止用于任何商业用途/);
  assert.doesNotMatch(html, /你可以将本服务用于商业用途/);
  assert.doesNotMatch(html, /AWMC/);
});
