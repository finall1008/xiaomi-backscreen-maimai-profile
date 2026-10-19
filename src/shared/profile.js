/*
 * 舞萌背屏卡片模块 · 共享资料服务。
 *
 * 设置页（webroot）、背屏卡片（card）与后台（background）共用同一套业务规则：配置、业务存储、
 * 公开/完整资料查询、签到和动态图片缓存。经典脚本 IIFE，浏览器与背屏宿主
 * 通过 globalThis.MaiProfile 访问；Node 下可 require 用于测试。
 *
 * 数据分布（与模块开发指南一致）：
 *   config.settings  -> { publicQq }  三端可读，随配置通知
 *   storage.gatewayToken -> 网关令牌，独立键；只有设置页会读取
 *   storage.profile  -> 玩家资料 + account（所属 QQ）
 *   files cache/images/<kind>-<id>.txt -> 逐张 Data URL 文本（<= 512 KiB 读取限制）
 */
(function (global) {
  'use strict';

  var CONFIG_KEY = 'settings';
  var TOKEN_KEY = 'gatewayToken';
  var PROFILE_KEY = 'profile';
  var IMAGE_CACHE_DIR = 'cache/images';

  var PUBLIC_API = 'https://net.wmc.pub/api/player/';
  var API_BASE = 'https://api.wmc.pub';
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

  // The public GET /api/player/{qq} returns top-level b35 and b15 arrays.
  function normalizeScores(value, limit) {
    if (!Array.isArray(value)) return [];
    return value.slice(0, limit).filter(function (s) {
      return s && Number(s.song_id) > 0 && Number(s.level_index) >= 0 && Number(s.level_index) <= 4;
    }).map(function (s) {
      return { song_id: toInt(s.song_id, 0), title: toText(s.title, ''), type: toText(s.type, 'DX'),
        level_index: toInt(s.level_index, 0), level: toText(s.level, ''), ds: Number(s.ds) || 0,
        achievements: Number(s.achievements) || 0, dxScore: toInt(s.dxScore, 0), ra: toInt(s.ra, 0),
        rate: toText(s.rate, ''), fc: toText(s.fc, ''), fs: toText(s.fs, '') };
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
    return { publicQq: toText(raw.publicQq, '') };
  }

  /** 与旧 App 的 QQ 输入规则一致：空或全数字。 */
  function normalizeQq(value) {
    return toText(value, '').trim();
  }

  function validateQq(qq) {
    if (qq !== '' && !/^[0-9]+$/.test(qq)) throw new Error('请输入正确的 QQ 号');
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

  /** 合并公开摘要；成绩数组由 refreshPublic 单独归一化，装饰字段全部保留。 */
  function mergePublicProfile(previous, name, rating, playCount, updatedAt) {
    var merged = normalizeProfile(previous);
    merged.name = toText(name, merged.name);
    merged.rating = toInt(rating, merged.rating);
    merged.playCount = toInt(playCount, merged.playCount);
    merged.publicUpdatedAt = toInt(updatedAt, 0);
    return merged;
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

    function authHeaders(token) {
      var headers = { Accept: 'application/json' };
      if (token) {
        headers['Content-Type'] = 'application/json';
        headers.Authorization = 'Bearer ' + token;
      }
      return headers;
    }

    /** config.settings：三端共享，不含令牌。 */
    async function getCardSettings() {
      var raw = await bridge.config.get(CONFIG_KEY);
      return normalizeSettings(raw);
    }

    /** 设置页专用：在卡片设置上补网关令牌。 */
    async function getSettings() {
      var settings = await getCardSettings();
      var token = await bridge.storage.get(TOKEN_KEY);
      settings.gatewayToken = toText(token, '');
      return settings;
    }

    async function readToken() {
      var token = await bridge.storage.get(TOKEN_KEY);
      return toText(token, '').trim();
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
     * 设置页保存。校验 QQ；换号时清掉旧账号资料（只清资料，不触发任何付费接口）。
     */
    async function saveSettings(settings) {
      var input = settings && typeof settings === 'object' ? settings : {};
      var qq = normalizeQq(input.publicQq);
      validateQq(qq);
      var token = toText(input.gatewayToken, '').trim();

      var previous = await getCardSettings();
      if (previous.publicQq !== qq) await bridge.storage.remove(PROFILE_KEY);
      await bridge.config.set(CONFIG_KEY, {
        publicQq: qq
      });
      await bridge.storage.set(TOKEN_KEY, token);

      return {
        publicQq: qq,
        gatewayToken: token
      };
    }

    /**
     * 当前资料：完整默认字段 + account（所属 QQ）。
     * 缓存所属 QQ 与当前设置不一致时返回空资料，避免拼接两位玩家的数据。
     */
    async function getProfile() {
      var settings = await getCardSettings();
      var stored = await readStoredProfile();
      if (!stored) {
        var blank = emptyProfile();
        blank.account = settings.publicQq;
        return blank;
      }
      if (stored.account !== settings.publicQq) {
        var mismatched = emptyProfile();
        mismatched.account = settings.publicQq;
        return mismatched;
      }
      return stored;
    }

    async function ensureAccount(qq) {
      if ((await getCardSettings()).publicQq !== qq) {
        throw fail('账号已切换', { code: 'ACCOUNT_CHANGED' });
      }
    }

    async function refreshPublic() {
      // 免费刷新不读取网关令牌，卡片端也可以直接调用。
      var settings = await getCardSettings();
      var qq = settings.publicQq;
      if (qq === '') throw new Error('请先保存公开 API 的 QQ 号');
      var data = await requestJson({
        url: PUBLIC_API + encodeURIComponent(qq),
        headers: { Accept: 'application/json' }
      });
      if (!data || typeof data !== 'object' || data.nickname === undefined || data.rating === undefined) {
        throw new Error('公开接口未返回玩家资料');
      }
      var previous = await getProfile();
      var next = mergePublicProfile(
        previous,
        data.nickname,
        toInt(data.rating, previous.rating),
        data.play_count === undefined ? previous.playCount : toInt(data.play_count, previous.playCount),
        now()
      );
      next.account = qq;
      if (Array.isArray(data.b35)) next.b35 = normalizeScores(data.b35, 35);
      if (Array.isArray(data.b15)) next.b15 = normalizeScores(data.b15, 15);
      await ensureAccount(qq);
      await writeProfile(next);
      return next;
    }

    /** 完整资料查询：仅在用户确认后调用，成功消耗 2 Token，单次请求且不自动重试。 */
    async function refreshFull(qrInput) {
      var settings = await getCardSettings();
      var token = await readToken();
      if (token === '') throw new Error('请先保存 AWMC 网关令牌');
      var qr = parseOfficialQr(qrInput);
      var reply = await requestJson({
        url: API_BASE + '/v1/user/data',
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({ qrcode: qr }),
        timeoutMs: FULL_TIMEOUT_MS
      });
      if (toInt(reply.returnCode, -1) !== 1) {
        throw new Error('完整资料查询失败：' + (toText(reply.returnMessage, '') || toText(reply.msg, '') || '未知错误'));
      }
      var business = reply.businessData && typeof reply.businessData === 'object'
        ? reply.businessData
        : parseNestedJson(reply.returnMessage);
      if (!business) throw new Error('完整接口未返回资料');
      var user = business.userData;
      if (!user || typeof user !== 'object') throw new Error('完整接口缺少 userData');

      var previous = await getProfile();
      var titleId = toInt(user.titleId, 0);
      var title = previous.titleId === titleId ? previous.title : '';
      var titleColor = previous.titleId === titleId ? previous.titleColor : 'normal';
      if (titleId > 0) {
        // 称号元数据失败不影响资料本身，也不重做付费查询。
        try {
          var trophy = await requestJson({ url: TROPHY_API + titleId, headers: { Accept: 'application/json' } });
          if (trophy && trophy.name !== undefined) {
            title = toText(trophy.name, title);
            titleColor = toText(trophy.color, 'normal').toLowerCase() || 'normal';
          }
        } catch (error) {
          /* 忽略：保留已有称号文字 */
        }
      }

      await ensureAccount(settings.publicQq);
      var next = normalizeProfile(previous);
      next.account = settings.publicQq;
      next.name = user.userName === undefined ? previous.name : toText(user.userName, previous.name);
      next.rating = user.playerRating === undefined ? previous.rating : toInt(user.playerRating, previous.rating);
      next.playCount = user.playCount === undefined ? previous.playCount : toInt(user.playCount, previous.playCount);
      next.iconId = toInt(user.iconId, 0);
      next.plateId = toInt(user.plateId, 0);
      next.frameId = toInt(user.frameId, 0);
      next.titleId = titleId;
      next.title = title;
      next.titleColor = titleColor;
      next.courseRank = toInt(user.courseRank, 0);
      next.classRank = toInt(user.classRank, 0);
      next.fullUpdatedAt = now();
      // 先落盘资料，再准备素材；素材失败不会丢掉这次付费结果。
      await writeProfile(next);
      return next;
    }

    async function checkIn() {
      var token = await readToken();
      if (token === '') throw new Error('请先保存 AWMC 网关令牌');
      try {
        var data = await requestJson({
          url: API_BASE + '/checkin',
          method: 'POST',
          headers: authHeaders(token)
        });
        var message = toText(data && data.msg, '').trim();
        return message === '' ? '签到成功' : message;
      } catch (error) {
        if (error && error.status === 400 && String(error.apiMessage || '').trim().toLowerCase() === 'already checked in today') {
          return '今日已签到';
        }
        throw error;
      }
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
          var response = await request({
            url: imageUrl(kind, id),
            method: 'GET',
            headers: { Accept: 'image/*' },
            responseType: 'base64'
          });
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
      saveSettings: saveSettings,
      getProfile: getProfile,
      refreshPublic: refreshPublic,
      refreshFull: refreshFull,
      checkIn: checkIn,
      getImages: getImages,
      getSnapshotImages: function (profile) { return readProfileImages(profile, SNAPSHOT_IMAGE_KINDS); },
      getCover: function (songId) { return readCachedImage(cachePath('cover', songId)); },
      prepareImages: prepareImages
    };
  }

  var api = {
    createRepository: createRepository,
    emptyProfile: emptyProfile,
    normalizeProfile: normalizeProfile,
    normalizeSettings: normalizeSettings,
    normalizePage: normalizePage,
    snapshotImages: snapshotImages,
    mergePublicProfile: mergePublicProfile,
    parseOfficialQr: parseOfficialQr,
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
    maxCacheBytes: MAX_CACHE_BYTES
  };

  global.MaiProfile = api;

  /* Node 测试入口；浏览器与背屏宿主走 globalThis.MaiProfile。 */
  if (typeof module === 'object' && module && typeof module.exports === 'object') {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
