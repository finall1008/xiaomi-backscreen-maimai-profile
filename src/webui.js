/*
 * 舞萌背屏卡片模块 · 设置页（主屏 WebUI）入口。
 *
 * 由构建脚本与 src/shared/profile.js、卡片绘制脚本合并为 webroot/main.js。
 * 依赖宿主提供、且不被复制进模块包的 bridge-shim.js（window.bridge）；
 * 直接当普通网页打开时不会伪造 bridge，也不会发送任何真实请求。
 *
 * 责任划分：
 *   设置页：二维码 + Turnstile 绑定账号、快速刷新、
 *   完整资料更新、动态图片处理与预览。
 *   卡片：显示缓存、下拉快速刷新；设置页写入后调用 bridge.card.requestRefresh() 通知它。
 */
(function () {
  'use strict';

  var api = typeof globalThis !== 'undefined' ? globalThis.MaiProfile : null;
  var bridge = typeof window !== 'undefined' ? window.bridge : undefined;

  var state = {
    repository: null,
    renderer: null,
    busy: false,
    status: '加载中…',
    profile: null,
    images: {},
    settings: null,
    notice: '',
    rebinding: false,
    qrNoticeAcknowledged: false,
    assetBusy: false,
    turnstilePopupSupported: false
  };

  var dom = {};
  var pendingTurnstile = null;
  var pendingQrNotice = null;
  var qrNoticeBypass = false;

  function byId(id) {
    return document.getElementById(id);
  }

  function cacheDom() {
    dom.canvas = byId('preview');
    dom.factName = byId('fact-name');
    dom.factTitle = byId('fact-title');
    dom.factFast = byId('fact-fast');
    dom.factFull = byId('fact-full');
    dom.status = byId('status');
    dom.error = byId('error');
    dom.notice = byId('notice');
    dom.refreshFast = byId('refresh-fast');
    dom.openFull = byId('open-full');
    dom.retryAssets = byId('retry-assets');
    dom.fullPanel = byId('full-panel');
    dom.fullQr = byId('full-qr');
    dom.fullCancel = byId('full-cancel');
    dom.fullConfirm = byId('full-confirm');
    dom.fastPanel = byId('fast-panel');
    dom.fastUnbound = byId('fast-unbound');
    dom.fastUser = byId('fast-user');
    dom.fastQrField = byId('fast-qr-field');
    dom.fastQr = byId('fast-qr');
    dom.bindFast = byId('bind-fast');
    dom.rebindFast = byId('rebind-fast');
    dom.turnstilePanel = byId('turnstile-panel');
    dom.turnstileHint = byId('turnstile-hint');
    dom.turnstileFrame = byId('turnstile-frame');
    dom.turnstilePopup = byId('turnstile-popup');
    dom.turnstileReload = byId('turnstile-reload');
    dom.turnstileCancel = byId('turnstile-cancel');
    dom.qrNotice = byId('qr-notice');
    dom.qrNoticeNever = byId('qr-notice-never');
    dom.qrNoticeCancel = byId('qr-notice-cancel');
    dom.qrNoticeAccept = byId('qr-notice-accept');
    dom.actionButtons = [
      dom.refreshFast, dom.openFull, dom.retryAssets,
      dom.fullConfirm, dom.fullCancel, dom.bindFast, dom.rebindFast
    ];
    if (dom.turnstilePanel) dom.turnstilePanel.hidden = true;
    if (dom.turnstileFrame) dom.turnstileFrame.src = 'about:blank';
  }

  /* ---------- 视图 ---------- */

  function text(value, fallback) {
    return value === undefined || value === null || value === '' ? fallback : String(value);
  }

  function formatTime(stamp) {
    var value = Number(stamp);
    if (!isFinite(value) || value <= 0) return '尚未更新';
    var date = new Date(value);
    function pad(n) {
      return n < 10 ? '0' + n : String(n);
    }
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
      ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
  }

  function setStatus(message) {
    state.status = message;
    if (dom.status) dom.status.textContent = message;
    renderRefreshState();
  }

  function showError(message) {
    if (!dom.error) return;
    if (!message) {
      dom.error.hidden = true;
      dom.error.textContent = '';
      return;
    }
    dom.error.hidden = false;
    dom.error.textContent = message;
  }

  function showNotice(message) {
    state.notice = message || '';
    if (!dom.notice) return;
    dom.notice.hidden = !state.notice;
    dom.notice.textContent = state.notice;
  }

  function errorText(error) {
    if (!error) return '操作失败';
    if (error.code === 'TIMEOUT') return '请求超时';
    return error.message || error.code || '操作失败';
  }

  function setControlsEnabled() {
    var locked = state.busy || !state.repository;
    dom.actionButtons.forEach(function (button) {
      if (button) button.disabled = locked;
    });
    [dom.fastQr, dom.fullQr].forEach(function (input) {
      if (input) input.disabled = locked;
    });
  }

  function renderRefreshState() {
    if (!state.renderer || typeof state.renderer.setRefreshState !== 'function') return;
    state.renderer.setRefreshState({ pull: false, busy: state.busy, message: state.status });
  }

  function renderPreview() {
    if (!state.renderer || typeof state.renderer.setProfile !== 'function') return;
    state.renderer.setProfile(state.profile || api.emptyProfile(), state.images || {});
    renderRefreshState();
    if (typeof state.renderer.requestDraw === 'function') state.renderer.requestDraw();
  }

  function renderFacts() {
    var profile = state.profile || api.emptyProfile();
    if (dom.factName) dom.factName.textContent = text(profile.name, '—');
    if (dom.factTitle) dom.factTitle.textContent = text(profile.title, '—');
    if (dom.factFast) dom.factFast.textContent = formatTime(profile.publicUpdatedAt);
    if (dom.factFull) dom.factFull.textContent = formatTime(profile.fullUpdatedAt);
    // 快速刷新成绩也有曲绘和玻璃纹理，可单独重试，不重复完整查询。
    if (dom.retryAssets) dom.retryAssets.hidden = !(profile.fullUpdatedAt > 0 || profile.publicUpdatedAt > 0);
  }

  function boundAccountId(settings) {
    if (!settings || settings.accountId === undefined || settings.accountId === null) return '';
    return String(settings.accountId).trim();
  }

  function renderBindState() {
    var id = boundAccountId(state.settings);
    var bound = id !== '';
    var showForm = !bound || state.rebinding === true;
    if (dom.fastUnbound) {
      dom.fastUnbound.hidden = bound;
      if (!bound) {
        dom.fastUnbound.textContent = '尚未绑定账号。请粘贴一次性二维码或支持的官方图片地址；提交时会要求完成人机验证。绑定后只保存本机凭据，不保存游戏 UserID。';
      }
    }
    if (dom.fastUser) {
      dom.fastUser.hidden = !bound;
      dom.fastUser.textContent = bound ? '已绑定本机账号' : '';
    }
    if (dom.fastQrField) dom.fastQrField.hidden = !showForm;
    if (dom.bindFast) dom.bindFast.hidden = !showForm;
    if (dom.rebindFast) dom.rebindFast.hidden = !bound || showForm;
  }

  function fillSettingsForm(settings) {
    if (!settings) return;
    state.settings = settings;
    renderBindState();
  }

  /* ---------- 预览组件（由构建产物提供 window.MaiRenderer） ---------- */

  function setupRenderer() {
    var rendererFactory = typeof window !== 'undefined' ? window.MaiRenderer : null;
    if (!rendererFactory || typeof rendererFactory.create !== 'function' || !dom.canvas) {
      showError('预览加载失败');
      return null;
    }
    try {
      var renderer = rendererFactory.create(dom.canvas, { assetBase: 'assets/',
        loadCover: function (id) { return state.repository.getCover(id); } });
      window.MaiPullRefresh.attach(dom.canvas, {
        size: renderer.size, canRefresh: function () { return false; }, onPull: function () {},
        onSwipe: renderer.swipe, onTap: renderer.tap
      });
      return renderer;
    } catch (error) {
      showError('预览加载失败');
      return null;
    }
  }

  /* ---------- 图片处理（HTML Canvas，缩放不放大原图） ---------- */

  function processImage(dataUrl, options) {
    return new Promise(function (resolve, reject) {
      var image = new Image();
      image.onload = function () {
        try {
          var width = image.naturalWidth || image.width;
          var height = image.naturalHeight || image.height;
          if (!width || !height) throw new Error('图片尺寸无效');
          var scale = Math.min(1, options.maxWidth / width, options.maxHeight / height);
          var targetWidth = Math.max(1, Math.round(width * scale));
          var targetHeight = Math.max(1, Math.round(height * scale));
          var canvas = document.createElement('canvas');
          canvas.width = targetWidth;
          canvas.height = targetHeight;
          var context = canvas.getContext('2d');
          if (!context) throw new Error('无法创建 Canvas 上下文');
          context.drawImage(image, 0, 0, targetWidth, targetHeight);
          var encoded = options.lossy
            ? canvas.toDataURL('image/webp', 0.9)
            : canvas.toDataURL('image/png');
          if (typeof encoded !== 'string' || encoded.indexOf('data:') !== 0) throw new Error('图片编码失败');
          resolve(encoded);
        } catch (error) {
          reject(error);
        }
      };
      image.onerror = function () {
        reject(new Error('图片解码失败'));
      };
      image.src = dataUrl;
    });
  }

  async function prepareAssets(profile, onProgress, deadline, options) {
    var result = await state.repository.prepareImages(profile, processImage);
    if (!options || options.covers !== false) {
      var warnings = await window.MaiPrepareDisplay.prepare(
        profile,
        result.images,
        bridge,
        window.MaiWebRequest,
        onProgress || setStatus,
        deadline,
        { maxNewCovers: (options && options.maxNewCovers) || 15 }
      );
      result.warnings = result.warnings.concat(warnings);
    }
    result.images = await state.repository.getImages(profile);
    return result;
  }

  function warningSummary(warnings) {
    if (!warnings || !warnings.length) return '';
    if (warnings.length <= 3) return warnings.join('；');
    return '共 ' + warnings.length + ' 项：' + warnings.slice(0, 3).join('；') + '…';
  }

  /**
   * 数据刷新已经保存后，素材准备异步进行，不锁住页面按钮。
   * 失败只提示，不把已经成功的资料刷新回滚。
   */
  function prepareAssetsInBackground(profile, successMessage, options) {
    if (!state.repository || !profile || state.assetBusy) return Promise.resolve(false);
    state.assetBusy = true;
    var prefix = successMessage + ' · ';
    setStatus(prefix + '正在准备素材…');
    var deadline = Date.now() + 45000;
    function onProgress(message) {
      setStatus(prefix + String(message || '正在准备素材…').replace(/^正在/, ''));
    }
    return prepareAssets(profile, onProgress, deadline, options)
      .then(function (prepared) {
        state.images = prepared.images;
        renderPreview();
        var warning = warningSummary(prepared.warnings);
        showNotice(warning ? '素材加载失败：' + warning : '');
        return notifyCard().then(function (notified) {
          var suffix = warning ? '，部分素材失败' : '';
          setStatus(successMessage + suffix + (notified ? '' : '，背屏通知失败'));
        });
      })
      .catch(function (error) {
        showNotice('素材加载失败：' + errorText(error));
        setStatus(successMessage + '，素材加载失败');
      })
      .then(function () {
        state.assetBusy = false;
        renderRefreshState();
      });
  }

  /* ---------- 二维码使用提示 ---------- */

  function showQrNotice() {
    if (state.qrNoticeAcknowledged) return Promise.resolve(true);
    if (pendingQrNotice) return pendingQrNotice;
    pendingQrNotice = new Promise(function (resolve) {
      var panel = dom.qrNotice;
      var never = dom.qrNoticeNever;
      if (!panel) {
        state.qrNoticeAcknowledged = true;
        pendingQrNotice = null;
        resolve(true);
        return;
      }
      if (never) never.checked = false;
      function close(accepted) {
        panel.hidden = true;
        if (dom.qrNoticeAccept && typeof dom.qrNoticeAccept.removeEventListener === 'function') {
          dom.qrNoticeAccept.removeEventListener('click', onAccept);
        }
        if (dom.qrNoticeCancel && typeof dom.qrNoticeCancel.removeEventListener === 'function') {
          dom.qrNoticeCancel.removeEventListener('click', onCancel);
        }
        if (accepted) {
          if (never && never.checked) {
            state.qrNoticeAcknowledged = true;
            if (bridge && bridge.storage && typeof bridge.storage.set === 'function') {
              bridge.storage.set('qrNoticeAcknowledged', true).catch(function () {});
            }
          } else {
            // 只豁免当前这次 focus；下次重新填写二维码仍提示。
            qrNoticeBypass = true;
          }
        }
        pendingQrNotice = null;
        resolve(accepted);
      }
      function onAccept() { close(true); }
      function onCancel() { close(false); }
      if (dom.qrNoticeAccept) dom.qrNoticeAccept.addEventListener('click', onAccept);
      if (dom.qrNoticeCancel) dom.qrNoticeCancel.addEventListener('click', onCancel);
      panel.hidden = false;
    });
    return pendingQrNotice;
  }

  function guardQrInput(input) {
    if (!input || state.qrNoticeAcknowledged) return;
    if (qrNoticeBypass) {
      qrNoticeBypass = false;
      return;
    }
    input.blur();
    showQrNotice().then(function (accepted) {
      if (accepted && input) input.focus();
    });
  }

  /* ---------- Cloudflare Turnstile ---------- */

  function probeTurnstilePopupSupport() {
    if (!api || !api.challengeUrl || typeof window.MaiWebRequest !== 'function') return;
    window.MaiWebRequest({ url: api.challengeUrl, method: 'GET', timeoutMs: 8000 })
      .then(function (reply) {
        if (reply && reply.status >= 200 && reply.status < 300 && typeof reply.body === 'string') {
          state.turnstilePopupSupported = reply.body.indexOf('window.opener') >= 0;
        }
      })
      .catch(function () {});
  }

  function acquireTurnstile() {
    if (pendingTurnstile) return Promise.reject(new Error('人机验证正在进行'));
    return new Promise(function (resolve, reject) {
      var frame = dom.turnstileFrame;
      var panel = dom.turnstilePanel;
      var hint = dom.turnstileHint;
      var popupButton = dom.turnstilePopup;
      if (!frame || !api || !api.challengeUrl) {
        reject(new Error('人机验证组件不可用'));
        return;
      }
      var originMatch = /^(https?:\/\/[^/]+)/.exec(api.challengeUrl);
      if (!originMatch) {
        reject(new Error('人机验证地址无效'));
        return;
      }
      var origin = originMatch[1];
      var settled = false;
      var timer = null;
      var slowTimer = null;
      var popupPoll = null;
      var activePopup = null;
      var mode = 'iframe';

      function setHint(message) {
        if (hint) hint.textContent = message;
      }
      function clearSlowTimer() {
        if (slowTimer !== null && typeof window.clearTimeout === 'function') window.clearTimeout(slowTimer);
        slowTimer = null;
      }
      function clearPopupPoll() {
        if (popupPoll !== null && typeof window.clearInterval === 'function') window.clearInterval(popupPoll);
        popupPoll = null;
      }
      function closePopup() {
        clearPopupPoll();
        if (activePopup) {
          try {
            if (!activePopup.closed && typeof activePopup.close === 'function') activePopup.close();
          } catch (_) {}
          activePopup = null;
        }
      }
      function resetTimeout() {
        if (timer !== null && typeof window.clearTimeout === 'function') window.clearTimeout(timer);
        timer = null;
        if (typeof window.setTimeout === 'function') {
          timer = window.setTimeout(function () { finish(new Error('人机验证超时')); }, 120000);
        }
      }
      function startSlowHint() {
        clearSlowTimer();
        if (typeof window.setTimeout === 'function') {
          slowTimer = window.setTimeout(function () {
            if (settled) return;
            setHint(state.turnstilePopupSupported
              ? '验证组件加载较慢，可点「在独立窗口验证」或「重新加载」，并确认网络可访问 Cloudflare。'
              : '验证组件加载较慢，可点「重新加载」，并确认网络可访问 challenges.cloudflare.com。');
          }, 12000);
        }
      }
      function loadIframe() {
        closePopup();
        mode = 'iframe';
        frame.hidden = false;
        if (popupButton) {
          popupButton.hidden = !(state.turnstilePopupSupported && typeof window.open === 'function');
          popupButton.textContent = '在独立窗口验证';
        }
        setHint('正在加载 Cloudflare 人机验证…');
        resetTimeout();
        startSlowHint();
        frame.src = api.challengeUrl + '?v=' + Date.now();
      }
      function openPopup() {
        if (typeof window.open !== 'function') return false;
        closePopup();
        var opened = null;
        try {
          opened = window.open(api.challengeUrl + '?mode=popup&v=' + Date.now(), 'maimai-turnstile');
        } catch (_) {
          opened = null;
        }
        if (!opened) return false;
        activePopup = opened;
        mode = 'popup';
        frame.src = 'about:blank';
        frame.hidden = true;
        if (popupButton) {
          popupButton.hidden = false;
          popupButton.textContent = '重新打开验证窗口';
        }
        setHint('已在独立窗口打开人机验证，完成后会自动返回继续。');
        resetTimeout();
        clearSlowTimer();
        if (typeof window.setInterval === 'function') {
          popupPoll = window.setInterval(function () {
            if (settled || !activePopup) return;
            if (activePopup.closed) {
              closePopup();
              setHint('验证窗口已关闭。可点「重新打开验证窗口」或「重新加载」改用页内验证。');
            }
          }, 500);
        }
        return true;
      }
      function onFrameLoad() {
        if (settled || mode !== 'iframe' || !frame.src || frame.src === 'about:blank') return;
        setHint('请在下框完成人机验证后继续。如验证码长时间未显示，请点「重新加载」。');
      }
      function cleanup() {
        if (settled) return;
        settled = true;
        if (timer !== null && typeof window.clearTimeout === 'function') window.clearTimeout(timer);
        clearSlowTimer();
        closePopup();
        if (typeof window.removeEventListener === 'function') window.removeEventListener('message', onMessage);
        if (typeof frame.removeEventListener === 'function') frame.removeEventListener('load', onFrameLoad);
        frame.src = 'about:blank';
        frame.hidden = false;
        if (popupButton) popupButton.hidden = true;
        if (panel) panel.hidden = true;
        pendingTurnstile = null;
      }
      function finish(error, token) {
        if (settled) return;
        cleanup();
        if (error) reject(error);
        else resolve(token);
      }
      function onMessage(event) {
        var validSource = (activePopup && event.source === activePopup) || event.source === frame.contentWindow;
        if (!validSource || event.origin !== origin) return;
        var message = event.data || {};
        if (message.type === 'maimai-turnstile' && typeof message.token === 'string' && message.token) {
          finish(null, message.token);
        } else if (message.type === 'maimai-turnstile-ready') {
          clearSlowTimer();
          setHint(mode === 'popup' ? '请在弹出的验证窗口中完成验证。' : '请在下框完成验证后继续。');
        } else if (message.type === 'maimai-turnstile-error') {
          var code = message.code ? String(message.code).trim() : '';
          finish(new Error(code ? '人机验证未通过（' + code + '）' : '人机验证未通过'));
        }
      }
      window.addEventListener('message', onMessage);
      if (typeof frame.addEventListener === 'function') frame.addEventListener('load', onFrameLoad);
      pendingTurnstile = {
        cancel: function () { finish(new Error('已取消人机验证')); },
        reload: function () {
          if (settled) return;
          loadIframe();
        },
        openPopup: function () {
          if (settled) return;
          if (!openPopup()) loadIframe();
        }
      };
      if (panel) {
        panel.hidden = false;
        if (typeof panel.scrollIntoView === 'function') panel.scrollIntoView({ block: 'center' });
      }
      if (state.turnstilePopupSupported && openPopup()) return;
      loadIframe();
    });
  }

  /* ---------- 与卡片联动 ---------- */

  /** 数据已经写入，通知失败只是提示卡片下次自己读取。 */
  async function notifyCard() {
    if (!bridge || !bridge.card || typeof bridge.card.requestRefresh !== 'function') return false;
    try {
      var page = api.normalizePage(await bridge.storage.get('cardPage'));
      await bridge.card.saveSnapshot({ profile: state.profile, images: api.snapshotImages(state.images), page: page });
      await bridge.card.requestRefresh();
      return true;
    } catch (error) {
      return false;
    }
  }

  async function saveAndNotifySaved(okMessage, failedMessage) {
    var notified = await notifyCard();
    setStatus(notified ? okMessage : failedMessage);
  }

  /* ---------- 数据读取 ---------- */

  async function loadFromCache() {
    var settings = await state.repository.getSettings();
    var profile = await state.repository.getProfile();
    var images = await state.repository.getImages(profile);
    state.settings = settings;
    state.profile = profile;
    state.images = images;
    fillSettingsForm(settings);
    renderFacts();
    renderPreview();
    return { settings: settings, profile: profile };
  }

  /* ---------- 操作 ---------- */

  function runAction(busyMessage, action) {
    if (state.busy || !state.repository) return Promise.resolve(false);
    state.busy = true;
    showError('');
    showNotice('');
    setStatus(busyMessage);
    setControlsEnabled();
    renderRefreshState();
    return Promise.resolve()
      .then(action)
      .then(function () {
        return true;
      })
      .catch(function (error) {
        showError(errorText(error));
        setStatus('操作失败');
        return false;
      })
      .then(function (ok) {
        state.busy = false;
        setControlsEnabled();
        renderRefreshState();
        return ok;
      });
  }

  async function afterProfileChanged(message) {
    state.profile = await state.repository.getProfile();
    state.images = await state.repository.getImages(state.profile);
    renderFacts();
    renderPreview();
    setStatus(message);
  }

  function openBindPanel() {
    if (state.busy || !state.repository) return;
    state.rebinding = true;
    renderBindState();
    if (dom.fastPanel && typeof dom.fastPanel.scrollIntoView === 'function') {
      dom.fastPanel.scrollIntoView({ block: 'nearest' });
    }
    if (dom.fastQr && typeof dom.fastQr.focus === 'function') dom.fastQr.focus();
  }

  function beginRebind() {
    if (state.busy || !state.repository) return;
    if (dom.fastQr) dom.fastQr.value = '';
    openBindPanel();
  }

  async function refreshFast() {
    if (state.busy || !state.repository) return false;
    if (!boundAccountId(state.settings)) {
      showError('');
      openBindPanel();
      setStatus('请先在主屏绑定账号');
      return false;
    }
    var ok = await runAction('正在快速刷新…', async function () {
      var profile = await state.repository.refreshFast();
      await afterProfileChanged('快速刷新已完成');
      await notifyCard();
      setStatus('快速刷新已完成');
      prepareAssetsInBackground(profile, '快速刷新已完成', { covers: false });
    });
    return ok;
  }

  async function refreshFull(qr) {
    return runAction('正在等待人机验证…', async function () {
      var turnstileToken = await acquireTurnstile();
      setStatus('正在查询完整资料…');
      var profile = await state.repository.refreshFull(qr, turnstileToken);
      await afterProfileChanged('完整资料已保存');
      await notifyCard();
      var titleMissing = profile.titleId > 0 && !profile.title;
      var doneMessage = titleMissing ? '完整资料已更新，称号文字获取失败' : '完整资料已更新';
      setStatus(doneMessage);
      prepareAssetsInBackground(profile, doneMessage);
    });
  }

  /**
   * 只重试动态素材：调用 prepareImages，绝不重新发起完整资料查询。
   */
  async function retryAssets() {
    if (!state.repository || !state.profile) return false;
    showError('');
    await afterProfileChanged('正在读取素材缓存…');
    await notifyCard();
    prepareAssetsInBackground(state.profile, '素材已更新');
    return true;
  }

  function openFullPanel() {
    if (state.busy || !state.repository) return;
    if (dom.fullPanel) dom.fullPanel.hidden = false;
    if (dom.fullQr) {
      dom.fullQr.value = '';
      dom.fullQr.focus();
    }
  }

  function closeFullPanel() {
    if (dom.fullPanel) dom.fullPanel.hidden = true;
    // 二维码内容只用于当次请求：提交或取消后立即清空，不写入设置、日志或模块包。
    if (dom.fullQr) dom.fullQr.value = '';
  }

  async function confirmFull() {
    var qr = dom.fullQr ? dom.fullQr.value.trim() : '';
    closeFullPanel();
    if (qr === '') {
      showError('请输入二维码内容或网页地址');
      return;
    }
    await refreshFull(qr);
  }

  /**
   * 绑定只提交一次。二维码先复制到局部变量并立即清空输入框，
   * 随后只把共享层解析结果交给 bindFast，不写入 state、设置、日志或快照。
   */
  async function confirmBind() {
    if (state.busy || !state.repository) return false;
    var qr = dom.fastQr ? dom.fastQr.value : '';
    if (dom.fastQr) dom.fastQr.value = '';
    var parsed;
    try {
      parsed = api.parseOfficialQr(qr);
    } catch (error) {
      showError(errorText(error));
      return false;
    }
    return runAction('正在等待人机验证…', async function () {
      var turnstileToken = await acquireTurnstile();
      setStatus('正在绑定账号…');
      await state.repository.bindFast(parsed, turnstileToken);
      var settings = await state.repository.getSettings();
      if (!boundAccountId(settings)) throw new Error('绑定未保存本机账号');
      state.rebinding = false;
      fillSettingsForm(settings);
      state.profile = await state.repository.getProfile();
      state.images = await state.repository.getImages(state.profile);
      renderFacts();
      renderPreview();
      await notifyCard();
      setStatus('账号已绑定，完整资料已更新');
      prepareAssetsInBackground(state.profile, '账号已绑定，完整资料已更新');
    });
  }

  /** storage 没有变更通知：回到页面时重读缓存（不轮询、不下载大图）。 */
  async function refreshFromCacheOnReturn() {
    if (!state.repository || state.busy) return;
    try {
      await loadFromCache();
      if (!state.assetBusy && state.status === '加载中…') setStatus('资料已加载');
    } catch (error) {
      showError(errorText(error));
    }
  }

  function bindEvents() {
    if (dom.refreshFast) dom.refreshFast.addEventListener('click', function () { refreshFast(); });
    if (dom.openFull) dom.openFull.addEventListener('click', openFullPanel);
    if (dom.fullCancel) dom.fullCancel.addEventListener('click', closeFullPanel);
    if (dom.fullConfirm) dom.fullConfirm.addEventListener('click', function () { confirmFull(); });
    if (dom.retryAssets) dom.retryAssets.addEventListener('click', function () { retryAssets(); });
    if (dom.bindFast) dom.bindFast.addEventListener('click', function () { confirmBind(); });
    if (dom.rebindFast) dom.rebindFast.addEventListener('click', beginRebind);
    if (dom.turnstilePopup) dom.turnstilePopup.addEventListener('click', function () {
      if (pendingTurnstile) pendingTurnstile.openPopup();
    });
    if (dom.turnstileReload) dom.turnstileReload.addEventListener('click', function () {
      if (pendingTurnstile) pendingTurnstile.reload();
    });
    if (dom.turnstileCancel) dom.turnstileCancel.addEventListener('click', function () {
      if (pendingTurnstile) pendingTurnstile.cancel();
    });
    if (dom.fullQr) {
      dom.fullQr.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') confirmFull();
      });
    }
    if (dom.fastQr) {
      dom.fastQr.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') confirmBind();
      });
      dom.fastQr.addEventListener('focus', function () { guardQrInput(dom.fastQr); });
    }
    if (dom.fullQr) {
      dom.fullQr.addEventListener('focus', function () { guardQrInput(dom.fullQr); });
    }
    window.addEventListener('focus', function () { refreshFromCacheOnReturn(); });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') refreshFromCacheOnReturn();
    });
  }

  function showBridgeRequired() {
    // 普通浏览器打开：不伪造 bridge，不发送真实请求，也不读本地资料。
    setStatus('未连接卡片桥');
    state.repository = null;
    setControlsEnabled();
  }

  function boot() {
    cacheDom();
    if (!api) {
      if (dom.error) {
        dom.error.hidden = false;
        dom.error.textContent = '加载失败';
      }
      return;
    }
    state.renderer = setupRenderer();
    state.profile = api.emptyProfile();
    renderFacts();
    renderPreview();
    renderBindState();
    if (!bridge || !bridge.module || !bridge.config || !bridge.storage) {
      showBridgeRequired();
      return;
    }
    try {
      state.repository = api.createRepository(bridge, window.MaiWebRequest);
    } catch (error) {
      showBridgeRequired();
      return;
    }
    bindEvents();
    setControlsEnabled();
    (async function () {
      try {
        var acknowledged = await bridge.storage.get('qrNoticeAcknowledged');
        state.qrNoticeAcknowledged = acknowledged === true;
        await loadFromCache();
        setStatus('资料已加载');
        if (state.repository && typeof state.repository.ensureCatalog === 'function') {
          state.repository.ensureCatalog().catch(function () { /* 曲目缓存稍后重试 */ });
        }
        probeTurnstilePopupSupport();
      } catch (error) {
        showError(errorText(error));
        setStatus('资料加载失败');
        return;
      }
    })();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
