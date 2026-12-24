/* Rear-screen entry: cached profile and manual pull-to-refresh only. */
(function (root) {
  'use strict';
  var LOCAL_PAGE_KEY = 'maiProfile.localPage';
  function readLocalPage() {
    try {
      var store = root.localStorage;
      if (!store) return undefined;
      var raw = store.getItem(LOCAL_PAGE_KEY);
      if (raw === null || raw === '') return undefined;
      return Number(raw);
    } catch (_) {
      return undefined;
    }
  }
  function saveLocalPage(value) {
    try {
      if (root.localStorage) root.localStorage.setItem(LOCAL_PAGE_KEY, String(value));
    } catch (_) { /* ignore */ }
  }
  function start(canvas, bridge) {
    if (root.__maiCardDispose) root.__maiCardDispose();
    var snapshot = bridge && bridge.card.readSnapshot();
    var localPage = readLocalPage();
    var hasInitialPage = localPage !== undefined || (snapshot && snapshot.page !== undefined);
    var page = root.MaiProfile.normalizePage(localPage !== undefined ? localPage : (snapshot && snapshot.page));
    var cachedProfile = snapshot && snapshot.profile;
    var cachedImages = root.MaiProfile.snapshotImages(snapshot && snapshot.images);
    var dead = false, busy = false, loadRevision = 0, clearMessage = null, pageRevision = 0;
    function saveSnapshot() {
      if (!cachedProfile || dead) return;
      var pending = bridge.card.saveSnapshot({ profile: cachedProfile, images: cachedImages, page: page });
      if (pending && pending.catch) pending.catch(function (error) { message(error.message || '快照保存失败'); });
    }
    function pageChanged(value) {
      page = value; pageRevision++;
      // 页码只同步写轻量 localStorage + bridge.storage，避免每次翻页重传整份含图片快照。
      saveLocalPage(page);
      bridge.storage.set('cardPage', page).catch(function (error) { message(error.message || '页码保存失败'); });
    }
    var renderer = root.MaiRenderer.create(canvas, { assetBase: 'assets/', page: page, onPageChange: pageChanged,
      loadCover: function (id) { return repository.getCover(id); } });
    if (!bridge) {
      renderer.setRefreshState({ message: '未连接卡片桥' });
      root.__maiCardDispose = renderer.dispose;
      return { dispose: renderer.dispose };
    }
    var repository = root.MaiProfile.createRepository(bridge);
    function message(value) {
      if (dead) return;
      renderer.setRefreshState({ message: value });
      if (clearMessage !== null) root.clearTimeout(clearMessage);
      clearMessage = root.setTimeout(function () {
        clearMessage = null;
        if (!dead) renderer.setRefreshState({ message: '' });
      }, 6000);
    }
    async function loadCache() {
      var revision = ++loadRevision;
      var profile = await repository.getProfile();
      if (dead || revision !== loadRevision) return;
      var images = await repository.getImages(profile);
      if (dead || revision !== loadRevision) return;
      cachedProfile = profile; cachedImages = root.MaiProfile.snapshotImages(images);
      renderer.setProfile(profile, images);
      saveSnapshot();
    }
    async function refresh() {
      if (dead || busy) return;
      busy = true;
      renderer.setRefreshState({ busy: true, message: '' });
      try {
        await repository.refreshFast();
        if (dead) return;
        await loadCache();
        message('快速刷新已完成');
      } catch (error) {
        if (!dead) message(error.message || '刷新失败');
      } finally {
        busy = false;
        if (!dead) renderer.setRefreshState({ busy: false });
      }
    }
    var detach = root.MaiPullRefresh.attach(canvas, {
      size: renderer.size,
      canRefresh: function () { return !dead && !busy; },
      onPull: function (pull) { if (!dead) renderer.setRefreshState({ pull: pull }); },
      onRefresh: refresh,
      onSwipe: renderer.swipe,
      onTap: renderer.tap
    });
    bridge.card.onRefresh(function () {
      if (!dead) loadCache().catch(function (error) { message(error.message || '读取资料失败'); });
    });
    bridge.config.onChange(function () {
      if (dead) return;
      loadCache().catch(function (error) { message(error.message || '读取配置失败'); });
    });
    // The host can either rebuild on wake or resume the existing runtime. Its
    // native visibility notification covers the latter without a polling loop.
    var doc = root.document;
    function visibilityChanged() {
      // The host can stop frames before delivering the hidden notification.
      // Its visible notification is sufficient; do not require a preceding hide.
      if (!doc.hidden && !dead) renderer.rerollScore();
    }
    if (doc && root.addEventListener) root.addEventListener('visibilitychange', visibilityChanged);
    function dispose() {
      dead = true; ++loadRevision;
      if (doc && root.removeEventListener) root.removeEventListener('visibilitychange', visibilityChanged);
      if (clearMessage !== null) root.clearTimeout(clearMessage);
      detach(); renderer.dispose();
    }
    root.__maiCardDispose = dispose;
    // When AOD recovery rebuilds the runtime it only latches the first frames;
    // draw the last known profile synchronously before any bridge round trip.
    if (cachedProfile) renderer.setProfile(cachedProfile, cachedImages);
    if (!hasInitialPage) {
      var initialPageRevision = pageRevision;
      bridge.storage.get('cardPage').then(function (value) {
        if (dead || pageRevision !== initialPageRevision) return;
        page = root.MaiProfile.normalizePage(value); saveLocalPage(page); renderer.setPage(page, true);
      }).catch(function (error) { message(error.message || '页码读取失败'); });
    }
    loadCache().catch(function (error) { message(error.message || '读取资料失败'); });
    return { dispose: dispose, refresh: refresh };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { start: start };
  else start(root.document.getElementById('rear'), root.bridge);
})(typeof window !== 'undefined' ? window : globalThis);
