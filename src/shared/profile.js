/*
 * 舞萌背屏卡片模块 · 共享资料服务。
 *
 * 设置页（webroot）、背屏卡片（card）与后台（background）共用同一套业务规则：配置、业务存储、
 * 快速刷新/完整资料查询、Turnstile 绑定和动态图片缓存。经典脚本 IIFE，浏览器与背屏宿主
 * 通过 globalThis.MaiProfile 访问；Node 下可 require 用于测试。
 *
 * 数据分布（与模块开发指南一致）：
 *   config.settings  -> { accountId } 三端可读；仅用于本机缓存归属，不是游戏 UserID
 *   storage.ratingToken -> 自建 API 签发的 bearer token，独立键
 *   storage.profile  -> 玩家资料 + account（所属本机绑定）
 *   files cache/images/<kind>-<id>.txt -> 逐张 Data URL 文本（<= 512 KiB 读取限制）
 */
(function (global) {
  'use strict';

  var CONFIG_KEY = 'settings';
  var TOKEN_KEY = 'ratingToken';
  var PROFILE_KEY = 'profile';
  var IMAGE_CACHE_DIR = 'cache/images';
  var CATALOG_CACHE_PATH = 'cache/catalog-slim.json';
  var CATALOG_CACHE_DIR = 'cache/catalog';
  var CATALOG_SHARDS = 8;
  var CATALOG_VERSION = 2;
  var CN_VERSION_FALLBACKS = ['CiRCLE PLUS', 'CiRCLE'];

  var API_BASE = 'https://wmapi.cloud.finall1008.top:7999';
  var CHALLENGE_URL = API_BASE + '/challenge';
  var CATALOG_URL = 'https://miruku.dxrating.net/api/v1/dxdata';
  var DX_COVER_BASE = 'https://shama.dxrating.net/images/cover/v2/';
  var DIFFICULTY_INDEX = { basic: 0, advanced: 1, expert: 2, master: 3, remaster: 4, 're:master': 4 };
  var TROPHY_API = 'https://maimai.lxns.net/api/v0/maimai/trophy/';
  var ASSET_BASE = 'https://assets2.lxns.net/maimai/';
  var RANK_BASE = 'https://maimai.lxns.net/assets/maimai/';

  /** 完整资料查询：单次 180 秒读取等待；超时不重试。 */
  var FULL_TIMEOUT_MS = 180000;
  /** bridge.files.readText 的上限；每张缓存文本必须能读回来。 */
  var MAX_CACHE_BYTES = 512 * 1024;

  var IMAGE_KINDS = ['icon', 'plate', 'frame', 'course', 'class'];
  var SNAPSHOT_IMAGE_KINDS = ['icon', 'plate', 'frame'];
  /** 与首帧一起同步送达的缓存字段：玻璃纹理与曲绘图集。 */
  var SNAPSHOT_IMAGE_EXTRAS = ['glassProfile', 'glassScore', 'covers', 'coverIds', 'coverSize', 'songInfo'];
  /** 资料字段 -> 图片缓存键。 */
  var IMAGE_ID_FIELDS = {
    icon: 'iconId',
    plate: 'plateId',
    frame: 'frameId',
    course: 'courseRank',
    class: 'classRank'
  };
  /** 沿用旧 App 的显示尺寸与格式策略：背景 WebP，透明素材 PNG，不放大原图。 */
  var IMAGE_SPECS = {
    icon: { maxWidth: 146, maxHeight: 146, lossy: false, mime: 'image/png' },
    plate: { maxWidth: 568, maxHeight: 92, lossy: true, mime: 'image/png' },
    frame: { maxWidth: 1424, maxHeight: 596, lossy: true, mime: 'image/png' },
    course: { maxWidth: 112, maxHeight: 45, lossy: false, mime: 'image/webp' },
    class: { maxWidth: 92, maxHeight: 55, lossy: false, mime: 'image/webp' }
  };

  function imageUrl(kind, id) {
    if (kind === 'course') return RANK_BASE + 'course_rank/' + id + '.webp';
    if (kind === 'class') return RANK_BASE + 'class_rank/' + id + '.webp';
    return ASSET_BASE + kind + '/' + id + '.png';
  }

  function cachePath(kind, id) {
    return IMAGE_CACHE_DIR + '/' + kind + '-' + id + '.txt';
  }

  /** AOD 首帧只保留头像、姓名框和背景；曲绘仍按当前歌曲异步读取。 */
  function snapshotImages(images) {
    var selected = {};
    SNAPSHOT_IMAGE_KINDS.forEach(function (kind) {
      if (images && images[kind]) selected[kind] = images[kind];
    });
    SNAPSHOT_IMAGE_EXTRAS.forEach(function (key) {
      if (images && images[key] !== undefined) selected[key] = images[key];
    });
    return selected;
  }

  function now() {
    return Date.now();
  }

  function toInt(value, fallback) {
    var n = typeof value === 'number' ? value : parseInt(value, 10);
    return typeof n === 'number' && isFinite(n) ? Math.trunc(n) : fallback;
  }

  function toText(value, fallback) {
    if (value === undefined || value === null) return fallback;
    return typeof value === 'string' ? value : String(value);
  }

  function errorMessage(error) {
    if (!error) return '未知错误';
    if (typeof error === 'string') return error;
    return error.message || error.code || '未知错误';
  }

  function fail(message, extra) {
    var error = new Error(message);
    if (extra) for (var key in extra) if (Object.prototype.hasOwnProperty.call(extra, key)) error[key] = extra[key];
    return error;
  }

  /** 与旧实现一致：空对象补齐默认字段。 */
  function emptyProfile() {
    return {
      name: '',
      rating: 0,
      playCount: 0,
      iconId: 0,
      plateId: 0,
      frameId: 0,
      titleId: 0,
      title: '',
      titleColor: 'normal',
      courseRank: 0,
      classRank: 0,
      publicUpdatedAt: 0,
      fullUpdatedAt: 0,
      account: '',
      b35: [],
      b15: []
    };
  }

  // Rating 接口只提供 musicId/level/achievement，标题、难度、定数由 DXRating dxdata 补齐。
  function normalizeScores(value, limit) {
    if (!Array.isArray(value)) return [];
    return value.slice(0, limit).filter(function (s) {
      return s && Number(s.song_id) > 0 && Number(s.level_index) >= 0 && Number(s.level_index) <= 4;
    }).map(function (s) {
      return { song_id: toInt(s.song_id, 0), title: toText(s.title, ''), type: toText(s.type, 'DX'),
        level_index: toInt(s.level_index, 0), level: toText(s.level, ''), ds: Number(s.ds) || 0,
        achievements: Number(s.achievements) || 0, dxScore: s.dxScore === undefined || s.dxScore === null ? null : toInt(s.dxScore, 0),
        ra: s.ra === undefined || s.ra === null ? null : toInt(s.ra, 0),
        rate: toText(s.rate, ''), fc: toText(s.fc, ''), fs: toText(s.fs, ''),
        coverUrl: toText(s.coverUrl, ''), artist: toText(s.artist, ''),
        maxDx: Array.isArray(s.maxDx) ? s.maxDx : [] };
    });
  }

  function normalizePage(value) { return value === 1 || value === 2 ? value : 0; }

  function normalizeProfile(value) {
    var raw = value && typeof value === 'object' ? value : {};
    var profile = emptyProfile();
    profile.name = toText(raw.name, '');
    profile.rating = toInt(raw.rating, 0);
    profile.playCount = toInt(raw.playCount, 0);
    profile.iconId = toInt(raw.iconId, 0);
    profile.plateId = toInt(raw.plateId, 0);
    profile.frameId = toInt(raw.frameId, 0);
    profile.titleId = toInt(raw.titleId, 0);
    profile.title = toText(raw.title, '');
    profile.titleColor = toText(raw.titleColor, 'normal') || 'normal';
    profile.courseRank = toInt(raw.courseRank, 0);
    profile.classRank = toInt(raw.classRank, 0);
    profile.publicUpdatedAt = toInt(raw.publicUpdatedAt, 0);
    profile.fullUpdatedAt = toInt(raw.fullUpdatedAt, 0);
    profile.account = toText(raw.account, '');
    profile.b35 = normalizeScores(raw.b35, 35);
    profile.b15 = normalizeScores(raw.b15, 15);
    return profile;
  }

  function normalizeSettings(value) {
    var raw = value && typeof value === 'object' ? value : {};
    var accountId = toText(raw.accountId, '').trim();
    return { accountId: accountId };
  }

  /** 本机缓存归属；不是游戏 UserID，也不参与任何上游请求。 */
  function newAccountId() {
    return 'acct-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  // 舞萌 DX 评级系数表（[rawAchievement 下限, 系数 * 10]），rawAchievement = achievement * 10000。
  var RATING_FACTORS = [
    [1005000, 224],
    [1004999, 222],
    [1000000, 216],
    [999999, 214],
    [995000, 211],
    [990000, 208],
    [989999, 206],
    [980000, 203],
    [970000, 200],
    [969999, 176],
    [940000, 168],
    [900000, 152],
    [800000, 136],
    [799999, 128],
    [750000, 120],
    [700000, 112],
    [600000, 96],
    [500000, 80],
    [400000, 64],
    [300000, 48],
    [200000, 32],
    [100000, 16]
  ];

  function normalizeCombo(value) {
    if (typeof value === 'string') {
      var trimmed = value.trim().toLowerCase();
      if (trimmed === 'fc' || trimmed === 'fcp' || trimmed === 'ap' || trimmed === 'app') return trimmed;
      if (trimmed === 'fc+') return 'fcp';
      if (trimmed === 'ap+') return 'app';
      return '';
    }
    var num = toInt(value, 0);
    if (num === 1) return 'fc';
    if (num === 2) return 'fcp';
    if (num === 3) return 'ap';
    if (num === 4) return 'app';
    return '';
  }

  function scoreRating(ds, rawAchievement, fc) {
    var level = Number(ds);
    var raw = Math.trunc(Number(rawAchievement));
    if (!isFinite(level) || level <= 0 || !isFinite(raw) || raw < 0) return null;
    var factor10 = 0;
    for (var i = 0; i < RATING_FACTORS.length; i++) {
      if (raw >= RATING_FACTORS[i][0]) {
        factor10 = RATING_FACTORS[i][1];
        break;
      }
    }
    var capped = raw > 1005000 ? 1005000 : raw;
    var combo = normalizeCombo(fc);
    // 舞萌 DX 2027 (CiRCLE)：AP / AP+ 单曲 Rating 额外 +1；101.0000% 必为 AP+。
    var apBonus = (combo === 'ap' || combo === 'app' || (fc === undefined && raw >= 1010000)) ? 1 : 0;
    return Math.floor((Math.round(level * 10) * factor10 * capped) / 100000000) + apBonus;
  }

  function gradeFor(achievement) {
    if (achievement >= 100.5) return 'sssp';
    if (achievement >= 100) return 'sss';
    if (achievement >= 99.5) return 'ssp';
    if (achievement >= 99) return 'ss';
    if (achievement >= 98) return 'sp';
    if (achievement >= 97) return 's';
    if (achievement >= 94) return 'aaa';
    if (achievement >= 90) return 'aa';
    if (achievement >= 80) return 'a';
    if (achievement >= 75) return 'bbb';
    if (achievement >= 70) return 'bb';
    if (achievement >= 60) return 'b';
    if (achievement >= 50) return 'c';
    return 'd';
  }

  /**
   * 二维码内容 / 网页地址 -> 上游凭据。
   * 保留已验证的官方图片链接转换，其余格式原样交给上游校验。
   */
  function parseOfficialQr(input) {
    var raw = toText(input, '').trim();
    if (raw === '') throw new Error('请输入二维码内容或网页地址');
    var match = /^https?:\/\/wq\.wahlap\.net(?::[0-9]+)?\/([^?#]*)/i.exec(raw);
    if (match) {
      var segments = match[1].split('/');
      var basename = segments[segments.length - 1] || '';
      if (/^MAID[A-Za-z0-9]+\.png$/.test(basename)) return 'SGWC' + basename.slice(0, -'.png'.length);
    }
    return raw;
  }

  /**
   * 官方图片 URL / 原始 SGWCMAID -> 标准 64 位请求值。
   * 服务端仍按原协议取末 64 位，因此这里不把二维码写入任何持久化存储。
   */
  function standardQrCode(input) {
    var parsed = parseOfficialQr(input);
    var token = '';
    if (/^SGWCMAID[A-Za-z0-9]+$/.test(parsed) && parsed.length === 84) {
      token = parsed.slice(-64);
    } else if (/^https?:\/\//i.test(parsed)) {
      var matched = parsed.match(/MAID.{0,76}/);
      if (matched && matched[0].length >= 64) token = matched[0].slice(-64);
    }
    if (token.length !== 64) throw new Error('不支持的二维码格式');
    return token;
  }

  function apiMessage(body) {
    if (typeof body !== 'string' || body.trim() === '') return '';
    var parsed;
    try {
      parsed = JSON.parse(body);
    } catch (error) {
      return '';
    }
    if (!parsed || typeof parsed !== 'object') return '';
    var message = toText(parsed.msg, '') || toText(parsed.message, '') || toText(parsed.returnMessage, '');
    if (message === '' && parsed.error && typeof parsed.error === 'object') {
      message = toText(parsed.error.message, '') || toText(parsed.error.code, '');
    }
    return message.trim();
  }

  function parseNestedJson(text) {
    if (typeof text !== 'string' || text.trim() === '') return null;
    try {
      var parsed = JSON.parse(text);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (error) {
      return null;
    }
  }

  function createRepository(bridge, request) {
    if (!bridge || typeof bridge !== 'object') throw new Error('未连接卡片桥');
    // 设置页传入 fetch 请求函数；背屏与后台默认使用 bridge.net。
    if (request === undefined) {
      if (!bridge.net || typeof bridge.net.request !== 'function') throw new Error('卡片桥不可用：缺少背屏网络接口');
      request = function (options) { return bridge.net.request(options); };
    }
    if (!bridge.config || typeof bridge.config.get !== 'function') throw new Error('卡片桥不可用：缺少配置接口');
    if (!bridge.storage || typeof bridge.storage.get !== 'function') throw new Error('卡片桥不可用：缺少存储接口');

    /**
     * 单次请求。非 2xx 显式失败，响应无法解析为 JSON 时给出明确提示。
     * 超时由各端请求函数 reject（code=TIMEOUT）；这里不重试，也不吞掉错误码。
     */
    async function requestJson(options) {
      var payload = {
        url: options.url,
        method: options.method || 'GET',
        headers: options.headers || {},
        responseType: 'text'
      };
      if (options.body !== undefined) payload.body = options.body;
      if (options.timeoutMs !== undefined) payload.timeoutMs = options.timeoutMs;

      // 请求失败（含 TIMEOUT）原样抛出，绝不在这里重试。
      var response = await request(payload);
      if (!response || typeof response.status !== 'number') {
        throw fail('接口未返回有效响应');
      }
      if (response.status < 200 || response.status >= 300) {
        var detail = apiMessage(response.body) || ('HTTP ' + response.status);
        throw fail('请求失败（' + response.status + '）：' + detail, {
          status: response.status,
          apiMessage: detail
        });
      }
      var body = response.body;
      if (typeof body !== 'string' || body.trim() === '') {
        throw fail('接口未返回内容（HTTP ' + response.status + '）');
      }
      try {
        return JSON.parse(body);
      } catch (error) {
        throw fail('接口返回的数据无法解析为 JSON（HTTP ' + response.status + '）');
      }
    }

    function selfHeaders(turnstileToken) {
      var headers = { Accept: 'application/json' };
      if (turnstileToken !== undefined && turnstileToken !== null && turnstileToken !== '') {
        headers['Content-Type'] = 'application/json';
        headers['CF-Turnstile-Response'] = String(turnstileToken);
      }
      return headers;
    }

    /** config.settings：三端共享，只保存本机缓存归属。 */
    async function getCardSettings() {
      var raw = await bridge.config.get(CONFIG_KEY);
      return normalizeSettings(raw);
    }

    /** 兼容设置页旧调用名；不再读取网关令牌。 */
    async function getSettings() {
      return getCardSettings();
    }

    async function readToken() {
      var token = await bridge.storage.get(TOKEN_KEY);
      return toText(token, '').trim();
    }

    async function writeToken(token) {
      await bridge.storage.set(TOKEN_KEY, token);
    }

    async function readStoredProfile() {
      var raw = await bridge.storage.get(PROFILE_KEY);
      return raw && typeof raw === 'object' ? normalizeProfile(raw) : null;
    }

    async function writeProfile(profile) {
      await bridge.storage.set(PROFILE_KEY, profile);
      return profile;
    }

    /**
     * SGWCMAID + Turnstile -> /v1/userdata。二维码只用于当次请求，不写入存储。
     * 成功后才返回 userData 和 ratingToken。
     */
    async function requestUserData(qrInput, turnstileToken) {
      var qrCode = standardQrCode(qrInput);
      if (typeof turnstileToken !== 'string' || turnstileToken.trim() === '') {
        throw new Error('请先完成人机验证');
      }
      var reply = await requestJson({
        url: API_BASE + '/v1/userdata',
        method: 'POST',
        headers: selfHeaders(turnstileToken.trim()),
        body: JSON.stringify({ sgwcmAimeId: qrCode }),
        timeoutMs: FULL_TIMEOUT_MS
      });
      var user = reply && reply.userData;
      var token = reply && reply.ratingToken;
      if (!user || typeof user !== 'object') throw new Error('完整接口缺少 userData');
      if (typeof token !== 'string' || token === '') throw new Error('完整接口缺少 ratingToken');
      return { user: user, token: token };
    }

    async function loadRating(token) {
      var reply = await requestJson({
        url: API_BASE + '/v1/rating',
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ ratingToken: token }),
        timeoutMs: 60000
      });
      var rating = reply && reply.userRating;
      if (!rating || typeof rating !== 'object') throw new Error('rating 接口未返回 userRating');
      return rating;
    }

    function catalogShard(id) {
      var n = toInt(id, 0);
      return ((n % CATALOG_SHARDS) + CATALOG_SHARDS) % CATALOG_SHARDS;
    }

    async function readCatalogCache(ids) {
      var map = {};
      var need = null;
      if (ids && ids.length) {
        need = {};
        ids.forEach(function (id) { need[String(id)] = true; });
      }
      function pickFrom(source) {
        if (!source || typeof source !== 'object') return;
        if (need) {
          Object.keys(need).forEach(function (key) {
            if (source[key] && !map[key]) map[key] = source[key];
          });
        } else {
          Object.keys(source).forEach(function (key) { map[key] = source[key]; });
        }
      }
      try {
        var legacy = await bridge.files.readText(CATALOG_CACHE_PATH);
        var parsed = legacy ? JSON.parse(legacy) : null;
        pickFrom(parsed);
      } catch (error) { /* 旧单文件缓存不存在。 */ }
      var missing = (ids || []).filter(function (id) { return !map[String(id)]; });
      var shards = {};
      missing.forEach(function (id) { shards[catalogShard(id)] = true; });
      if (!ids || !ids.length) {
        for (var all = 0; all < CATALOG_SHARDS; all++) shards[all] = true;
      }
      var keys = Object.keys(shards).sort();
      for (var i = 0; i < keys.length; i++) {
        try {
          var text = await bridge.files.readText(CATALOG_CACHE_DIR + '/' + keys[i] + '.json');
          var part = text ? JSON.parse(text) : null;
          pickFrom(part);
        } catch (error) { /* 分片尚未写入。 */ }
      }
      return map;
    }

    async function writeCatalogCache(map) {
      var shards = {};
      for (var i = 0; i < CATALOG_SHARDS; i++) shards[i] = {};
      Object.keys(map).forEach(function (key) {
        var shard = catalogShard(key);
        shards[shard][key] = map[key];
      });
      try {
        for (var s = 0; s < CATALOG_SHARDS; s++) {
          await bridge.files.writeText(CATALOG_CACHE_DIR + '/' + s + '.json', JSON.stringify(shards[s]));
        }
        if (bridge.files.remove) await bridge.files.remove(CATALOG_CACHE_PATH).catch(function () {});
      } catch (error) {
        // 缓存失败不影响本次刷新；下次仍可从网络读取。
      }
    }

    function ratingIds(rating) {
      var ids = [];
      ['ratingList', 'newRatingList'].forEach(function (key) {
        var list = rating && rating[key];
        if (!Array.isArray(list)) return;
        list.forEach(function (item) {
          var id = toInt(item && item.musicId, 0);
          if (id > 0 && ids.indexOf(id) < 0) ids.push(id);
        });
      });
      return ids;
    }

    function resolveSheetLevel(sheet) {
      var cn = sheet && sheet.serverOverrides && sheet.serverOverrides.cn;
      var multiver = sheet && sheet.multiverInternalLevelValue;
      var level = cn && cn.level !== undefined && cn.level !== null && cn.level !== ''
        ? toText(cn.level, '')
        : toText(sheet && sheet.level, '');
      var ds = null;
      if (cn && cn.levelValue !== undefined && cn.levelValue !== null && isFinite(Number(cn.levelValue))) {
        ds = Number(cn.levelValue);
      } else if (multiver && typeof multiver === 'object') {
        for (var i = 0; i < CN_VERSION_FALLBACKS.length; i++) {
          var candidate = multiver[CN_VERSION_FALLBACKS[i]];
          if (candidate !== undefined && candidate !== null && isFinite(Number(candidate))) {
            ds = Number(candidate);
            break;
          }
        }
      }
      if (ds === null) ds = Number(sheet && sheet.internalLevelValue) || 0;
      return { level: level, ds: ds };
    }

    function catalogMap(raw) {
      var songs = Array.isArray(raw) ? raw : raw && Array.isArray(raw.songs) ? raw.songs : null;
      if (!songs) throw new Error('曲目数据格式错误');
      var map = {};
      songs.forEach(function (song) {
        if (!song || typeof song !== 'object') return;
        if (!Array.isArray(song.sheets)) {
          var legacyId = toInt(song.id, 0);
          if (legacyId <= 0) return;
          map[String(legacyId)] = {
            v: CATALOG_VERSION,
            title: toText(song.title, ''),
            type: toText(song.type, 'DX'),
            level: Array.isArray(song.level) ? song.level : [],
            ds: Array.isArray(song.ds) ? song.ds : [],
            maxDx: Array.isArray(song.maxDx) ? song.maxDx : [],
            artist: toText(song.artist, ''),
            coverUrl: toText(song.coverUrl, '')
          };
          return;
        }
        var coverUrl = song.imageName ? DX_COVER_BASE + song.imageName + '.jpg' : '';
        var groups = {};
        song.sheets.forEach(function (sheet) {
          var id = toInt(sheet && sheet.internalId, 0);
          var index = DIFFICULTY_INDEX[toText(sheet && sheet.difficulty, '').toLowerCase()];
          if (id <= 0 || index === undefined) return;
          var key = String(id);
          var entry = groups[key];
          if (!entry) {
            entry = groups[key] = {
              v: CATALOG_VERSION,
              title: toText(song.title, ''),
              type: toText(sheet.type, 'DX').toUpperCase(),
              level: [],
              ds: [],
              maxDx: [],
              artist: toText(song.artist, ''),
              coverUrl: coverUrl
            };
          }
          var resolved = resolveSheetLevel(sheet);
          entry.level[index] = resolved.level;
          entry.ds[index] = resolved.ds;
          entry.maxDx[index] = sheet.noteCounts && isFinite(Number(sheet.noteCounts.total))
            ? Number(sheet.noteCounts.total) * 3 : 0;
        });
        Object.keys(groups).forEach(function (id) { map[id] = groups[id]; });
      });
      return map;
    }

    function filterCatalog(map, ids) {
      if (!ids || !ids.length) return map;
      var filtered = {};
      ids.forEach(function (id) {
        var key = String(id);
        if (map[key]) filtered[key] = map[key];
      });
      return filtered;
    }

    function coversIds(map, ids, requireCurrentVersion) {
      if (!map || !ids) return true;
      return ids.every(function (id) {
        var entry = map[String(id)];
        // 旧版 50 首缓存没有 maxDx；主屏升级到 2027 后要求重新拉取国服定数与 Re:MASTER 谱面。
        if (!entry || !Array.isArray(entry.maxDx) || entry.maxDx.length === 0) return false;
        if (requireCurrentVersion && entry.v !== CATALOG_VERSION) return false;
        return true;
      });
    }

    /**
     * DXRating 的完整 dxdata 约 4.2MB，卡片桥单次结果 700KB 级就会丢失/截断；
     * 设置页 WebView 可以接收完整库。缓存全部曲目的精简条目并按 ID 分片，
     * 这样 B50 换歌后仍能按当前 ID 读取对应分片，不会只缓存旧 50 首。
     */
    async function loadCatalog(forceRefresh, neededIds) {
      var cached = await readCatalogCache(neededIds);
      if (!forceRefresh) {
        if (cached && coversIds(cached, neededIds)) return cached;
        throw new Error('曲目缓存未准备或缺新曲，请先在主屏刷新完整资料');
      }
      try {
        var catalog = await requestJson({
          url: CATALOG_URL,
          headers: { Accept: 'application/json' },
          timeoutMs: 60000
        });
        var full = catalogMap(catalog);
        await writeCatalogCache(full);
        return filterCatalog(full, neededIds);
      } catch (error) {
        if (cached && coversIds(cached, neededIds)) return cached;
        throw error;
      }
    }

    function scoreFromRating(item, catalog) {
      if (!item || typeof item !== 'object') return null;
      var songId = toInt(item.musicId, 0);
      var levelIndex = toInt(item.level, -1);
      var rawAchievement = Number(item.achievement);
      var song = catalog[String(songId)];
      if (songId <= 0 || levelIndex < 0 || levelIndex > 4 || !song || !isFinite(rawAchievement)) return null;
      var ds = Number(song.ds[levelIndex]) || 0;
      var achievement = rawAchievement / 10000;
      var fc = normalizeCombo(item.fc !== undefined ? item.fc : item.comboStatus);
      if (!fc && Math.trunc(rawAchievement) >= 1010000) fc = 'app';
      return {
        song_id: songId,
        title: song.title,
        type: song.type,
        level_index: levelIndex,
        level: toText(song.level[levelIndex], ''),
        ds: ds,
        achievements: achievement,
        dxScore: null,
        ra: scoreRating(ds, rawAchievement, fc || undefined),
        rate: gradeFor(achievement),
        fc: fc,
        fs: '',
        coverUrl: toText(song.coverUrl, ''),
        artist: toText(song.artist, ''),
        maxDx: Array.isArray(song.maxDx) ? song.maxDx : []
      };
    }

    function ratingScores(value, limit, catalog) {
      if (!Array.isArray(value)) return [];
      return normalizeScores(value.map(function (item) { return scoreFromRating(item, catalog); }).filter(Boolean), limit);
    }

    function sumScoreRatings(rating, b35, b15) {
      var expected = (Array.isArray(rating.ratingList) ? Math.min(rating.ratingList.length, 35) : 0)
        + (Array.isArray(rating.newRatingList) ? Math.min(rating.newRatingList.length, 15) : 0);
      var scores = b35.concat(b15);
      if (expected <= 0 || scores.length !== expected) return 0;
      var total = 0;
      for (var i = 0; i < scores.length; i++) {
        if (scores[i].ra === null || scores[i].ra === undefined) return 0;
        total += scores[i].ra;
      }
      return total;
    }

    function applyRating(profile, rating, catalog, estimateTotal) {
      var next = normalizeProfile(profile);
      next.b35 = ratingScores(rating.ratingList, 35, catalog);
      next.b15 = ratingScores(rating.newRatingList, 15, catalog);
      var ratingValue = toInt(rating.rating, 0);
      if (ratingValue > 0) {
        next.rating = ratingValue;
      } else if (estimateTotal) {
        var computed = sumScoreRatings(rating, next.b35, next.b15);
        if (computed > 0) next.rating = computed;
      }
      return next;
    }

    async function resolveTitle(previous, user) {
      var titleId = toInt(user.titleId, 0);
      var title = previous.titleId === titleId ? previous.title : '';
      var titleColor = previous.titleId === titleId ? previous.titleColor : 'normal';
      if (titleId > 0) {
        // 称号元数据失败不影响资料本身。
        try {
          var trophy = await requestJson({ url: TROPHY_API + titleId, headers: { Accept: 'application/json' } });
          if (trophy && trophy.name !== undefined) {
            title = toText(trophy.name, title);
            titleColor = toText(trophy.color, 'normal').toLowerCase() || 'normal';
          }
        } catch (error) {
          /* 保留已有称号文字 */
        }
      }
      return { titleId: titleId, title: title, titleColor: titleColor };
    }

    async function buildFullProfile(previous, user, accountId, rating, catalog) {
      var title = await resolveTitle(previous, user);
      var next = normalizeProfile(previous);
      next.account = accountId;
      next.name = user.userName === undefined ? previous.name : toText(user.userName, previous.name);
      next.rating = user.playerRating === undefined ? previous.rating : toInt(user.playerRating, previous.rating);
      next.playCount = user.playCount === undefined ? previous.playCount : toInt(user.playCount, previous.playCount);
      next.iconId = toInt(user.iconId, 0);
      next.plateId = toInt(user.plateId, 0);
      next.frameId = toInt(user.frameId, 0);
      next.titleId = title.titleId;
      next.title = title.title;
      next.titleColor = title.titleColor;
      next.courseRank = toInt(user.courseRank, 0);
      next.classRank = toInt(user.classRank, 0);
      next.fullUpdatedAt = now();
      if (rating && catalog) next = applyRating(next, rating, catalog, user.playerRating === undefined);
      return next;
    }

    /**
     * 重新绑定：成功后才替换绑定和缓存。二维码与 Turnstile token 都不落盘。
     * accountId 只是本机缓存归属，不包含游戏 UserID。
     */
    async function bindFast(qrInput, turnstileToken) {
      var fetched = await requestUserData(qrInput, turnstileToken);
      var accountId = newAccountId();
      var rating = null, catalog = null;
      try {
        rating = await loadRating(fetched.token);
        catalog = await loadCatalog(true, ratingIds(rating));
      } catch (error) {
        rating = null;
        catalog = null;
      }
      var profile = await buildFullProfile(emptyProfile(), fetched.user, accountId, rating, catalog);
      await bridge.config.set(CONFIG_KEY, { accountId: accountId });
      await writeToken(fetched.token);
      await writeProfile(profile);
      return { accountId: accountId };
    }

    /** 当前资料：缓存所属本机绑定与当前配置不一致时返回空资料。 */
    async function getProfile() {
      var settings = await getCardSettings();
      var stored = await readStoredProfile();
      if (!stored) {
        var blank = emptyProfile();
        blank.account = settings.accountId;
        return blank;
      }
      if (stored.account !== settings.accountId) {
        var mismatched = emptyProfile();
        mismatched.account = settings.accountId;
        return mismatched;
      }
      return stored;
    }

    async function ensureAccount(accountId) {
      if ((await getCardSettings()).accountId !== accountId) {
        throw fail('账号已切换', { code: 'ACCOUNT_CHANGED' });
      }
    }

    /** 用已保存的 ratingToken 刷新 B35/B15；不读取二维码，不再要 Turnstile。 */
    async function refreshFast() {
      var settings = await getCardSettings();
      var accountId = settings.accountId;
      if (accountId === '') throw new Error('请先在主屏绑定账号');
      var token = await readToken();
      if (token === '') throw new Error('登录凭据不存在，请重新绑定账号');
      var rating;
      try {
        rating = await loadRating(token);
      } catch (error) {
        if (error && error.status === 401) throw new Error('登录凭据已失效，请重新绑定账号');
        throw error;
      }
      var catalog = await loadCatalog(false, ratingIds(rating));
      var previous = await getProfile();
      var next = applyRating(previous, rating, catalog, true);
      next.account = accountId;
      next.publicUpdatedAt = now();
      await ensureAccount(accountId);
      await writeProfile(next);
      return next;
    }

    /** 完整资料：需要二维码 + Turnstile；成功后替换资料并保存新的 ratingToken。 */
    async function refreshFull(qrInput, turnstileToken) {
      var settings = await getCardSettings();
      var accountId = settings.accountId;
      if (accountId === '') throw new Error('请先绑定账号');
      var previous = await getProfile();
      var fetched = await requestUserData(qrInput, turnstileToken);
      var rating = null, catalog = null;
      try {
        rating = await loadRating(fetched.token);
        catalog = await loadCatalog(true, ratingIds(rating));
      } catch (error) {
        rating = null;
        catalog = null;
      }
      var next = await buildFullProfile(previous, fetched.user, accountId, rating, catalog);
      await ensureAccount(accountId);
      await writeToken(fetched.token);
      await writeProfile(next);
      return next;
    }

    async function readCachedImage(path) {
      try {
        var text = await bridge.files.readText(path);
        return typeof text === 'string' && text.indexOf('data:') === 0 ? text : '';
      } catch (error) {
        return '';
      }
    }

    /** 读取当前资料对应的图片缓存；只返回可用项。缓存路径按 kind+id，不会跨 id 冒用。 */
    async function readProfileImages(profile, kinds) {
      var current = normalizeProfile(profile);
      var images = {};
      for (var i = 0; i < kinds.length; i++) {
        var kind = kinds[i];
        var id = current[IMAGE_ID_FIELDS[kind]];
        if (!id || id <= 0) continue;
        var text = await readCachedImage(cachePath(kind, id));
        if (text) images[kind] = text;
      }
      return images;
    }

    async function getImages(profile) {
      var current = normalizeProfile(profile);
      var images = await readProfileImages(current, IMAGE_KINDS);
      // Read large files sequentially: the bridge batches responses with a size limit.
      var glassProfile = await readCachedImage(cachePath('glass-profile-v2', current.frameId));
      var glassScore = await readCachedImage(cachePath('glass-score-v2', current.frameId));
      if (glassProfile) images.glassProfile = glassProfile;
      if (glassScore) images.glassScore = glassScore;
      if (current.b35.length || current.b15.length) {
        try {
          var display = JSON.parse(await bridge.files.readText('cache/display-' + current.account + '.json'));
          images.covers = display.covers;
          images.coverIds = display.coverIds;
          images.coverSize = display.coverSize;
          images.songInfo = display.songInfo;
        } catch (_) { /* Not yet prepared in the main-screen settings page. */ }
      }
      return images;
    }

    /**
     * 下载并处理所需的动态图片（只在设置页调用）。
     * imageProcessor(dataUrl, {kind, maxWidth, maxHeight, lossy}) 由设置页用 Canvas 实现。
     * 单张失败只记录警告，不影响其余图片；相同缓存直接复用，不重复下载。
     */
    async function prepareImages(profile, imageProcessor) {
      var current = normalizeProfile(profile);
      var images = {};
      var warnings = [];
      for (var i = 0; i < IMAGE_KINDS.length; i++) {
        var kind = IMAGE_KINDS[i];
        var id = current[IMAGE_ID_FIELDS[kind]];
        if (!id || id <= 0) continue;
        var spec = IMAGE_SPECS[kind];
        var path = cachePath(kind, id);
        var cached = await readCachedImage(path);
        if (cached && (!spec.lossy || cached.indexOf('data:image/webp') === 0)) {
          images[kind] = cached;
          continue;
        }
        // 编码策略调整后（如 plate 由 PNG 改为 WebP），旧缓存就地转码，不为此重新下载。
        if (cached && typeof imageProcessor === 'function') {
          try {
            var converted = await imageProcessor(cached, {
              kind: kind,
              maxWidth: spec.maxWidth,
              maxHeight: spec.maxHeight,
              lossy: spec.lossy
            });
            if (typeof converted === 'string' && converted.indexOf('data:') === 0 && converted.length <= MAX_CACHE_BYTES) {
              await bridge.files.writeText(path, converted);
              images[kind] = converted;
              continue;
            }
          } catch (_) { /* 转码失败则按缺缓存处理，走下载。 */ }
        }
        if (typeof imageProcessor !== 'function') {
          warnings.push(kind + '：缺少图片处理器');
          continue;
        }
        try {
          var response = null;
          for (var attempt = 0; attempt < 3; attempt++) {
            response = await request({
              url: imageUrl(kind, id),
              method: 'GET',
              headers: { Accept: 'image/*' },
              responseType: 'base64',
              timeoutMs: 10000
            });
            if (response && response.status >= 200 && response.status < 300) break;
            if (!response || response.status < 500 || attempt === 2) break;
            await new Promise(function (resolve) { setTimeout(resolve, 400 * (attempt + 1)); });
          }
          if (!response || typeof response.status !== 'number' || response.status < 200 || response.status >= 300) {
            throw new Error('素材下载失败（HTTP ' + ((response && response.status) || '未知') + '）');
          }
          if (typeof response.bodyBase64 !== 'string' || response.bodyBase64 === '') {
            throw new Error('素材下载失败（响应为空）');
          }
          var processed = await imageProcessor('data:' + spec.mime + ';base64,' + response.bodyBase64, {
            kind: kind,
            maxWidth: spec.maxWidth,
            maxHeight: spec.maxHeight,
            lossy: spec.lossy
          });
          if (typeof processed !== 'string' || processed.indexOf('data:') !== 0) {
            throw new Error('图片处理未返回 Data URL');
          }
          // Canvas produces an ASCII base64 Data URL, so characters equal UTF-8 bytes.
          if (processed.length > MAX_CACHE_BYTES) {
            throw new Error('处理后的素材超过 ' + Math.round(MAX_CACHE_BYTES / 1024) + ' KiB 缓存上限');
          }
          await bridge.files.writeText(path, processed);
          images[kind] = processed;
        } catch (error) {
          warnings.push(kind + '：' + errorMessage(error));
        }
      }
      return { images: images, warnings: warnings };
    }

    return {
      getCardSettings: getCardSettings,
      getSettings: getSettings,
      getProfile: getProfile,
      bindFast: bindFast,
      refreshFast: refreshFast,
      refreshFull: refreshFull,
      getImages: getImages,
      getSnapshotImages: function (profile) { return readProfileImages(profile, SNAPSHOT_IMAGE_KINDS); },
      getCover: function (songId) { return readCachedImage(cachePath('cover', songId)); },
      prepareImages: prepareImages,
      ensureCatalog: async function () {
        var profile = await getProfile();
        var ids = [];
        profile.b35.concat(profile.b15).forEach(function (score) {
          var id = toInt(score && score.song_id, 0);
          if (id > 0 && ids.indexOf(id) < 0) ids.push(id);
        });
        if (!ids.length) return null;
        var cached = await readCatalogCache(ids);
        if (cached && coversIds(cached, ids, true)) return cached;
        return loadCatalog(true, ids);
      }
    };
  }

  var api = {
    createRepository: createRepository,
    emptyProfile: emptyProfile,
    normalizeProfile: normalizeProfile,
    normalizeSettings: normalizeSettings,
    normalizePage: normalizePage,
    snapshotImages: snapshotImages,
    parseOfficialQr: parseOfficialQr,
    standardQrCode: standardQrCode,
    scoreRating: scoreRating,
    imageUrl: imageUrl,
    cachePath: cachePath,
    configKey: CONFIG_KEY,
    tokenKey: TOKEN_KEY,
    profileKey: PROFILE_KEY,
    imageCacheDir: IMAGE_CACHE_DIR,
    imageKinds: IMAGE_KINDS,
    imageSpecs: IMAGE_SPECS,
    imageIdFields: IMAGE_ID_FIELDS,
    fullTimeoutMs: FULL_TIMEOUT_MS,
    maxCacheBytes: MAX_CACHE_BYTES,
    apiBase: API_BASE,
    challengeUrl: CHALLENGE_URL
  };

  global.MaiProfile = api;

  /* Node 测试入口；浏览器与背屏宿主走 globalThis.MaiProfile。 */
  if (typeof module === 'object' && module && typeof module.exports === 'object') {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
