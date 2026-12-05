'use strict';
/* 保险评估数据库 — 车型风险指数（IBC How Cars Measure Up）+ 魁省被盗榜（Équité）
 * + 驾驶员/地区/全省平均保费（GAA）+ 蒙特利尔盗窃分布（SPVM 开放数据）。
 * 数据库在界面内生成：下载 IBC xlsm 与 SPVM CSV 在本地解析，存 chrome.storage.local。
 * 内置表为公布数字（无下载文件），新版发布后改这里。全部本地处理，不上传。 */
(function (global) {

  var BUILTIN_META = {
    driver_age_sex: { source: 'GAA statistiques', edition: '2025' },
    region_premiums: { source: 'GAA', edition: '2022' },
    qc_theft_top10: { source: 'Équité Association', edition: '2025' },
    market_stats: { source: 'GAA Plan statistique', edition: '2025' }
  };

  var DRIVER_AGE_SEX = [
    { band: '16-20', premium_m: 1016, premium_f: 804, freq_m: 8.13, freq_f: 6.82 },
    { band: '21-24', premium_m: 853, premium_f: 670, freq_m: 6.33, freq_f: 5.08 },
    { band: '25-29', premium_m: 666, premium_f: 546, freq_m: 5.30, freq_f: 4.39 },
    { band: '30-44', premium_m: 501, premium_f: 445, freq_m: 4.03, freq_f: 3.84 },
    { band: '45-64', premium_m: 368, premium_f: 345, freq_m: 3.15, freq_f: 3.46 }
  ];

  var REGION_PREMIUMS = {
    province_avg: 796,
    regions: [
      { region: 'Nord-du-Québec', avg: 1239 },
      { region: 'Montréal', avg: 991 },
      { region: 'Laval', avg: 893 },
      { region: 'Outaouais', avg: 839 },
      { region: 'Chaudière-Appalaches', avg: 684 },
      { region: 'Centre-du-Québec', avg: 668 },
      { region: 'Bas-Saint-Laurent', avg: 642 }
    ]
  };

  var QC_THEFT_TOP10 = [
    { rank: 1, make: 'Honda', model: 'Civic', top_year: 2018, thefts: 487, rate_pct: 0.25 },
    { rank: 2, make: 'Toyota', model: 'RAV4', top_year: 2021, thefts: 374, rate_pct: 0.24 },
    { rank: 3, make: 'Honda', model: 'CR-V', top_year: 2023, thefts: 334, rate_pct: 0.27 },
    { rank: 4, make: 'Jeep', model: 'Wrangler', top_year: 2024, thefts: 129, rate_pct: 0.38 },
    { rank: 5, make: 'Hyundai', model: 'Tucson', top_year: 2022, thefts: 89, rate_pct: 0.12 },
    { rank: 6, make: 'Toyota', model: 'Tundra', top_year: 2024, thefts: 89, rate_pct: 0.65 },
    { rank: 7, make: 'Mazda', model: 'CX-5', top_year: 2020, thefts: 80, rate_pct: null },
    { rank: 8, make: 'Toyota', model: 'Corolla', top_year: 2017, thefts: 77, rate_pct: null },
    { rank: 9, make: 'Ford', model: 'F-150 Series', top_year: 2023, thefts: 68, rate_pct: 0.08 },
    { rank: 10, make: 'Honda', model: 'Accord', top_year: 2018, thefts: 63, rate_pct: 0.23 }
  ];

  var MARKET_STATS = {
    avg_premium_by_coverage: { liability: 473, collision: 429, comprehensive: 262 },
    collision: { claims: 179856, avg_cost: 8638, freq_pct: 3.84 },
    liability: { claims: 168329, avg_cost: 7949, freq_pct: 2.97 },
    theft_whole_vehicle: { claims: 4559, avg_cost: 23624, freq_pct: 0.09 }
  };

  /* ---------- 车型匹配（与 vehicle_risk.py 同一套规则） ---------- */
  function norm(s) {
    return (s || '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  }
  function key(s) { return norm(s).join(''); }

  var DRIVE_TOKENS = { AWD: 1, '4WD': 1, '2WD': 1, FWD: 1, RWD: 1, QUATTRO: 1, '4MATIC': 1, XDRIVE: 1, '4X4': 1 };
  var SYN_TOKENS = { HYBRID: ['HEV'], HEV: ['HYBRID'], ELECTRIC: ['EV', 'BEV'], EV: ['ELECTRIC'] };

  function isDescriptor(tok) { return /^\dDR$/.test(tok) || !!DRIVE_TOKENS[tok]; }
  function tokMatch(q, c) { return c === q || (SYN_TOKENS[q] || []).indexOf(c) >= 0; }
  function containsInOrder(qtoks, ctoks) {
    var i = 0;
    for (var j = 0; j < ctoks.length && i < qtoks.length; j++) {
      if (tokMatch(qtoks[i], ctoks[j])) i++;
    }
    return i === qtoks.length;
  }
  function extraTokens(mq, ctoks) {
    var joinedQ = mq.join('');
    var extra = [];
    for (var i = 0; i < ctoks.length; i++) {
      var t = ctoks[i];
      var consumed = false;
      for (var k = 0; k < mq.length; k++) if (tokMatch(mq[k], t)) { consumed = true; break; }
      if (consumed) continue;
      if (i === 0 && t === joinedQ) continue;
      extra.push(t);
    }
    return extra;
  }

  function pickRow(rows, bodyHint, driveHint, strict) {
    var pool = rows.slice();
    if (bodyHint) {
      var pref = pool.filter(function (r) { return key(r[3]) === key(bodyHint); });
      if (pref.length) pool = pref;
    }
    if (driveHint && pool.length > 1) {
      var driveToks = function (r) { return norm(r[2]).filter(function (t) { return DRIVE_TOKENS[t]; }); };
      var pref2 = [];
      if (driveHint === 'AWD' || driveHint === '4WD') {
        pref2 = pool.filter(function (r) {
          return driveToks(r).some(function (t) { return ['AWD', '4WD', 'QUATTRO', '4MATIC', 'XDRIVE'].indexOf(t) >= 0; });
        });
      } else if (driveHint === 'FWD') {
        pref2 = pool.filter(function (r) { return driveToks(r).indexOf('FWD') >= 0 || driveToks(r).length === 0; });
      } else if (driveHint === 'RWD') {
        pref2 = pool.filter(function (r) { return driveToks(r).indexOf('RWD') >= 0 || driveToks(r).length === 0; });
      }
      if (pref2.length) pool = pref2;
    }
    if (pool.length === 1) return pool[0];
    return strict ? null : pool[0];
  }

  /* rows 行格式：[year, make, model, body, power, collision, comp, dcpd, theft] */
  function lookupVehicle(rows, year, make, model, bodyHint, driveHint) {
    var mk = key(make);
    var pool = [];
    for (var i = 0; i < rows.length; i++) {
      if (rows[i][0] === year && key(rows[i][1]) === mk) pool.push(rows[i]);
    }
    if (!pool.length) return { row: null, candidates: [] };
    var mq = norm(model);
    if (!mq.length) return { row: null, candidates: pool };
    var cands = pool.filter(function (r) { return norm(r[2]).join(' ') === mq.join(' '); });
    if (!cands.length) cands = pool.filter(function (r) { return containsInOrder(mq, norm(r[2])); });
    if (!cands.length) {
      var mqk = key(model);
      cands = pool.filter(function (r) { return key(r[2]).indexOf(mqk) === 0; });
    }
    if (!cands.length) return { row: null, candidates: [] };
    var models = {};
    cands.forEach(function (r) { models[r[2]] = 1; });
    if (Object.keys(models).length === 1) return { row: pickRow(cands, bodyHint, driveHint, false), candidates: [] };
    var plain = cands.filter(function (r) {
      return extraTokens(mq, norm(r[2])).every(isDescriptor);
    });
    var pool2 = plain.length ? plain : cands;
    var models2 = {};
    pool2.forEach(function (r) { models2[r[2]] = 1; });
    if (Object.keys(models2).length === 1) return { row: pickRow(pool2, bodyHint, driveHint, false), candidates: [] };
    var picked = pickRow(pool2, bodyHint, driveHint, true);
    if (picked) return { row: picked, candidates: [] };
    return { row: null, candidates: cands };
  }

  /* 查不到当年款时，逐年往回找最近的有匹配的旧款；结果带 fallbackYear（命中当年则为 null）。
   * 只往旧找、不往新找；变体对不上就跳过那一年继续往回。 */
  function lookupVehicleWithFallback(rows, year, make, model, bodyHint, driveHint) {
    var res = lookupVehicle(rows, year, make, model, bodyHint, driveHint);
    if (res.row || res.candidates.length || !year) { res.fallbackYear = null; return res; }
    var mk = key(make);
    var years = {};
    for (var i = 0; i < rows.length; i++) {
      if (rows[i][0] < year && key(rows[i][1]) === mk) years[rows[i][0]] = 1;
    }
    var ys = Object.keys(years).map(Number).sort(function (a, b) { return b - a; });
    for (var j = 0; j < ys.length; j++) {
      var r2 = lookupVehicle(rows, ys[j], make, model, bodyHint, driveHint);
      if (r2.row || r2.candidates.length) { r2.fallbackYear = ys[j]; return r2; }
    }
    res.fallbackYear = null;
    return res;
  }

  /* vPIC 的 Body Class / Drive Type 字符串 → HCMU 车型名提示 */
  function bodyHint(bodyStr) {
    var b = (bodyStr || '').toLowerCase();
    if (b.indexOf('sport utility') >= 0 || b.indexOf('suv') >= 0) return 'SUV';
    if (b.indexOf('sedan') >= 0) return '4D';
    if (b.indexOf('coupe') >= 0) return '2D';
    if (b.indexOf('hatchback') >= 0) return '5D';
    if (b.indexOf('wagon') >= 0) return 'WGN';
    if (b.indexOf('pickup') >= 0) return 'PU';
    if (b.indexOf('convertible') >= 0) return 'CONV';
    if (b.indexOf('van') >= 0) return 'VAN';
    return null;
  }
  function driveHint(driveStr) {
    var d = (driveStr || '').toLowerCase();
    if (d.indexOf('all-wheel') >= 0 || d.indexOf('awd') >= 0) return 'AWD';
    if (d.indexOf('four-wheel') >= 0 || d.indexOf('4wd') >= 0 || d.indexOf('4x4') >= 0) return '4WD';
    if (d.indexOf('front-wheel') >= 0 || d.indexOf('fwd') >= 0) return 'FWD';
    if (d.indexOf('rear-wheel') >= 0 || d.indexOf('rwd') >= 0) return 'RWD';
    return null;
  }

  function bandCode(v, isTheft) {
    if (v === null || v === undefined) return 'none';
    if (isTheft && v === 1) return 'floor';
    if (v < 81) return 'low';
    if (v <= 120) return 'mid';
    return 'high';
  }

  function theftFlag(row) {
    if (!row) return null;
    var mk = key(row[1]);
    var mtoks = norm(row[2]);
    for (var i = 0; i < QC_THEFT_TOP10.length; i++) {
      var t = QC_THEFT_TOP10[i];
      if (key(t.make) !== mk) continue;
      if (containsInOrder(norm(t.model), mtoks)) return t;
    }
    return null;
  }

  function bandForAge(age) {
    if (age === null || age === undefined || isNaN(age)) return null;
    if (age <= 20) return '16-20';
    if (age <= 24) return '21-24';
    if (age <= 29) return '25-29';
    if (age <= 44) return '30-44';
    return '45-64';
  }

  /* ---------- 评估模型（粗估；注释同 userscript 版） ---------- */
  function estimate(row, bandKey, sex, regionAvg) {
    var base = MARKET_STATS.avg_premium_by_coverage;
    var band = null;
    DRIVER_AGE_SEX.forEach(function (b) { if (b.band === bandKey) band = b; });
    if (!band) band = DRIVER_AGE_SEX[3];
    var bandPremium = sex === 'F' ? band.premium_f : band.premium_m;
    var missing = [];
    function idx(v, name) {
      if (v === null || v === undefined) { missing.push(name); return 100; }
      return v;
    }
    var collision = bandPremium * idx(row[5], 'collision') / 100;
    var comp = base.comprehensive * idx(row[6], 'comprehensive') / 100;
    var liability = base.liability * idx(row[7], 'dcpd') / 100;
    var regionRel = (regionAvg || REGION_PREMIUMS.province_avg) / REGION_PREMIUMS.province_avg;
    var total = (collision + comp + liability) * regionRel;
    return {
      collision: collision * regionRel, comprehensive: comp * regionRel, liability: liability * regionRel,
      total: total, low: total * 0.8, high: total * 1.2,
      missing: missing, theftFloor: row[8] === 1, band: band.band
    };
  }

  /* ---------- xlsm 解析（zip + XML，纯 JS） ---------- */
  function inflateRaw(u8) {
    var ds = new DecompressionStream('deflate-raw');
    var stream = new Blob([u8]).stream().pipeThrough(ds);
    return new Response(stream).arrayBuffer().then(function (ab) { return new Uint8Array(ab); });
  }

  function unzipAll(buf) {
    var dv = new DataView(buf);
    var u8 = new Uint8Array(buf);
    var eocd = -1;
    var start = Math.max(0, buf.byteLength - 22 - 65536);
    for (var i = buf.byteLength - 22; i >= start; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) return Promise.reject(new Error('zip'));
    var count = dv.getUint16(eocd + 10, true);
    var off = dv.getUint32(eocd + 16, true);
    var entries = [];
    for (var n = 0; n < count; n++) {
      if (dv.getUint32(off, true) !== 0x02014b50) break;
      var method = dv.getUint16(off + 10, true);
      var csize = dv.getUint32(off + 20, true);
      var nlen = dv.getUint16(off + 28, true);
      var elen = dv.getUint16(off + 30, true);
      var clen = dv.getUint16(off + 32, true);
      var lhofs = dv.getUint32(off + 42, true);
      var name = new TextDecoder().decode(u8.subarray(off + 46, off + 46 + nlen));
      var lnlen = dv.getUint16(lhofs + 26, true);
      var lelen = dv.getUint16(lhofs + 28, true);
      var dataStart = lhofs + 30 + lnlen + lelen;
      entries.push({ name: name, method: method, data: u8.subarray(dataStart, dataStart + csize) });
      off += 46 + nlen + elen + clen;
    }
    var out = {};
    var chain = Promise.resolve();
    entries.forEach(function (e) {
      chain = chain.then(function () {
        if (e.method === 0) { out[e.name] = e.data.slice(); return null; }
        if (e.method === 8) return inflateRaw(e.data).then(function (d) { out[e.name] = d; });
        return null;
      });
    });
    return chain.then(function () { return out; });
  }

  function decodeEntities(s) {
    return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, function (_, n) {
              return String.fromCharCode(parseInt(n, 10));
            });
  }

  function colIdx(ref) {
    var m = /^([A-Z]+)/.exec(ref || '');
    if (!m) return -1;
    var n = 0;
    for (var i = 0; i < m[1].length; i++) n = n * 26 + (m[1].charCodeAt(i) - 64);
    return n - 1;
  }

  function parseSharedStrings(xml) {
    var out = [];
    var parts = xml.split('<si>');
    parts.shift();
    var re = /<t[^>]*>([^<]*)<\/t>/g;
    parts.forEach(function (si) {
      var end = si.indexOf('</si>');
      var body = end >= 0 ? si.slice(0, end) : si;
      var text = '';
      var m;
      re.lastIndex = 0;
      while ((m = re.exec(body))) text += decodeEntities(m[1]);
      out.push(text);
    });
    return out;
  }

  function parseHCMU(files) {
    var dec = new TextDecoder();
    var shared = [];
    if (files['xl/sharedStrings.xml']) shared = parseSharedStrings(dec.decode(files['xl/sharedStrings.xml']));
    var wbXml = dec.decode(files['xl/workbook.xml']);
    var relsXml = dec.decode(files['xl/_rels/workbook.xml.rels']);
    var relmap = {};
    var relRe = /<Relationship[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g;
    var rm;
    while ((rm = relRe.exec(relsXml))) relmap[rm[1]] = rm[2];
    var sheets = [];
    var shRe = /<sheet[^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g;
    var sm;
    while ((sm = shRe.exec(wbXml))) {
      var target = relmap[sm[2]] || '';
      if (target.charAt(0) !== '/') target = 'xl/' + target.replace(/^\//, '');
      else target = target.slice(1);
      sheets.push({ name: sm[1], target: target });
    }
    var dataName = null;
    sheets.forEach(function (s) { if (s.name.indexOf('Model Years') >= 0) dataName = s.target; });
    if (!dataName) {
      var best = -1;
      sheets.forEach(function (s) {
        if (files[s.target] && files[s.target].length > best) { best = files[s.target].length; dataName = s.target; }
      });
    }
    var xml = dec.decode(files[dataName]);
    var rows = [];
    var rowChunks = xml.split('<row');
    rowChunks.shift();
    var cellRe = /<c\s+([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    rowChunks.forEach(function (chunk) {
      var cells = {};
      var cm;
      cellRe.lastIndex = 0;
      while ((cm = cellRe.exec(chunk))) {
        var attrs = cm[1];
        var refM = /r="([A-Z]+)\d+"/.exec(attrs);
        if (!refM) continue;
        var idx = colIdx(refM[1]);
        var inner = cm[2] || '';
        var vM = /<v>([^<]*)<\/v>/.exec(inner);
        if (!vM) continue;
        var tM = /t="(\w+)"/.exec(attrs);
        if (tM && tM[1] === 's') {
          var si = parseInt(vM[1], 10);
          cells[idx] = (si >= 0 && si < shared.length) ? shared[si] : '';
        } else {
          var f = parseFloat(vM[1]);
          cells[idx] = isNaN(f) ? vM[1] : f;
        }
      }
      var year = cells[14];
      var make = cells[8];
      if (typeof year !== 'number' || !make) return;
      function num(i) {
        var x = cells[i];
        return (typeof x === 'number') ? Math.round(x * 10) / 10 : null;
      }
      rows.push([Math.round(year), String(make).trim(), String(cells[10] || '').trim(),
                 String(cells[12] || '').trim(), String(cells[16] || '').trim(),
                 num(0), num(2), num(4), num(18)]);
    });
    return rows;
  }

  /* ---------- SPVM 蒙特利尔盗窃聚合（CSV 字段带引号，要去引号） ---------- */
  function aggregateSPVM(text) {
    var nl = text.indexOf('\n');
    var header = text.slice(0, nl).replace(/^\ufeff/, '').split(',');
    var iCat = header.indexOf('CATEGORIE');
    var iDate = header.indexOf('DATE');
    var iPdq = header.indexOf('PDQ');
    if (iCat < 0 || iDate < 0 || iPdq < 0) throw new Error('spvm-header');
    function unq(s) {
      s = (s || '').trim();
      if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') s = s.slice(1, -1);
      return s;
    }
    var years = {};
    var decYears = {};
    var pos = nl + 1;
    var len = text.length;
    while (pos < len) {
      var end = text.indexOf('\n', pos);
      if (end < 0) end = len;
      var line = text.slice(pos, end);
      pos = end + 1;
      if (line.indexOf('Vol de véhicule à moteur') < 0) continue;
      var f = line.split(',');
      if (unq(f[iCat]) !== 'Vol de véhicule à moteur') continue;
      var date = unq(f[iDate]);
      if (date.length < 7) continue;
      var y = parseInt(date.slice(0, 4), 10);
      if (!years[y]) years[y] = {};
      var pdq = unq(f[iPdq]);
      years[y][pdq] = (years[y][pdq] || 0) + 1;
      if (date.slice(5, 7) === '12') decYears[y] = 1;
    }
    var cur = new Date().getFullYear();
    var full = Object.keys(years).map(Number).filter(function (y) { return y < cur && decYears[y]; });
    var year = full.length ? Math.max.apply(null, full) : Math.max.apply(null, Object.keys(years).map(Number));
    var byPdq = years[year];
    var total = 0;
    Object.keys(byPdq).forEach(function (k) { total += byPdq[k]; });
    return { year: year, total: total, by_pdq: byPdq };
  }

  /* ---------- 存储与生成 ---------- */
  var DB_KEY = 'insEvalDB';
  var IBC_PAGE = 'https://www.ibc.ca/insurance-basics/auto/how-cars-measure-up';
  var IBC_FALLBACK = 'https://assets.ibc.ca/f/339220/x/719a45ef28/hcmu_e_2026.xlsm';
  var SPVM_CSV = 'https://donnees.montreal.ca/dataset/5829b5b0-ea6f-476f-be94-bc2b8797769a/resource/c6f482bf-bf0f-4960-8b2f-9982c211addd/download/actes-criminels.csv';
  var memDB = null;

  function saveDB(db) {
    memDB = db;
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      return new Promise(function (resolve) {
        try {
          chrome.storage.local.set({ insEvalDB: JSON.stringify(db) }, function () { resolve(loadDB()); });
        } catch (e) { resolve(Promise.resolve(db)); }
      });
    }
    return Promise.resolve(db);
  }
  function loadDB() {
    var storedP;
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      storedP = new Promise(function (resolve) {
        try {
          chrome.storage.local.get([DB_KEY], function (res) {
            var s = res && res[DB_KEY];
            if (!s) { resolve(memDB); return; }
            try { resolve(JSON.parse(s)); } catch (e) { resolve(memDB); }
          });
        } catch (e) { resolve(memDB); }
      });
    } else {
      storedP = Promise.resolve(memDB);
    }
    // 网页版：同源 eval-data.json 是评估库的发布渠道，比本地存档新就换上
    if (typeof fetch === 'undefined' || !/^https?:$/.test(window.location.protocol)) return storedP;
    return storedP.then(function (db) {
      return fetch('eval-data.json', { cache: 'no-cache' }).then(function (r) {
        return r.ok ? r.json() : null;
      }).then(function (pack) {
        if (!pack || !pack.vehicles || !pack.vehicles.length) return db;
        if (db && db.builtAt && pack.builtAt && new Date(pack.builtAt) <= new Date(db.builtAt)) return db;
        memDB = pack;
        try { chrome.storage.local.set({ insEvalDB: JSON.stringify(pack) }, function () {}); } catch (e) {}
        return pack;
      }).catch(function () { return db; });
    });
  }

  function buildDatabase(fetchFn, progress) {
    var f = fetchFn || (typeof fetch !== 'undefined' ? fetch : null);
    if (!f) return Promise.reject(new Error('http'));
    function getText(url) {
      return f(url).then(function (r) { if (!r.ok) throw new Error('http'); return r.text(); });
    }
    function getBuf(url) {
      return f(url).then(function (r) { if (!r.ok) throw new Error('http'); return r.arrayBuffer(); });
    }
    var db = { builtAt: new Date().toISOString(), vehicles: null, vehiclesEdition: 2026, montreal_theft: null };
    progress('ibcPage');
    return getText(IBC_PAGE).then(function (html) {
      var m = /https:\/\/assets\.ibc\.ca\/[^"']*hcmu_e_(\d+)\.xlsm/.exec(html || '');
      var url = m ? m[0] : IBC_FALLBACK;
      db.vehiclesEdition = m ? parseInt(m[1], 10) : 2026;
      progress('ibcDownload');
      return getBuf(url);
    }).then(function (ab) {
      progress('ibcParse');
      return unzipAll(ab);
    }).then(function (files) {
      var rows = parseHCMU(files);
      if (!rows.length) throw new Error('empty');
      db.vehicles = rows;
      progress('spvmDownload');
      return getText(SPVM_CSV);
    }).then(function (text) {
      try {
        db.montreal_theft = aggregateSPVM(text);
      } catch (e) {
        db.montreal_theft = null;
        progress('spvmFail');
      }
      progress('saving');
      return saveDB(db);
    }).then(function (saved) {
      if (!saved || !saved.vehicles || saved.vehicles.length !== db.vehicles.length) {
        throw new Error('verify');
      }
      return saved;
    });
  }

  var api = {
    BUILTIN_META: BUILTIN_META,
    DRIVER_AGE_SEX: DRIVER_AGE_SEX,
    REGION_PREMIUMS: REGION_PREMIUMS,
    QC_THEFT_TOP10: QC_THEFT_TOP10,
    MARKET_STATS: MARKET_STATS,
    lookupVehicle: lookupVehicle,
    lookupVehicleWithFallback: lookupVehicleWithFallback,
    bodyHint: bodyHint,
    driveHint: driveHint,
    bandCode: bandCode,
    theftFlag: theftFlag,
    bandForAge: bandForAge,
    estimate: estimate,
    unzipAll: unzipAll,
    parseHCMU: parseHCMU,
    aggregateSPVM: aggregateSPVM,
    buildDatabase: buildDatabase,
    saveDB: saveDB,
    loadDB: loadDB
  };
  global.QCInsDB = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
