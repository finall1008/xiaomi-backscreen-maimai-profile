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
  async function prepare(profile, images, bridge, request, progress, deadline, options) {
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
    function recordCover(songId) {
      var found = records.filter(function (r) { return r.song_id === songId; })[0];
      return found && found.coverUrl ? found.coverUrl : '';
    }
    if (progress) progress('正在准备歌曲信息…');
    var info = {};
    records.forEach(function (score) {
      info[score.song_id] = { artist: score.artist || '', maxDx: Array.isArray(score.maxDx) ? score.maxDx : [] };
    });
    var selectedInfo = {};
    ids.forEach(function (id) { if (info[id]) selectedInfo[id] = info[id]; });
    await bridge.files.writeText('cache/song-info.json', JSON.stringify(selectedInfo));
    // 图集随首帧快照同步送达，AOD 恢复时无需再跨桥读取曲绘。
    var columns = 10, atlasCell = 96;
    var atlas = surface(atlasCell * columns, Math.ceil(ids.length / columns) * atlasCell);
    var atlasCtx = atlas.getContext('2d');
    var readyIds = ids.map(function () { return 0; });
    var maxNewCovers = options && Number(options.maxNewCovers) > 0 ? Number(options.maxNewCovers) : 15;
    var downloaded = 0;
    var limitReported = false;
    for (var j = 0; j < ids.length; j++) {
      await new Promise(function (resolve) { setTimeout(resolve, 0); });
      if (deadline && Date.now() > deadline) {
        warnings.push('素材准备超时，剩余曲绘已跳过');
        break;
      }
      if (progress) progress('正在准备曲绘 ' + (j + 1) + '/' + ids.length + '…');
      var id = ids[j], coverPath = api.cachePath('cover', id);
      try {
        var data = await read(bridge, coverPath), image;
        if (!data) {
          if (downloaded >= maxNewCovers) {
            if (!limitReported) {
              warnings.push('本次最多补 ' + maxNewCovers + ' 张曲绘，剩余可点「重试图片素材」继续');
              limitReported = true;
            }
            continue;
          }
          downloaded++;
          var coverUrl = recordCover(id);
          if (!coverUrl) throw new Error('缺少曲绘地址');
          var mime = /\.jpe?g(?:\?|$)/i.test(coverUrl) ? 'image/jpeg' : 'image/png';
          // 曲绘 CDN 对连续大量请求会短暂返回 5xx，限速并有限重试。
          await new Promise(function (resolve) { setTimeout(resolve, 100); });
          var reply = null;
          for (var attempt = 0; attempt < 3; attempt++) {
            reply = await request({ url: coverUrl, responseType: 'base64', timeoutMs: 8000 });
            if (reply && reply.status === 200) break;
            if (!reply || reply.status < 500 || attempt === 2) break;
            await new Promise(function (resolve) { setTimeout(resolve, 400 * (attempt + 1)); });
          }
          if (!reply || reply.status !== 200 || !reply.bodyBase64) throw new Error('HTTP ' + ((reply && reply.status) || '未知'));
          image = await decode('data:' + mime + ';base64,' + reply.bodyBase64);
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
