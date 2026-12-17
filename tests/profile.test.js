/*
 * 共享资料服务的业务测试：自建 API + Turnstile + ratingToken 缓存。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const MaiProfile = require('../src/shared/profile.js');

const USERDATA_URL = 'https://wmapi.cloud.finall1008.top:7999/v1/userdata';
const RATING_URL = 'https://wmapi.cloud.finall1008.top:7999/v1/rating';
const CATALOG_URL = 'https://miruku.dxrating.net/api/v1/dxdata';
const TROPHY_URL = 'https://maimai.lxns.net/api/v0/maimai/trophy/';
const OFFICIAL_QR = 'https://wq.wahlap.net/qrcode/img/MAID' + 'C'.repeat(76) + '.png?v=1';
const QR_CODE = ('SGWCMAID' + 'C'.repeat(76)).slice(-64);

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function createFakeBridge(options = {}) {
  const config = clone(options.config) || {};
  const storage = clone(options.storage) || {};
  const files = clone(options.files) || {};
  const routes = options.routes || {};
  const calls = { net: [], configSet: [] };

  return {
    config,
    storage,
    files,
    calls,
    bridge: {
      config: {
        async get(key) {
          if (key === undefined) return clone(config);
          return key in config ? clone(config[key]) : null;
        },
        async set(key, value) {
          calls.configSet.push(key);
          config[key] = clone(value);
          return true;
        }
      },
      storage: {
        async get(key) {
          return key in storage ? clone(storage[key]) : null;
        },
        async set(key, value) {
          storage[key] = clone(value);
          return true;
        },
        async remove(key) {
          delete storage[key];
          return true;
        },
        async keys() {
          return Object.keys(storage);
        }
      },
      files: {
        async writeText(path, content) {
          files[path] = content;
          return true;
        },
        async readText(path) {
          if (!(path in files)) throw Object.assign(new Error('文件不存在。'), { code: 'ERROR' });
          return files[path];
        },
        async remove(path) {
          delete files[path];
          return true;
        },
        async list() {
          return [];
        }
      },
      net: {
        async request(payload) {
          calls.net.push(payload);
          const route = routes[payload.url];
          if (route === undefined) throw new Error('测试未配置的请求：' + payload.url);
          if (typeof route === 'function') return route(payload);
          if (route instanceof Error) throw route;
          return clone(route);
        }
      }
    }
  };
}

function jsonRoute(value) {
  return { status: 200, body: JSON.stringify(value) };
}

function userData(overrides = {}) {
  return {
    userName: '测试玩家',
    playerRating: 15200,
    playCount: 1300,
    iconId: 11,
    plateId: 22,
    frameId: 33,
    titleId: 0,
    courseRank: 4,
    classRank: 3,
    ...overrides
  };
}

function ratingData(overrides = {}) {
  return {
    rating: 0,
    ratingList: [{ musicId: 11761, level: 3, achievement: 1007003, romVersion: 25005 }],
    newRatingList: [{ musicId: 11847, level: 3, achievement: 1005127, romVersion: 25501 }],
    nextRatingList: [],
    nextNewRatingList: [],
    udemae: {},
    ...overrides
  };
}

const CATALOG = [
  { id: 11761, title: '病み垢ステロイド', type: 'DX', level: ['5', '7+', '11', '13+'], ds: [5.0, 7.8, 11.0, 13.9] },
  { id: 11847, title: 'テスト曲', type: 'STD', level: ['4', '6', '9', '12'], ds: [4.0, 6.0, 9.0, 12.0] }
];


function catalogCache() {
  const map = {};
  CATALOG.forEach(song => {
    map[String(song.id)] = {
      title: song.title, type: song.type, level: song.level, ds: song.ds,
      maxDx: song.level.map(() => 0), artist: '', coverUrl: ''
    };
  });
  return JSON.stringify(map);
}

function successfulRoutes(token = 'v1.self-token') {
  return {
    [USERDATA_URL]: jsonRoute({ userData: userData(), ratingToken: token }),
    [RATING_URL]: jsonRoute({ userRating: ratingData() }),
    [CATALOG_URL]: jsonRoute(CATALOG)
  };
}

function boundBridge(overrides = {}) {
  return createFakeBridge({
    config: { settings: { accountId: 'acct-existing' } },
    storage: {
      ratingToken: 'v1.existing',
      profile: {
        ...MaiProfile.emptyProfile(),
        account: 'acct-existing',
        name: '旧玩家',
        rating: 15100,
        playCount: 1200,
        iconId: 256001,
        plateId: 559501,
        frameId: 559504,
        titleId: 0,
        title: '旧称号',
        titleColor: 'gold',
        courseRank: 5,
        classRank: 2,
        publicUpdatedAt: 100,
        fullUpdatedAt: 200
      }
    },
    routes: successfulRoutes(),
    files: { 'cache/catalog-slim.json': catalogCache() },
    ...overrides
  });
}

test('绑定：先 Turnstile，再 userdata -> rating -> catalog，并保存 token 而不保存 USERID', async () => {
  const fake = createFakeBridge({ routes: successfulRoutes() });
  const repository = MaiProfile.createRepository(fake.bridge);

  await assert.rejects(() => repository.bindFast(OFFICIAL_QR), /请先完成人机验证/);
  assert.equal(fake.calls.net.length, 0);

  const bound = await repository.bindFast(OFFICIAL_QR, 'turnstile-token');
  assert.match(bound.accountId, /^acct-/);
  assert.deepEqual(fake.calls.net.map(call => call.url), [USERDATA_URL, RATING_URL, CATALOG_URL]);
  assert.equal(fake.calls.net[0].method, 'POST');
  assert.equal(fake.calls.net[0].headers['CF-Turnstile-Response'], 'turnstile-token');
  assert.deepEqual(JSON.parse(fake.calls.net[0].body), { sgwcmAimeId: QR_CODE });
  assert.deepEqual(JSON.parse(fake.calls.net[1].body), { ratingToken: 'v1.self-token' });
  assert.deepEqual(fake.config.settings, { accountId: bound.accountId });
  assert.equal(fake.storage.ratingToken, 'v1.self-token');

  const profile = await repository.getProfile();
  assert.equal(profile.account, bound.accountId);
  assert.equal(profile.name, '测试玩家');
  assert.equal(profile.rating, 15200);
  assert.equal(profile.playCount, 1300);
  assert.equal(profile.iconId, 11);
  assert.equal(profile.plateId, 22);
  assert.equal(profile.frameId, 33);
  assert.equal(profile.courseRank, 4);
  assert.equal(profile.classRank, 3);
  assert.equal(profile.b35[0].song_id, 11761);
  assert.equal(profile.b35[0].title, '病み垢ステロイド');
  assert.equal(profile.b35[0].ds, 13.9);
  assert.equal(profile.b35[0].achievements, 100.7003);
  assert.equal(profile.b35[0].rate, 'sssp');
  assert.equal(profile.b35[0].dxScore, null);
  assert.equal(profile.b35[0].ra, 312);
  assert.equal(profile.b15[0].title, 'テスト曲');
  assert.equal(profile.b15[0].ra, 270);
  assert.ok(profile.fullUpdatedAt > 0);
  assert.equal(JSON.stringify(fake.config).includes(QR_CODE), false);
  assert.equal(JSON.stringify(fake.storage).includes(QR_CODE), false);
});

test('快速刷新：只用 ratingToken 调 rating，不提交二维码，装饰和姓名保留，且按 B35+B15 更新 Rating', async () => {
  const fake = boundBridge();
  const repository = MaiProfile.createRepository(fake.bridge);

  const profile = await repository.refreshFast();
  assert.deepEqual(fake.calls.net.map(call => call.url), [RATING_URL]);
  assert.deepEqual(JSON.parse(fake.calls.net[0].body), { ratingToken: 'v1.existing' });
  assert.equal(profile.name, '旧玩家');
  assert.equal(profile.rating, 582, 'rating.rating 为 0 时按 B35+B15 单曲 RA 求和更新总 Rating');
  assert.equal(profile.b35[0].ra, 312);
  assert.equal(profile.b15[0].ra, 270);
  assert.equal(profile.playCount, 1200);
  assert.equal(profile.iconId, 256001);
  assert.equal(profile.plateId, 559501);
  assert.equal(profile.title, '旧称号');
  assert.equal(profile.account, 'acct-existing');
  assert.equal(profile.fullUpdatedAt, 200);
  assert.ok(profile.publicUpdatedAt > 100);
  assert.equal(profile.b35[0].song_id, 11761);
  assert.equal(profile.b15[0].song_id, 11847);
  assert.deepEqual(fake.storage.profile, profile);
});

test('未绑定或无 token 时不发请求', async () => {
  const unbound = createFakeBridge({ config: { settings: {} }, storage: {} });
  await assert.rejects(() => MaiProfile.createRepository(unbound.bridge).refreshFast(), /请先在主屏绑定账号/);
  assert.equal(unbound.calls.net.length, 0);

  const noToken = createFakeBridge({ config: { settings: { accountId: 'acct-x' } }, storage: {} });
  await assert.rejects(() => MaiProfile.createRepository(noToken.bridge).refreshFast(), /登录凭据不存在/);
  assert.equal(noToken.calls.net.length, 0);
});

test('rating token 失效时保留缓存，不写坏资料', async () => {
  const fake = boundBridge({
    routes: {
      ...successfulRoutes(),
      [RATING_URL]: { status: 401, body: '{"error":{"code":"invalid_token"}}' }
    }
  });
  const repository = MaiProfile.createRepository(fake.bridge);
  await assert.rejects(() => repository.refreshFast(), /登录凭据已失效/);
  assert.equal(fake.storage.profile.name, '旧玩家');
  assert.equal(fake.storage.profile.b35.length, 0);
  assert.equal(fake.storage.ratingToken, 'v1.existing');
});

test('完整资料：二维码 + Turnstile，成功后更新 token、字段和成绩', async () => {
  const fake = boundBridge();
  const repository = MaiProfile.createRepository(fake.bridge);

  const profile = await repository.refreshFull(OFFICIAL_QR, 'full-turnstile');
  assert.deepEqual(fake.calls.net.map(call => call.url), [USERDATA_URL, RATING_URL, CATALOG_URL]);
  assert.equal(fake.calls.net[0].headers['CF-Turnstile-Response'], 'full-turnstile');
  assert.deepEqual(JSON.parse(fake.calls.net[0].body), { sgwcmAimeId: QR_CODE });
  assert.equal(profile.account, 'acct-existing');
  assert.equal(profile.name, '测试玩家');
  assert.equal(profile.rating, 15200);
  assert.equal(profile.iconId, 11);
  assert.equal(profile.title, '旧称号', '同 titleId 保留已有称号文字');
  assert.equal(fake.storage.ratingToken, 'v1.self-token');
  assert.equal(profile.b35[0].song_id, 11761);
  assert.ok(profile.fullUpdatedAt > 200);
});

test('完整资料缺少 Turnstile 时不请求；未绑定账号直接拒绝', async () => {
  const fake = boundBridge();
  const repository = MaiProfile.createRepository(fake.bridge);
  await assert.rejects(() => repository.refreshFull(OFFICIAL_QR), /请先完成人机验证/);
  assert.equal(fake.calls.net.length, 0);

  const unbound = createFakeBridge({ config: { settings: {} }, storage: {} });
  await assert.rejects(
    () => MaiProfile.createRepository(unbound.bridge).refreshFull(OFFICIAL_QR, 'token'),
    /请先绑定账号/
  );
  assert.equal(unbound.calls.net.length, 0);
});

test('userdata 失败时不覆盖旧绑定、token 或缓存', async () => {
  const fake = boundBridge({
    routes: {
      ...successfulRoutes(),
      [USERDATA_URL]: { status: 401, body: '{"error":{"code":"aime_auth_failed","message":"Aime 校验未通过"}}' }
    }
  });
  const repository = MaiProfile.createRepository(fake.bridge);
  await assert.rejects(() => repository.refreshFull(OFFICIAL_QR, 'token'), /请求失败（401）：Aime 校验未通过/);
  assert.deepEqual(fake.config.settings, { accountId: 'acct-existing' });
  assert.equal(fake.storage.ratingToken, 'v1.existing');
  assert.equal(fake.storage.profile.name, '旧玩家');
  assert.equal(fake.calls.net.filter(call => call.url === RATING_URL).length, 0);
});

test('称号元数据获取失败不影响资料，曲目缺失时跳过成绩', async () => {
  const fake = boundBridge({
    routes: {
      ...successfulRoutes('v1.with-title'),
      [USERDATA_URL]: jsonRoute({ userData: userData({ titleId: 508571 }), ratingToken: 'v1.with-title' }),
      [TROPHY_URL + '508571']: { status: 500, body: '{}' },
      [CATALOG_URL]: jsonRoute([CATALOG[0]])
    }
  });
  fake.storage.profile.titleId = 508571;
  fake.storage.profile.title = '旧称号';
  const repository = MaiProfile.createRepository(fake.bridge);
  const profile = await repository.refreshFull(OFFICIAL_QR, 'token');
  assert.equal(profile.titleId, 508571);
  assert.equal(profile.title, '旧称号');
  assert.equal(profile.titleColor, 'gold');
  assert.equal(profile.b15.length, 0, '目录没有的曲目跳过');
});

test('二维码解析与设置规范化', () => {
  assert.equal(MaiProfile.parseOfficialQr(OFFICIAL_QR), 'SGWCMAID' + 'C'.repeat(76));
  assert.equal(MaiProfile.standardQrCode(OFFICIAL_QR), QR_CODE);
  assert.deepEqual(MaiProfile.normalizeSettings({ accountId: ' acct-1 ' }), { accountId: 'acct-1' });
  assert.deepEqual(MaiProfile.normalizeSettings({ saltUserId: '123' }), { accountId: '' });
  assert.equal(MaiProfile.challengeUrl, 'https://wmapi.cloud.finall1008.top:7999/challenge');
});

test('图片缓存仍按 kind/id 复用，并在缓存命中时不重复下载', async () => {
  const profile = {
    ...MaiProfile.emptyProfile(),
    account: 'acct-existing',
    iconId: 256001,
    plateId: 559501,
    frameId: 0,
    courseRank: 0,
    classRank: 0
  };
  const fake = createFakeBridge({
    config: { settings: { accountId: 'acct-existing' } },
    storage: { profile },
    routes: {
      'https://assets2.lxns.net/maimai/icon/256001.png': { status: 200, bodyBase64: 'AAAA' },
      'https://assets2.lxns.net/maimai/plate/559501.png': { status: 200, bodyBase64: 'BBBB' }
    }
  });
  const repository = MaiProfile.createRepository(fake.bridge);
  const processed = [];
  const first = await repository.prepareImages(profile, async (dataUrl, options) => {
    processed.push(options);
    return 'data:' + (options.lossy ? 'image/webp' : 'image/png') + ';base64,' + options.kind;
  });
  assert.deepEqual(first.warnings, []);
  assert.equal(first.images.icon, 'data:image/png;base64,icon');
  assert.equal(first.images.plate, 'data:image/webp;base64,plate');
  assert.equal(fake.calls.net.length, 2);
  assert.equal(fake.files['cache/images/icon-256001.txt'], 'data:image/png;base64,icon');

  const second = await repository.prepareImages(profile, async () => {
    throw new Error('缓存命中不应重新处理');
  });
  assert.equal(second.images.icon, 'data:image/png;base64,icon');
  assert.equal(fake.calls.net.length, 2);
});

test('snapshot 只读取头像、姓名框和背景，不读取单曲曲绘', async () => {
  const fake = createFakeBridge({ files: {
    'cache/images/icon-1.txt': 'data:image/png;base64,icon',
    'cache/images/plate-2.txt': 'data:image/png;base64,plate',
    'cache/images/frame-3.txt': 'data:image/webp;base64,frame'
  } });
  const repository = MaiProfile.createRepository(fake.bridge);
  const images = await repository.getSnapshotImages({ iconId: 1, plateId: 2, frameId: 3, courseRank: 4 });
  assert.deepEqual(Object.keys(images), ['icon', 'plate', 'frame']);
  assert.equal(fake.calls.net.length, 0);
});

test('图片素材遇到 5xx 会有限重试，成功一次后继续', async () => {
  let attempts = 0;
  const fake = createFakeBridge({
    config: { settings: { accountId: 'acct-retry' } },
    routes: {
      'https://assets2.lxns.net/maimai/icon/9.png': () => {
        attempts++;
        return attempts < 2
          ? { status: 502, bodyBase64: '' }
          : { status: 200, bodyBase64: 'AAAA' };
      }
    }
  });
  const repository = MaiProfile.createRepository(fake.bridge);
  const result = await repository.prepareImages({ iconId: 9, plateId: 0, frameId: 0, courseRank: 0, classRank: 0 }, async function () {
    return 'data:image/png;base64,retried';
  });
  assert.equal(attempts, 2);
  assert.equal(result.warnings.length, 0);
  assert.equal(result.images.icon, 'data:image/png;base64,retried');
});

test('DXRating dxdata：按 internalId 映射定数、曲绘并缓存精简条目', async () => {
  const dxdata = {
    schemaVersion: 1,
    songs: [{
      title: 'DXRating 曲', artist: '作者', imageName: 'abc123', version: 'CiRCLE',
      sheets: [{
        internalId: 11761, type: 'dx', difficulty: 'master', level: '13+',
        internalLevelValue: 13.9, noteCounts: { total: 700 }
      }]
    }]
  };
  const fake = boundBridge({
    files: {},
    routes: { ...successfulRoutes(), [CATALOG_URL]: jsonRoute(dxdata) }
  });
  const repository = MaiProfile.createRepository(fake.bridge);
  const profile = await repository.refreshFull(OFFICIAL_QR, 'token');
  assert.equal(profile.b35[0].title, 'DXRating 曲');
  assert.equal(profile.b35[0].ds, 13.9);
  assert.equal(profile.b35[0].coverUrl, 'https://shama.dxrating.net/images/cover/v2/abc123.jpg');
  const shard = 11761 % 8;
  assert.equal(shard, 1);
  const cache = JSON.parse(fake.files['cache/catalog/' + shard + '.json']);
  assert.deepEqual(Object.keys(cache), ['11761']);
  assert.equal(cache['11761'].maxDx[3], 2100);
});

test('B50 换歌后快速刷新仍能从全量分片缓存命中新曲', async () => {
  let ratingCalls = 0;
  const dxdata = {
    schemaVersion: 1,
    songs: [
      { title: '旧曲', artist: 'A', imageName: 'old', sheets: [
        { internalId: 11761, type: 'dx', difficulty: 'master', level: '13', internalLevelValue: 13.0, noteCounts: { total: 100 } }
      ] },
      { title: '新曲', artist: 'B', imageName: 'new', sheets: [
        { internalId: 99999, type: 'dx', difficulty: 'master', level: '14', internalLevelValue: 14.0, noteCounts: { total: 200 } }
      ] }
    ]
  };
  const routes = {
    ...successfulRoutes(),
    [CATALOG_URL]: jsonRoute(dxdata),
    [RATING_URL]: () => {
      ratingCalls++;
      return jsonRoute({ userRating: ratingData({ ratingList: [
        { musicId: ratingCalls === 1 ? 11761 : 99999, level: 3, achievement: 1000000, romVersion: 25005 }
      ], newRatingList: [] }) });
    }
  };
  const fake = boundBridge({ files: {}, routes });
  const repository = MaiProfile.createRepository(fake.bridge);
  await repository.refreshFull(OFFICIAL_QR, 'token');
  const profile = await repository.refreshFast();
  assert.equal(profile.b35[0].title, '新曲');
  assert.equal(profile.b35[0].coverUrl, 'https://shama.dxrating.net/images/cover/v2/new.jpg');
  assert.equal(profile.b35[0].ra, 302);
  assert.equal(profile.rating, 302);
  assert.deepEqual(fake.calls.net.map(call => call.url), [USERDATA_URL, RATING_URL, CATALOG_URL, RATING_URL]);
});

test('单曲 Rating 计算覆盖评级系数边界、2027 AP +1 与异常输入', () => {
  assert.equal(MaiProfile.scoreRating(14.9, 1005678), 335);
  assert.equal(MaiProfile.scoreRating(14.9, 1005678, 'ap'), 336);
  assert.equal(MaiProfile.scoreRating(14.9, 1005678, 'app'), 336);
  assert.equal(MaiProfile.scoreRating(14.9, 1005678, 'fc'), 335);
  assert.equal(MaiProfile.scoreRating(14.9, 1010000), 336);
  assert.equal(MaiProfile.scoreRating(13.0, 1004999), 290);
  assert.equal(MaiProfile.scoreRating(13.0, 1000000), 280);
  assert.equal(MaiProfile.scoreRating(14.4, 999999), 308);
  assert.equal(MaiProfile.scoreRating(14.4, 998056), 303);
  assert.equal(MaiProfile.scoreRating(13.0, 970000), 252);
  assert.equal(MaiProfile.scoreRating(13.0, 50000), 0);
  assert.equal(MaiProfile.scoreRating(0, 1005000), null);
});

test('舞萌 DX 2027 dxdata：正确映射 remaster、优先采用国服定数并在旧缓存升级时自动重拉', async () => {
  const dxdata = {
    schemaVersion: 1,
    songs: [{
      title: '2027 测试曲', artist: '作者', imageName: 'c2027', version: 'CiRCLE',
      sheets: [
        {
          internalId: 11761, type: 'dx', difficulty: 'remaster', level: '14+',
          internalLevelValue: 14.6,
          serverOverrides: { cn: { level: '14', levelValue: 14.5 } },
          multiverInternalLevelValue: { 'CiRCLE': 14.4, 'CiRCLE PLUS': 14.5 },
          noteCounts: { total: 800 }
        },
        {
          internalId: 11847, type: 'dx', difficulty: 'master', level: '13+',
          internalLevelValue: 13.9,
          multiverInternalLevelValue: { 'CiRCLE': 13.7, 'CiRCLE PLUS': 13.8 },
          noteCounts: { total: 600 }
        }
      ]
    }]
  };
  const fake = boundBridge({
    files: {
      'cache/catalog/1.json': JSON.stringify({
        '11761': { title: '旧缓存', type: 'DX', level: ['', '', '', '14'], ds: [0, 0, 0, 14.0], maxDx: [0, 0, 0, 100], artist: '', coverUrl: '' }
      })
    },
    routes: {
      ...successfulRoutes(),
      [CATALOG_URL]: jsonRoute(dxdata),
      [RATING_URL]: jsonRoute({
        userRating: ratingData({
          ratingList: [{ musicId: 11761, level: 4, achievement: 1010000, romVersion: 26000 }],
          newRatingList: [{ musicId: 11847, level: 3, achievement: 1005000, romVersion: 26000 }]
        })
      })
    }
  });
  const repository = MaiProfile.createRepository(fake.bridge);
  const profile = await repository.refreshFull(OFFICIAL_QR, 'token');
  assert.equal(profile.b35[0].level_index, 4);
  assert.equal(profile.b35[0].level, '14', '优先使用国服 serverOverrides.cn 标级');
  assert.equal(profile.b35[0].ds, 14.5, '优先使用国服 serverOverrides.cn 定数而非日服 MAGiCAL');
  assert.equal(profile.b35[0].fc, 'app', '101.0000% 自动标记 AP+');
  assert.equal(profile.b35[0].ra, 327, '14.5 SSS+ 基础 326 + AP 加分 1 = 327');
  assert.equal(profile.b15[0].ds, 13.8, '无 cn override 时优先使用 CiRCLE PLUS 定数而非日服 MAGiCAL');

  // 写入无 v 字段的旧分片缓存，确认 ensureCatalog 会自动刷新升级
  fake.files['cache/catalog/1.json'] = JSON.stringify({
    '11761': { title: '旧缓存', type: 'DX', level: ['', '', '', '', '14+'], ds: [0, 0, 0, 0, 14.6], maxDx: [0, 0, 0, 0, 2400], artist: '', coverUrl: '' }
  });
  const catalogCallsBefore = fake.calls.net.filter(c => c.url === CATALOG_URL).length;
  await repository.ensureCatalog();
  const catalogCallsAfter = fake.calls.net.filter(c => c.url === CATALOG_URL).length;
  assert.equal(catalogCallsAfter, catalogCallsBefore + 1, '旧版本缓存应触发主屏自动重拉 2027 曲库');
});

test('快速刷新优先采用服务端非零 rating，缺定数或空列表时保留旧 Rating', async () => {
  const serverRated = boundBridge({
    routes: {
      ...successfulRoutes(),
      [RATING_URL]: jsonRoute({ userRating: ratingData({ rating: 15321 }) })
    }
  });
  const withServerRating = await MaiProfile.createRepository(serverRated.bridge).refreshFast();
  assert.equal(withServerRating.rating, 15321);

  const missingDsCatalog = JSON.stringify({
    '11761': { title: '缺定数曲', type: 'DX', level: ['5', '7+', '11', '13+'], ds: [5.0, 7.8, 11.0, 0], maxDx: [1, 1, 1, 1], artist: '', coverUrl: '' },
    '11847': { title: 'テスト曲', type: 'STD', level: ['4', '6', '9', '12'], ds: [4.0, 6.0, 9.0, 12.0], maxDx: [1, 1, 1, 1], artist: '', coverUrl: '' }
  });
  const incomplete = boundBridge({
    files: { 'cache/catalog-slim.json': missingDsCatalog }
  });
  const withMissingDs = await MaiProfile.createRepository(incomplete.bridge).refreshFast();
  assert.equal(withMissingDs.b35[0].ra, null);
  assert.equal(withMissingDs.b15[0].ra, 270);
  assert.equal(withMissingDs.rating, 15100, '存在缺定数曲目时不以残缺总和覆盖原有 Rating');

  const empty = boundBridge({
    routes: {
      ...successfulRoutes(),
      [RATING_URL]: jsonRoute({ userRating: ratingData({ ratingList: [], newRatingList: [] }) })
    }
  });
  const withEmptyList = await MaiProfile.createRepository(empty.bridge).refreshFast();
  assert.equal(withEmptyList.rating, 15100, '空列表时不把原有 Rating 清零');
});

test('分片缓存读取按目标 ID 过滤，避免在背屏 QuickJS 中堆积无关曲目', async () => {
  const shard1 = {};
  for (let i = 0; i < 40; i++) {
    const id = 10001 + i * 8;
    shard1[String(id)] = { v: 2, title: '无关曲' + i, type: 'DX', level: ['1', '2', '3', '13'], ds: [1, 2, 3, 13.0], maxDx: [1, 1, 1, 100], artist: '', coverUrl: '' };
  }
  shard1['11761'] = { v: 2, title: '目标曲', type: 'DX', level: ['5', '7+', '11', '13+'], ds: [5.0, 7.8, 11.0, 13.8], maxDx: [100, 200, 300, 2100], artist: 'A', coverUrl: '' };
  const fake = boundBridge({
    files: {
      'cache/catalog/1.json': JSON.stringify(shard1),
      'cache/catalog/7.json': JSON.stringify({
        '11847': { v: 2, title: '目标新曲', type: 'STD', level: ['4', '6', '9', '12'], ds: [4.0, 6.0, 9.0, 12.0], maxDx: [100, 200, 300, 1800], artist: 'B', coverUrl: '' }
      })
    },
    storage: {
      ratingToken: 'rt-1',
      profile: {
        ...MaiProfile.emptyProfile(),
        account: 'acct-existing',
        b35: [{ song_id: 11761, title: '目标曲', type: 'DX', level_index: 3, level: '13+', ds: 13.8, achievements: 100.5 }],
        b15: []
      }
    }
  });
  const repository = MaiProfile.createRepository(fake.bridge);
  const catalog = await repository.ensureCatalog();
  assert.deepEqual(Object.keys(catalog), ['11761'], '同分片内未命中的曲目不应留在内存 map 中');
});
