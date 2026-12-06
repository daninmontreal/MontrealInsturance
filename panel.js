'use strict';
/* 保险录入助手 — 面板逻辑（v0.4.0）
 * 多驾驶员列表 · VIN 解码 · 房屋开放数据查询 · 名册半自动提取 · CSV 导出（即导即走）· 中/法/英三语 */
var Q = window.QCLicence;
var P = window.QCProperty;
var M = window.QCMamh;
var V = window.QCVin;
var D = window.QCInsDB;
var I = window.QCI18n;

function t(k) { return I.t(k); }
function $(id) { return document.getElementById(id); }
function colon() { return I.getLang() === 'zh' ? '：' : ': '; }

var state = {
  drivers: [],      // [{record:{key:value}, warnings:[]}]
  decodeFields: [], // 手输驾照号解码 [{key, value}]
  vehicles: [],     // [{id, vin, el}] 车辆卡（可多辆）
  props: [],        // [{id, lastInfo, el}] 房产卡（可多处）
  evals: [],        // [{id, vehRef, vehVin, region, riskRow, fbYear, reqYear, evalDrivers, el}] 车险评估卡（独立页）
  pendingEwPropId: '', // 最近一次发起名册查询的房产卡 id（结果回填路由）
  exportLayout: 'row' // 导出布局：'row' 一行一个（默认）/ 'col' 一列一个（界面设置，存 local）
};

/* OCR 结果（中文标签）→ 规范 key */
var LABEL2KEY = {
  '驾照号': 'number', '出生日期': 'dob', '姓': 'surname', '名': 'firstname', '中间名': 'midname',
  '发证日期': 'issue', '到期日期': 'expiry', '地址': 'address', '城市': 'city', '省份': 'province',
  '邮编': 'postal', '性别': 'sex', '身高': 'height', '眼睛颜色': 'eyes', '驾照等级': 'class'
};
var DRIVER_KEYS = ['surname', 'firstname', 'midname', 'number', 'dob', 'sex', 'class', 'issue', 'expiry', 'address', 'city', 'province', 'postal', 'height', 'eyes', 'cnYears', 'qcYears', 'demerit', 'telematics'];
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
  if (typeof refreshEvalUI === 'function') refreshEvalUI();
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
  fitAreas(document); // 切页后重算多行框高度：隐藏时量过的高度在这里纠正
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
  var PMETA_KEY = '__postal_meta__';
  var memSegs = null, memProvMeta = null; // 分段存储的内存缓存（loadProvStore 填充）
  var memPostalSegs = null, memPostalMeta = null; // 邮编段的内存缓存（loadPostalStore 填充）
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
          // 旧版 meta 里城市是单个 seg 字段，统一成 segs 数组（一个城市可占多段）
          Object.keys(meta.cities || {}).forEach(function (c) {
            var cc = meta.cities[c];
            if (!cc.segs) cc.segs = cc.seg ? [cc.seg] : [];
            delete cc.seg;
          });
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
              memProvMeta.cities[c] = { at: legacy.cities[c].at || 0, units: legacy.cities[c].units || 0, segs: ['__prov__'] };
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
  // 邮编段存储：与名册段同一个库、另一套键（__postal_meta__ + __pseg_N）。
  // 邮编段是一个整体（一次导入 = 一整套地址），首块替换、后续块追加。
  function loadPostalStore() {
    if (memPostalSegs && memPostalMeta) {
      return openDb().then(function (db) {
        return { meta: memPostalMeta, segs: memPostalSegs, persistent: !!db };
      });
    }
    return openDb().then(function (db) {
      if (!db) return null;
      return idbGet(PMETA_KEY).then(function (meta) {
        if (meta && meta.segs) {
          memPostalMeta = meta; memPostalSegs = {};
          return meta.segs.reduce(function (p, segId) {
            return p.then(function () {
              return idbGet(segId).then(function (v) {
                memPostalSegs[segId] = (v && typeof v === 'object') ? (v.text || '') : (v || '');
              });
            });
          }, Promise.resolve()).then(function () {
            return { meta: memPostalMeta, segs: memPostalSegs, persistent: true };
          });
        }
        memPostalSegs = {};
        memPostalMeta = { segs: [], next: 1, bytes: 0, count: 0, asOf: '' };
        return { meta: memPostalMeta, segs: memPostalSegs, persistent: true };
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
    /* 全省索引按「段」存：__prov_meta__ = {cities: {code: {at, units, segs: [段id…]}}, segs: [段id…], next, bytes}，
     * 每段是一批城市的排序文本（__seg_N 键，旧版整表在 __prov__ 键、作第 0 段读入）。
     * 一个城市可以占多段（索引包按大小拆分导入时逐块追加）；应用内建的城市仍是一段。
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
        // 已建城市换段（单市重建时）：先把旧行从它原来的各段里摘掉；
        // append 条目（索引包把大城市拆成多块导入）不摘旧段，只把新段挂到该城市名下
        var bySeg = {};
        cityList.forEach(function (c) {
          if (c.append) return;
          var cur = meta.cities[c.code];
          if (cur && cur.segs) cur.segs.forEach(function (sg) {
            if (!bySeg[sg]) bySeg[sg] = [];
            if (bySeg[sg].indexOf(c.code) < 0) bySeg[sg].push(c.code);
          });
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
            if (c.append && meta.cities[c.code]) {
              var curC = meta.cities[c.code];
              curC.segs.push(segId);
              curC.units = (curC.units || 0) + (c.units || 0);
              curC.at = Date.now();
            } else {
              meta.cities[c.code] = { at: Date.now(), units: c.units, segs: [segId] };
            }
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
        var segIds = (meta.cities[code].segs || []).slice();
        delete meta.cities[code];
        var chain = Promise.resolve();
        segIds.forEach(function (segId) {
          chain = chain.then(function () {
            var oldText = st.segs[segId] || '';
            var newText = QCMamh.removeCityLines(oldText, code);
            meta.bytes -= (oldText.length - newText.length);
            if (newText) { st.segs[segId] = newText; return idbPut(segId, newText); }
            delete st.segs[segId];
            meta.segs = meta.segs.filter(function (s) { return s !== segId; });
            return idbDel(segId);
          });
        });
        return chain.then(function () { return idbPut(META_KEY, meta); })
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
    getPostal: function () {
      return loadPostalStore().then(function (st) {
        if (!st) return null;
        var segments = st.meta.segs.map(function (id) { return st.segs[id]; })
          .filter(function (tx) { return typeof tx === 'string' && tx.length; });
        if (!segments.length) return null;
        return { segments: segments, bytes: st.meta.bytes || 0, count: st.meta.count || 0, asOf: st.meta.asOf || '', persistent: st.persistent };
      });
    },
    // entry: {units, asOf, stripCodes} —— 写入前先把 stripCodes 里各市的旧邮编行从
    // 现有各段里摘掉（新包覆盖这些市；没被覆盖的市原样保留），再把新文本作一段追加。
    // 与名册的按市替换语义一致：补建/更新一座城的邮编包不会冲掉其他市。
    addPostalSegment: function (text, entry) {
      return loadPostalStore().then(function (st) {
        if (!st) return { persistent: false };
        var meta = st.meta;
        var strip = {};
        (entry.stripCodes || []).forEach(function (c) { strip[c] = 1; });
        var chain = Promise.resolve();
        if (Object.keys(strip).length) {
          meta.segs.slice().forEach(function (segId) {
            chain = chain.then(function () {
              var oldText = st.segs[segId] || '';
              if (!oldText) return;
              var kept = [], removed = 0;
              oldText.split('\n').forEach(function (ln) {
                if (!ln) return;
                if (strip[ln.split('\t')[4]]) removed++;
                else kept.push(ln);
              });
              if (!removed) return;
              var newText = kept.join('\n');
              meta.bytes -= (oldText.length - newText.length);
              meta.count = Math.max(0, (meta.count || 0) - removed);
              if (newText) { st.segs[segId] = newText; return idbPut(segId, newText); }
              delete st.segs[segId];
              meta.segs = meta.segs.filter(function (s) { return s !== segId; });
              return idbDel(segId);
            });
          });
        }
        return chain.then(function () {
          var segId = '__pseg_' + (meta.next++);
          st.segs[segId] = text;
          meta.segs.push(segId);
          meta.bytes += text.length;
          meta.count += entry.units || 0;
          if (entry.asOf) meta.asOf = entry.asOf;
          return idbPut(segId, text).then(function () { return idbPut(PMETA_KEY, meta); })
            .then(function () { return { persistent: st.persistent }; });
        });
      });
    },
    clearPostal: function () {
      return loadPostalStore().then(function (st) {
        var keys = [PMETA_KEY];
        if (st) st.meta.segs.forEach(function (id) { keys.push(id); });
        memPostalSegs = {}; memPostalMeta = { segs: [], next: 1, bytes: 0, count: 0, asOf: '' };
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
var postalCount = 0; // 已导入邮编地址条数（汇总行显示用）
var postalBytes = 0; // 邮编段总字符数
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
  var del = row.querySelector('button');
  if (st) {
    status.textContent = '✓ ' + t('libCached') + ' · ' + st.units + ' ' + t('libUnits') + (provPersistent ? '' : ' · ' + t('libSession'));
    if (del) del.style.display = '';
  } else {
    status.textContent = '';
    if (del) del.style.display = 'none';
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
  var del = document.createElement('button');
  del.type = 'button';
  del.textContent = t('libDelete');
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
/* 诊断日志：查询/导入的关键步骤写到房产页底部的日志框，供复制回传定位问题 */
var diagLines = [];
function qlog(line) {
  var ts = new Date();
  var p2 = function (n) { return ('0' + n).slice(-2); };
  diagLines.push(p2(ts.getHours()) + ':' + p2(ts.getMinutes()) + ':' + p2(ts.getSeconds()) + ' ' + line);
  if (diagLines.length > 200) diagLines.splice(0, diagLines.length - 200);
  var box = $('diagLog');
  if (box) { box.value = diagLines.join('\n'); box.scrollTop = box.scrollHeight; }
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
function refreshLibSummary() {
  var el = $('libSummary');
  if (!el) return;
  var codes = Object.keys(provCities);
  var parts = [];
  if (codes.length) parts.push(codes.length + ' ' + t('libCities') + ' · ' + (Math.round(provTextLen / 104857.6) / 10) + ' MB');
  if (postalCount) parts.push(t('libPostal') + ' ' + postalCount + ' ' + t('pcAddrUnit') + ' · ' + (Math.round(postalBytes / 104857.6) / 10) + ' MB');
  el.textContent = parts.length ? t('libSummaryIndexed') + ': ' + parts.join(' · ') : '';
  var clr = $('libClearAll');
  if (clr) clr.style.display = parts.length ? '' : 'none';
}
/* 解开 qc-packs.zip（建包工具 --zip 的产出）：读中央目录，逐个取出 .pack 条目
 * （0=存储；8=deflate 用 DecompressionStream 解压）。不校验 CRC（包本身有魔数 + 清单校验）。
 * 内存教训（2026-12-05，手机实测）：全省 zip 解开后约 440 MB，旧版把所有包同时
 * 攒在内存里，手机浏览器导入到邮编第 2 包时被系统杀掉。现在改成流式：
 * forEachZipPack 解压一个 → 交给导入 → 释放，再解下一个，峰值只有单个包。 */
function zipEntries(file) {
  return file.arrayBuffer().then(function (ab) {
    var bytes = new Uint8Array(ab);
    var dv = new DataView(ab);
    var eocd = -1;
    for (var i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('not a zip file');
    var total = dv.getUint16(eocd + 10, true);
    var p = dv.getUint32(eocd + 16, true);
    var entries = [];
    for (var n = 0; n < total; n++) {
      if (p + 46 > bytes.length || dv.getUint32(p, true) !== 0x02014b50) break;
      var nlen = dv.getUint16(p + 28, true);
      var name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nlen));
      entries.push({
        name: name,
        method: dv.getUint16(p + 10, true),
        csize: dv.getUint32(p + 20, true),
        lho: dv.getUint32(p + 42, true)
      });
      p += 46 + nlen + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
    }
    return { bytes: bytes, dv: dv, entries: entries };
  });
}
function zipPackEntries(file) {
  return zipEntries(file).then(function (ctx) {
    ctx.entries = ctx.entries.filter(function (e) { return /\.pack$/i.test(e.name); }).map(function (e) {
      return { name: e.name.split('/').pop(), method: e.method, csize: e.csize, lho: e.lho };
    });
    return ctx;
  });
}
/* 客户表格文件（.xlsx）→ 与粘贴文本同格式的「标签：值」文本，再走粘贴导入。 */
function sheetXmlToText(xml, ssXml) {
  var shared = [];
  if (ssXml) {
    var sd = new DOMParser().parseFromString(ssXml, 'text/xml');
    var sis = sd.getElementsByTagName('si');
    for (var i = 0; i < sis.length; i++) {
      var ts = sis[i].getElementsByTagName('t'), txt = '';
      for (var j = 0; j < ts.length; j++) txt += ts[j].textContent;
      shared.push(txt);
    }
  }
  var doc = new DOMParser().parseFromString(xml, 'text/xml');
  var rows = doc.getElementsByTagName('row'), lines = [];
  for (var r = 0; r < rows.length; r++) {
    var cs = rows[r].getElementsByTagName('c'), cells = [];
    for (var c = 0; c < cs.length; c++) {
      var cell = cs[c], v = '';
      if (cell.getAttribute('t') === 's') {
        var vv = cell.getElementsByTagName('v')[0];
        v = vv ? (shared[parseInt(vv.textContent, 10)] || '') : '';
      } else {
        var cts = cell.getElementsByTagName('t');
        if (cts.length) { v = ''; for (var q = 0; q < cts.length; q++) v += cts[q].textContent; }
        else { var v2 = cell.getElementsByTagName('v')[0]; v = v2 ? v2.textContent : ''; }
      }
      cells.push(v);
    }
    var a = (cells[0] || '').trim(), b = (cells[1] || '').trim();
    if (a) lines.push(b ? a + '：' + b : a);
  }
  return lines.join('\n');
}
function xlsxToText(file) {
  return zipEntries(file).then(function (ctx) {
    var sheetE = null, ssE = null;
    ctx.entries.forEach(function (e) {
      if (/^xl\/worksheets\/sheet1\.xml$/i.test(e.name)) sheetE = e;
      if (/^xl\/sharedStrings\.xml$/i.test(e.name)) ssE = e;
    });
    if (!sheetE) throw new Error('no worksheet in xlsx');
    function text(e) { return e ? extractZipPack(ctx, e).then(function (f) { return f.text(); }) : Promise.resolve(''); }
    return Promise.all([text(sheetE), text(ssE)]).then(function (xs) { return sheetXmlToText(xs[0], xs[1]); });
  });
}
function extractZipPack(ctx, e) {
  var dv = ctx.dv, bytes = ctx.bytes;
  var start = e.lho + 30 + dv.getUint16(e.lho + 26, true) + dv.getUint16(e.lho + 28, true);
  var raw = bytes.subarray(start, start + e.csize);
  if (e.method === 0) return Promise.resolve(new File([raw.slice()], e.name));
  if (e.method !== 8) return Promise.reject(new Error('unsupported zip method ' + e.method));
  var ds = new DecompressionStream('deflate-raw');
  var writer = ds.writable.getWriter();
  writer.write(raw);
  writer.close();
  var reader = ds.readable.getReader();
  var chunks = [], size = 0;
  function pump() {
    return reader.read().then(function (r) {
      if (r.done) {
        var all = new Uint8Array(size), off = 0;
        chunks.forEach(function (c) { all.set(c, off); off += c.length; });
        return new File([all], e.name);
      }
      chunks.push(r.value);
      size += r.value.length;
      return pump();
    });
  }
  return pump();
}
function unzipPackFiles(file) {
  return zipPackEntries(file).then(function (ctx) {
    return ctx.entries.reduce(function (chain, e) {
      return chain.then(function (out) {
        return extractZipPack(ctx, e).then(function (pf) { out.push(pf); return out; });
      });
    }, Promise.resolve([]));
  });
}
/* 流式逐个处理 zip 里的包：fn(packFile) 返回 Promise，处理完才解下一个。 */
function forEachZipPack(file, fn) {
  return zipPackEntries(file).then(function (ctx) {
    if (!ctx.entries.length) throw new Error('zip 里没有 .pack 文件');
    qlog('[import] zip 解开: ' + ctx.entries.length + ' 个包文件');
    return ctx.entries.reduce(function (chain, e) {
      return chain.then(function () {
        return extractZipPack(ctx, e).then(function (pf) { return fn(pf); });
      });
    }, Promise.resolve());
  });
}
/* 邮编覆盖（strip）的"已见城市"集合 —— 作用域是一次导入会话（一个 zip / 一个文件），
 * 不能放在 libImportPack 里按文件重置：邮编表按邮编排序切分，同一座城市的地址会散在
 * 多个包文件里，若每个文件都重新 strip，会把先导入的同市地址误删（2026-12-05 实测：
 * 全省四个邮编包导入后只剩 3,659,843 / 5,312,677 条）。每次 importFileEach /
 * expandImportFile 调用 = 一次新会话开始，先清空本集合。 */
var libPostalSeen = {};
/* 导入一个文件：.zip 流式逐包导入，其余文件直接导入。 */
function importFileEach(file, fn) {
  libPostalSeen = {};
  if (!/\.zip$/i.test(file.name || '')) return fn(file);
  return forEachZipPack(file, fn);
}
/* 导入前展开：.zip 先解开成包文件，其余文件原样通过。 */
function expandImportFile(file) {
  libPostalSeen = {};
  if (!/\.zip$/i.test(file.name || '')) return Promise.resolve([file]);
  return unzipPackFiles(file).then(function (packs) {
    if (!packs.length) throw new Error('zip 里没有 .pack 文件');
    qlog('[import] zip 解开: ' + packs.length + ' 个包文件');
    return packs;
  });
}
/* 导入索引包（索引在电脑上用建包工具预先建好，插件只负责存到本地库）。
 * 包格式见 mamh.parsePackHeader；逐条目按字节偏移切片解码 → 存成段。
 * 名册包：条目是城市（同 code、带 p 序号拆分）：首条（f 标记）替换旧数据，其余 append。
 * 邮编包：条目在 manifest.postal 里（RQA 地址段）：按行里的城市代码逐市覆盖 ——
 * 本包涉及的市先摘掉旧行再写入，没涉及的市原样保留（与名册语义一致）。 */
function libImportPack(file) {
  var status = $('libBulkStatus');
  var line = function (txt) { if (status) status.textContent = txt; };
  function readHead(n) {
    return file.slice(0, n).arrayBuffer().then(function (ab) { return new Uint8Array(ab); });
  }
  return readHead(262144).then(function (head) {
    var ph = QCMamh.parsePackHeader(head);
    if (!ph && file.size > 262144) return readHead(1048576).then(function (h2) { return QCMamh.parsePackHeader(h2); });
    return ph;
  }).then(function (ph) {
    if (!ph) { line(t('libImportBad')); qlog('[import] 失败: 不是有效的索引包'); return; }
    var cities = ph.manifest.cities || [];
    var postals = ph.manifest.postal || [];
    var offset = ph.dataStart, done = 0, doneP = 0;
    qlog('[import] 开始导入: ' + cities.length + ' 市 · ' + postals.length + ' 邮编块 · 文件 ' + (Math.round(file.size / 104857.6) / 10) + ' MB');
    var chain = Promise.resolve();
    cities.forEach(function (mc) {
      chain = chain.then(function () {
        line(t('libImporting') + ' ' + mc.n + ' (' + (done + 1) + '/' + cities.length + ')');
        var start = offset;
        offset += mc.bytes;
        return file.slice(start, start + mc.bytes).arrayBuffer().then(function (buf) {
          var text = new TextDecoder().decode(buf);
          return QCLib.addProvSegment(text, [{ code: mc.c, units: mc.units, append: (mc.p != null && !mc.f) }]).then(function () {
            done++;
            qlog('[import] ' + mc.n + ' (' + mc.c + ') 已存 · ' + mc.units + ' 户');
          });
        });
      });
    });
    // 邮编集的首个文件（manifest 带 f 标记）= 一套新包的开始：先重置会话已见集合，
    // 整套重导时才能按市替换；同套后续文件（无 f）只追加，不再 strip。
    if (postals.some(function (mp) { return mp.f; })) libPostalSeen = {};
    var pcSeen = libPostalSeen;
    postals.forEach(function (mp) {
      chain = chain.then(function () {
        line(t('libImporting') + ' ' + t('libPostal') + ' (' + (doneP + 1) + '/' + postals.reduce(function (a, x) { return a + (x.units || 0); }, 0) + ')');
        var start = offset;
        offset += mp.bytes;
        return file.slice(start, start + mp.bytes).arrayBuffer().then(function (buf) {
          var text = new TextDecoder().decode(buf);
          // 本块涉及的市：第一次出现的要先摘掉旧行（覆盖），同包后续块里再出现只追加
          var inChunk = {}, stripCodes = [];
          text.split('\n').forEach(function (ln) {
            if (!ln) return;
            var c = ln.split('\t')[4];
            if (c && !inChunk[c]) {
              inChunk[c] = 1;
              if (!pcSeen[c]) { pcSeen[c] = 1; stripCodes.push(c); }
            }
          });
          return QCLib.addPostalSegment(text, { units: mp.units, asOf: ph.manifest.asOf || '', stripCodes: stripCodes }).then(function () {
            doneP += mp.units || 0;
            qlog('[import] 邮编块已存 · ' + mp.units + ' 个地址');
          });
        });
      });
    });
    return chain.then(function () {
      return QCLib.getProv().then(function (prov) {
        if (prov) {
          QCMamh.primeProv(prov);
          provCities = prov.cities || {};
          provTextLen = prov.bytes || 0;
        }
        return QCLib.getPostal();
      }).then(function (postal) {
        if (postal) {
          QCMamh.primePostal(postal);
          postalCount = postal.count || 0;
          postalBytes = postal.bytes || 0;
        }
        document.querySelectorAll('.librow').forEach(function (row) { refreshLibRow(row); });
        refreshLibSummary();
        var bits = [];
        if (done) bits.push(done + ' ' + t('libCities'));
        if (doneP) bits.push(doneP + ' ' + t('pcAddrUnit'));
        line(t('libImportDone') + (bits.length ? ' · ' + bits.join(' · ') : ''));
        qlog('[import] 完成: ' + done + ' 市 · ' + doneP + ' 邮编地址');
      });
    });
  }).catch(function (e) {
    line(t('libImportBad'));
    qlog('[import] 失败: ' + (e && e.message ? e.message : String(e)));
  });
}
function initLib() {
  if (!window.QCMuniData || !window.QCMamh) return;
  if (QCMamh.setLogger) QCMamh.setLogger(qlog);
  var ver = 'userscript';
  try { if (window.chrome && chrome.runtime && chrome.runtime.getManifest) ver = 'extension ' + chrome.runtime.getManifest().version; } catch (e) {}
  qlog('[panel] 初始化 · ' + ver + ' · ' + location.protocol);
  if (QCMamh.setStore) QCMamh.setStore({ getProv: QCLib.getProv, getPostal: QCLib.getPostal });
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
  var diagClr = $('diagClear');
  if (diagClr) diagClr.addEventListener('click', function () {
    diagLines = [];
    var box = $('diagLog');
    if (box) box.value = '';
  });
  var impBtn = $('libImportBtn'), impFile = $('libPackFile');
  if (impBtn && impFile) {
    impBtn.addEventListener('click', function () { impFile.click(); });
    impFile.addEventListener('change', function () {
      var files = impFile.files ? Array.prototype.slice.call(impFile.files) : [];
      impFile.value = '';
      var chain = Promise.resolve();
      files.forEach(function (f) {
        chain = chain.then(function () {
          return importFileEach(f, function (pf) { return libImportPack(pf); }).catch(function (e) {
            var status = $('libBulkStatus');
            if (status) status.textContent = t('libImportBad');
            qlog('[import] 失败: ' + (e && e.message ? e.message : String(e)));
          });
        });
      });
    });
  }
  var clr = $('libClearAll');
  if (clr) clr.addEventListener('click', function () {
    if (!confirm(t('libConfirmClear'))) return;
    QCLib.clearProv().then(function () {
      return QCLib.clearPostal();
    }).then(function () {
      if (window.QCMamh && QCMamh.dropProvCache) QCMamh.dropProvCache();
      if (window.QCMamh && QCMamh.dropPostalCache) QCMamh.dropPostalCache();
      provCities = {};
      provTextLen = 0;
      postalCount = 0;
      postalBytes = 0;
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
  // 载入已导入的邮编段（有就预热，并更新汇总行）
  QCLib.getPostal().then(function (postal) {
    if (postal) {
      QCMamh.primePostal(postal);
      postalCount = postal.count || 0;
      postalBytes = postal.bytes || 0;
      refreshLibSummary();
    }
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
    '<div class="grid2">' +
    '<label class="fld photobox"><span data-i18n="cardPhotoLabel">驾照正面照片</span><span class="photocell">📷</span>' +
    '<input type="file" class="front-file sr-only" accept="image/*"></label>' +
    gridHtml(DRIVER_FIELDS, 'df') + '</div>' +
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
  return (k === 'sex' || k === 'eyes' || k === 'demerit' || k === 'telematics') ? I.mapValue(v) : v;
}
function fillDriverCard(card, record, warnings) {
  DRIVER_KEYS.forEach(function (k) {
    if (record && record[k]) {
      var el = df(card, k);
      if (el.tagName === 'SELECT') el.value = record[k];
      else el.value = driverDisplayValue(k, record[k]);
    }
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
  fitAreas(card.el);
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
  ['owner', 'p_owner', ''], ['buydate', 'p_buydate', ''], ['bathrooms', 'p_bathrooms', ''],
  ['heating', 'p_heating', ''], ['oiltank', 'p_oiltank', ''], ['roof', 'p_roof', ''], ['rooftype', 'p_rooftype', ''],
  ['elecMat', 'p_elecMat', ''], ['elecYear', 'p_elecYear', ''], ['plumbMat', 'p_plumbMat', ''], ['plumbYear', 'p_plumbYear', ''],
  ['garage', 'p_garage', ''], ['mortgage', 'p_mortgage', ''], ['mortgageAddr', 'p_mortgageAddr', ''], ['note', 'p_note', '']
];
function vf(card, f) { return card.el.querySelector('[data-vf="' + f + '"]'); }
function pf(card, f) { return card.el.querySelector('[data-pf="' + f + '"]'); }
var GRID_LONG = { df: { address: 1 }, pf: { owner: 1, mortgage: 1, mortgageAddr: 1, note: 1 }, vf: { model: 1, trim: 1 } };
var GRID_SELECT = { df: { demerit: 'yn', telematics: 'yn' }, pf: { heating: 'heating', rooftype: 'rooftype', elecMat: 'elec', plumbMat: 'plumb', garage: 'yn' } };
var SELECT_OPTS = {
  yn: [['否', 'facNo'], ['是', 'facYes']],
  heating: [['电暖', 'h_elec'], ['燃油', 'h_oil'], ['天然气', 'h_gas'], ['热泵', 'h_pump'], ['木柴', 'h_wood'], ['双能源', 'h_dual'], ['地热', 'h_geo'], ['其他', 'h_other']],
  rooftype: [['平屋顶', 'roof_flat'], ['斜屋顶', 'roof_sloped']],
  elec: [['铜线', 'el_copper'], ['铝线', 'el_alu'], ['瓷管布线（老式）', 'el_knob']],
  plumb: [['铜管', 'pl_copper'], ['PEX', 'pl_pex'], ['PVC/塑料', 'pl_pvc'], ['镀锌钢', 'pl_galv'], ['铅管', 'pl_lead']]
};
var GRID_DATE = { pf: { buydate: 1 } };
var GRID_YEAR = { pf: { oiltank: 1, roof: 1, elecYear: 1, plumbYear: 1 } };
function gridHtml(fields, attr) {
  var longs = GRID_LONG[attr] || {};
  var sels = GRID_SELECT[attr] || {};
  var dates = GRID_DATE[attr] || {};
  var years = GRID_YEAR[attr] || {};
  return fields.map(function (d) {
    if (sels[d[0]]) return '<label class="fld"><span data-i18n="' + d[1] + '"></span><select data-' + attr + '="' + d[0] + '"><option value=""></option>' + SELECT_OPTS[sels[d[0]]].map(function (o) { return '<option value="' + o[0] + '">' + t(o[1]) + '</option>'; }).join('') + '</select></label>';
    if (dates[d[0]]) return '<label class="fld"><span data-i18n="' + d[1] + '"></span><input type="date" data-' + attr + '="' + d[0] + '"></label>';
    if (years[d[0]]) { var yo = '<option value=""></option>'; for (var y = new Date().getFullYear(); y >= 1950; y--) yo += '<option value="' + y + '">' + y + '</option>'; return '<label class="fld"><span data-i18n="' + d[1] + '"></span><select data-' + attr + '="' + d[0] + '">' + yo + '</select></label>'; }
    if (longs[d[0]]) return '<label class="fld"><span data-i18n="' + d[1] + '"></span><textarea data-' + attr + '="' + d[0] + '" rows="1"></textarea></label>';
    return '<label class="fld"><span data-i18n="' + d[1] + '"></span><input data-' + attr + '="' + d[0] + '" type="text"></label>';
  }).join('');
}
function fitArea(ta) {
  if (!ta.getClientRects().length) return; // 所在标签页隐藏时量不到真高度（scrollHeight 不准），等切到该页再量
  ta.style.height = 'auto';
  ta.style.height = (ta.scrollHeight + 6) + 'px';
}
function fitAreas(root) { (root || document).querySelectorAll('textarea').forEach(function (ta) { if (ta.id !== 'ocrRawText') fitArea(ta); }); }
function cardHeadHtml() {
  return '<div class="dhead"><b class="ctitle"></b><button type="button" class="cp rm"></button></div>';
}
function renumberCards() {
  state.drivers.forEach(function (c, i) { c.el.querySelector('.ctitle').textContent = t('driverN') + (i + 1); });
  state.vehicles.forEach(function (c, i) { c.el.querySelector('.ctitle').textContent = t('vehN') + (i + 1); });
  state.props.forEach(function (c, i) { c.el.querySelector('.ctitle').textContent = t('propN') + (i + 1); });
  state.evals.forEach(function (c, i) { c.el.querySelector('.ctitle').textContent = evalTitleText(c); });
  document.querySelectorAll('#driverList .rm, #vehicleList .rm, #propList .rm, #evalList .rm').forEach(function (b) { b.textContent = t('removeBtn'); });
  state.evals.forEach(function (c) { refreshEvalVehSelect(c); });
}
function bindRemove(btn, listName, card) {
  btn.addEventListener('click', function () {
    var arr = state[listName];
    var i = arr.indexOf(card);
    if (i >= 0) arr.splice(i, 1);
    card.el.remove();
    if (!arr.length) {
      if (listName === 'vehicles') addVehicle();
      else if (listName === 'props') addProperty();
      else if (listName === 'evals') { /* 评估可删到 0，用「新增评估」再加 */ }
      else addDriver();
    }
    renumberCards();
  });
}

/* ----- 车辆卡 ----- */
function addVehicle() {
  var card = { id: 'v' + (++cardSeq), vin: '', el: document.createElement('div') };
  card.el.className = 'driver';
  card.el.innerHTML = cardHeadHtml() +
    '<div class="ftab"><label class="fld"><span data-i18n="vinLabel"></span>' +
    '<span class="vincell"><input class="vin-input" type="text" data-i18n-ph="vinPh" autocomplete="off" spellcheck="false">' +
    '<button type="button" class="btn vin-btn" data-i18n="vinBtn"></button></span></label></div>' +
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
    fitAreas(card.el);
    status.innerHTML = r.localFallback
      ? '<span class="hint">' + t('vinLocalFallback') + '</span>'
      : '<span class="ok">' + t('vinOk') + '</span>';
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

/* ---------- 车险评估（独立页：车型风险 + 保费粗估） ----------
 * 每个评估 = 一辆车 + 多名驾驶人。车辆不在这里录入：在「车辆」页已有，
 * 这里只按 VIN 下拉关联；驾驶人从第一个 tab（驾驶员页）选择，第一位是主驾驶，
 * 粗估按主驾驶算；年龄/性别在估算时按驾驶员卡的现值实时取（条目里的快照仅作兜底）。
 * 评估没设驾驶员时，退回驾驶员页的第一位驾驶员。以后加新因素往评估卡里加栏即可。 */
var evalDB = null;
function evalVehLabel(vc) {
  var vin = vc.vin || vc.el.querySelector('.vin-input').value.trim().toUpperCase();
  if (vin) return vin;
  var parts = [vf(vc, 'year').value, vf(vc, 'make').value, vf(vc, 'model').value]
    .filter(function (x) { return x && x.trim(); }).join(' ');
  return parts || (t('vehN') + (state.vehicles.indexOf(vc) + 1));
}
function findEvalVehicle(card) {
  for (var i = 0; i < state.vehicles.length; i++) if (state.vehicles[i].id === card.vehRef) return state.vehicles[i];
  return null;
}
function refreshEvalVehSelect(card) {
  var sel = card.el.querySelector('.eval-veh-sel');
  if (!sel) return;
  var cur = card.vehRef || '';
  sel.innerHTML = '';
  var o0 = document.createElement('option');
  o0.value = '';
  o0.textContent = t('evalVehPick');
  sel.appendChild(o0);
  state.vehicles.forEach(function (vc) {
    var o = document.createElement('option');
    o.value = vc.id;
    o.textContent = evalVehLabel(vc);
    sel.appendChild(o);
  });
  if (cur && !findEvalVehicle(card) && card.vehVin) {
    var og = document.createElement('option');
    og.value = '__gone';
    og.textContent = card.vehVin + ' ' + t('evalVehGone');
    sel.appendChild(og);
    sel.value = '__gone';
  } else {
    sel.value = cur;
  }
  updateEvalVehFields(card);
  var title = card.el.querySelector('.ctitle');
  if (title && state.evals.indexOf(card) >= 0) title.textContent = evalTitleText(card);
}
function evalTitleText(card) {
  var base = t('evalN') + (state.evals.indexOf(card) + 1);
  var vc = findEvalVehicle(card);
  if (vc) {
    var nm = [vf(vc, 'make').value, vf(vc, 'model').value]
      .filter(function (x) { return x && x.trim(); }).join(' ');
    if (nm) return base + ' · ' + nm;
  }
  return base;
}
function updateEvalVehFields(card) {
  var vc = findEvalVehicle(card);
  function set(cls, v) {
    var b = card.el.querySelector('.' + cls);
    if (b) b.textContent = v || '—';
  }
  set('ev-year', vc ? vf(vc, 'year').value : '');
  set('ev-make', vc ? vf(vc, 'make').value : '');
  set('ev-model', vc ? vf(vc, 'model').value : '');
  set('ev-body', vc ? vf(vc, 'body').value : '');
}
function setEvalCollapsed(card, collapsed) {
  card.collapsed = !!collapsed;
  card.el.classList.toggle('collapsed', card.collapsed);
  var tg = card.el.querySelector('.eval-toggle');
  if (tg) tg.textContent = card.collapsed ? '▸' : '▾';
}
function renderEstPill(card) {
  var pill = card.el.querySelector('.estpill');
  if (!pill) return;
  if (card.estTotal) {
    pill.textContent = t('evalEstBadge').replace('{total}', money10(card.estTotal));
    pill.style.display = '';
  } else {
    pill.style.display = 'none';
  }
}
/* ---------- 评估因素（公里数 / 用途 / 免赔额 / 附加险 / 违章·理赔 / 车房同保） ----------
 * 先采集、进导出，供后续按真实报价校准；暂不改变粗估数字。 */
function factorDefaults() {
  return { km: '', use: '', ded: '', faq20a: false, faq27: false, tickets: '', claims: '', bundle: '' };
}
function setOptions(sel, pairs, val) {
  sel.innerHTML = pairs.map(function (p) {
    return '<option value="' + p[0] + '">' + p[1] + '</option>';
  }).join('');
  sel.value = val || '';
}
function applyFactorsToCard(card) {
  var F = card.factors || factorDefaults();
  var q = function (cls) { return card.el.querySelector(cls); };
  q('.fac-km').value = F.km || '';
  q('.fac-use').value = F.use || '';
  q('.fac-ded').value = F.ded || F.dedColl || '';
  q('.fac-tickets').value = F.tickets || '';
  q('.fac-claims').value = F.claims || '';
  q('.fac-bundle').value = F.bundle || '';
  q('.fac-faq20a').classList.toggle('on', !!F.faq20a);
  q('.fac-faq27').classList.toggle('on', !!F.faq27);
}
function wireEvalFactors(card) {
  var q = function (cls) { return card.el.querySelector(cls); };
  var unset = ['', t('facUnset')];
  setOptions(q('.fac-use'), [unset, ['pleasure', t('facUsePleasure')], ['commute', t('facUseCommute')], ['business', t('facUseBusiness')]], card.factors.use);
  var cnt = [unset, ['0', t('facNone')], ['1', t('facOnce')], ['2', t('facTwice')]];
  setOptions(q('.fac-tickets'), cnt, card.factors.tickets);
  setOptions(q('.fac-claims'), cnt, card.factors.claims);
  setOptions(q('.fac-bundle'), [unset, ['yes', t('facYes')], ['no', t('facNo')]], card.factors.bundle);
  q('.fac-km').addEventListener('input', function (ev) {
    card.factors.km = ev.target.value.trim();
  });
  function bindSel(cls, key) {
    q(cls).addEventListener('change', function (ev) { card.factors[key] = ev.target.value; });
  }
  function bindNum(cls, key) {
    q(cls).addEventListener('input', function (ev) { card.factors[key] = ev.target.value.trim(); });
  }
  bindSel('.fac-use', 'use'); bindSel('.fac-tickets', 'tickets');
  bindSel('.fac-claims', 'claims'); bindSel('.fac-bundle', 'bundle');
  bindNum('.fac-ded', 'ded');
  function bindFaq(cls, key) {
    q(cls).addEventListener('click', function () {
      card.factors[key] = !card.factors[key];
      q(cls).classList.toggle('on', card.factors[key]);
    });
  }
  bindFaq('.fac-faq20a', 'faq20a');
  bindFaq('.fac-faq27', 'faq27');
  applyFactorsToCard(card);
}
function addEval() {
  var card = { id: 'e' + (++cardSeq), vehRef: '', vehVin: '', riskRow: null, fbYear: null, reqYear: '', evalDrivers: [], estTotal: 0, collapsed: false, factors: factorDefaults(), el: document.createElement('div') };
  card.el.className = 'driver';
  card.el.innerHTML =
    '<div class="dhead"><b class="ctitle"></b><span class="dhead-r"><span class="estpill" style="display:none"></span>' +
    '<button type="button" class="cp eval-toggle">▾</button><button type="button" class="cp rm"></button></span></div>' +
    '<div class="eval-body">' +
    '<label class="fld"><span data-i18n="evalVehLabel"></span><select class="eval-veh-sel"></select></label>' +
    '<div class="vfields">' +
    '<div class="vfield"><label data-i18n="v_year"></label><b class="ev-year">—</b></div>' +
    '<div class="vfield"><label data-i18n="v_make"></label><b class="ev-make">—</b></div>' +
    '<div class="vfield"><label data-i18n="v_model"></label><b class="ev-model">—</b></div>' +
    '<div class="vfield"><label data-i18n="v_body"></label><b class="ev-body">—</b></div>' +
    '</div>' +
    '<div class="vehdrv riskgrp"><div class="evaldrv-title" data-i18n="riskGroupTitle"></div>' +
    '<div class="result risk-box"></div></div>' +
    '<div class="vehdrv"><div class="evaldrv-title" data-i18n="vehDrvTitle"></div>' +
    '<div class="evaldrv-list"></div>' +
    '<p class="hint evaldrv-hint" data-i18n="vehDrvHint"></p>' +
    '<div class="btnrow"><button type="button" class="btn vehdrv-add" data-i18n="evalDrvAdd"></button></div>' +
    '<div class="vehdrv-picker" style="display:none"></div>' +
    '<p class="hint eval-region-line"></p></div>' +
    '<div class="futurebox"><div class="future-title" data-i18n="evalFutureTitle"></div>' +
    '<div class="fgrid">' +
    '<label class="ff"><span data-i18n="facKm"></span><input class="fac-km" type="number" inputmode="numeric" min="0" step="1000"></label>' +
    '<label class="ff"><span data-i18n="facUse"></span><select class="fac-use"></select></label>' +
    '<label class="ff"><span data-i18n="facDed"></span><input class="fac-ded" type="number" inputmode="numeric" min="0" step="50"></label>' +
    '<label class="ff"><span data-i18n="facTickets"></span><select class="fac-tickets"></select></label>' +
    '<label class="ff"><span data-i18n="facClaims"></span><select class="fac-claims"></select></label>' +
    '<label class="ff"><span data-i18n="facBundle"></span><select class="fac-bundle"></select></label>' +
    '<span class="ff"><span data-i18n="facFaq"></span><span class="faqrow"><button type="button" class="ftoggle fac-faq20a">20a</button><button type="button" class="ftoggle fac-faq27">27</button></span></span>' +
    '</div></div>' +
    '<button type="button" class="btn primary est-btn" style="display:none" data-i18n="estBtn"></button><div class="est-box"></div>' +
    '</div>';
  I.applyToDocument(card.el);
  card.el.querySelector('.eval-veh-sel').addEventListener('change', function (ev) { linkEvalVehicle(card, ev.target.value); });
  card.el.querySelector('.vehdrv-add').addEventListener('click', function () { toggleCardDriverPicker(card); });
  card.el.querySelector('.est-btn').addEventListener('click', function () { onEstimate(card); });
  wireEvalFactors(card);
  card.el.querySelector('.eval-toggle').addEventListener('click', function () { setEvalCollapsed(card, !card.collapsed); });
  bindRemove(card.el.querySelector('.rm'), 'evals', card);
  $('evalList').appendChild(card.el);
  state.evals.push(card);
  state.evals.forEach(function (o) { if (o !== card) setEvalCollapsed(o, true); });
  renumberCards();
  renderCardDrivers(card);
  onEvalRiskLookup(card);
  return card;
}
function linkEvalVehicle(card, vehId) {
  var vc = null;
  state.vehicles.forEach(function (c) { if (c.id === vehId) vc = c; });
  card.vehRef = vc ? vc.id : '';
  if (vc) card.vehVin = vc.vin || vc.el.querySelector('.vin-input').value.trim().toUpperCase();
  card.riskRow = null;
  card.fbYear = null;
  card.estTotal = 0;
  card.estDetail = null;
  renderEstPill(card);
  var eb2 = card.el.querySelector('.est-box');
  if (eb2) eb2.innerHTML = '';
  refreshEvalVehSelect(card);
  onEvalRiskLookup(card);
}
function driverLabel(dcard) {
  var nm = ((df(dcard, 'surname').value || '') + ' ' + (df(dcard, 'firstname').value || '')).trim();
  if (nm) return nm;
  return t('driverN') + (state.drivers.indexOf(dcard) + 1);
}
function evalDriverCard(e) {
  for (var i = 0; i < state.drivers.length; i++) if (state.drivers[i].id === e.ref) return state.drivers[i];
  return null;
}
function evalDriverLive(e) {
  var dc = evalDriverCard(e);
  if (dc) {
    var age = ageFromDob(df(dc, 'dob').value);
    if (age !== null) {
      var sexRaw = (dc.record && dc.record.sex) || df(dc, 'sex').value;
      return { age: age, sex: normalizeSex(sexRaw) };
    }
  }
  return { age: e.age, sex: e.sex };
}
function addCardDriverFromTab(card, dcard) {
  for (var i = 0; i < card.evalDrivers.length; i++) {
    if (card.evalDrivers[i].ref === dcard.id) { toast(t('evalDrvDup')); return false; }
  }
  var age = ageFromDob(df(dcard, 'dob').value);
  if (age === null) { toast(t('evalDrvNoDob')); return false; }
  var sexRaw = (dcard.record && dcard.record.sex) || df(dcard, 'sex').value;
  card.evalDrivers.push({ ref: dcard.id, label: driverLabel(dcard), age: age, sex: normalizeSex(sexRaw) });
  renderCardDrivers(card);
  return true;
}
function renderCardDrivers(card) {
  var box = card.el.querySelector('.evaldrv-list');
  if (!box) return;
  box.innerHTML = '';
  card.evalDrivers.forEach(function (e, i) {
    var live = evalDriverLive(e);
    var row = document.createElement('div');
    row.className = 'evaldrv-row';
    var badge = document.createElement('span');
    badge.className = 'badge' + (i === 0 ? ' good' : '');
    badge.textContent = i === 0 ? t('evalDrvPrimary') : String(i + 1);
    var info = document.createElement('span');
    info.textContent = e.label + ' · ' + (live.age === null ? '?' : live.age + t('ageUnit')) +
      ' · ' + t(live.sex === 'F' ? 'v_female' : 'v_male');
    var rm = document.createElement('button');
    rm.type = 'button'; rm.className = 'cp'; rm.textContent = '✕';
    rm.title = t('evalDrvRemove');
    rm.addEventListener('click', function () { card.evalDrivers.splice(i, 1); renderCardDrivers(card); });
    row.appendChild(badge); row.appendChild(info); row.appendChild(rm);
    box.appendChild(row);
  });
  var hint = card.el.querySelector('.evaldrv-hint');
  if (hint) hint.style.display = card.evalDrivers.length ? 'none' : '';
  var rl = card.el.querySelector('.eval-region-line');
  if (rl && D) rl.textContent = regionLineText(driverForEstimate(card));
}
function toggleCardDriverPicker(card) {
  var pk = card.el.querySelector('.vehdrv-picker');
  if (!pk) return;
  if (pk.style.display !== 'none' && pk.innerHTML) { pk.innerHTML = ''; pk.style.display = 'none'; return; }
  pk.innerHTML = '';
  var shown = 0;
  state.drivers.forEach(function (dc) {
    var age = ageFromDob(df(dc, 'dob').value);
    if (age === null) return;
    var sexRaw = (dc.record && dc.record.sex) || df(dc, 'sex').value;
    var sex = normalizeSex(sexRaw);
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'vehdrv-pick';
    b.textContent = driverLabel(dc) + ' · ' + age + t('ageUnit') + ' · ' + t(sex === 'F' ? 'v_female' : 'v_male');
    b.addEventListener('click', function () {
      if (addCardDriverFromTab(card, dc)) { pk.innerHTML = ''; pk.style.display = 'none'; }
    });
    pk.appendChild(b);
    shown++;
  });
  if (!shown) { toast(t('evalDrvNone')); return; }
  pk.style.display = '';
}
function money10(v) { return '$' + (Math.round(v / 10) * 10).toLocaleString('en-US'); }
function ageFromDob(s) {
  var m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(String(s || '').trim());
  if (!m) return null;
  var now = new Date();
  var age = now.getFullYear() - (+m[1]);
  if ((now.getMonth() + 1) * 100 + now.getDate() < (+m[2]) * 100 + (+m[3])) age--;
  return age;
}
function normalizeSex(v) {
  var s = String(v || '');
  if (/女|femme|female/i.test(s) || /^f$/i.test(s.trim())) return 'F';
  return 'M';
}
function driverForEstimate(card) {
  var list = (card && card.evalDrivers) || [];
  if (list.length) {
    var first = evalDriverLive(list[0]);
    var band0 = first.age === null ? null : D.bandForAge(first.age);
    if (band0) {
      return {
        band: band0, sex: first.sex, source: 'eval', card: evalDriverCard(list[0]),
        others: list.slice(1).map(function (e) { return evalDriverLive(e); })
      };
    }
  }
  var d1 = state.drivers[0];
  if (!d1) return null;
  var band = D.bandForAge(ageFromDob(df(d1, 'dob').value));
  if (!band) return null;
  var sexRaw = (d1.record && d1.record.sex) || df(d1, 'sex').value;
  return { band: band, sex: normalizeSex(sexRaw), source: 'card', card: d1, others: [] };
}
/* 地区以主驾驶人地址为主：驾驶人卡上的城市 → 市镇目录的行政区 → GAA 地区均价；
 * 定不了区（城市对不上、该区不在 GAA 表里）就用全省平均。 */
function normCityName(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase().replace(/[-'’.]/g, ' ').replace(/\s+/g, ' ').trim();
}
var BOROUGH_REGION = {};
['ANJOU', 'SAINT LAURENT', 'SAINT LEONARD', 'LASALLE', 'VERDUN', 'LACHINE',
 'PIERREFONDS ROXBORO', 'RIVIERE DES PRAIRIES POINTE AUX TREMBLES',
 'LE PLATEAU MONT ROYAL', 'ROSEMONT LA PETITE PATRIE', 'VILLERAY SAINT MICHEL PARC EXTENSION',
 'MERCIER HOCHELAGA MAISONNEUVE', 'COTE DES NEIGES NOTRE DAME DE GRACE',
 'LE SUD OUEST', 'VILLE MARIE', 'OUTREMONT', 'AHUNTSIC CARTIERVILLE',
 'MONTREAL NORD', 'SAINT HENRI', 'COTE SAINT LUC'].forEach(function (n) { BOROUGH_REGION[n] = 'Montréal'; });
function regionForCity(city) {
  var want = normCityName(city);
  if (!want) return null;
  if (BOROUGH_REGION[want]) return BOROUGH_REGION[want];
  var list = (window.QCMuniData && window.QCMuniData.list) || [];
  for (var i = 0; i < list.length; i++) {
    if (normCityName(list[i].n) === want) return list[i].r || null;
  }
  return null;
}
function regionForPrincipal(drv) {
  var provAvg = D.REGION_PREMIUMS.province_avg;
  if (!drv || !drv.card) return { region: null, avg: provAvg, city: '' };
  var city = df(drv.card, 'city').value.trim();
  var region = regionForCity(city);
  if (!region) return { region: null, avg: provAvg, city: city };
  var avg = provAvg;
  D.REGION_PREMIUMS.regions.forEach(function (r) { if (r.region === region) avg = r.avg; });
  return { region: region, avg: avg, city: city };
}
function regionLineText(drv) {
  var rp = regionForPrincipal(drv);
  if (rp.region) {
    return t('estRegionLine').replace('{region}', rp.region)
      .replace('{avg}', rp.avg).replace('{city}', rp.city);
  }
  return t('estRegionAvgLine').replace('{avg}', rp.avg);
}
function bandBadge(code) {
  if (code === 'low' || code === 'floor') return '<span class="badge good">' + t('band_' + code) + '</span>';
  if (code === 'high') return '<span class="badge bad">' + t('band_high') + '</span>';
  return '<span class="badge">' + t('band_' + code) + '</span>';
}
function idxLine(labelKey, v, isTheft) {
  return '<div class="idxline"><span>' + t(labelKey) + '</span><span>' +
    (v === null || v === undefined ? '—' : v) + ' ' + bandBadge(D.bandCode(v, isTheft)) + '</span></div>';
}
function onEvalRiskLookup(card) {
  var box = card.el.querySelector('.risk-box');
  var eb0 = card.el.querySelector('.est-btn');
  if (eb0) eb0.style.display = 'none';
  if (!D) { box.innerHTML = ''; return; }
  var vc = findEvalVehicle(card);
  if (!vc) { box.innerHTML = '<span class="hint">' + t('evalVehPickHint') + '</span>'; return; }
  if (!evalDB || !evalDB.vehicles) { box.innerHTML = '<span class="hint">' + t('riskNeedDB') + '</span>'; return; }
  var year = parseInt(vf(vc, 'year').value, 10);
  var make = vf(vc, 'make').value.trim();
  var model = vf(vc, 'model').value.trim();
  if (!year || !make || !model) { box.innerHTML = '<span class="hint">' + t('riskNeedVehicle') + '</span>'; return; }
  card.reqYear = String(year);
  var res = D.lookupVehicleWithFallback(evalDB.vehicles, year, make, model,
    D.bodyHint(vf(vc, 'body').value), D.driveHint(vf(vc, 'drive').value));
  if (res.row) { renderRisk(card, res.row, res.fallbackYear); return; }
  if (res.candidates.length) {
    card.fbYear = res.fallbackYear;
    var html = (res.fallbackYear ? '<div class="riskwarn">' + t('riskFallbackCands')
      .replace('{req}', year).replace('{used}', res.fallbackYear) + '</div>' : '') +
      '<div>' + t('riskCandHint') + '</div>';
    res.candidates.forEach(function (r, i) {
      html += '<div><button type="button" class="btn link" data-rcand="' + i + '">' +
        r[0] + ' ' + r[1] + ' ' + r[2] + ' (' + r[3] + ' · ' + r[4] + ')</button></div>';
    });
    box.innerHTML = html;
    box.querySelectorAll('[data-rcand]').forEach(function (b) {
      b.addEventListener('click', function () { renderRisk(card, res.candidates[+b.getAttribute('data-rcand')], res.fallbackYear); });
    });
    return;
  }
  box.innerHTML = '<span class="hint">' + t('riskNotFound') + '</span>';
}
function renderRisk(card, row, fallbackYear) {
  card.riskRow = row;
  card.fbYear = fallbackYear || null;
  var box = card.el.querySelector('.risk-box');
  var html = '';
  if (fallbackYear) {
    html += '<div class="riskwarn">' + t('riskFallback')
      .replace('{req}', card.reqYear || row[0])
      .replace('{used}', fallbackYear)
      .replace('{model}', row[2]) + '</div>';
  }
  html += idxLine('idxCollision', row[5]) + idxLine('idxComp', row[6]) +
    idxLine('idxDcpd', row[7]) + idxLine('idxTheft', row[8], true);
  var flag = D.theftFlag(row);
  if (flag) {
    html += '<div class="riskwarn">' + t('theftWarn').replace('{rank}', flag.rank)
      .replace('{thefts}', flag.thefts).replace('{year}', flag.top_year) +
      (flag.rate_pct !== null && flag.rate_pct !== undefined ? ' · ' + t('theftRateTxt') + flag.rate_pct + '%' : '') + '</div>';
  }
  box.innerHTML = html;
  var eb = card.el.querySelector('.est-btn');
  if (eb) eb.style.display = '';
}
function renderEstBox(card) {
  var out = card.el.querySelector('.est-box');
  var det = card.estDetail;
  if (!out || !det) return;
  var html = '';
  html += '<div class="idxline"><span>' + t('estLiability') + '</span><span>' + money10(det.liab) + '</span></div>';
  html += '<div class="idxline"><span>' + t('estCollision') + '</span><span>' + money10(det.coll) + '</span></div>';
  html += '<div class="idxline"><span>' + t('estComp') + '</span><span>' + money10(det.comp) + '</span></div>';
  html += '<div class="esttotal"><b>' + t('estTotal') + ' ' + money10(det.total) + '</b> <span class="hint">(' +
    t('estRange') + ' ' + money10(det.low) + ' – ' + money10(det.high) + ')</span></div>';
  html += '<div class="hint">' + (det.region
    ? t('estRegionLine').replace('{region}', det.region).replace('{avg}', det.regionAvg).replace('{city}', det.city)
    : t('estRegionAvgLine').replace('{avg}', det.regionAvg)) + '</div>';
  if (det.driverNote === 'eval') {
    html += '<div class="hint">' + t('estDriverEval').replace('{band}', det.band)
      .replace('{sex}', t(det.sex === 'F' ? 'v_female' : 'v_male')) + '</div>';
  } else if (det.driverNote === 'card') {
    html += '<div class="hint">' + t('estDriverUsed').replace('{band}', det.band)
      .replace('{sex}', t(det.sex === 'F' ? 'v_female' : 'v_male')) + '</div>';
  } else {
    html += '<div class="hint">' + t('estNoDriver') + '</div>';
  }
  if (det.altTotal) {
    html += '<div class="hint">' + t('estYoungest').replace('{band}', det.altBand)
      .replace('{sex}', t(det.altSex === 'F' ? 'v_female' : 'v_male'))
      .replace('{total}', money10(det.altTotal)) + '</div>';
  }
  (det.missing || []).forEach(function (mk) {
    html += '<div class="hint">' + t('estMissingIdx') + ' (' +
      t(mk === 'collision' ? 'idxCollision' : mk === 'comprehensive' ? 'idxComp' : 'idxDcpd') + ')</div>';
  });
  if (det.theftFloor) html += '<div class="hint">' + t('estTheftFloor') + '</div>';
  out.innerHTML = html;
}
function onEstimate(card) {
  if (!card.riskRow) return;
  var drv = driverForEstimate(card);
  var band = drv ? drv.band : '30-44';
  var sex = drv ? drv.sex : 'M';
  var rp = regionForPrincipal(drv);
  var regionAvg = rp.avg;
  var est = D.estimate(card.riskRow, band, sex, regionAvg);
  var altBest = null;
  if (drv && drv.others && drv.others.length) {
    drv.others.forEach(function (o) {
      if (o.age === null) return;
      var ob = D.bandForAge(o.age);
      if (!ob) return;
      var alt = D.estimate(card.riskRow, ob, o.sex, regionAvg);
      if (!altBest || alt.total > altBest.total) altBest = { total: alt.total, band: ob, sex: o.sex };
    });
    if (altBest && altBest.total <= est.total) altBest = null;
  }
  var mainLabel = '', otherLabels = [];
  (card.evalDrivers || []).forEach(function (e, ix) {
    var lv = evalDriverLive(e);
    var s = e.label + ' · ' + (lv.age != null ? lv.age : '?') + ' · ' + (lv.sex || '');
    if (ix === 0) mainLabel = s; else otherLabels.push(s);
  });
  if (!mainLabel && drv && drv.card) {
    var dv = driverCardValues(drv.card);
    var nm = ((dv.surname || '') + ' ' + (dv.firstname || '')).trim();
    var ag = ageFromDob(df(drv.card, 'dob').value);
    if (nm) mainLabel = nm + ' · ' + (ag != null ? ag : '?') + ' · ' + sex;
  }
  card.estTotal = est.total;
  card.estDetail = {
    liab: est.liability, coll: est.collision, comp: est.comprehensive,
    total: est.total, low: est.low, high: est.high, band: band, sex: sex,
    region: rp.region, regionAvg: rp.avg, city: rp.city,
    mainDriver: mainLabel, others: otherLabels,
    driverNote: drv ? drv.source : 'none',
    altTotal: altBest ? altBest.total : null,
    altBand: altBest ? altBest.band : '', altSex: altBest ? altBest.sex : '',
    missing: est.missing || [], theftFloor: !!est.theftFloor
  };
  renderEstPill(card);
  renderEstBox(card);
}
function renderEvalSources() {
  var box = $('evalSources');
  if (!box || !D) return;
  var rows = [];
  if (evalDB && evalDB.vehicles) {
    rows.push(t('evalSrcVeh') + ' · IBC How Cars Measure Up ' + evalDB.vehiclesEdition + ' · ' +
      evalDB.vehicles.length + t('evalModelsUnit') + ' · ' + t('evalBuiltAt') + ' ' + new Date(evalDB.builtAt).toLocaleString());
  } else {
    rows.push(t('evalSrcVeh') + ' · IBC How Cars Measure Up · ' + t('evalNotBuilt'));
  }
  if (evalDB && evalDB.montreal_theft) {
    rows.push(t('evalSrcTheftMtl') + ' · SPVM ' + evalDB.montreal_theft.year + ' · ' +
      evalDB.montreal_theft.total + t('evalTheftsUnit') + ' · ' + t('evalBuiltAt') + ' ' + new Date(evalDB.builtAt).toLocaleString());
  } else {
    rows.push(t('evalSrcTheftMtl') + ' · SPVM · ' + t('evalNotBuilt'));
  }
  [['evalSrcAge', 'driver_age_sex'], ['evalSrcRegion', 'region_premiums'],
   ['evalSrcTheftList', 'qc_theft_top10'], ['evalSrcMarket', 'market_stats']].forEach(function (pair) {
    var m = D.BUILTIN_META[pair[1]];
    rows.push(t(pair[0]) + ' · ' + m.source + ' ' + m.edition + ' · ' + t('evalBuiltin'));
  });
  box.innerHTML = rows.map(function (r) { return '<div class="srcrow">' + r + '</div>'; }).join('');
}
function refreshEvalUI() {
  renderEvalSources();
  state.evals.forEach(function (c) { refreshEvalVehSelect(c); });
}
function initEval() {
  if (!D) return;
  renderEvalSources();
  D.loadDB().then(function (db) { evalDB = db; renderEvalSources(); });
  var btn = $('evalBuildBtn');
  if (btn) btn.addEventListener('click', function () {
    var status = $('evalBuildStatus');
    btn.disabled = true;
    if (status) status.textContent = '';
    D.buildDatabase(null, function (code) {
      if (status) status.textContent = t('evalProg_' + code);
    }).then(function (saved) {
      evalDB = saved;
      renderEvalSources();
      if (status) status.textContent = t('evalBuildOk');
      btn.disabled = false;
    }).catch(function (e) {
      if (status) status.textContent = t('evalBuildFail') + (e && e.message ? e.message : '');
      btn.disabled = false;
    });
  });
}

/* ----- 房产卡 ----- */
function addProperty() {
  var card = { id: 'p' + (++cardSeq), lastInfo: null, el: document.createElement('div') };
  card.el.className = 'driver';
  card.el.innerHTML = cardHeadHtml() +
    '<div class="ftab"><label class="fld"><span data-i18n="addrLabel"></span>' +
    '<textarea class="prop-addr" rows="1" data-i18n-ph="addrPh" autocomplete="off"></textarea></label>' +
    '<label class="fld"><span data-i18n="pcLabel"></span>' +
    '<span class="vincell"><input class="prop-pc" type="text" data-i18n-ph="pcPh" autocomplete="off" spellcheck="false">' +
    '<button type="button" class="btn prop-pc-btn" data-i18n="pcBtn"></button></span></label></div>' +
    '<div class="result prop-pc-list pclist"></div>' +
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
  card.el.querySelector('.prop-pc-btn').addEventListener('click', function () { onPostalSearch(card); });
  card.el.querySelector('.prop-pc').addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') { ev.preventDefault(); onPostalSearch(card); }
  });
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
/* 邮编找地址：查本地邮编段（RQA 地址），列出该邮编的全部地址让用户点选；
 * 点选后把地址回填到地址框，并顺手跑第一步名册查询（地址是索引里的标准写法） */
function onPostalSearch(card) {
  var raw = card.el.querySelector('.prop-pc').value;
  var listEl = card.el.querySelector('.prop-pc-list');
  return M.lookupByPostal(raw).then(function (res) {
    listEl.innerHTML = '';
    if (!res.ok) {
      var key = res.reason === 'badpc' ? 'pcInvalid' : (res.reason === 'noindex' ? 'pcNeedIndex' : 'pcNotFound');
      var err = document.createElement('span');
      err.className = 'err';
      err.textContent = t(key);
      listEl.appendChild(err);
      card._pcHits = null;
      return false;
    }
    card._pcHits = res.addresses;
    var nameByCode = {};
    if (window.QCMuniData) window.QCMuniData.list.forEach(function (it) { nameByCode[it.c] = it.n; });
    var head = document.createElement('div');
    head.textContent = res.addresses.length + ' ' + t('pcAddrUnit') + ' · ' + t('pcPickHint');
    listEl.appendChild(head);
    res.addresses.forEach(function (a, i) {
      var row = document.createElement('div');
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn link';
      b.setAttribute('data-act', 'pc-cand');
      b.setAttribute('data-i', String(i));
      b.textContent = a.civic + ' ' + a.street + (a.unit ? ' app. ' + a.unit : '') + ', ' + (nameByCode[a.cityCode] || a.cityCode);
      row.appendChild(b);
      listEl.appendChild(row);
    });
    return true;
  });
}
function applyPostalPick(card, a) {
  var cityName = '';
  if (window.QCMuniData) window.QCMuniData.list.forEach(function (it) { if (it.c === a.cityCode) cityName = it.n; });
  var pc = M.normPostalCode(card.el.querySelector('.prop-pc').value);
  var pcFmt = pc.length === 6 ? pc.slice(0, 3) + ' ' + pc.slice(3) : pc;
  var addr = a.civic + ' ' + a.street + (a.unit ? ' app. ' + a.unit : '');
  if (cityName) addr += ', ' + cityName;
  if (pcFmt) addr += ' ' + pcFmt;
  card.el.querySelector('.prop-addr').value = addr;
  fitAreas(card.el);
  card.el.querySelector('.prop-pc-list').innerHTML = '';
  card._pcHits = null;
  return onPropQuery(card);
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
  card.autoNotes = card.autoNotes || [];
  if (card.autoNotes.indexOf(bit) < 0) card.autoNotes.push(bit);
}
/* 换址清场：房产卡复用时，地址一变就是另一处房产 —— 上一处的自动回填字段（年份/面积/
 * 估值/业主…）和自动备注（matricule/地块号）必须先清掉，否则旧数据会混进新房产的导出
 * （2026-12-03 实测：查了 Saint-Philippe 的房子，业主栏还留着上一处 WANG, DAN）。
 * 纯手填字段（抵押银行）不动；手写备注保留，只摘自动追加的那几段。 */
var PROP_AUTO_FIELDS = ['year', 'area', 'floors', 'units', 'bunits', 'lot', 'valB', 'valL', 'owner'];
function normAddrKey(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
function clearPropAuto(card) {
  PROP_AUTO_FIELDS.forEach(function (f) { var el = pf(card, f); if (el) el.value = ''; });
  if (card.autoNotes && card.autoNotes.length) {
    var noteEl = pf(card, 'note');
    var bits = noteEl.value.split('；');
    noteEl.value = bits.filter(function (b) { return card.autoNotes.indexOf(b) < 0; }).join('；');
    card.autoNotes = [];
  }
  card.lastInfo = null;
}
function syncPropDataKey(card) {
  var key = normAddrKey(fullAddress(card));
  if (card.dataKey && key && card.dataKey !== key) clearPropAuto(card);
  if (key) card.dataKey = key;
}
/* 第一步：只查全省本地索引（不分城市、不临时下载）。命中 → 回填并按名册标准
 * 写法规范化地址；地址不规范 → 列出名册里的近似候选让用户点选确认；
 * 该市还没导入索引 → 提示先导入索引包 */
function onPropQuery(card) {
  var addr = fullAddress(card);
  if (!addr) { setPropStatus(card, '<span class="err">' + t('addrFirst') + '</span>'); return Promise.resolve(false); }
  syncPropDataKey(card);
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
      setPropStatus(card, '<span class="err">' + t('err_noindex') + '</span>');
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
  if (mr.canonical) card.dataKey = normAddrKey(mr.canonical);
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
  fitAreas(card.el);
}

/* 名册提取：待查地址带上房产卡 id 留给内容脚本，结果按 id 回填到同一张卡 */
function onEwOpen(card) {
  var addr = fullAddress(card);
  if (!addr) { toast(t('ewNeedAddr')); return; }
  syncPropDataKey(card);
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
  // 第一步已定过「单元-门牌」解释（403-1188）时，驱动沿用命中记录里的门牌/单元，别再按范围猜
  // （命中数据在 card.lastInfo：civic/suite —— 旧代码读的 card.lastHit 从未被赋值，这段曾是死代码）
  if (card.lastInfo && parsed.rangeEnd && !parsed.suite && card.lastInfo.civic) {
    q.number = parseInt(card.lastInfo.civic, 10) || q.number;
    q.unit = card.lastInfo.suite || '';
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
  fitAreas(document);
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
    }),
    evals: state.evals.map(function (c) {
      return {
        vehVin: c.vehVin || '', riskRow: c.riskRow || null,
        fbYear: c.fbYear || null, reqYear: c.reqYear || '',
        estTotal: c.estTotal || 0, estDetail: c.estDetail || null, factors: c.factors || null, collapsed: !!c.collapsed,
        drivers: c.evalDrivers.map(function (e) {
          var di = -1;
          state.drivers.forEach(function (dc, i) { if (dc.id === e.ref) di = i; });
          return { di: di, label: e.label, age: e.age, sex: e.sex };
        })
      };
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
    c.dataKey = normAddrKey(p.addr || '');
    PROP_FIELDS.forEach(function (d) { if (p.fields && p.fields[d[0]]) pf(c, d[0]).value = p.fields[d[0]]; });
  });
  var evalListEl = $('evalList');
  if (evalListEl) evalListEl.innerHTML = '';
  state.evals = [];
  var es = (data && data.evals && data.evals.length) ? data.evals : [null];
  var createdEvals = [];
  es.forEach(function (e) {
    var c = addEval();
    createdEvals.push(c);
    if (!e) return;
    c.evalDrivers = (e.drivers || []).map(function (x) {
      var ref = (x.di !== undefined && x.di >= 0 && state.drivers[x.di]) ? state.drivers[x.di].id : '';
      return { ref: ref, label: x.label || '', age: x.age, sex: x.sex || 'M' };
    });
    renderCardDrivers(c);
    if (e.vehVin) {
      c.vehVin = e.vehVin;
      state.vehicles.forEach(function (vc) {
        var vv = vc.vin || vc.el.querySelector('.vin-input').value.trim().toUpperCase();
        if (vv && vv === e.vehVin) c.vehRef = vc.id;
      });
      refreshEvalVehSelect(c);
    }
    c.reqYear = e.reqYear || '';
    c.estTotal = e.estTotal || 0;
    c.estDetail = e.estDetail || null;
    if (c.estDetail) renderEstBox(c);
    c.factors = e.factors || factorDefaults();
    applyFactorsToCard(c);
    renderEstPill(c);
    if (e.riskRow) renderRisk(c, e.riskRow, e.fbYear || null);
    else if (c.vehRef) onEvalRiskLookup(c);
  });
  es.forEach(function (e, i) { if (e) setEvalCollapsed(createdEvals[i], !!e.collapsed); });
  renumberCards();
  fitAreas(document);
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
  var eLabels = [t('evalN').trim(), 'VIN', t('vfYear'), t('vfMake'), t('vfModel'), t('vfBody'),
    t('evalSheetModel'), t('idxCollision'), t('idxComp'), t('idxDcpd'), t('idxTheft'),
    t('evalDrvPrimary'), t('evalSheetOthers'), t('evalSheetRegion'),
    t('estLiability'), t('estCollision'), t('estComp'), t('estTotal'), t('estRange'),
    t('facKm'), t('facUse'), t('facDed'), t('facFaq'), t('facTickets'), t('facClaims'), t('facBundle')];
  var eEnts = state.evals.map(function (ec) {
    var vc = findEvalVehicle(ec);
    var row = ec.riskRow;
    var det = ec.estDetail;
    function num(v) { return v == null || v === '' ? '' : Math.round(v / 10) * 10; }
    var regionTxt = '';
    if (det) regionTxt = det.region
      ? det.region + ' ($' + det.regionAvg + ')'
      : t('evalRegionAvgShort') + ' ($' + det.regionAvg + ')';
    return [
      evalTitleText(ec),
      ec.vehVin || (vc ? (vc.vin || vc.el.querySelector('.vin-input').value.trim().toUpperCase()) : ''),
      vc ? vf(vc, 'year').value.trim() : '',
      vc ? vf(vc, 'make').value.trim() : '',
      vc ? vf(vc, 'model').value.trim() : '',
      vc ? vf(vc, 'body').value.trim() : '',
      row ? String(row[2]) + (ec.fbYear ? ' (' + ec.reqYear + '→' + ec.fbYear + ')' : '') : '',
      row ? row[5] : '', row ? row[6] : '', row ? row[7] : '', row ? row[8] : '',
      det ? det.mainDriver : '',
      det ? det.others.join('; ') : '',
      regionTxt,
      det ? num(det.liab) : '', det ? num(det.coll) : '', det ? num(det.comp) : '',
      det ? num(det.total) : (ec.estTotal || ''),
      det ? ('$' + num(det.low) + ' – $' + num(det.high)) : '',
      ec.factors && ec.factors.km ? Number(ec.factors.km) || ec.factors.km : '',
      ec.factors ? ({ pleasure: t('facUsePleasure'), commute: t('facUseCommute'), business: t('facUseBusiness') })[ec.factors.use] || '' : '',
      ec.factors && (ec.factors.ded || ec.factors.dedColl) ? Number(ec.factors.ded || ec.factors.dedColl) || (ec.factors.ded || ec.factors.dedColl) : '',
      ec.factors ? [ec.factors.faq20a ? '20a' : '', ec.factors.faq27 ? '27' : ''].filter(Boolean).join(' + ') : '',
      ec.factors ? ({ '0': t('facNone'), '1': t('facOnce'), '2': t('facTwice') })[ec.factors.tickets] || '' : '',
      ec.factors ? ({ '0': t('facNone'), '1': t('facOnce'), '2': t('facTwice') })[ec.factors.claims] || '' : '',
      ec.factors ? (ec.factors.bundle === 'yes' ? t('facYes') : ec.factors.bundle === 'no' ? t('facNo') : '') : ''
    ];
  }).filter(rowHasAny);
  return [
    { name: t('driverN').trim(), labels: dLabels, ents: dEnts, colHeads: heads(t('driverN'), dEnts.length) },
    { name: t('vehN').trim(), labels: vLabels, ents: vEnts, colHeads: heads(t('vehN'), vEnts.length) },
    { name: t('propN').trim(), labels: pLabels, ents: pEnts, colHeads: heads(t('propN'), pEnts.length) },
    { name: t('sheetEvalName'), labels: eLabels, ents: eEnts, colHeads: heads(t('evalN'), eEnts.length) }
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
  var hasEval = state.evals.some(function (e) { return e.riskRow || e.estTotal; });
  if (!allLines().length && !hasEval) { toast(t('emptyYet')); return; }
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
  window.addEventListener('resize', function () { fitAreas(document); });
  document.addEventListener('toggle', function (ev) {
    var d = ev.target;
    if (d && d.tagName === 'DETAILS' && d.open) fitAreas(d); // 折叠区展开后重算里面的多行框（关着时长内容进来量不到高）
  }, true);
  applyTab('driver');
  initLib();
  initEval();
  // 房产卡状态行里的动作按钮（近似候选点选 / 邮编地址点选）走事件委托
  $('propList').addEventListener('click', function (ev) {
    var b = ev.target && ev.target.closest ? ev.target.closest('[data-act]') : null;
    if (!b) return;
    var act = b.getAttribute('data-act');
    if (act === 'pc-cand') {
      var holder3 = b.closest('.driver');
      var card3 = null;
      state.props.forEach(function (c) { if (c.el === holder3) card3 = c; });
      if (card3 && card3._pcHits) {
        var hit = card3._pcHits[Number(b.getAttribute('data-i'))];
        if (hit) applyPostalPick(card3, hit);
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
  if ($('ocrRawBtn')) $('ocrRawBtn').addEventListener('click', function () {
    var ta = $('ocrRawText');
    ta.style.display = ta.style.display === 'none' ? '' : 'none';
  });
  document.addEventListener('input', function (e) { if (e.target && e.target.tagName === 'TEXTAREA' && e.target.id !== 'ocrRawText') fitArea(e.target); });
  $('licNum').addEventListener('input', onLicenceInput);
  $('ccBtn').addEventListener('click', onCrossCheck);
  $('addDriver').addEventListener('click', function () { addDriver(); });
  $('addVehicle').addEventListener('click', function () { addVehicle(); });
  $('addProperty').addEventListener('click', function () { addProperty(); });
  $('addEval').addEventListener('click', function () { addEval(); });
  addDriver();
  addVehicle();
  addProperty();
  addEval();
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
  $('pasteImport').addEventListener('click', function () {
    $('importDlg').hidden = false;
    $('importText').focus();
  });
  $('importCancel').addEventListener('click', function () { $('importDlg').hidden = true; });
  $('importFile').addEventListener('change', function (ev) {
    var f = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    if (!f) return;
    xlsxToText(f).then(function (text) {
      if (!text) { toast(t('importNone')); return; }
      $('importText').value = text;
      toast(f.name);
    }).catch(function () { toast(t('importNone')); });
  });
  $('importDo').addEventListener('click', function () {
    var counts = importIntakeText($('importText').value);
    $('importDlg').hidden = true;
    $('importText').value = '';
    var parts = [];
    if (counts.drivers) parts.push(counts.drivers + ' ' + t('impDriver'));
    if (counts.vehicles) parts.push(counts.vehicles + ' ' + t('impVehicle'));
    if (counts.properties) parts.push(counts.properties + ' ' + t('impProperty'));
    toast(parts.length ? t('importDone') + '：' + parts.join(' · ') : t('importNone'));
  });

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
/* ---------- 客户在线表单：粘贴导入（独立表单页复制出的文字 → 自动建卡） ---------- */
var INTAKE_LABEL_MAP = {};
(function () {
  function reg(field, labels) {
    labels.forEach(function (s) { INTAKE_LABEL_MAP[s.toLowerCase()] = field; });
  }
  reg('surname', ['姓', 'Nom de famille', 'Last name']);
  reg('firstname', ['名', 'Prénom', 'First name']);
  reg('dob', ['出生日期', 'Date de naissance', 'Date of birth']);
  reg('number', ['驾照号', 'N° de permis', 'Licence number', 'Licence no.']);
  reg('sex', ['性别', 'Sexe', 'Sex']);
  reg('address', ['地址', 'Adresse', 'Address']);
  reg('city', ['城市', 'Ville', 'City']);
  reg('postal', ['邮编', 'Code postal', 'Postal code']);
  reg('vin', ['VIN', 'NIV']);
  reg('plate', ['车牌', "Plaque d'immatriculation", 'Plaque', 'Plate']);
  reg('heating', ['供暖方式', '供暖', 'Mode de chauffage', 'Heating']);
  reg('oiltank', ['油箱年份', "Année du réservoir d'huile", 'Oil tank year']);
  reg('roof', ['房顶年份', 'Année de la toiture', 'Roof year']);
  reg('mortgage', ['贷款银行', 'Créancier hypothécaire', 'Mortgage lender']);
  reg('buydate', ['购买时间', 'Date d’achat', 'Purchase date']);
  reg('bathrooms', ['卫生间（全卫+半卫）', 'Salles de bain (complètes + d’eau)', 'Bathrooms (full + half)']);
  reg('rooftype', ['屋顶类型', 'Type de toit', 'Roof type']);
  reg('elecMat', ['电线材料', 'Câblage électrique', 'Electrical wiring']);
  reg('elecYear', ['电线更新年份', 'Câblage mis à jour (année)', 'Wiring updated (year)']);
  reg('plumbMat', ['水管材料', 'Matériau de plomberie', 'Plumbing material']);
  reg('plumbYear', ['水管更新年份', 'Plomberie mise à jour (année)', 'Plumbing updated (year)']);
  reg('garage', ['有车库', 'Garage']);
  reg('mortgageAddr', ['贷款银行地址', 'Adresse du créancier', 'Mortgage lender address']);
  reg('cnYears', ['驾龄(中国)', 'Expérience de conduite (Chine)', 'Driving experience (China)']);
  reg('qcYears', ['驾龄(QC)', 'Expérience de conduite (QC)', 'Driving experience (QC)']);
  reg('demerit', ['3年内被扣过分', 'Points d’inaptitude (3 dernières années)', 'Demerit points in the last 3 years']);
  reg('telematics', ['同意使用驾驶习惯追踪 App', 'Accepte l’app de suivi des habitudes de conduite', 'Willing to use a driving-habits tracking app']);
})();
var INTAKE_SEX_MAP = { '男': '男', '女': '女', 'homme': '男', 'femme': '女', 'male': '男', 'female': '女', 'm': '男', 'f': '女' };
var INTAKE_YN_MAP = { '是': '是', '否': '否', 'oui': '是', 'non': '否', 'yes': '是', 'no': '否' };
var INTAKE_HEAT_MAP = { '电暖': '电暖', 'Électrique': '电暖', 'Electric': '电暖', '燃油': '燃油', 'Mazout': '燃油', 'Oil': '燃油', '天然气': '天然气', 'Gaz naturel': '天然气', 'Natural gas': '天然气', '热泵': '热泵', 'Thermopompe': '热泵', 'Heat pump': '热泵', '木柴': '木柴', 'Bois': '木柴', 'Wood': '木柴', '双能源': '双能源', 'Bi-énergie': '双能源', 'Dual energy': '双能源', '地热': '地热', 'Géothermie': '地热', 'Geothermal': '地热', '其他': '其他', 'Autre': '其他', 'Other': '其他' };
var INTAKE_ELEC_MAP = { '铜线': '铜线', 'Cuivre': '铜线', 'Copper': '铜线', '铝线': '铝线', 'Aluminium': '铝线', 'Aluminum': '铝线', '瓷管布线（老式）': '瓷管布线（老式）', 'Boutons et tubes': '瓷管布线（老式）', 'Knob-and-tube': '瓷管布线（老式）' };
var INTAKE_PLUMB_MAP = { '铜管': '铜管', 'Cuivre': '铜管', 'Copper': '铜管', 'PEX': 'PEX', 'PVC/塑料': 'PVC/塑料', 'PVC / plastique': 'PVC/塑料', 'PVC / plastic': 'PVC/塑料', '镀锌钢': '镀锌钢', 'Acier galvanisé': '镀锌钢', 'Galvanized steel': '镀锌钢', '铅管': '铅管', 'Plomb': '铅管', 'Lead': '铅管' };
var INTAKE_ROOF_MAP = { '平屋顶': '平屋顶', 'Plat': '平屋顶', 'Flat': '平屋顶', '斜屋顶': '斜屋顶', 'En pente': '斜屋顶', 'Sloped': '斜屋顶' };
var HEAT_OPTS = ['电暖', '燃油', '天然气', '热泵', '木柴', '双能源', '地热', '其他'];
function parseIntakeText(text) {
  var out = { drivers: [], vehicles: [], properties: [] };
  if (!text) return out;
  var sec = 'drivers', cur = null;
  function ensure() { if (!cur) { cur = {}; out[sec].push(cur); } return cur; }
  String(text).split(/\r?\n/).forEach(function (raw) {
    var line = raw.trim();
    if (!line) return;
    var low = line.toLowerCase();
    var hasColon = /[:：]/.test(line);
    if (!hasColon && /(驾驶员|conducteur|driver)/.test(low)) { sec = 'drivers'; cur = null; return; }
    if (!hasColon && /(车辆|véhicule|vehicule|vehicle)/.test(low)) { sec = 'vehicles'; cur = null; return; }
    if (!hasColon && /(房产|propriété|propriete|property)/.test(low)) { sec = 'properties'; cur = null; return; }
    var m = line.match(/^(.{1,30}?)\s*[:：]\s*(.+)$/);
    if (!m) return;
    var field = INTAKE_LABEL_MAP[m[1].trim().toLowerCase()];
    if (!field) return;
    var val = m[2].trim();
    if (!val) return;
    if (field === 'sex') val = INTAKE_SEX_MAP[val.toLowerCase()] || val;
    if (field === 'demerit' || field === 'telematics' || field === 'garage') val = INTAKE_YN_MAP[val.toLowerCase()] || val;
    if (field === 'heating') val = INTAKE_HEAT_MAP[val] || val;
    if (field === 'elecMat') val = INTAKE_ELEC_MAP[val] || val;
    if (field === 'plumbMat') val = INTAKE_PLUMB_MAP[val] || val;
    if (field === 'rooftype') val = INTAKE_ROOF_MAP[val] || val;
    ensure()[field] = val;
  });
  return out;
}
function importIntakeText(text, opts) {
  var parsed = parseIntakeText(text);
  var counts = { drivers: 0, vehicles: 0, properties: 0 };
  function setVal(inp, val) {
    if (!inp || !val) return;
    inp.value = val;
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.dispatchEvent(new Event('change', { bubbles: true }));
  }
  parsed.drivers.forEach(function (d) {
    if (!d.surname && !d.firstname && !d.number && !d.dob) return;
    var card = addDriver();
    ['surname', 'firstname', 'number', 'dob', 'sex', 'address', 'city', 'postal', 'cnYears', 'qcYears', 'demerit', 'telematics'].forEach(function (k) {
      setVal(df(card, k), d[k]);
    });
    counts.drivers++;
  });
  parsed.vehicles.forEach(function (v) {
    if (!v.vin && !v.plate) return;
    var card = addVehicle();
    setVal(vf(card, 'plate'), v.plate);
    if (v.vin) {
      var vinIn = card.el.querySelector('.vin-input');
      vinIn.value = v.vin.toUpperCase().replace(/\s+/g, '');
      if (!opts || opts.decode !== false) {
        try { card.el.querySelector('.vin-btn').click(); } catch (e) {}
      }
    }
    counts.vehicles++;
  });
  parsed.properties.forEach(function (p) {
    if (!p.address && !p.postal) return;
    var card = addProperty();
    var addr = p.address || '';
    if (p.city) addr += (addr ? ', ' : '') + p.city;
    if (p.postal) addr += ' ' + p.postal;
    setVal(card.el.querySelector('.prop-addr'), addr);
    setVal(card.el.querySelector('.prop-pc'), p.postal);
    setVal(pf(card, 'mortgage'), p.mortgage);
    setVal(pf(card, 'mortgageAddr'), p.mortgageAddr);
    setVal(pf(card, 'buydate'), p.buydate);
    setVal(pf(card, 'bathrooms'), p.bathrooms);
    setVal(pf(card, 'oiltank'), p.oiltank);
    setVal(pf(card, 'roof'), p.roof);
    setVal(pf(card, 'rooftype'), p.rooftype);
    setVal(pf(card, 'elecMat'), p.elecMat);
    setVal(pf(card, 'elecYear'), p.elecYear);
    setVal(pf(card, 'plumbMat'), p.plumbMat);
    setVal(pf(card, 'plumbYear'), p.plumbYear);
    setVal(pf(card, 'garage'), p.garage);
    var notes = [];
    if (p.heating) {
      if (HEAT_OPTS.indexOf(p.heating) >= 0) setVal(pf(card, 'heating'), p.heating);
      else { setVal(pf(card, 'heating'), '其他'); notes.push('供暖：' + p.heating); }
    }
    if (notes.length) setVal(pf(card, 'note'), notes.join('；'));
    counts.properties++;
  });
  fitAreas(document);
  return counts;
}

window.QCPanelTest = { buildCsv: buildCsv, buildXlsx: buildXlsx, buildSheets: buildSheets, state: state, applyEwResult: applyEwResult, serializeCards: serializeCards, restoreCards: restoreCards, addDriver: addDriver, addDriverRecord: addDriverRecord, driverCardValues: driverCardValues, QCLib: QCLib, libImportPack: libImportPack, unzipPackFiles: unzipPackFiles, expandImportFile: expandImportFile, importFileEach: importFileEach, forEachZipPack: forEachZipPack, onPostalSearch: onPostalSearch, applyPostalPick: applyPostalPick, xlsxToText: xlsxToText, sheetXmlToText: sheetXmlToText, addCardDriverFromTab: addCardDriverFromTab, driverForEstimate: driverForEstimate, onEstimate: onEstimate, addEval: addEval, linkEvalVehicle: linkEvalVehicle, onEvalRiskLookup: onEvalRiskLookup, parseIntakeText: parseIntakeText, importIntakeText: importIntakeText, setEvalDB: function (db) { evalDB = db; } };
