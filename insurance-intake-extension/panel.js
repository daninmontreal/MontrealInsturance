'use strict';
/* 保险录入助手 — 面板逻辑（v0.4.0）
 * 多驾驶员列表 · VIN 解码 · 房屋开放数据查询 · 名册半自动提取 · CSV 导出（即导即走）· 中/法/英三语 */
var Q = window.QCLicence;
var P = window.QCProperty;
var M = window.QCMamh;
var V = window.QCVin;
var I = window.QCI18n;

function t(k) { return I.t(k); }
function $(id) { return document.getElementById(id); }
function colon() { return I.getLang() === 'zh' ? '：' : ': '; }

var state = {
  drivers: [],      // [{record:{key:value}, warnings:[]}]
  decodeFields: [], // 手输驾照号解码 [{key, value}]
  vehicles: [],     // [{id, vin, el}] 车辆卡（可多辆）
  props: [],        // [{id, lastInfo, el}] 房产卡（可多处）
  pendingEwPropId: '', // 最近一次发起名册查询的房产卡 id（结果回填路由）
  exportLayout: 'row' // 导出布局：'row' 一行一个（默认）/ 'col' 一列一个（界面设置，存 local）
};

/* OCR 结果（中文标签）→ 规范 key */
var LABEL2KEY = {
  '驾照号': 'number', '出生日期': 'dob', '姓': 'surname', '名': 'firstname', '中间名': 'midname',
  '发证日期': 'issue', '到期日期': 'expiry', '地址': 'address', '城市': 'city', '省份': 'province',
  '邮编': 'postal', '性别': 'sex', '身高': 'height', '眼睛颜色': 'eyes', '驾照等级': 'class'
};
var DRIVER_KEYS = ['surname', 'firstname', 'midname', 'number', 'dob', 'sex', 'class', 'issue', 'expiry', 'address', 'city', 'province', 'postal', 'height', 'eyes'];
var DRIVER_FIELDS = DRIVER_KEYS.map(function (k) { return [k, 'f_' + k, '']; });

/* ---------- 通用 ---------- */
var toastTimer = null;
function toast(msg) {
  var el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { el.classList.remove('show'); }, 1400);
}
function copyText(text, msg) {
  function done() { toast(msg || t('copied')); }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done, function () { fallback(); });
  } else fallback();
  function fallback() {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { toast(t('copyFailed')); }
    document.body.removeChild(ta);
  }
}
function fieldRow(label, value) {
  var row = document.createElement('div');
  row.className = 'frow';
  var lab = document.createElement('span'); lab.className = 'lab'; lab.textContent = label;
  var val = document.createElement('span'); val.className = 'val'; val.textContent = value;
  var cp = document.createElement('button'); cp.className = 'cp'; cp.textContent = t('copyBtn');
  cp.addEventListener('click', function () { copyText(value, t('copiedLabel') + label); });
  row.appendChild(lab); row.appendChild(val); row.appendChild(cp);
  return row;
}

/* ---------- 语言 ---------- */
function applyLang(lang, skipStore) {
  I.setLang(lang);
  I.applyToDocument(document);
  if (!skipStore && window.chrome && chrome.storage && chrome.storage.local) {
    try { chrome.storage.local.set({ uiLang: lang }); } catch (e) {}
  }
  renumberCards();
  onLicenceInput();
  $('ccResult').innerHTML = '';
}

/* ---------- 导出布局（按行/按列，偏好存 local，和语言一样不含客户数据） ---------- */
function applyLayout(layout, skipStore) {
  state.exportLayout = layout === 'col' ? 'col' : 'row';
  document.querySelectorAll('[data-layout-btn]').forEach(function (b) {
    b.classList.toggle('active', b.getAttribute('data-layout-btn') === state.exportLayout);
  });
  if (!skipStore && window.chrome && chrome.storage && chrome.storage.local) {
    try { chrome.storage.local.set({ exportLayout: state.exportLayout }); } catch (e) {}
  }
}

/* ---------- 标签页（驾驶员/车辆/房产三页切换，避免面板一长条） ---------- */
function applyTab(name, skipStore) {
  document.querySelectorAll('[data-tab-panel]').forEach(function (s) {
    s.classList.toggle('tab-hidden', s.getAttribute('data-tab-panel') !== name);
  });
  document.querySelectorAll('[data-tab-btn]').forEach(function (b) {
    b.classList.toggle('active', b.getAttribute('data-tab-btn') === name);
  });
  // 记住当前标签页：去官网抓名册跳转回来后面板会重载，停回原来的页而不是驾驶员页
  if (!skipStore && window.chrome && chrome.storage && chrome.storage.local) {
    try { chrome.storage.local.set({ uiTab: name }); } catch (e) {}
  }
}

/* ---------- 省级名册库（地区树 + 预下载建索引，存 IndexedDB） ---------- */
/* 索引 = 每户一行的紧凑文本（mamh.buildIndex 生成），约为原 XML 的 1/12；
 * IDB 不可用时（如某些手机 WebView）退回内存，索引只活在本次会话里。 */
var QCLib = (function () {
  var dbP = null;
  var memIdx = {}, memMeta = {}, memProv = null;
  var META_KEY = '__prov_meta__';
  var memSegs = null, memProvMeta = null; // 分段存储的内存缓存（loadProvStore 填充）
  function idbPut(key, val) {
    return idb('idx', 'readwrite', function (os) { return os.put(val, key); });
  }
  function idbDel(key) {
    return idb('idx', 'readwrite', function (os) { return os.delete(key); });
  }
  function idbGet(key) {
    return idb('idx', 'readonly', function (os) { return os.get(key); });
  }
  // 读入分段存储：有 __prov_meta__ 用它；只有旧版整表 __prov__ 时把它当作第 0 段并补写 meta
  function loadProvStore() {
    if (memSegs && memProvMeta) {
      return openDb().then(function (db) {
        return { meta: memProvMeta, segs: memSegs, persistent: !!db };
      });
    }
    return openDb().then(function (db) {
      if (!db) return null;
      return idbGet(META_KEY).then(function (meta) {
        if (meta && meta.segs) {
          memProvMeta = meta; memSegs = {};
          return meta.segs.reduce(function (p, segId) {
            return p.then(function () {
              return idbGet(segId).then(function (v) {
                memSegs[segId] = (v && typeof v === 'object') ? (v.text || '') : (v || '');
              });
            });
          }, Promise.resolve()).then(function () {
            return { meta: memProvMeta, segs: memSegs, persistent: true };
          });
        }
        return idbGet('__prov__').then(function (legacy) {
          if (legacy && legacy.text) {
            memSegs = { '__prov__': legacy.text };
            memProvMeta = { cities: {}, segs: ['__prov__'], next: 1, bytes: legacy.text.length };
            Object.keys(legacy.cities || {}).forEach(function (c) {
              memProvMeta.cities[c] = { at: legacy.cities[c].at || 0, units: legacy.cities[c].units || 0, seg: '__prov__' };
            });
            return idbPut(META_KEY, memProvMeta).then(function () {
              return { meta: memProvMeta, segs: memSegs, persistent: true };
            });
          }
          memSegs = {};
          memProvMeta = { cities: {}, segs: [], next: 1, bytes: 0 };
          return { meta: memProvMeta, segs: memSegs, persistent: true };
        });
      });
    });
  }
  function openDb() {
    if (dbP) return dbP;
    dbP = new Promise(function (resolve) {
      try {
        var req = indexedDB.open('qc-roll-lib', 1);
        req.onupgradeneeded = function () {
          req.result.createObjectStore('idx');
          req.result.createObjectStore('meta');
        };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { resolve(null); };
      } catch (e) { resolve(null); }
    });
    return dbP;
  }
  function idb(store, mode, fn) {
    return openDb().then(function (db) {
      if (!db) return null;
      return new Promise(function (resolve) {
        try {
          var req = fn(db.transaction(store, mode).objectStore(store));
          req.onsuccess = function () { resolve(req.result); };
          req.onerror = function () { resolve(null); };
        } catch (e) { resolve(null); }
      });
    });
  }
  return {
    getIndex: function (code) {
      return idb('idx', 'readonly', function (os) { return os.get(code); })
        .then(function (v) { return v || memIdx[code] || null; });
    },
    putIndex: function (code, text) {
      var meta = { at: Date.now(), units: text ? text.split('\n').length : 0, chars: text ? text.length : 0 };
      memIdx[code] = text; memMeta[code] = meta;
      return openDb().then(function (db) {
        if (!db) return false;
        return Promise.all([
          idb('idx', 'readwrite', function (os) { return os.put(text, code); }),
          idb('meta', 'readwrite', function (os) { return os.put(meta, code); })
        ]).then(function () { return true; });
      });
    },
    remove: function (code) {
      delete memIdx[code]; delete memMeta[code];
      return Promise.all([
        idb('idx', 'readwrite', function (os) { return os.delete(code); }),
        idb('meta', 'readwrite', function (os) { return os.delete(code); })
      ]);
    },
    /* 全省索引按「段」存：__prov_meta__ = {cities: {code: {at, units, seg}}, segs: [段id…], next, bytes}，
     * 每段是一批城市的排序文本（__seg_N 键，旧版整表在 __prov__ 键、作第 0 段读入）。
     * 存盘只写新段，不再整表重排/重写（250 MB 整表版实测冻死）。 */
    getProv: function () {
      return loadProvStore().then(function (st) {
        if (!st) return memProv;
        var segments = st.meta.segs.map(function (id) { return st.segs[id]; })
          .filter(function (tx) { return typeof tx === 'string' && tx.length; });
        if (!segments.length && !Object.keys(st.meta.cities).length) return memProv;
        var cities = {};
        Object.keys(st.meta.cities).forEach(function (c) {
          cities[c] = { at: st.meta.cities[c].at, units: st.meta.cities[c].units };
        });
        return { segments: segments, cities: cities, bytes: st.meta.bytes || 0, persistent: st.persistent };
      });
    },
    addProvSegment: function (batchText, cityList) {
      return loadProvStore().then(function (st) {
        if (!st) return { persistent: false };
        var meta = st.meta;
        // 已建城市换段（单市重建时）：先把旧行从它原来的段里摘掉
        var bySeg = {};
        cityList.forEach(function (c) {
          var cur = meta.cities[c.code];
          if (cur && cur.seg) {
            if (!bySeg[cur.seg]) bySeg[cur.seg] = [];
            bySeg[cur.seg].push(c.code);
          }
        });
        var chain = Promise.resolve();
        Object.keys(bySeg).forEach(function (segId) {
          chain = chain.then(function () {
            var oldText = st.segs[segId] || '';
            var newText = oldText;
            bySeg[segId].forEach(function (code) { newText = QCMamh.removeCityLines(newText, code); });
            meta.bytes -= (oldText.length - newText.length);
            if (newText) {
              st.segs[segId] = newText;
              return idbPut(segId, newText);
            }
            delete st.segs[segId];
            meta.segs = meta.segs.filter(function (s) { return s !== segId; });
            return idbDel(segId);
          });
        });
        return chain.then(function () {
          var segId = '__seg_' + (meta.next++);
          st.segs[segId] = batchText;
          meta.segs.push(segId);
          meta.bytes += batchText.length;
          cityList.forEach(function (c) {
            meta.cities[c.code] = { at: Date.now(), units: c.units, seg: segId };
          });
          return idbPut(segId, batchText).then(function () { return idbPut(META_KEY, meta); })
            .then(function () { return { persistent: st.persistent }; });
        });
      });
    },
    removeProvCity: function (code) {
      return loadProvStore().then(function (st) {
        if (!st || !st.meta.cities[code]) return { persistent: false };
        var meta = st.meta;
        var segId = meta.cities[code].seg;
        var oldText = st.segs[segId] || '';
        var newText = QCMamh.removeCityLines(oldText, code);
        meta.bytes -= (oldText.length - newText.length);
        delete meta.cities[code];
        var write = Promise.resolve();
        if (newText) { st.segs[segId] = newText; write = idbPut(segId, newText); }
        else {
          delete st.segs[segId];
          meta.segs = meta.segs.filter(function (s) { return s !== segId; });
          write = idbDel(segId);
        }
        return write.then(function () { return idbPut(META_KEY, meta); })
          .then(function () { return { persistent: st.persistent }; });
      });
    },
    clearProv: function () {
      memProv = null;
      return loadProvStore().then(function (st) {
        var keys = ['__prov__', META_KEY];
        if (st) st.meta.segs.forEach(function (id) { if (keys.indexOf(id) < 0) keys.push(id); });
        memSegs = {}; memProvMeta = { cities: {}, segs: [], next: 1, bytes: 0 };
        return keys.reduce(function (p, k) {
          return p.then(function () { return idbDel(k); });
        }, Promise.resolve());
      });
    },
    statusAll: function () {
      var out = {};
      Object.keys(memMeta).forEach(function (c) {
        out[c] = { at: memMeta[c].at, units: memMeta[c].units, chars: memMeta[c].chars, persistent: false };
      });
      return idb('meta', 'readonly', function (os) { return os.getAllKeys(); }).then(function (keys) {
        if (!keys) return out;
        return Promise.all(keys.map(function (k) {
          return idb('meta', 'readonly', function (os) { return os.get(k); }).then(function (meta) {
            if (meta) out[k] = { at: meta.at, units: meta.units, chars: meta.chars, persistent: true };
          });
        })).then(function () { return out; });
      });
    }
  };
})();

var provCities = {}; // code -> {at, units}：全省单索引里已建好的市
var provTextLen = 0; // 索引大表总字符数（汇总行显示体积用）
var provPersistent = true;
function libFmtSize(bytes) {
  if (!bytes) return '—';
  var mb = bytes / 1048576;
  return (mb >= 100 ? Math.round(mb) : Math.round(mb * 10) / 10) + ' MB';
}
function libNorm(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}
function refreshLibRow(row) {
  var item = row._item;
  var st = provCities[item.c];
  var status = row.querySelector('.libstatus');
  var btns = row.querySelectorAll('button');
  if (st) {
    status.textContent = '✓ ' + t('libCached') + ' · ' + st.units + ' ' + t('libUnits') + (provPersistent ? '' : ' · ' + t('libSession'));
    btns[0].style.display = 'none';
    btns[1].style.display = '';
  } else {
    status.textContent = '';
    btns[0].style.display = '';
    btns[0].disabled = false;
    btns[0].textContent = t('libDownload');
    btns[1].style.display = 'none';
  }
}
function refreshLibAll(code) {
  document.querySelectorAll('.librow').forEach(function (row) {
    if (row._item && row._item.c === code) refreshLibRow(row);
  });
}
function makeLibRow(item) {
  var row = document.createElement('div');
  row.className = 'librow';
  row._item = item;
  var name = document.createElement('span');
  name.className = 'libname';
  name.textContent = item.n;
  var size = document.createElement('span');
  size.className = 'libsize';
  size.textContent = libFmtSize(item.s);
  var status = document.createElement('span');
  status.className = 'libstatus';
  var btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = t('libDownload');
  var del = document.createElement('button');
  del.type = 'button';
  del.textContent = t('libDelete');
  btn.addEventListener('click', function () { libDownload(item, row); });
  del.addEventListener('click', function () {
    QCLib.removeProvCity(item.c).then(function () {
      return QCLib.getProv().then(function (prov) {
        if (prov) {
          QCMamh.primeProv(prov);
          provCities = prov.cities || {};
          provTextLen = prov.bytes || 0;
        } else {
          delete provCities[item.c];
        }
        refreshLibAll(item.c);
        refreshLibSummary();
      });
    });
  });
  row.appendChild(name);
  row.appendChild(size);
  row.appendChild(status);
  row.appendChild(btn);
  row.appendChild(del);
  refreshLibRow(row);
  return row;
}
function libSearchRun() {
  var input = $('libSearch'), res = $('libResults');
  if (!input || !res || !window.QCMuniData) return;
  var q = libNorm(input.value).trim();
  res.innerHTML = '';
  if (q.length < 2) return;
  var hits = 0;
  window.QCMuniData.list.forEach(function (it) {
    if (hits >= 60) return;
    if (libNorm(it.n).indexOf(q) >= 0) { res.appendChild(makeLibRow(it)); hits++; }
  });
}
function libDownload(item, row) {
  var status = row.querySelector('.libstatus');
  var btn = row.querySelectorAll('button')[0];
  btn.disabled = true;
  status.textContent = t('libDownloading') + '…';
  libFetchIndex(item, function (txt) { status.textContent = txt; }).then(function () {
    refreshLibAll(item.c);
    refreshLibSummary();
  }).catch(function () {
    status.textContent = '';
    btn.disabled = false;
    btn.textContent = t('libFail');
  });
}
// 下载一个市的 XML → 建该市的索引文本（每行带城市列）。report(text) 收进度文字
/* 诊断日志：查询/建索引的关键步骤写到房产页底部的日志框，供复制回传定位问题 */
var diagLines = [];
function qlog(line) {
  var ts = new Date();
  var p2 = function (n) { return ('0' + n).slice(-2); };
  diagLines.push(p2(ts.getHours()) + ':' + p2(ts.getMinutes()) + ':' + p2(ts.getSeconds()) + ' ' + line);
  if (diagLines.length > 200) diagLines.splice(0, diagLines.length - 200);
  var box = $('diagLog');
  if (box) { box.value = diagLines.join('\n'); box.scrollTop = box.scrollHeight; }
}
function libFetchCityText(item, report) {
  state.progSink = function (loaded, total) {
    report(t('libDownloading') + ' ' + Math.round(loaded / 1048576) + ' / ' + Math.round(total / 1048576) + ' MB');
  };
  return fetch(item.u).then(function (res) {
    if (!res.ok) throw new Error('http ' + res.status);
    if (res.body && res.body.getReader) {
      // 流式分片：攒够 32 MB 就增量建一次索引，整份 XML 永不整串落地 —
      // 蒙特利尔 642 MB 整串 + join 的双倍内存会让构建直接失败（2026-12-03 实测）
      var reader = res.body.getReader();
      var total = Number(res.headers.get('content-length')) || item.s || 0;
      var dec = new TextDecoder();
      var pending = '', idxParts = [], got = 0, units = 0;
      var SLICE = 33554432;
      function buildSlice(final) {
        var cut = final ? pending.length : pending.lastIndexOf('</RLUEx>');
        if (!final && cut < 0) return Promise.resolve();
        var slice = final ? pending : pending.slice(0, cut + 9);
        pending = final ? '' : pending.slice(cut + 9);
        if (!slice) return Promise.resolve();
        return QCMamh.buildIndex(slice, item.c, function () {}).then(function (t2) {
          if (t2) { idxParts.push(t2); units += t2.split('\n').length; }
          report(t('libIndexing') + ' ' + units);
        });
      }
      var pump = function () {
        return reader.read().then(function (r) {
          if (r.done) {
            pending += dec.decode();
            qlog('[build] ' + item.n + ' (' + item.c + ') 已下载 XML ' + (Math.round(got / 104857.6) / 10) + ' MB（流式分片建索引）');
            return buildSlice(true).then(function () { return idxParts.join('\n'); });
          }
          pending += dec.decode(r.value, { stream: true });
          got += r.value.length;
          if (total) report(t('libDownloading') + ' ' + Math.round(got / 1048576) + ' / ' + Math.round(total / 1048576) + ' MB');
          if (pending.length >= SLICE) return buildSlice(false).then(pump);
          return pump();
        });
      };
      return pump();
    }
    return res.text().then(function (text) {
      qlog('[build] ' + item.n + ' (' + item.c + ') 已下载 XML ' + (Math.round(text.length / 104857.6) / 10) + ' MB，开始建索引');
      report(t('libIndexing') + '…');
      return QCMamh.buildIndex(text, item.c, function (n) { report(t('libIndexing') + ' ' + n); });
    });
  }).then(function (idxText) {
    qlog('[build] ' + item.n + ' (' + item.c + ') 索引完成: ' + (idxText ? idxText.split('\n').length : 0) + ' 户 · ' +
      (Math.round((idxText ? idxText.length : 0) / 104857.6) / 10) + ' MB');
    return idxText;
  }).catch(function (e) {
    state.progSink = null;
    qlog('[build] ' + item.n + ' (' + item.c + ') 失败: ' + (e && e.message ? e.message : String(e)));
    throw e;
  });
}
// 把若干市的索引文本存成一个新「段」：只排这一批、只写这一段，不动已有数据
function libStoreCities(parts) {
  var joined = parts.map(function (p) { return p.text; }).join('\n');
  var batchText = QCMamh.sortIndexText(joined);
  var cityList = parts.map(function (p) { return { code: p.code, units: p.units }; });
  return QCLib.addProvSegment(batchText, cityList).then(function (res) {
    qlog('[store] 已存新段: ' + cityList.map(function (c) { return c.code; }).join(',') + ' · ' +
      (Math.round(batchText.length / 104857.6) / 10) + ' MB · persistent=' + (!res || res.persistent !== false));
    return QCLib.getProv().then(function (prov) {
      if (prov) {
        QCMamh.primeProv(prov);
        provCities = prov.cities || {};
        provTextLen = prov.bytes || 0;
      }
      provPersistent = !res || res.persistent !== false;
      return prov;
    });
  });
}
function libFetchIndex(item, report) {
  return libFetchCityText(item, report).then(function (cityText) {
    return libStoreCities([{ code: item.c, text: cityText, units: cityText ? cityText.split('\n').length : 0 }]);
  });
}
function refreshLibSummary() {
  var el = $('libSummary');
  if (!el) return;
  var codes = Object.keys(provCities);
  el.textContent = codes.length
    ? t('libSummaryIndexed') + ': ' + codes.length + ' ' + t('libCities') + ' · ' + (Math.round(provTextLen / 104857.6) / 10) + ' MB'
    : '';
  var clr = $('libClearAll');
  if (clr) clr.style.display = codes.length ? '' : 'none';
}
// 大蒙特利尔（CMM）82 市代码：默认建索引的范围（官方 CMM 成员名单与目录对码，2026-12-03 核对）
var CMM_CODES = {};
('55057 55065 57005 57010 57020 57025 57030 57033 57035 57040 57045 58007 58012 58033 58037 58227 ' +
 '59010 59015 59020 59025 59030 59035 60005 60013 60020 60028 64008 64015 65005 66007 66023 66032 ' +
 '66047 66058 66062 66072 66087 66092 66097 66102 66107 66112 66117 66127 66142 67005 67010 67015 ' +
 '67020 67025 67030 67035 67040 67045 67050 67055 70022 71050 71055 71060 71065 71070 71075 71083 ' +
 '71090 71095 71100 71105 72005 72010 72015 72020 72025 72032 73005 73010 73015 73020 73025 73030 ' +
 '73035 74005').split(' ').forEach(function (c) { CMM_CODES[c] = 1 });
// 一键批量建：默认只建大蒙特利尔（mode 'cmm')，'prov' 才是全省。按体积从大到小逐个下
// （大的先落地），已建的跳过，可停可续；累积 200 市或约 40 MB 存成一个新段
function libBulkRun(mode) {
  var btn = $((mode === 'prov') ? 'libBulkProvBtn' : 'libBulkBtn'), status = $('libBulkStatus');
  if (!btn || !status) return;
  if (state.libBulk) { state.libBulk.stop = true; btn.disabled = true; return; }
  var labelKey = (mode === 'prov') ? 'libBulkProv' : 'libBulkBtn';
  var run = state.libBulk = { stop: false };
  btn.textContent = t('libStop');
  var list = window.QCMuniData.list.slice().sort(function (a, b) { return (b.s || 0) - (a.s || 0); });
  if (mode !== 'prov') list = list.filter(function (it) { return CMM_CODES[it.c]; });
  var total = list.length, i = 0, done = 0, skipped = 0, failed = 0;
  var acc = [], accBytes = 0;
  function line(extra) { status.textContent = '(' + done + '/' + total + ')' + (extra ? ' ' + extra : ''); }
  function flush() {
    if (!acc.length) return Promise.resolve();
    var parts = acc;
    acc = []; accBytes = 0;
    return libStoreCities(parts).then(function () { refreshLibSummary(); });
  }
  function finish() {
    flush().then(function () {
      state.libBulk = null;
      btn.disabled = false;
      btn.textContent = t(labelKey);
      line('✓ ' + (done - skipped) + (failed ? ' · ' + failed + ' ✗' : ''));
      refreshLibSummary();
    });
  }
  function next() {
    if (run.stop || i >= total) { finish(); return; }
    var item = list[i++];
    if (provCities[item.c]) { skipped++; done++; line(); next(); return; }
    line(item.n + '…');
    libFetchCityText(item, function (txt) { line(item.n + ' · ' + txt); }).then(function (cityText) {
      acc.push({ code: item.c, text: cityText, units: cityText ? cityText.split('\n').length : 0 });
      accBytes += cityText ? cityText.length : 0;
      done++;
      // 一批最多 200 市或约 40 MB（先到为准）：段不能太大，否则单段排序/写入又变重
      if (acc.length >= 200 || accBytes >= 41943040) flush().then(next);
      else next();
    }).catch(function (e) {
      failed++;
      done++;
      qlog('[bulk] ' + item.n + ' (' + item.c + ') 失败，已跳过: ' + (e && e.message ? e.message : String(e)));
      next();
    });
  }
  line();
  next();
}
function initLib() {
  if (!window.QCMuniData || !window.QCMamh) return;
  if (QCMamh.setLogger) QCMamh.setLogger(qlog);
  var ver = 'userscript';
  try { if (window.chrome && chrome.runtime && chrome.runtime.getManifest) ver = 'extension ' + chrome.runtime.getManifest().version; } catch (e) {}
  qlog('[panel] 初始化 · ' + ver + ' · ' + location.protocol);
  if (QCMamh.setStore) QCMamh.setStore({ getProv: QCLib.getProv });
  if (QCMamh.setDirectory) {
    QCMamh.setDirectory(window.QCMuniData.list.map(function (it) {
      return { code: it.c, name: it.n, url: it.u };
    }));
  }
  var search = $('libSearch');
  if (search) {
    search.placeholder = t('libSearchPh');
    search.addEventListener('input', libSearchRun);
  }
  var bulk = $('libBulkBtn');
  if (bulk) bulk.addEventListener('click', function () { libBulkRun('cmm'); });
  var diagClr = $('diagClear');
  if (diagClr) diagClr.addEventListener('click', function () {
    diagLines = [];
    var box = $('diagLog');
    if (box) box.value = '';
  });
  var bulkProv = $('libBulkProvBtn');
  if (bulkProv) bulkProv.addEventListener('click', function () { libBulkRun('prov'); });
  var clr = $('libClearAll');
  if (clr) clr.addEventListener('click', function () {
    if (!confirm(t('libConfirmClear'))) return;
    QCLib.clearProv().then(function () {
      if (window.QCMamh && QCMamh.dropProvCache) QCMamh.dropProvCache();
      provCities = {};
      provTextLen = 0;
      document.querySelectorAll('.librow').forEach(function (row) { refreshLibRow(row); });
      refreshLibSummary();
    });
  });
  // 载入已建的全省索引（分段存储；旧版整表/按市分存的索引在 QCLib/迁移流程里归并）
  QCLib.getProv().then(function (prov) {
    if (prov && prov.segments && prov.segments.length) {
      provCities = prov.cities || {};
      provTextLen = prov.bytes || 0;
      provPersistent = prov.persistent !== false;
      QCMamh.primeProv(prov);
      refreshLibSummary();
      return;
    }
    return QCLib.statusAll().then(function (st) {
      var codes = Object.keys(st);
      if (!codes.length) return;
      return Promise.all(codes.map(function (c) {
        return QCLib.getIndex(c).then(function (text) {
          if (!text) return null;
          var lines = text.split('\n').map(function (l) {
            return l.split('|').length >= 17 ? l : l + '|' + c;
          });
          return { code: c, text: lines.join('\n'), units: st[c].units || lines.length };
        });
      })).then(function (parts) {
        parts = parts.filter(Boolean);
        if (!parts.length) return;
        return libStoreCities(parts).then(function () {
          return Promise.all(codes.map(function (c) { return QCLib.remove(c); }));
        }).then(function () { refreshLibSummary(); });
      });
    });
  });
}

/* ---------- 驾照 OCR ---------- */
var ocrWorkerPromise = null;
function getOcrWorker() {
  if (!ocrWorkerPromise) {
    ocrWorkerPromise = Tesseract.createWorker('eng+fra', '1', {
      workerPath: chrome.runtime.getURL('libs/tesseract/worker.min.js'),
      corePath: chrome.runtime.getURL('libs/tesseract/'),
      langPath: chrome.runtime.getURL('libs/tesseract/lang'),
      gzip: true,
      cacheMethod: 'none',
      workerBlobURL: false, // MV3 插件页里 Blob worker 的 importScripts 会被拦，必须直连 worker 文件
      logger: function (m) {
        if (m.status === 'recognizing text') {
          setOcrStatus(t('ocrRunning') + Math.round(m.progress * 100) + '%');
        }
      }
    });
  }
  return ocrWorkerPromise;
}
function setOcrStatus(html) { $('ocrStatus').innerHTML = html; }

function loadScaledCanvas(file) {
  return new Promise(function (resolve, reject) {
    var url = URL.createObjectURL(file);
    var img = new Image();
    img.onload = function () {
      var targetW = 2400;
      var scale = targetW / img.naturalWidth;
      if (scale > 2) scale = 2;
      if (scale < 1 && img.naturalWidth <= 2400) scale = 1;
      var canvas = document.createElement('canvas');
      canvas.width = Math.round(img.naturalWidth * scale);
      canvas.height = Math.round(img.naturalHeight * scale);
      var ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas);
    };
    img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('image load failed')); };
    img.src = url;
  });
}

function driverRecordFromParsed(parsed) {
  var rec = {};
  (parsed.list || []).forEach(function (f) {
    var k = LABEL2KEY[f.label];
    if (k && rec[k] == null) rec[k] = f.value;
  });
  if (parsed.number) rec.number = parsed.number;
  if (parsed.dob) rec.dob = parsed.dob;
  return rec;
}

function df(card, f) { return card.el.querySelector('[data-df="' + f + '"]'); }
function addDriver() {
  var card = { id: 'd' + (++cardSeq), el: document.createElement('div') };
  card.el.className = 'driver';
  card.el.innerHTML = cardHeadHtml() +
    '<label class="photobox"><span>📷</span><span data-i18n="cardPhotoLabel">驾照正面照片</span>' +
    '<input type="file" class="front-file sr-only" accept="image/*"></label>' +
    '<div class="grid2">' + gridHtml(DRIVER_FIELDS, 'df') + '</div>' +
    '<div class="dwarnings"></div>';
  I.applyToDocument(card.el);
  bindRemove(card.el.querySelector('.rm'), 'drivers', card);
  card.el.querySelector('.front-file').addEventListener('change', function (e) { onFrontFile(e.target.files[0], card, e.target); });
  $('driverList').appendChild(card.el);
  state.drivers.push(card);
  renumberCards();
  return card;
}
function driverDisplayValue(k, v) {
  // 性别/眼睛颜色是类别词：按当前界面语言显示（解析器/快照存的是中文基准值）
  return (k === 'sex' || k === 'eyes') ? I.mapValue(v) : v;
}
function fillDriverCard(card, record, warnings) {
  DRIVER_KEYS.forEach(function (k) {
    if (record && record[k]) df(card, k).value = driverDisplayValue(k, record[k]);
  });
  var pb = card.el.querySelector('.photobox');
  if (pb) pb.classList.add('done');
  var w = card.el.querySelector('.dwarnings');
  w.innerHTML = '';
  (warnings || []).forEach(function (x) {
    var d = document.createElement('div');
    d.className = 'result err';
    var msg = t(x); // 解析器给的是词条代码（warnName 等）；认不出就原样显示
    d.textContent = '⚠ ' + (msg !== x ? msg : x);
    w.appendChild(d);
  });
}
function driverCardValues(card) {
  var rec = {};
  DRIVER_KEYS.forEach(function (k) { rec[k] = df(card, k).value.trim(); });
  return rec;
}
function driverCardHasAny(card) {
  var rec = driverCardValues(card);
  return DRIVER_KEYS.some(function (k) { return !!rec[k]; });
}
function addDriverRecord(record, warnings) {
  // 只有一张空卡时直接填它（拍照识别/恢复都走这里），否则新开一张卡
  var only = state.drivers.length === 1 ? state.drivers[0] : null;
  var card = (only && !driverCardHasAny(only)) ? only : addDriver();
  fillDriverCard(card, record, warnings);
  return card;
}

function rotateCanvas(src, deg) {
  var swap = deg === 90 || deg === 270;
  var c = document.createElement('canvas');
  c.width = swap ? src.height : src.width;
  c.height = swap ? src.width : src.height;
  var ctx = c.getContext('2d');
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate(deg * Math.PI / 180);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return c;
}

function onFrontFile(file, card, inputEl) {
  if (!file) return;
  setOcrStatus(t('ocrLoading'));
  loadScaledCanvas(file).then(function (canvas) {
    return getOcrWorker().then(function (worker) {
      setOcrStatus(t('ocrRunning') + '0%');
      // 照片方向不对时自动换方向重试（0°→90°→270°→180°），识别成功即停
      return Q.recognizeLicenceFront(
        function (img) { return worker.recognize(img); },
        function (deg) {
          if (deg) setOcrStatus(t('ocrRotating'));
          return deg === 0 ? canvas : rotateCanvas(canvas, deg);
        }
      );
    });
  }).then(function (res) {
    if (res.text) {
      $('ocrRawText').value = res.text;
      $('ocrRawBtn').style.display = '';
    }
    var parsed = res.parsed;
    if (!parsed.ok) {
      var reasonText = t('err_' + parsed.reason);
      if (reasonText === 'err_' + parsed.reason) reasonText = parsed.reason;
      setOcrStatus('<span class="err">' + reasonText + '。' + t('ocrAdvice') + '</span>');
      return;
    }
    fillDriverCard(card, driverRecordFromParsed(parsed), parsed.warnings || []);
    setOcrStatus('<span class="ok">' + t('ocrOk') + '</span>');
  }).catch(function (e) {
    setOcrStatus('<span class="err">' + t('ocrFailPrefix') + (e && e.message ? e.message : e) + '</span>');
  }).then(function () { if (inputEl) inputEl.value = ''; });
}

/* ---------- 驾照号解码 ---------- */
function onLicenceInput() {
  var raw = $('licNum').value;
  var box = $('licDecode');
  state.decodeFields = [];
  if (!raw.trim()) { box.innerHTML = ''; return; }
  var d = Q.decodeLicenceNumber(raw);
  if (!d.ok) {
    box.innerHTML = '<span class="err">' + d.errors.join('；') + '</span>';
    return;
  }
  state.decodeFields = [
    { key: 'f_number', value: d.formatted },
    { key: 'f_dob', value: d.dobStr },
    { key: 'f_age', value: String(d.age) }
  ];
  box.innerHTML = '<span class="ok">' + t('decodedPrefix') + d.dobStr + '（' + d.age + t('decodedAge') + '）· ' +
    t('surnameInitial') + ' ' + d.surnameInitial + ' · ' + t('surnameCode') + ' ' + d.surnameCode +
    ' · ' + t('firstNameDigit') + ' ' + d.firstNameDigit + '</span>';
  var fields = document.createElement('div');
  fields.className = 'fields';
  state.decodeFields.slice(0, 2).forEach(function (f) {
    fields.appendChild(fieldRow(t(f.key), f.value));
  });
  box.appendChild(fields);
}

/* ---------- 姓名+生日核对 ---------- */
var CC_LABEL_KEYS = { '姓首字母': 'surnameInitial', '姓编码': 'surnameCode', '名首字母编码': 'firstNameDigit', '出生日期': 'f_dob' };
function onCrossCheck() {
  var box = $('ccResult');
  var surname = $('ccSurname').value.trim();
  var first = $('ccFirst').value.trim();
  var dobVal = $('ccDob').value;
  if (!surname || !dobVal) { box.innerHTML = '<span class="err">' + t('ccNeed') + '</span>'; return; }
  var p = dobVal.split('-');
  var dob = { y: +p[0], m: +p[1], d: +p[2] };
  var cc = Q.crossCheck($('licNum').value, surname, first, dob);
  if (!cc.decoded.ok) { box.innerHTML = '<span class="err">' + t('ccBadNum') + cc.decoded.errors.join('；') + '</span>'; return; }
  if (cc.ok === null) { box.innerHTML = '<span class="err">' + t('ccInsuff') + '</span>'; return; }
  var html = cc.segments.map(function (s) {
    return '<div class="seg"><span class="mark ' + (s.match ? 'good' : 'bad') + '">' +
      (s.match ? '✓' : '✗') + '</span> ' + t(CC_LABEL_KEYS[s.label] || s.label) + colon() + s.actual +
      (s.match ? '' : t('ccExpected') + s.expected + '）') + '</div>';
  }).join('');
  html += '<div>' + t('predicted') + '<b>' + Q.formatLicenceNumber(cc.expected + '00').slice(0, 12) + '??</b>' +
    '<span class="badge ' + (cc.ok ? 'good' : 'bad') + '">' + (cc.ok ? t('allMatch') : t('mismatch')) + '</span></div>';
  box.innerHTML = html;
}

/* ---------- 多车辆 / 多房产（卡片可增删，v0.10.0） ---------- */
var cardSeq = 0;
var VEHICLE_FIELDS = [
  ['plate', 'v_plate'], ['year', 'v_year'], ['make', 'v_make'], ['model', 'v_model'], ['trim', 'v_trim'],
  ['series', 'v_series'], ['body', 'v_body'], ['doors', 'v_doors'], ['engine', 'v_engine'],
  ['fuel', 'v_fuel'], ['trans', 'v_trans'], ['drive', 'v_drive'], ['plant', 'v_plant']
];
var PROP_FIELDS = [
  ['year', 'p_year', ''], ['area', 'p_area', ' m²'], ['floors', 'p_floors', ''], ['units', 'p_units', ''],
  ['bunits', 'p_bunits', ''],
  ['lot', 'p_lot', ' m²'], ['valB', 'p_valB', '$'], ['valL', 'p_valL', '$'],
  ['owner', 'p_owner', ''], ['mortgage', 'p_mortgage', ''], ['note', 'p_note', '']
];
function vf(card, f) { return card.el.querySelector('[data-vf="' + f + '"]'); }
function pf(card, f) { return card.el.querySelector('[data-pf="' + f + '"]'); }
function gridHtml(fields, attr) {
  return fields.map(function (d) {
    return '<label class="fld"><span data-i18n="' + d[1] + '"></span><input data-' + attr + '="' + d[0] + '" type="text"></label>';
  }).join('');
}
function cardHeadHtml() {
  return '<div class="dhead"><b class="ctitle"></b><button type="button" class="cp rm"></button></div>';
}
function renumberCards() {
  state.drivers.forEach(function (c, i) { c.el.querySelector('.ctitle').textContent = t('driverN') + (i + 1); });
  state.vehicles.forEach(function (c, i) { c.el.querySelector('.ctitle').textContent = t('vehN') + (i + 1); });
  state.props.forEach(function (c, i) { c.el.querySelector('.ctitle').textContent = t('propN') + (i + 1); });
  document.querySelectorAll('#driverList .rm, #vehicleList .rm, #propList .rm').forEach(function (b) { b.textContent = t('removeBtn'); });
}
function bindRemove(btn, listName, card) {
  btn.addEventListener('click', function () {
    var arr = state[listName];
    var i = arr.indexOf(card);
    if (i >= 0) arr.splice(i, 1);
    card.el.remove();
    if (!arr.length) { if (listName === 'vehicles') addVehicle(); else if (listName === 'props') addProperty(); else addDriver(); }
    renumberCards();
  });
}

/* ----- 车辆卡 ----- */
function addVehicle() {
  var card = { id: 'v' + (++cardSeq), vin: '', el: document.createElement('div') };
  card.el.className = 'driver';
  card.el.innerHTML = cardHeadHtml() +
    '<label class="fld"><span data-i18n="vinLabel"></span>' +
    '<input class="vin-input" type="text" data-i18n-ph="vinPh" autocomplete="off" spellcheck="false"></label>' +
    '<button type="button" class="btn vin-btn" data-i18n="vinBtn"></button>' +
    '<div class="result vin-status"></div>' +
    '<details class="adv" open><summary data-i18n="vehCardSummary"></summary>' +
    '<div class="grid2">' + gridHtml(VEHICLE_FIELDS, 'vf') + '</div></details>';
  I.applyToDocument(card.el);
  card.el.querySelector('.vin-btn').addEventListener('click', function () { onVinDecode(card); });
  bindRemove(card.el.querySelector('.rm'), 'vehicles', card);
  $('vehicleList').appendChild(card.el);
  state.vehicles.push(card);
  renumberCards();
  return card;
}
function onVinDecode(card) {
  var raw = card.el.querySelector('.vin-input').value;
  if (!raw.trim()) return;
  var btn = card.el.querySelector('.vin-btn');
  var status = card.el.querySelector('.vin-status');
  btn.disabled = true;
  status.innerHTML = t('vinRunning');
  V.decodeVin(raw).then(function (r) {
    btn.disabled = false;
    if (!r.ok) { status.innerHTML = '<span class="err">' + t('vinFailPrefix') + t('err_' + r.reason) + '</span>'; return; }
    card.vin = r.vin;
    var i = r.info;
    vf(card, 'year').value = i.year || ''; vf(card, 'make').value = i.make || '';
    vf(card, 'model').value = i.model || ''; vf(card, 'trim').value = i.trim || '';
    vf(card, 'series').value = i.series || ''; vf(card, 'body').value = i.body || '';
    vf(card, 'doors').value = i.doors || ''; vf(card, 'fuel').value = i.fuel || '';
    vf(card, 'drive').value = i.drive || ''; vf(card, 'plant').value = i.plant || '';
    vf(card, 'engine').value = [i.engineCyl && i.engineCyl + ' cyl', i.engineL && i.engineL + ' L', i.engineHp && i.engineHp + ' hp'].filter(Boolean).join(' · ');
    vf(card, 'trans').value = [i.transmission, i.transSpeeds].filter(Boolean).join(' · ');
    status.innerHTML = '<span class="ok">' + t('vinOk') + '</span>';
  }).catch(function (e) {
    btn.disabled = false;
    status.innerHTML = '<span class="err">' + t('vinFailPrefix') + t('err_' + (e && e.code ? e.code : 'http')) + '</span>';
  });
}
function vehicleCardLines(card) {
  var lines = [];
  var vin = card.vin || card.el.querySelector('.vin-input').value.trim().toUpperCase();
  if (vin) lines.push('VIN' + colon() + vin);
  VEHICLE_FIELDS.forEach(function (d) {
    var v = vf(card, d[0]).value.trim();
    if (v) lines.push(t(d[1]) + colon() + v);
  });
  return lines;
}

/* ----- 房产卡 ----- */
function addProperty() {
  var card = { id: 'p' + (++cardSeq), lastInfo: null, el: document.createElement('div') };
  card.el.className = 'driver';
  card.el.innerHTML = cardHeadHtml() +
    '<label class="fld"><span data-i18n="addrLabel"></span>' +
    '<input class="prop-addr" type="text" data-i18n-ph="addrPh" autocomplete="off"></label>' +
    '<button type="button" class="btn primary prop-query" data-i18n="propQueryBtn"></button>' +
    '<div class="result prop-status"></div><div class="result ew-status"></div>' +
    '<div class="btnrow">' +
    '<button type="button" class="btn link prop-webfill" data-i18n="webFillBtn"></button>' +
    '<button type="button" class="btn link" data-link="monrole" data-i18n="linkMonrole"></button>' +
    '<button type="button" class="btn link" data-link="maps" data-i18n="linkMaps"></button>' +
    '<button type="button" class="btn link" data-link="registre" data-i18n="linkRegistre"></button></div>' +
    '<p class="hint" data-i18n="linksHint"></p>' +
    '<details class="adv" open><summary data-i18n="propCardSummary"></summary>' +
    '<div class="grid2">' + gridHtml(PROP_FIELDS, 'pf') + '</div>' +
    '<button type="button" class="btn copy-prop" data-i18n="copyPropBtn"></button></details>';
  I.applyToDocument(card.el);
  card.el.querySelector('.prop-query').addEventListener('click', function () { onPropQuery(card); });
  card.el.querySelector('.prop-webfill').addEventListener('click', function () { onWebFill(card); });
  card.el.querySelectorAll('[data-link]').forEach(function (b) {
    b.addEventListener('click', function () { onLink(b.getAttribute('data-link'), card); });
  });
  card.el.querySelector('.copy-prop').addEventListener('click', function () {
    var lines = propertyCardLines(card);
    if (!lines.length) { toast(t('cardEmpty')); return; }
    copyText(lines.join('\n'), t('propCopied'));
  });
  bindRemove(card.el.querySelector('.rm'), 'props', card);
  $('propList').appendChild(card.el);
  state.props.push(card);
  renumberCards();
  return card;
}
function fullAddress(card) { return card.el.querySelector('.prop-addr').value.trim(); }
function setPropStatus(card, html) { card.el.querySelector('.prop-status').innerHTML = html; }
function setEwStatus(card, html) { card.el.querySelector('.ew-status').innerHTML = html; }
function appendNote(card, bit, marker) {
  if (!bit) return;
  var noteEl = pf(card, 'note');
  var cur = noteEl.value;
  if (marker && cur.indexOf(marker) >= 0) return;
  noteEl.value = cur ? cur + '；' + bit : bit;
}
/* 第一步：只查全省本地索引（不分城市、不临时下载）。命中 → 回填并按名册标准
 * 写法规范化地址；地址不规范 → 列出名册里的近似候选让用户点选确认；
 * 该市还没建索引 → 提示并给一键建立入口 */
function onPropQuery(card) {
  var addr = fullAddress(card);
  if (!addr) { setPropStatus(card, '<span class="err">' + t('addrFirst') + '</span>'); return Promise.resolve(false); }
  var btn = card.el.querySelector('.prop-query');
  btn.disabled = true;
  card.lastInfo = null;
  card.muniCode = null;
  setPropStatus(card, t('idxRunning'));
  return M.lookupByProvince(addr).then(function (mr) {
    btn.disabled = false;
    card.muniCode = mr.muniCode || null;
    card.muniName = mr.muni || '';
    if (mr.ok) {
      applyMamhInfo(card, mr);
      if (mr.canonical) card.el.querySelector('.prop-addr').value = mr.canonical;
      return true;
    }
    if (mr.reason === 'noindex') {
      setPropStatus(card, '<span class="err">' + t('err_noindex') + '</span> <button type="button" class="btn link" data-act="build-index">' + t('goBuildIndex') + '</button>');
      return false;
    }
    if (mr.reason === 'candidates' && mr.candidates && mr.candidates.length) {
      card._cands = mr.candidates;
      var html = '<div>' + t('candPrefix') + '</div>';
      mr.candidates.forEach(function (c, i) {
        html += '<div><button type="button" class="btn link" data-act="cand" data-i="' + i + '">' + c.canonical + '</button></div>';
      });
      setPropStatus(card, html);
      return false;
    }
    if (mr.reason === 'notfound') {
      setPropStatus(card, '<span class="err">' + t('err_notfound') + '。' + t('propManualHint') + '</span>');
      return false;
    }
    setPropStatus(card, '<span class="err">' + t('err_' + mr.reason) + '</span>');
    return false;
  }).catch(function () {
    btn.disabled = false;
    setPropStatus(card, '<span class="err">' + t('err_http') + '</span>');
    return false;
  });
}
function applyCandidate(card, cand) {
  card.el.querySelector('.prop-addr').value = cand.canonical;
  if (cand.muniCode) card.muniCode = cand.muniCode;
  if (cand.muni) card.muniName = cand.muni;
  applyMamhInfo(card, { info: cand.info, muni: card.muniName, muniCode: card.muniCode, canonical: cand.canonical });
}
/* 蒙特利尔都会区（agglomération）16 个市镇：名册由蒙特利尔市评估局统一做，
 * montreal.ca 名册站全覆盖 —— 第二步「网站补全」对这些市都可用，不止 Montréal 本市
 * （Dawa 2026-12-03 指出：还包括 Mont-Royal 等）。代码为 MAMH 地理编码。 */
var AGGLO_CODES = {};
['66007', '66023', '66032', '66047', '66058', '66062', '66072', '66087',
 '66092', '66097', '66102', '66107', '66112', '66117', '66127', '66142'
].forEach(function (c) { AGGLO_CODES[c] = true; });
function isAgglo(code) { return !!AGGLO_CODES[code]; }
/* 第二步：网站补全（业主/地块号）—— 目前只有蒙特利尔都会区的名册站能自动提取，
 * 其他城市先给提示（按 Dawa 的设计：先忽略，给个提示就行） */
function onWebFill(card) {
  var addr = fullAddress(card);
  if (!addr) { toast(t('ewNeedAddr')); return; }
  var go = function (code) {
    if (isAgglo(code)) onEwOpen(card);
    else setEwStatus(card, t('webfillMtlOnly'));
  };
  if (card.muniCode) { go(card.muniCode); return; }
  M.resolveMuniFor(addr).then(function (rm) { go(rm && rm.code); });
}

/* 全省名册（MAMH）命中后的回填：特征字段与 CKAN 同路，另加土地/建筑估值 */
function applyMamhInfo(card, mr) {
  var info = mr.info;
  card.lastInfo = info;
  if (info.year) pf(card, 'year').value = info.year;
  if (info.area) pf(card, 'area').value = info.area;
  if (info.floors) pf(card, 'floors').value = info.floors;
  if (info.units) pf(card, 'units').value = info.units;
  if (info.buildingUnits) pf(card, 'bunits').value = info.buildingUnits;
  if (info.lot) pf(card, 'lot').value = info.lot;
  if (info.valL) pf(card, 'valL').value = info.valL;
  if (info.valB) pf(card, 'valB').value = info.valB;
  if (info.matricule) {
    appendNote(card, t('noteMatricule') + info.matricule + (info.usage ? ' · ' + t('noteUsage') + I.mapValue(info.usage) : ''), info.matricule);
  }
  var html = '<span class="ok">' + t('mamhOkPrefix') + info.streetName + ' · ' + mr.muni + t('mamhOkSuffix') + '</span>';
  html += '<div>' + t('mamhValues') + '</div>';
  if (mr.canonical) html += '<div>' + t('canonPrefix') + mr.canonical + '</div>';
  html += '<div>' + (isAgglo(mr.muniCode) ? t('step2Mtl') : t('step2Other')) + '</div>';
  setPropStatus(card, html);
}

/* 名册提取：待查地址带上房产卡 id 留给内容脚本，结果按 id 回填到同一张卡 */
function onEwOpen(card) {
  var addr = fullAddress(card);
  if (!addr) { toast(t('ewNeedAddr')); return; }
  var parsed = P.parseAddressInput(addr);
  if (!parsed) { setEwStatus(card, '<span class="err">' + t('err_addrformat') + '</span>'); return; }
  var tokens = P.streetCoreTokens(parsed.street);
  var segs = addr.split(',');
  var cityHint = segs.length > 1 ? segs[1].trim() : '';
  var info = card.lastInfo;
  var q = {
    number: parsed.number,
    letter: parsed.letter || '',
    street: parsed.street,
    streetQuery: (P.streetSearchName ? P.streetSearchName(parsed.street) : parsed.street),
    streetToken: tokens.length ? tokens[tokens.length - 1] : '',
    unit: parsed.suite || '',
    cityHint: cityHint,
    matricule: (info && info.matricule) || '',
    officialNames: (P.officialNames ? P.officialNames(parsed, info && info.streetName, cityHint) : []),
    propId: card.id,
    ts: Date.now()
  };
  // 一键查询已定过「单元-门牌」解释（403-1188）时，驱动沿用命中的门牌/单元，别再按范围猜
  if (card.lastHit && parsed.rangeEnd && !parsed.suite) {
    q.number = card.lastHit.number;
    q.unit = card.lastHit.suite || '';
  }
  state.pendingEwPropId = card.id;
  if (window.chrome && chrome.storage && chrome.storage.session) {
    try { chrome.storage.session.set({ ewQuery: q }); } catch (e) {}
  }
  chrome.tabs.create({ url: 'https://montreal.ca/role-evaluation-fonciere/adresse' });
  setEwStatus(card, t('ewOpened'));
}
function findPropCard(propId) {
  var i;
  if (propId) for (i = 0; i < state.props.length; i++) if (state.props[i].id === propId) return state.props[i];
  if (state.pendingEwPropId) for (i = 0; i < state.props.length; i++) if (state.props[i].id === state.pendingEwPropId) return state.props[i];
  return state.props[0] || null;
}
function applyEwResult(data, propId) {
  var card = findPropCard(propId);
  if (!data || !card) return;
  if (data.valBuilding) pf(card, 'valB').value = data.valBuilding;
  if (data.valLand) pf(card, 'valL').value = data.valLand;
  if (data.owner) pf(card, 'owner').value = data.owner;
  if (data.year) pf(card, 'year').value = data.year;
  if (data.buildingArea) pf(card, 'area').value = data.buildingArea;
  if (data.floors) pf(card, 'floors').value = data.floors;
  if (data.units) pf(card, 'units').value = data.units;
  if (data.terrainArea) pf(card, 'lot').value = data.terrainArea;
  if (data.lot) appendNote(card, t('noteLot') + data.lot, data.lot);
  if (data.matricule) appendNote(card, t('noteMatricule') + data.matricule, data.matricule);
  setEwStatus(card, '<span class="ok">' + t('ewReceived') + '</span>');
}

var LINKS = {
  monrole: 'https://monrole.ca',
  registre: 'https://www.registrefoncier.gouv.qc.ca/'
};
function onLink(kind, card) {
  var addr = fullAddress(card);
  if (kind === 'maps') {
    if (!addr) { toast(t('addrFirst')); return; }
    chrome.tabs.create({ url: 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(addr) });
    return;
  }
  if (addr) copyText(addr, t('addrCopied'));
  chrome.tabs.create({ url: LINKS[kind] });
}
function propertyCardLines(card) {
  var lines = [];
  var addr = fullAddress(card);
  if (addr) lines.push(t('f_address') + colon() + addr);
  PROP_FIELDS.forEach(function (d) {
    var v = pf(card, d[0]).value.trim();
    if (v) lines.push(t(d[1]) + colon() + (d[2] === '$' ? '$' + v : v + d[2]));
  });
  return lines;
}

/* ----- 卡片序列化（userscript 快照用） ----- */
function serializeCards() {
  return {
    drivers: state.drivers.map(function (c) { return driverCardValues(c); }),
    vehicles: state.vehicles.map(function (c) {
      var o = { vin: c.vin || '', input: c.el.querySelector('.vin-input').value, fields: {} };
      VEHICLE_FIELDS.forEach(function (d) { o.fields[d[0]] = vf(c, d[0]).value; });
      return o;
    }),
    props: state.props.map(function (c) {
      var o = { addr: fullAddress(c), fields: {} };
      PROP_FIELDS.forEach(function (d) { o.fields[d[0]] = pf(c, d[0]).value; });
      return o;
    })
  };
}
function restoreCards(data) {
  $('driverList').innerHTML = '';
  $('vehicleList').innerHTML = '';
  $('propList').innerHTML = '';
  state.drivers = [];
  state.vehicles = [];
  state.props = [];
  var ds = (data && data.drivers && data.drivers.length) ? data.drivers : [null];
  ds.forEach(function (rec) {
    var c = addDriver();
    if (!rec) return;
    DRIVER_KEYS.forEach(function (k) { if (rec[k]) df(c, k).value = driverDisplayValue(k, rec[k]); });
  });
  var vs = (data && data.vehicles && data.vehicles.length) ? data.vehicles : [null];
  vs.forEach(function (v) {
    var c = addVehicle();
    if (!v) return;
    c.el.querySelector('.vin-input').value = v.input || v.vin || '';
    c.vin = v.vin || '';
    VEHICLE_FIELDS.forEach(function (d) { if (v.fields && v.fields[d[0]]) vf(c, d[0]).value = v.fields[d[0]]; });
  });
  var ps = (data && data.props && data.props.length) ? data.props : [null];
  ps.forEach(function (p) {
    var c = addProperty();
    if (!p) return;
    c.el.querySelector('.prop-addr').value = p.addr || '';
    PROP_FIELDS.forEach(function (d) { if (p.fields && p.fields[d[0]]) pf(c, d[0]).value = p.fields[d[0]]; });
  });
  renumberCards();
}

/* ---------- 复制全部 / CSV ---------- */
function allLines() {
  var lines = [];
  var anyDriver = false;
  state.drivers.forEach(function (c, idx) {
    if (!driverCardHasAny(c)) return;
    anyDriver = true;
    var rec = driverCardValues(c);
    lines.push('== ' + t('driverN') + (idx + 1) + ' ==');
    DRIVER_KEYS.forEach(function (k) {
      if (rec[k]) lines.push(t('f_' + k) + colon() + I.mapValue(rec[k]));
    });
  });
  if (!anyDriver && state.decodeFields.length) {
    state.decodeFields.forEach(function (f) { lines.push(t(f.key) + colon() + f.value); });
  }
  state.vehicles.forEach(function (c, idx) {
    var vl = vehicleCardLines(c);
    if (vl.length) { lines.push('== ' + t('vehN') + (idx + 1) + ' =='); lines = lines.concat(vl); }
  });
  state.props.forEach(function (c, idx) {
    var pl = propertyCardLines(c);
    if (pl.length) { lines.push('== ' + t('propN') + (idx + 1) + ' =='); lines = lines.concat(pl); }
  });
  return lines;
}
function onCopyAll() {
  var lines = allLines();
  if (!lines.length) { toast(t('emptyYet')); return; }
  copyText(lines.join('\n'), t('allCopied'));
}

function csvEscape(v) {
  v = String(v == null ? '' : v);
  return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
}
function buildCsv() {
  if (state.exportLayout === 'col') return buildCsvColumns();
  var headers = [], row = [];
  function add(h, v) { headers.push(h); row.push(v || ''); }
  state.drivers.forEach(function (c, idx) {
    if (!driverCardHasAny(c)) return;
    var rec = driverCardValues(c);
    var prefix = t('driverN') + (idx + 1) + '-';
    DRIVER_KEYS.forEach(function (k) { add(prefix + t('f_' + k), I.mapValue(rec[k])); });
  });
  state.vehicles.forEach(function (c, idx) {
    var prefix = t('vehN') + (idx + 1) + '-';
    add(prefix + 'VIN', c.vin || c.el.querySelector('.vin-input').value.trim().toUpperCase());
    VEHICLE_FIELDS.forEach(function (d) { add(prefix + t(d[1]), vf(c, d[0]).value.trim()); });
  });
  state.props.forEach(function (c, idx) {
    var prefix = t('propN') + (idx + 1) + '-';
    add(prefix + t('f_address'), fullAddress(c));
    PROP_FIELDS.forEach(function (d) { add(prefix + t(d[1]), pf(c, d[0]).value.trim()); });
  });
  return '\ufeff' + headers.map(csvEscape).join(',') + '\n' + row.map(csvEscape).join(',');
}
/* 按列导出（CSV 版）：三段竖排，第一列是字段名，每个驾驶员/车辆/房产各占一列 */
function buildCsvColumns() {
  var blocks = [];
  sheetData().forEach(function (cat) {
    if (!cat.ents.length) return;
    var lines = [csvEscape(cat.name)];
    lines.push([t('f_item')].concat(cat.colHeads).map(csvEscape).join(','));
    cat.labels.forEach(function (lab, li) {
      lines.push([lab].concat(cat.ents.map(function (e) { return e[li] || ''; })).map(csvEscape).join(','));
    });
    blocks.push(lines.join('\n'));
  });
  return '\ufeff' + blocks.join('\n\n');
}
function onExportCsv() {
  if (!allLines().length) { toast(t('emptyYet')); return; }
  var csv = buildCsv();
  try {
    var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    var now = new Date();
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    a.href = url;
    a.download = 'intake-' + now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) +
      '-' + pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds()) + '.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
    toast(t('csvExported'));
  } catch (e) {
    copyText(csv, t('csvExported'));
  }
}

/* ---------- Excel 导出（三页：驾驶员 / 车辆 / 房产；布局按界面设置：一行一个或一列一个） ---------- */
function rowHasAny(row) { return row.some(function (v) { return v != null && String(v).trim() !== ''; }); }
/* 三类的字段标签 + 每个实体一行的值矩阵（空卡剔除），行/列两种布局共用 */
function sheetData() {
  var dLabels = DRIVER_KEYS.map(function (k) { return t('f_' + k); });
  var dEnts = state.drivers.map(function (c) {
    var rec = driverCardValues(c);
    return DRIVER_KEYS.map(function (k) { return I.mapValue(rec[k]) || ''; });
  }).filter(rowHasAny);
  var vLabels = ['VIN'].concat(VEHICLE_FIELDS.map(function (d) { return t(d[1]); }));
  var vEnts = state.vehicles.map(function (c) {
    var row = [c.vin || c.el.querySelector('.vin-input').value.trim().toUpperCase()];
    VEHICLE_FIELDS.forEach(function (d) { row.push(vf(c, d[0]).value.trim()); });
    return row;
  }).filter(rowHasAny);
  var pLabels = [t('f_address')].concat(PROP_FIELDS.map(function (d) { return t(d[1]); }));
  var pEnts = state.props.map(function (c) {
    var row = [fullAddress(c)];
    PROP_FIELDS.forEach(function (d) { row.push(pf(c, d[0]).value.trim()); });
    return row;
  }).filter(rowHasAny);
  function heads(prefix, n) {
    var out = [];
    for (var i = 0; i < n; i++) out.push(prefix + (i + 1));
    return out;
  }
  return [
    { name: t('driverN').trim(), labels: dLabels, ents: dEnts, colHeads: heads(t('driverN'), dEnts.length) },
    { name: t('vehN').trim(), labels: vLabels, ents: vEnts, colHeads: heads(t('vehN'), vEnts.length) },
    { name: t('propN').trim(), labels: pLabels, ents: pEnts, colHeads: heads(t('propN'), pEnts.length) }
  ];
}
function buildSheets() {
  return sheetData().map(function (cat) {
    if (state.exportLayout === 'col') {
      // 一列一个：第一列字段名，其余每列一个实体
      return {
        name: cat.name,
        headers: [t('f_item')].concat(cat.colHeads),
        rows: cat.labels.map(function (lab, li) {
          return [lab].concat(cat.ents.map(function (e) { return e[li] || ''; }));
        })
      };
    }
    return { name: cat.name, headers: cat.labels, rows: cat.ents };
  });
}
function buildXlsx() { return window.QCXlsx.buildWorkbook(buildSheets()); }
function onExportXlsx() {
  if (!allLines().length) { toast(t('emptyYet')); return; }
  try {
    var bytes = buildXlsx();
    var blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    var now = new Date();
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    a.href = url;
    a.download = 'intake-' + now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) +
      '-' + pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds()) + '.xlsx';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
    toast(t('xlsxExported'));
  } catch (e) {
    onExportCsv(); // Excel 生成失败时退回 CSV
  }
}

/* ---------- 绑定 ---------- */
document.addEventListener('DOMContentLoaded', function () {
  if (window.__qcPanelInitDone) return; // 幂等：重复触发不重复建卡/绑事件
  window.__qcPanelInitDone = true;
  // 名册驱动是内容脚本，MV3 默认读不到 chrome.storage.session —— 面板（可信上下文）先放行
  try {
    if (window.chrome && chrome.storage && chrome.storage.session && chrome.storage.session.setAccessLevel) {
      var _sp = chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' });
      if (_sp && _sp.catch) _sp.catch(function () {});
    }
  } catch (e) {}
  // 偏好：local 存储里只有界面语言 + 导出布局，不存客户数据
  var savedLang = null;
  if (window.chrome && chrome.storage && chrome.storage.local) {
    try {
      chrome.storage.local.get(['uiLang', 'exportLayout', 'uiTab'], function (res) {
        if (res && res.uiLang) applyLang(res.uiLang, true);
        if (res && res.exportLayout) applyLayout(res.exportLayout, true);
        if (res && res.uiTab) applyTab(res.uiTab, true);
      });
    } catch (e) {}
  }
  I.applyToDocument(document);
  applyLayout(state.exportLayout, true);

  document.querySelectorAll('[data-lang-btn]').forEach(function (b) {
    b.addEventListener('click', function () { applyLang(b.getAttribute('data-lang-btn')); });
  });
  document.querySelectorAll('[data-layout-btn]').forEach(function (b) {
    b.addEventListener('click', function () { applyLayout(b.getAttribute('data-layout-btn')); });
  });
  document.querySelectorAll('[data-tab-btn]').forEach(function (b) {
    b.addEventListener('click', function () { applyTab(b.getAttribute('data-tab-btn')); });
  });
  applyTab('driver');
  initLib();
  // 房产卡状态行里的动作按钮（去建立索引 / 近似候选点选）走事件委托
  $('propList').addEventListener('click', function (ev) {
    var b = ev.target && ev.target.closest ? ev.target.closest('[data-act]') : null;
    if (!b) return;
    var act = b.getAttribute('data-act');
    if (act === 'build-index') {
      // 直接建当前这张卡所在市的索引（手机上只建用得到的市），建完自动重新查询
      var holder2 = b.closest('.driver');
      var card2 = null;
      state.props.forEach(function (c) { if (c.el === holder2) card2 = c; });
      var item = null;
      if (card2 && card2.muniCode && window.QCMuniData) {
        window.QCMuniData.list.forEach(function (it) { if (it.c === card2.muniCode) item = it; });
      }
      if (card2 && item) {
        b.disabled = true;
        setPropStatus(card2, t('libDownloading') + '…');
        libFetchIndex(item, function (txt) { setPropStatus(card2, txt); }).then(function () {
          refreshLibSummary();
          onPropQuery(card2);
        }).catch(function () {
          setPropStatus(card2, '<span class="err">' + t('libFail') + '</span>');
        });
      } else {
        var box = $('libBox');
        if (box) { box.open = true; box.scrollIntoView(); }
      }
      return;
    }
    if (act === 'cand') {
      var holder = b.closest('.driver');
      var card = null;
      state.props.forEach(function (c) { if (c.el === holder) card = c; });
      if (card && card._cands) {
        var cand = card._cands[Number(b.getAttribute('data-i'))];
        if (cand) applyCandidate(card, cand);
      }
    }
  });
  // 省级名册大文件下载进度（手机桥接会推送 __qcProgress）：状态行实时显示已下载 MB，
  // 不然 224 MB 下几分钟界面纹丝不动，分不清是卡死还是在下
  if (window.chrome && chrome.runtime && chrome.runtime.onMessage) {
    try {
      chrome.runtime.onMessage.addListener(function (msg) {
        if (!msg || !msg.__qcProgress) return;
        if (state.progSink) state.progSink(msg.loaded, msg.total);
      });
    } catch (e) {}
  }
  if ($('ocrRawBtn')) $('ocrRawBtn').addEventListener('click', function () {
    var ta = $('ocrRawText');
    ta.style.display = ta.style.display === 'none' ? '' : 'none';
  });
  $('licNum').addEventListener('input', onLicenceInput);
  $('ccBtn').addEventListener('click', onCrossCheck);
  $('addDriver').addEventListener('click', function () { addDriver(); });
  $('addVehicle').addEventListener('click', function () { addVehicle(); });
  $('addProperty').addEventListener('click', function () { addProperty(); });
  addDriver();
  addVehicle();
  addProperty();
  // 桌面版测试默认值（仅扩展页上下文生效；手机版外壳嵌在网页里、协议不同，不受影响）：
  // 首张房产卡预填测试地址、首张车辆卡预填测试 VIN 并自动解码，省得每次测试手输
  try {
    if (location.protocol === 'chrome-extension:') {
      var pa0 = state.props[0] && state.props[0].el.querySelector('.prop-addr');
      if (pa0 && !pa0.value) pa0.value = '766 av Johnson, Mont-Royal, H4P 1C3';
      var vc0 = state.vehicles[0];
      var vi0 = vc0 && vc0.el.querySelector('.vin-input');
      if (vi0 && !vi0.value) { vi0.value = 'WP1AA2AY3MDA05580'; onVinDecode(vc0); }
    }
  } catch (e) {}
  $('copyAll').addEventListener('click', onCopyAll);
  $('exportCsv').addEventListener('click', onExportXlsx);

  // 名册提取结果：消息 + session 暂存双通道（带 propId 路由到对应的房产卡）
  if (window.chrome && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener(function (msg) {
      if (msg && msg.type === 'EVALWEB_RESULT') applyEwResult(msg.data, msg.propId);
    });
  }
  if (window.chrome && chrome.storage && chrome.storage.session) {
    try {
      chrome.storage.session.get('ewResult', function (res) {
        if (res && res.ewResult && res.ewResult.data) applyEwResult(res.ewResult.data, res.ewResult.propId);
      });
      if (chrome.storage.onChanged) {
        chrome.storage.onChanged.addListener(function (changes, area) {
          if (area === 'session' && changes.ewResult && changes.ewResult.newValue) {
            applyEwResult(changes.ewResult.newValue.data, changes.ewResult.newValue.propId);
          }
        });
      }
    } catch (e) {}
  }
});

/* 测试钩子（无副作用） */
window.QCPanelTest = { buildCsv: buildCsv, buildXlsx: buildXlsx, buildSheets: buildSheets, state: state, applyEwResult: applyEwResult, serializeCards: serializeCards, restoreCards: restoreCards, addDriver: addDriver, addDriverRecord: addDriverRecord, driverCardValues: driverCardValues };
