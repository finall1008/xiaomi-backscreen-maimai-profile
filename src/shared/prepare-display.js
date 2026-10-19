/* Main WebView only: prepare reusable textures; the rear Canvas draws the actual UI. */
(function (root) {
  'use strict';
  function decode(source) {
    return new Promise(function (resolve, reject) {
      var image = new Image();
      image.onload = function () { resolve(image); };
      image.onerror = function () { reject(new Error('图片解码失败')); };
      image.src = source;
    });
  }
  function surface(w, h) {
    var canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h; return canvas;
  }
  function mix(a, b, t) { return a + (b - a) * t; }
  function glass(soft, card) {
    var canvas = surface(card.width, card.height), ctx = canvas.getContext('2d');
    var pixels = ctx.createImageData(card.width, card.height);
    for (var y = 0; y < card.height; y++) {
      for (var x = 0; x < card.width; x++) {
        var px = x + .5 - card.width / 2, py = y + .5 - card.height / 2;
        var qx = Math.abs(px) - (card.width / 2 - card.radius);
        var qy = Math.abs(py) - (card.height / 2 - card.radius);
        var ax = Math.max(qx, 0), ay = Math.max(qy, 0), length = Math.hypot(ax, ay);
        var distance = -(length + Math.min(Math.max(qx, qy), 0) - card.radius);
        var edge = Math.max(0, Math.min(1, 1 - distance / 24));
        edge = edge * edge * edge * (edge * (edge * 6 - 15) + 10);
        var nx = length ? ax / length * Math.sign(px) : (qx > qy ? Math.sign(px) : 0);
        var ny = length ? ay / length * Math.sign(py) : (qy >= qx ? Math.sign(py) : 0);
        var sx = 320 + x - nx * 9 * edge, sy = card.y + y - ny * 9 * edge;
        var index = (y * card.width + x) * 4;
        for (var c = 0; c < 3; c++) {
          var dispersion = (c - 1) * edge * .35;
          var xx = Math.max(0, Math.min(910, sx + nx * dispersion));
          var yy = Math.max(0, Math.min(594, sy + ny * dispersion));
          var ix = Math.floor(xx), iy = Math.floor(yy), fx = xx - ix, fy = yy - iy;
          var k = (iy * 912 + ix) * 4 + c;
          var upper = mix(soft[k], soft[k + 4], fx);
          var lower = mix(soft[k + 3648], soft[k + 3652], fx);
          pixels.data[index + c] = mix(mix(upper, lower, fy), 255, .46);
        }
        pixels.data[index + 3] = 255;
      }
    }
    ctx.putImageData(pixels, 0, 0);
    return canvas.toDataURL('image/webp', .8);
  }
  async function read(bridge, path) {
    try { return await bridge.files.readText(path); } catch (_) { return ''; }
  }
  async function prepare(profile, images, bridge, request, progress) {
    var warnings = [], api = root.MaiProfile;
    if (progress) progress('正在准备玻璃纹理…');
    // Exact prototype geometry; no filter/getImageData/offscreen Canvas on the rear host.
    var cards = [
      { key: 'glassProfile', kind: 'glass-profile-v2', y: 169, width: 568, height: 190, radius: 17 },
      { key: 'glassScore', kind: 'glass-score-v2', y: 154, width: 568, height: 394, radius: 22 }
    ];
    try {
      var soft = null;
      for (var i = 0; i < cards.length; i++) {
        var card = cards[i], path = api.cachePath(card.kind, profile.frameId);
        if (await read(bridge, path)) continue;
        if (!soft) {
          var scene = surface(912, 596), ctx = scene.getContext('2d');
          ctx.fillStyle = '#f5f3f7'; ctx.fillRect(0, 0, 912, 596);
          if (profile.frameId && !images.frame) throw new Error('背景缓存缺失');
          if (images.frame) {
            var bg = await decode(images.frame), scale = Math.max(912 / bg.width, 596 / bg.height);
            ctx.drawImage(bg, 912 - bg.width * scale, (596 - bg.height * scale) / 2, bg.width * scale, bg.height * scale);
          }
          var blurred = surface(912, 596), frost = blurred.getContext('2d', { willReadFrequently: true });
          frost.filter = 'blur(9px) saturate(1.18)'; frost.drawImage(scene, 0, 0);
          soft = frost.getImageData(0, 0, 912, 596).data;
        }
        await bridge.files.writeText(path, glass(soft, card));
      }
    } catch (error) { warnings.push('玻璃纹理：' + error.message); }

    var records = profile.b35.concat(profile.b15), ids = [];
    records.forEach(function (s) { if (ids.indexOf(s.song_id) < 0) ids.push(s.song_id); });
    if (!ids.length) return warnings;
    if (progress) progress('正在准备歌曲信息…');
    var info = {};
    try { info = JSON.parse(await read(bridge, 'cache/song-info.json')) || {}; } catch (_) { /* First preparation. */ }
    if (ids.some(function (id) { return !info[id]; })) {
      try {
        var response = await request({ url: 'https://net.wmc.pub/api/music_data', responseType: 'text' });
        if (response.status !== 200) throw new Error('HTTP ' + response.status);
        var catalog = JSON.parse(response.body);
        catalog.forEach(function (song) {
          var id = Number(song.id);
          if (ids.indexOf(id) < 0) return;
          info[id] = { artist: song.basic_info.artist, maxDx: song.charts.map(function (chart) {
            return chart.notes.reduce(function (total, n) { return total + n; }, 0) * 3;
          }) };
        });
      } catch (error) { warnings.push('歌曲信息：' + error.message); }
    }
    var selectedInfo = {};
    ids.forEach(function (id) { if (info[id]) selectedInfo[id] = info[id]; });
    await bridge.files.writeText('cache/song-info.json', JSON.stringify(selectedInfo));
    // 图集随首帧快照同步送达，AOD 恢复时无需再跨桥读取曲绘。
    var columns = 10, atlasCell = 96;
    var atlas = surface(atlasCell * columns, Math.ceil(ids.length / columns) * atlasCell);
    var atlasCtx = atlas.getContext('2d');
    var readyIds = ids.map(function () { return 0; });
    for (var j = 0; j < ids.length; j++) {
      if (progress) progress('正在准备曲绘 ' + (j + 1) + '/' + ids.length + '…');
      var id = ids[j], coverPath = api.cachePath('cover', id);
      try {
        var data = await read(bridge, coverPath), image;
        if (!data) {
          var reply = await request({ url: 'https://net.wmc.pub/covers/' + id + '.png', responseType: 'base64' });
          if (reply.status !== 200 || !reply.bodyBase64) throw new Error('HTTP ' + reply.status);
          image = await decode('data:image/png;base64,' + reply.bodyBase64);
          var thumb = surface(128, 128); thumb.getContext('2d').drawImage(image, 0, 0, 128, 128);
          data = thumb.toDataURL('image/webp', .75);
          await bridge.files.writeText(coverPath, data);
        }
        image = await decode(data);
        atlasCtx.drawImage(image, (j % columns) * atlasCell, Math.floor(j / columns) * atlasCell, atlasCell, atlasCell);
        readyIds[j] = id;
      } catch (error) { warnings.push('曲绘 ' + id + '：' + error.message); }
    }
    // 同步图片与图集必须一起放进首帧快照：放不下就逐级缩小图集，最后才省略曲绘。
    var display = { covers: '', coverSize: atlasCell, coverIds: readyIds, songInfo: selectedInfo }, encoded = '';
    var baseImages = Object.assign({}, images);
    delete baseImages.covers; delete baseImages.coverIds; delete baseImages.songInfo; delete baseImages.coverSize;
    var budget = 512 * 1024 - JSON.stringify({ profile: profile, images: baseImages }).length - 24000;
    var cells = [96, 80, 64], qualities = [.75, .6, .5, .4];
    for (var c = 0; c < cells.length && !encoded; c++) {
      var cell = cells[c], packedAtlas = atlas;
      if (cell !== atlasCell) {
        packedAtlas = surface(cell * columns, Math.ceil(ids.length / columns) * cell);
        packedAtlas.getContext('2d').drawImage(atlas, 0, 0, packedAtlas.width, packedAtlas.height);
      }
      display.coverSize = cell;
      for (var q = 0; q < qualities.length; q++) {
        display.covers = packedAtlas.toDataURL('image/webp', qualities[q]);
        var text = JSON.stringify(display);
        if (text.length <= budget) { encoded = text; break; }
      }
    }
    if (!encoded) {
      display = { covers: '', coverSize: atlasCell, coverIds: [], songInfo: selectedInfo };
      encoded = JSON.stringify(display);
      warnings.push('曲绘放不下首帧快照，已暂时省略');
    }
    await bridge.files.writeText('cache/display-' + profile.account + '.json', encoded);
    return warnings;
  }
  root.MaiPrepareDisplay = { prepare: prepare };
})(typeof window !== 'undefined' ? window : globalThis);
