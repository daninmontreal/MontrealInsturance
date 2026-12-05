'use strict';
/* 房屋公开信息自动查询 — 数据源：Ville de Montréal「Unités d'évaluation foncière」
 * 开放数据（Données Québec CKAN datastore），覆盖蒙特利尔都会区（含 Mont-Royal 等合并市镇）。
 * 开放数据含：建造年份、建筑面积、层数、户数、土地面积、用途、评估号（matricule）。
 * 不含：评估金额、业主姓名（受《Règlement sur le rôle d'évaluation foncière》限制，
 * 只能在 Evalweb 名册站按地址查）— 那两项仍走面板上的「评估名册」按钮。
 */
(function (global) {
  var RESOURCE_ID = '2b9dfc3d-91d3-48de-b32c-a2a6d9417079'; // Montréal unités d'évaluation (CSV, datastore)
  var API = 'https://www.donneesquebec.ca/recherche/api/3/action/datastore_search_sql';

  function stripAccents(s) {
    return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '');
  }

  // 从地址输入里拆出门牌号 + 街道 + 单元号。支持 "XXXX av Johnson"、"762-766 Avenue Greene"，
  // 一整行地址 "XXXX av Johnson, Mont-Royal, H4P 1C3"（逗号后是城市/邮编，不参与街道匹配），
  // 以及公寓写法 "208 rue Saint-Antoine O, app. 1001" / "#1001"（单元号先整体抽出）。
  var SUITE_RE = /\b(?:app|appt|apt|suite|ste|unité|unite|bureau|unit)\.?\s*#?\s*(\d+[A-Za-z]?)\b/i;
  function parseAddressInput(text) {
    var full = String(text || '').trim();
    if (!full) return null;
    var suite = '';
    var sm = full.match(SUITE_RE) || full.match(/#\s*(\d+[A-Za-z]?)\b/);
    if (sm) { suite = sm[1].toUpperCase(); full = full.replace(sm[0], ' '); }
    var t = full.split(',')[0].trim();
    t = t.replace(/\b[A-Za-z]\d[A-Za-z]\s?\d[A-Za-z]\d\b/g, '').trim(); // 去掉行尾邮编
    if (!t) return null;
    var m = t.match(/^(\d+)\s*(?:-\s*(\d+))?\s*([A-Za-zÀ-ÿ])?\s+(.+)$/);
    if (!m) return null;
    return {
      number: parseInt(m[1], 10),
      rangeEnd: m[2] ? parseInt(m[2], 10) : null,
      letter: m[3] ? m[3].toUpperCase() : '',
      street: m[4].trim(),
      suite: suite
    };
  }

  var TYPE_WORDS = {
    rue: 1, avenue: 1, av: 1, ave: 1, boulevard: 1, boul: 1, chemin: 1, ch: 1,
    cote: 1, place: 1, pl: 1, montee: 1, rang: 1, route: 1, rte: 1, impasse: 1,
    croissant: 1, cr: 1, drive: 1, dr: 1, street: 1, allee: 1, promenade: 1,
    terrasse: 1, parc: 1, cercle: 1, cours: 1
  };
  var DIR_WORDS = { est: 1, ouest: 1, nord: 1, sud: 1 };

  // 街道核心词：去掉街道类型词/方向词，重音拉平；St-/Ste- 展开成 saint/sainte（名册里是全称）。
  function streetCoreTokens(street) {
    var norm = stripAccents(String(street || '').toLowerCase());
    norm = norm.replace(/\bst[.-]/g, 'saint ').replace(/\bste[.-]/g, 'sainte ');
    var raw = norm.split(/[^a-z0-9]+/).filter(Boolean);
    var out = [];
    raw.forEach(function (w) {
      if (w === 'st') { out.push('saint'); return; }
      if (w === 'ste') { out.push('sainte'); return; }
      if (TYPE_WORDS[w] || DIR_WORDS[w]) return;
      // 单字母方向缩写（O=Ouest, E=Est, N, S）单独成词时丢弃，名册里是全称
      if (raw.length > 1 && w.length === 1 && 'oens'.indexOf(w) >= 0) return;
      out.push(w);
    });
    return out;
  }

  // 名册站自动补全不认缩写（实测：输入 "av Johnson" → Aucune rue trouvée），
  // 它按街道全名索引。输入时去掉开头的类型词（av/avenue/rue/boul/chemin…）
  // 和随后的连接词（du/de/la…），只打核心名：Johnson、Saint-Denis、Mont-Royal —
  // 实测打 "Johnson" 能出 "Avenue Johnson (Mont-Royal)"。
  var TYPE_RE = /^(av|ave|avenue|r|rue|boul|boulevard|ch|chemin|rte|route|imp|impasse|pl|place|sq|cote|côte|cr|croissant|montee|montée|rang|allee|allée|promenade|terrasse|parc|cercle|cours|dr|drive|street|st)\.?\s+/i;
  var CONN_RE = /^(du|de|des|la|le|les|d['’]|l['’])\s*/i;
  function streetSearchName(street) {
    var s = String(street || '').trim();
    var out = s.replace(TYPE_RE, '');
    if (out && out !== s) {
      var prev = null;
      while (prev !== out) { prev = out; out = out.replace(CONN_RE, ''); }
    }
    out = out || s;
    // 尾部方向缩写展开成全称：官网街道索引只认全名
    // （实测输入 "Saint-Antoine O" → Aucune rue trouvée；"Saint-Antoine Ouest" 才有）
    var dtoks = out.split(/\s+/);
    if (dtoks.length > 1) {
      var lk = stripAccents(dtoks[dtoks.length - 1].toLowerCase()).replace(/\.$/, '');
      var full = { o: 'Ouest', e: 'Est', n: 'Nord', s: 'Sud' }[lk];
      if (full && dtoks[dtoks.length - 1].replace(/\.$/, '').length === 1) {
        dtoks[dtoks.length - 1] = full;
        out = dtoks.join(' ');
      }
    }
    return out;
  }

  // 名册站街名提交值必须是官方全名，如 "Avenue Johnson (Mont-Royal)"（自动补全接口的
  // streetNameOfficial）。开放数据 NOM_RUE 形如 "avenue Johnson  (MTR)"：小写类型词 +
  // 街道名 + 市镇代码。由此拼候选名：先带后缀、再不带后缀；没有开放数据时用输入的
  // 街道（类型缩写展开）+ 地址里逗号后的城市名兜底。驱动逐个试，命中结果列表为止。
  var GENERIC_PROPER = {
    avenue: 'Avenue', rue: 'Rue', boulevard: 'Boulevard', chemin: 'Chemin',
    route: 'Route', place: 'Place', cote: 'Côte', montee: 'Montée', rang: 'Rang',
    impasse: 'Impasse', croissant: 'Croissant', allee: 'Allée', promenade: 'Promenade',
    terrasse: 'Terrasse', parc: 'Parc', cercle: 'Cercle', cours: 'Cours',
    drive: 'Drive', street: 'Street', square: 'Square'
  };
  var GENERIC_ABBR = {
    av: 'Avenue', ave: 'Avenue', boul: 'Boulevard', ch: 'Chemin', rte: 'Route',
    pl: 'Place', imp: 'Impasse', cr: 'Croissant', dr: 'Drive', st: 'Street'
  };
  var MUNI_CODE = { MTR: 'Mont-Royal', MTL: 'Montréal' };
  function cleanCityHint(hint) {
    var c = String(hint || '').split(',')[0]
      .replace(/\b[A-Za-z]\d[A-Za-z]\s?\d[A-Za-z]\d\b/g, '')
      .replace(/\b(QC|Québec|Quebec|Canada)\b/gi, '').replace(/\s+/g, ' ').trim();
    return /^[A-Za-zÀ-ÿ'’ .-]{2,40}$/.test(c) ? c : '';
  }
  function officialNames(parsed, ckanStreetName, cityHint) {
    var out = [];
    function push(name) {
      name = String(name || '').replace(/\s+/g, ' ').trim();
      if (name && out.indexOf(name) < 0 && out.length < 3) out.push(name);
    }
    var city = cleanCityHint(cityHint);
    var m = String(ckanStreetName || '').match(/^(.+?)\s*\(([A-Za-z]+)\)\s*$/);
    if (m) {
      var parts = m[1].trim().split(/\s+/);
      var generic = GENERIC_PROPER[stripAccents(parts[0]).toLowerCase()] || parts[0];
      var rest = parts.slice(1).join(' ');
      var suffix = MUNI_CODE[m[2].toUpperCase()] || city;
      if (rest) {
        if (suffix) push(generic + ' ' + rest + ' (' + suffix + ')');
        push(generic + ' ' + rest);
      }
    }
    if (!out.length && parsed && parsed.street) {
      var toks = String(parsed.street).trim().split(/\s+/);
      var first = stripAccents(toks[0]).toLowerCase().replace(/\.$/, '');
      var gen = GENERIC_PROPER[first] || GENERIC_ABBR[first];
      var core = streetSearchName(parsed.street);
      if (gen && core) {
        if (city) push(gen + ' ' + core + ' (' + city + ')');
        push(gen + ' ' + core);
      }
    }
    return out;
  }

  // CIVIQUE_* 是文本列：用 CASE 守卫再转 int，避免非数字值让整条 SQL 报错。
  // 带单元号时再加 SUITE_DEBUT 精确匹配（公寓每户一条记录）。
  function buildSql(number, tokens, suite) {
    var conds = [
      'CASE WHEN "CIVIQUE_DEBUT" ~ \'^[0-9]+$\' THEN "CIVIQUE_DEBUT"::int ELSE -1 END <= ' + number,
      'CASE WHEN "CIVIQUE_FIN" ~ \'^[0-9]+$\' THEN "CIVIQUE_FIN"::int ELSE -1 END >= ' + number
    ];
    tokens.forEach(function (tok) {
      conds.push('"NOM_RUE" ILIKE \'%' + tok.replace(/'/g, "''") + '%\'');
    });
    if (suite) conds.push('"SUITE_DEBUT" = \'' + String(suite).replace(/'/g, "''") + '\'');
    return 'SELECT * FROM "' + RESOURCE_ID + '" WHERE ' + conds.join(' AND ') + ' LIMIT 200';
  }

  function inRange(rec, number) {
    var a = parseInt(rec.CIVIQUE_DEBUT, 10);
    var b = parseInt(rec.CIVIQUE_FIN, 10);
    if (isNaN(a) || isNaN(b)) return false;
    return number >= Math.min(a, b) && number <= Math.max(a, b);
  }

  // 多条命中时：带单元号 → 按 SUITE_DEBUT 精确挑该户；否则优先非 Condominium、无套间号的整栋记录。
  function pickRecord(records, number, suite) {
    var hits = (records || []).filter(function (r) { return inRange(r, number); });
    if (!hits.length) return { record: null, total: 0 };
    if (suite) {
      var bySuite = hits.filter(function (r) {
        return String(r.SUITE_DEBUT || '').trim().toUpperCase() === String(suite).toUpperCase();
      });
      if (bySuite.length) return { record: bySuite[0], total: hits.length };
      return { record: null, total: hits.length, suiteMiss: true };
    }
    var whole = hits.filter(function (r) {
      return r.CATEGORIE_UEF !== 'Condominium' && !r.SUITE_DEBUT;
    });
    return { record: whole.length ? whole[0] : hits[0], total: hits.length };
  }

  function mapRecord(rec) {
    if (!rec) return null;
    return {
      year: rec.ANNEE_CONSTRUCTION || '',
      area: rec.SUPERFICIE_BATIMENT || '',
      floors: rec.ETAGE_HORS_SOL || '',
      units: rec.NOMBRE_LOGEMENT || '',
      lot: rec.SUPERFICIE_TERRAIN || '',
      matricule: rec.MATRICULE83 || '',
      usage: rec.LIBELLE_UTILISATION || '',
      category: rec.CATEGORIE_UEF || '',
      suite: (rec.SUITE_DEBUT || '').trim(),
      streetName: (rec.NOM_RUE || '').replace(/\s+/g, ' ').trim()
    };
  }

  // 公寓大楼汇总：同一栋分契公寓（copropriété）的所有单元共用 matricule 前 5 段
  // （如 9940-67-6121-5-002-0480 → 前缀 9940-67-6121-5-002-）。按前缀分组计数，
  // 比按地址数准：同地址可能混着酒店/停车/另一栋楼，同一前缀就是同一个公寓楼盘。
  function matriculePrefix(mat) {
    var parts = String(mat || '').split('-');
    if (parts.length < 6) return '';
    return parts.slice(0, 5).join('-') + '-';
  }
  function buildBuildingSql(prefix) {
    return 'SELECT "LIBELLE_UTILISATION", count(*) AS n FROM "' + RESOURCE_ID +
      '" WHERE "MATRICULE83" LIKE \'' + String(prefix).replace(/'/g, "''") + '%\' GROUP BY "LIBELLE_UTILISATION"';
  }
  function summarizeBuilding(records) {
    var total = 0, dwellings = 0;
    (records || []).forEach(function (r) {
      var n = parseInt(r.n, 10) || 0;
      total += n;
      if (r.LIBELLE_UTILISATION === 'Logement') dwellings += n;
    });
    return total ? { total: total, dwellings: dwellings } : null;
  }

  // fetchFn 可注入（测试用）；默认用全局 fetch。错误用代码（err_* 词条）而非文字，便于三语显示。
  function codedError(code) { var e = new Error(code); e.code = code; return e; }
  function attemptLookup(p, f) {
    var tokens = streetCoreTokens(p.street);
    if (!tokens.length) return Promise.reject(codedError('nostreet'));
    var url = API + '?sql=' + encodeURIComponent(buildSql(p.number, tokens, p.suite));
    return f(url).then(function (res) {
      if (!res.ok) throw codedError('http');
      return res.json();
    }).then(function (data) {
      if (!data || !data.success) throw codedError('http');
      var records = (data.result && data.result.records) || [];
      var picked = pickRecord(records, p.number, p.suite);
      if (!picked.record) {
        return { ok: false, reason: picked.suiteMiss ? 'suitemiss' : 'notfound' };
      }
      var info = mapRecord(picked.record);
      var out = { ok: true, info: info, total: picked.total, suite: p.suite, number: p.number };
      // 公寓：再查一次同楼盘汇总（总单元数 / 住宅户数），失败不影响主结果
      var prefix = info.category === 'Condominium' ? matriculePrefix(info.matricule) : '';
      if (!prefix) return out;
      var bUrl = API + '?sql=' + encodeURIComponent(buildBuildingSql(prefix));
      return f(bUrl).then(function (res) { return res.ok ? res.json() : null; })
        .then(function (data) {
          if (data && data.success) info.building = summarizeBuilding((data.result && data.result.records) || []);
          return out;
        })
        .catch(function () { return out; });
    });
  }

  function lookupProperty(addressText, fetchFn) {
    var f = fetchFn || (typeof fetch !== 'undefined' ? fetch : null);
    if (!f) return Promise.reject(codedError('http'));
    var parsed = parseAddressInput(addressText);
    if (!parsed) return Promise.reject(codedError('addrformat'));
    // 「单元-门牌」写法：403-1188 = 1188 号 403 室（加拿大邮政标准格式，租客常这样写）。
    // 带横杠的数字对先按单元在前试，落空再按原样（门牌/范围）试
    var candidates = [];
    if (parsed.rangeEnd && !parsed.suite) {
      candidates.push({ number: parsed.rangeEnd, rangeEnd: null, letter: parsed.letter, street: parsed.street, suite: String(parsed.number) });
    }
    candidates.push(parsed);
    var first = attemptLookup(candidates[0], f);
    if (candidates.length === 1) return first;
    return first.then(function (r) {
      if (r.ok) return r;
      return attemptLookup(candidates[1], f);
    });
  }

  var api = {
    RESOURCE_ID: RESOURCE_ID,
    parseAddressInput: parseAddressInput,
    streetCoreTokens: streetCoreTokens,
    streetSearchName: streetSearchName,
    officialNames: officialNames,
    buildSql: buildSql,
    pickRecord: pickRecord,
    mapRecord: mapRecord,
    matriculePrefix: matriculePrefix,
    buildBuildingSql: buildBuildingSql,
    summarizeBuilding: summarizeBuilding,
    lookupProperty: lookupProperty
  };
  global.QCProperty = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
