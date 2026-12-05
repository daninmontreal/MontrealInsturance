'use strict';
/* 全省名册查询 — 数据源：MAMH（市政事务部）公布的全省评估名册开放数据，
 * 每市镇一个 XML（目录 https://mamh.gouv.qc.ca/role/indexRole.csv，季度更新）。
 * 工作方式（2026-12-03 再重构）：名册库把各市 XML 建成索引行（每户一行，带
 * 城市列），全部并入一张按街道键排序的「全省单索引」存入 IndexedDB。查询
 * 先按街道键定位到表中的一小段、再对门牌，所以不需要先知道城市：地址带
 * 城市名就按城市过滤，不带也能查。唯一命中 → 按名册标准写法回填规范化
 * 地址；多命中/拼写近似 → 返回候选让用户点选；该市未建 → 提示先建立。
 * 索引含：建造年份、建筑面积、层数、户数、土地面积、matricule、土地/建筑/总估值。
 * 不含（全省数据统一抹除）：业主姓名、地块号（lot）—— 那两项仍需市镇名册门户。
 * 字段编码依官方《Répertoire des renseignements prescrits》v2.5 核对（2026-12-03）。 */
(function (global) {
  var INDEX_URL = 'https://mamh.gouv.qc.ca/role/indexRole.csv';

  function stripAccents(s) {
    return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '');
  }
  function codedError(code) { var e = new Error(code); e.code = code; return e; }

  /* ---------- 市镇目录 ---------- */
  function parseIndex(csvText) {
    var out = [];
    String(csvText || '').split(/\r?\n/).forEach(function (line) {
      var m = line.match(/^(\d{5}),(.*),(https?:\/\/[^,]+),/);
      if (m) out.push({ code: m[1], name: m[2].trim(), url: m[3].trim() });
    });
    return out;
  }
  function normName(s) {
    var n = stripAccents(String(s || '').toLowerCase()).replace(/[-–]/g, ' ');
    n = n.replace(/\bst\b/g, 'saint').replace(/\bste\b/g, 'sainte');
    n = n.replace(/^(ville de|municipalite de|municipality of|les|le|la)\s+/, '');
    return n.replace(/\s+/g, ' ').trim();
  }
  /* 区/旧市名 → 现市镇代码：合并市的区名常被写进地址的城市段（如 Saint-Hubert
   * 实际属 Longueuil），目录里没有这些名字；不映射就会「查无此市」，甚至被下面的
   * 前缀规则误配到同名前缀的别市（Saint-Hubert → Saint-Hubert-de-Rivière-du-Loup）。
   * 别名在精确匹配之后、前缀匹配之前查。键经 normName 归一化，两边一致。 */
  var CITY_ALIAS_SRC = {
    'Saint-Hubert': '58227', 'Greenfield Park': '58227', 'LeMoyne': '58227', 'Le Moyne': '58227',
    'Verdun': '66023', 'LaSalle': '66023', 'Lachine': '66023', 'Saint-Laurent': '66023',
    'Anjou': '66023', 'Saint-Léonard': '66023', 'Montréal-Nord': '66023', 'Pierrefonds': '66023',
    'Roxboro': '66023', 'Sainte-Geneviève': '66023', 'Pointe-aux-Trembles': '66023', 'Rivière-des-Prairies': '66023',
    'Chomedey': '65005', 'Sainte-Rose': '65005', 'Fabreville': '65005', 'Vimont': '65005',
    'Auteuil': '65005', 'Pont-Viau': '65005', 'Duvernay': '65005', 'Saint-François': '65005',
    'Sainte-Dorothée': '65005', 'Laval-Ouest': '65005', 'Laval-des-Rapides': '65005', 'Saint-Vincent-de-Paul': '65005',
    'Sainte-Foy': '23027', 'Sillery': '23027', 'Charlesbourg': '23027', 'Beauport': '23027',
    'Loretteville': '23027', 'Val-Bélair': '23027', 'Cap-Rouge': '23027', 'Vanier': '23027',
    'Neufchâtel': '23027', 'Lac-Saint-Charles': '23027', 'Saint-Émile': '23027',
    'Hull': '81017', 'Aylmer': '81017', 'Buckingham': '81017', 'Masson-Angers': '81017',
    'Jonquière': '94068', 'Chicoutimi': '94068', 'La Baie': '94068', 'Laterrière': '94068', 'Shipshaw': '94068',
    'Charny': '25213', 'Saint-Romuald': '25213', 'Saint-Jean-Chrysostome': '25213', 'Saint-Nicolas': '25213',
    'Saint-Rédempteur': '25213', 'Pintendre': '25213', 'Saint-Étienne-de-Lauzon': '25213',
    'Bromptonville': '43027', 'Deauville': '43027', 'Fleurimont': '43027', 'Lennoxville': '43027',
    'Rock Forest': '43027', "Saint-Élie-d'Orford": '43027', 'Ascot': '43027',
    'Cap-de-la-Madeleine': '37067', 'Pointe-du-Lac': '37067', 'Sainte-Marthe-du-Cap': '37067',
    'Saint-Louis-de-France': '37067', 'Trois-Rivières-Ouest': '37067',
    'La Plaine': '64008', 'Lachenaie': '64008',
    'Saint-Luc': '56083', 'Iberville': '56083', 'Saint-Athanase': '56083', "L'Acadie": '56083',
    'Saint-Antoine': '75017', 'Lafontaine': '75017', 'Bellefeuille': '75017',
    'Le Gardeur': '60013',
    'Saint-Bruno': '58037'
  };
  var CITY_ALIAS = {};
  Object.keys(CITY_ALIAS_SRC).forEach(function (k) { CITY_ALIAS[normName(k)] = CITY_ALIAS_SRC[k]; });
  function resolveMunicipality(index, cityHint) {
    var want = normName(cityHint);
    if (!want) return null;
    var i, e;
    for (i = 0; i < index.length; i++) {
      if (normName(index[i].name) === want) return index[i];
    }
    var aliasCode = CITY_ALIAS[want];
    if (aliasCode) {
      for (i = 0; i < index.length; i++) {
        if (index[i].code === aliasCode) return index[i];
      }
    }
    var partial = [];
    for (i = 0; i < index.length; i++) {
      e = normName(index[i].name);
      if (e.indexOf(want) === 0 || want.indexOf(e) === 0) partial.push(index[i]);
    }
    return partial.length === 1 ? partial[0] : null;
  }

  // 地址里逗号后的城市段（去掉邮编与 QC/Canada 等后缀）；没有城市名返回 ''
  function cityFromAddress(text) {
    var segs = String(text || '').split(',');
    for (var i = 1; i < segs.length; i++) {
      var c = segs[i]
        .replace(/\b[A-Za-z]\d[A-Za-z]\s?\d[A-Za-z]\d\b/g, '')
        .replace(/\b(QC|Québec|Quebec|Canada)\b/gi, '').replace(/\s+/g, ' ').trim();
      if (/^[A-Za-zÀ-ÿ'’ .-]{2,40}$/.test(c)) return c;
    }
    return '';
  }

  /* ---------- 单元定位与解析 ---------- */
  function field(block, code) {
    var m = block.match(new RegExp('<' + code + '>([^<]*)</' + code + '>'));
    return m ? m[1].trim() : '';
  }
  // 街道核心名的候选写法：XML 里是大写专名（不含 Rue/Avenue 等类型词），
  // 重音可能保留也可能拉平，连字符/空格两种都试。
  function streetVariants(street) {
    var P = global.QCProperty;
    var core = P ? P.streetSearchName(street) : String(street || '');
    core = core.replace(/\s+(ouest|est|nord|sud|o|e|n|s)$/i, ''); // 方位词在 XML 里是独立字段 RL0101Hx，不进街名
    var up = core.toUpperCase();
    var flat = stripAccents(up);
    var out = [];
    [up, flat].forEach(function (v) {
      [v, v.replace(/-/g, ' '), v.replace(/\s+/g, '-')].forEach(function (w) {
        if (w && out.indexOf(w) < 0) out.push(w);
      });
    });
    return out;
  }
  var GENERIC_FR = {
    RU: 'Rue', AV: 'Avenue', BO: 'Boulevard', CH: 'Chemin', PL: 'Place',
    RTE: 'Route', MON: 'Montée', RG: 'Rang', IMP: 'Impasse', CR: 'Croissant',
    AL: 'Allée', PROM: 'Promenade', TER: 'Terrasse', PARC: 'Parc',
    CER: 'Cercle', COURS: 'Cours', DR: 'Drive', SQ: 'Square'
  };
  var CARDINAL_FR = { E: 'Est', N: 'Nord', S: 'Sud', O: 'Ouest', NE: 'Nord-Est', NO: 'Nord-Ouest', SE: 'Sud-Est', SO: 'Sud-Ouest' };
  // 连接词代码（RL0101Fx「code de lien」）：按 Longueuil 全量数据归纳并核对法语语法
  // H 外来/专有名 d'（d'Anjou）· J de（de Madrid）· K 元音开头 de l'（de l'Église）·
  // L 阴性 de la（de la Providence）· M 复数 des（des Pins）· N 阳性 du（du Lac）
  var LINK_FR = { H: "d'", J: 'de', K: "de l'", L: 'de la', M: 'des', N: 'du' };
  var USE_LABEL = { '1000': 'Logement' };
  function titleCase(s) {
    return String(s || '').toLowerCase().replace(/(^|[\s\-'])(\S)/g, function (m, sep, ch) {
      return sep + ch.toUpperCase();
    });
  }
  function parseUnit(block) {
    if (!block) return null;
    var parts = [];
    ['RL0104A', 'RL0104B', 'RL0104C', 'RL0104D', 'RL0104E', 'RL0104F'].forEach(function (c) {
      var v = field(block, c);
      if (v) parts.push(v);
    });
    var gen = GENERIC_FR[field(block, 'RL0101Ex')] || '';
    var name = titleCase(field(block, 'RL0101Gx'));
    var link = LINK_FR[field(block, 'RL0101Fx')] || '';
    var card = CARDINAL_FR[field(block, 'RL0101Hx')] || '';
    return {
      year: field(block, 'RL0307A'),
      area: field(block, 'RL0308A'),
      floors: field(block, 'RL0306A'),
      units: field(block, 'RL0311A'),
      lot: field(block, 'RL0302A'),
      matricule: parts.join('-'),
      usage: USE_LABEL[field(block, 'RL0105A')] || '',
      category: '',
      suite: field(block, 'RL0101Ix'),
      streetName: (gen ? gen + ' ' : '') + (link ? link + (link.slice(-1) === "'" ? '' : ' ') : '') + name + (card ? ' ' + card : ''),
      valL: field(block, 'RL0402A'),
      valB: field(block, 'RL0403A'),
      valTotal: field(block, 'RL0404A'),
      valPrev: field(block, 'RL0405A'),
      source: 'mamh'
    };
  }

  /* ---------- 市镇目录（面板可注入 QCMuniData 的映射，免拉 CSV；会话内缓存） ---------- */
  var indexPromise = null;
  var directoryData = null;
  function setDirectory(list) { directoryData = list; }
  function getDirectory(f) {
    if (directoryData) return Promise.resolve(directoryData);
    if (!indexPromise) {
      if (!f) return Promise.reject(codedError('http'));
      indexPromise = f(INDEX_URL).then(function (res) {
        if (!res.ok) throw codedError('http');
        return res.text();
      }).then(function (text) { return parseIndex(text); });
      indexPromise.catch(function () { indexPromise = null; });
    }
    return indexPromise;
  }
  // 只定位城市（第二步「网站补全」判断是不是 Montréal 用），不碰索引
  function resolveMuniFor(addressText, fetchFn) {
    var city = cityFromAddress(addressText);
    if (!city) return Promise.resolve(null);
    var f = fetchFn || (typeof fetch !== 'undefined' ? fetch : null);
    return getDirectory(f).then(function (index) {
      var muni = resolveMunicipality(index, city);
      return muni ? { code: muni.code, name: muni.name } : null;
    }).catch(function () { return null; });
  }
  /* ---------- 本地索引（每户一行，竖线分隔，体积约为原 XML 的 1/12） ---------- */
  // 街道键：去掉连接词（de/du/des/de la/d'/à…）——名册 Gx 只有裸名（连接词在 Fx），
  // 而用户输入带连接词（Rue de Madrid）；两边都过这个函数才能对上（1635 Rue de Madrid 实测）
  var LINK_TOKENS = { DE: 1, DU: 1, DES: 1, LA: 1, LE: 1, LES: 1, AU: 1, AUX: 1, D: 1, L: 1, A: 1 };
  function indexKey(rawName) {
    var toks = stripAccents(String(rawName || '').toUpperCase())
      .replace(/[-'’.]/g, ' ').split(/\s+/)
      .filter(function (tk) { return tk && !LINK_TOKENS[tk]; });
    return toks.join(' ');
  }
  // 分块建索引（每 3000 户让出一次主线程，带进度回调），返回 Promise<string>
  function buildIndex(xml, code, onProgress) {
    if (typeof code === 'function') { onProgress = code; code = ''; }
    var text = String(xml || '');
    var lines = [];
    var pos = 0, count = 0;
    function step() {
      var until = count + 3000;
      while (count < until) {
        var start = text.indexOf('<RLUEx>', pos);
        if (start < 0) return lines.join('\n');
        var end = text.indexOf('</RLUEx>', start);
        if (end < 0) return lines.join('\n');
        var block = text.slice(start, end + 9);
        pos = end + 9;
        count++;
        var info = parseUnit(block);
        if (!info) continue;
        lines.push([
          field(block, 'RL0101Ax'), field(block, 'RL0101Bx'),
          indexKey(field(block, 'RL0101Gx')), info.suite,
          info.year, info.area, info.floors, info.units, info.lot,
          info.matricule, info.valL, info.valB, info.valTotal, info.valPrev,
          info.usage, info.streetName, code || ''
        ].join('|'));
      }
      if (onProgress) onProgress(count);
      return new Promise(function (res) { setTimeout(res, 0); }).then(step);
    }
    return Promise.resolve().then(step);
  }
  function infoFromLine(f) {
    return {
      civic: f[0], letter: f[1], muniCode: f[16] || '', skey: f[2] || '',
      year: f[4], area: f[5], floors: f[6], units: f[7], lot: f[8],
      matricule: f[9], usage: f[14], category: '', suite: f[3],
      streetName: f[15], valL: f[10], valB: f[11], valTotal: f[12], valPrev: f[13],
      source: 'mamh'
    };
  }
  // 整栋户数（离线索引版，替代已撤的 CKAN 前缀数行）：分户单元的 matricule 最后一段是
  // 单元序号，去掉它得到楼栋前缀；在命中街道的 span 内数同市、同前缀的行数。
  // 同栋单元都在同一条街的 span 里，扫描范围小；多入口/分期共用一栋的极少数情况会少数。
  function matriculeStem(m) {
    var s = String(m || '');
    var i = s.lastIndexOf('-');
    return i > 0 ? s.slice(0, i) : s;
  }
  function countBuildingUnits(prov, info) {
    if (!info || !info.suite || !info.matricule || !info.skey) return 0;
    var stem = matriculeStem(info.matricule);
    if (!stem || stem === info.matricule) return 0;
    var n = 0;
    for (var si = 0; si < prov.segs.length; si++) {
      var seg = prov.segs[si];
      var span = segRanges(seg)[info.skey];
      if (!span) continue;
      var lines = seg.text.slice(span[0], span[1]).split('\n');
      for (var i = 0; i < lines.length; i++) {
        var f = lines[i].split('|');
        if (f.length < 16 || f[16] !== info.muniCode || !f[9]) continue;
        if (matriculeStem(f[9]) === stem) n++;
      }
    }
    return n;
  }
  function lineMatches(f, keys, parsed) {
    if (keys.indexOf(f[2]) < 0 || f[0] !== String(parsed.number)) return false;
    if (parsed.letter && f[1] && f[1].toUpperCase() !== parsed.letter) return false;
    if (parsed.suite && f[3].toUpperCase() !== String(parsed.suite).toUpperCase()) return false;
    return true;
  }
  function queryKeys(parsed) {
    var keys = [];
    streetVariants(parsed.street).forEach(function (v) {
      var k = indexKey(v);
      if (k && keys.indexOf(k) < 0) keys.push(k);
    });
    return keys;
  }
  function levenshtein(a, b) {
    if (a === b) return 0;
    var la = a.length, lb = b.length;
    if (Math.abs(la - lb) > 3) return 99;
    var prev = [], cur = [], i, j;
    for (j = 0; j <= lb; j++) prev[j] = j;
    for (i = 1; i <= la; i++) {
      cur[0] = i;
      for (j = 1; j <= lb; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      var tmp = prev; prev = cur; cur = tmp;
    }
    return prev[lb];
  }
  // 地址不规范时的近似查找：先「街名近似 + 门牌相同」，再兜底「任意街道 + 门牌相同」，
  // 返回候选（最多 5 个）让用户确认后按名册的标准写法回填 —— 不静默改客户地址
  // 按名册的标准写法重组地址：门牌（+单元）+ 名册街名 + 官方城市名 + 用户原邮编
  function buildCanonical(info, addressText, muniName) {
    var s = (info.civic || '') + (info.letter || '');
    if (info.streetName) s = (s ? s + ' ' : '') + info.streetName;
    if (info.suite) s += ' app. ' + info.suite;
    s += ', ' + muniName;
    var postal = (String(addressText || '').match(/\b[A-Za-z]\d[A-Za-z]\s?\d[A-Za-z]\d\b/) || [''])[0].toUpperCase();
    if (postal) s += ' ' + postal;
    return s;
  }

  // 本地索引钩子（面板注入，IndexedDB 实现）：{ getIndex(code), putIndex(code, text) }
  // 没有钩子（测试/不支持的环境）时退回纯下载，和以前一样
  /* ---------- 全省索引（prov）：按街道键排序的索引文本，城市只是每行的一列。
   * 查询先按街道键定位到段中的一小段再对门牌，所以不需要先知道城市。
   * 存储按「段」拆开（每批存盘 = 一段）：旧实现把全省拼成一张 250 MB 大表，
   * 每存一批都要整表重排 + 整表重写，实测在 ~250 MB 处冻死（2026-12-03 两次卡在 600 城）；
   * 分段后存盘只写新段，查询逐段扫。 ---------- */
  var extStore = null;
  var provMemo = null; // {segs: [{text, ranges}], cities} 会话内缓存，避免每次查询重读
  function setStore(s) { extStore = s; }
  function primeProv(prov) {
    if (!prov) { provMemo = null; return; }
    var texts = prov.segments && prov.segments.length ? prov.segments : (prov.text ? [prov.text] : []);
    provMemo = texts.length ? {
      segs: texts.map(function (tx) { return { text: tx, ranges: null }; }),
      cities: prov.cities || {}
    } : null;
  }
  function provTextBytes(prov) {
    var n = 0;
    (prov.segs || []).forEach(function (s) { n += s.text ? s.text.length : 0; });
    return n;
  }
  function dropProvCache() { provMemo = null; }
  function loadProv() {
    if (provMemo) return Promise.resolve(provMemo);
    if (!extStore || !extStore.getProv) return Promise.resolve(null);
    return extStore.getProv().then(function (prov) {
      if (!prov) return null;
      primeProv(prov);
      return provMemo;
    }).catch(function () { return null; });
  }
  /* ---------- 邮编索引（postal）：RQA 官方地址库建的段，行格式
   * 邮编⇥门牌⇥街道⇥单元⇥城市代码，按邮编排序；查询 = 按邮编定位到段中
   * 该邮编的整段行，列出全部地址让用户点选（与名册索引分开存、分开导入）。 ---------- */
  var postalMemo = null; // {segs: [{text, ranges}]} ranges: 邮编 -> [起, 止) 字符偏移
  function primePostal(postal) {
    if (!postal) { postalMemo = null; return; }
    var texts = postal.segments && postal.segments.length ? postal.segments : (postal.text ? [postal.text] : []);
    postalMemo = texts.length ? {
      segs: texts.map(function (tx) { return { text: tx, ranges: null }; })
    } : null;
  }
  function dropPostalCache() { postalMemo = null; }
  function loadPostal() {
    if (postalMemo) return Promise.resolve(postalMemo);
    if (!extStore || !extStore.getPostal) return Promise.resolve(null);
    return extStore.getPostal().then(function (postal) {
      if (!postal) return null;
      primePostal(postal);
      return postalMemo;
    }).catch(function () { return null; });
  }
  function buildPostalRanges(text) {
    var ranges = {};
    var pos = 0, curKey = null, curStart = 0;
    var n = text.length;
    while (pos <= n) {
      var nl = text.indexOf('\n', pos);
      var end = nl < 0 ? n : nl;
      if (end > pos) {
        var tab = text.indexOf('\t', pos);
        var key = (tab >= 0 && tab < end) ? text.slice(pos, tab) : text.slice(pos, end);
        if (key !== curKey) {
          if (curKey !== null) ranges[curKey] = [curStart, pos];
          curKey = key;
          curStart = pos;
        }
      }
      if (nl < 0) break;
      pos = nl + 1;
    }
    if (curKey !== null) ranges[curKey] = [curStart, n];
    return ranges;
  }
  function segPostalRanges(seg) {
    if (!seg.ranges) seg.ranges = buildPostalRanges(seg.text);
    return seg.ranges;
  }
  function normPostalCode(s) {
    return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  }
  /* 按邮编查地址：返回 {ok, addresses: [{civic, street, unit, cityCode}]}（段内排序原样）；
   * 没导入邮编索引 → {ok:false, reason:'noindex'}；格式不对 → 'badpc'；查无 → 'notfound' */
  function lookupByPostal(pcRaw) {
    var pc = normPostalCode(pcRaw);
    if (!/^[A-Z]\d[A-Z]\d[A-Z]\d$/.test(pc)) return Promise.resolve({ ok: false, reason: 'badpc' });
    return loadPostal().then(function (postal) {
      if (!postal || !postal.segs.length) { qlog('[postal] 本地邮编索引为空 → noindex'); return { ok: false, reason: 'noindex' }; }
      var out = [];
      postal.segs.forEach(function (seg) {
        var span = segPostalRanges(seg)[pc];
        if (!span) return;
        seg.text.slice(span[0], span[1]).split('\n').forEach(function (ln) {
          if (!ln) return;
          var f = ln.split('\t');
          if (f.length < 5) return;
          out.push({ civic: f[1], street: f[2], unit: f[3] || '', cityCode: f[4] });
        });
      });
      qlog('[postal] ' + pc + ' → ' + out.length + ' 个地址');
      if (!out.length) return { ok: false, reason: 'notfound' };
      return { ok: true, postal: pc, addresses: out };
    });
  }
  function lineSortKey(line) {
    var f = line.split('|');
    var civic = parseInt(f[0], 10);
    return (f[2] || '') + '|' + (isNaN(civic) ? 0 : civic) + '|' + (f[16] || '');
  }
  function sortIndexText(text) {
    var lines = String(text || '').split('\n').filter(function (l) { return l.length > 10; });
    var decorated = lines.map(function (l) { return { k: lineSortKey(l), l: l }; });
    decorated.sort(function (a, b) { return a.k < b.k ? -1 : a.k > b.k ? 1 : 0; });
    return decorated.map(function (d) { return d.l; }).join('\n');
  }
  function removeCityLines(text, code) {
    if (!text) return '';
    return String(text).split('\n').filter(function (l) {
      return l.length > 10 && l.split('|')[16] !== code;
    }).join('\n');
  }
  // 批量版：一趟扫描删掉一组城市的旧行（存盘时用；逐市调用 removeCityLines
  // 在 200 MB 大表上要扫 200 趟、冻住面板近 10 分钟 — 2026-12-03 实测教训）
  function removeCitiesLines(text, codeSet) {
    if (!text) return '';
    return String(text).split('\n').filter(function (l) {
      return l.length > 10 && !codeSet[l.split('|')[16]];
    }).join('\n');
  }
  function mergeProvText(oldText, cityText, code) {
    var base = removeCityLines(oldText || '', code);
    return sortIndexText(base ? base + '\n' + cityText : cityText);
  }
  // 扫一遍排序后的大表，记录每个街道键的起止偏移（查询时只切那一小段）
  function buildStreetRanges(text) {
    var ranges = {};
    var pos = 0, curKey = null, curStart = 0;
    var n = text.length;
    while (pos <= n) {
      var nl = text.indexOf('\n', pos);
      var end = nl < 0 ? n : nl;
      if (end > pos) {
        var p1 = text.indexOf('|', pos);
        var p2 = p1 >= 0 ? text.indexOf('|', p1 + 1) : -1;
        var p3 = p2 >= 0 ? text.indexOf('|', p2 + 1) : -1;
        var key = (p2 >= 0 && p3 > p2) ? text.slice(p2 + 1, p3) : '';
        if (key !== curKey) {
          if (curKey !== null) ranges[curKey] = [curStart, pos];
          curKey = key;
          curStart = pos;
        }
      }
      if (nl < 0) break;
      pos = nl + 1;
    }
    if (curKey !== null) ranges[curKey] = [curStart, n];
    return ranges;
  }
  function segRanges(seg) {
    if (!seg.ranges) seg.ranges = buildStreetRanges(seg.text);
    return seg.ranges;
  }
  function provExact(prov, parsed, cityCode) {
    var keys = queryKeys(parsed);
    var out = [];
    for (var si = 0; si < prov.segs.length && out.length < 8; si++) {
      var seg = prov.segs[si];
      var ranges = segRanges(seg);
      for (var ki = 0; ki < keys.length && out.length < 8; ki++) {
        var span = ranges[keys[ki]];
        if (!span) continue;
        var lines = seg.text.slice(span[0], span[1]).split('\n');
        for (var i = 0; i < lines.length && out.length < 8; i++) {
          var f = lines[i].split('|');
          if (f.length < 16) continue;
          if (!lineMatches(f, keys, parsed)) continue;
          if (cityCode && f[16] !== cityCode) continue;
          out.push(infoFromLine(f));
        }
      }
    }
    return out;
  }
  function provFuzzy(prov, parsed, cityCode) {
    var qk = queryKeys(parsed)[0];
    if (!qk) return [];
    var out = [];
    for (var si = 0; si < prov.segs.length && out.length < 5; si++) {
      var seg = prov.segs[si];
      var ranges = segRanges(seg);
      var near = [];
      Object.keys(ranges).forEach(function (k) {
        var score = -1;
        if (k === qk) score = 0;
        else if (k.indexOf(qk) === 0 || qk.indexOf(k) === 0) score = 1;
        else {
          var d = levenshtein(k, qk);
          if (d <= (qk.length >= 8 ? 2 : 1)) score = 2 + d;
        }
        if (score >= 0) near.push({ key: k, score: score });
      });
      near.sort(function (a, b) { return a.score - b.score; });
      near.forEach(function (nk) {
        var span = ranges[nk.key];
        var lines = seg.text.slice(span[0], span[1]).split('\n');
        lines.forEach(function (ln) {
          if (out.length >= 5) return;
          var f = ln.split('|');
          if (f.length < 16) return;
          if (lineMatches(f, [nk.key], parsed) && (!cityCode || f[16] === cityCode)) out.push(infoFromLine(f));
        });
      });
    }
    if (!out.length && cityCode) {
      // 兜底：同市 + 同门牌（街名错得离谱时）——慢路径，逐段全扫
      for (var sj = 0; sj < prov.segs.length && out.length < 5; sj++) {
        var all = prov.segs[sj].text.split('\n');
        for (var i = 0; i < all.length && out.length < 5; i++) {
          var g = all[i].split('|');
          if (g.length < 16) continue;
          if (g[16] === cityCode && g[0] === String(parsed.number) &&
              (!parsed.suite || g[3].toUpperCase() === String(parsed.suite).toUpperCase())) {
            out.push(infoFromLine(g));
          }
        }
      }
    }
    return out;
  }
  // 索引包（手机导入用）包头解析：第一行 QCROLLPACK1、第二行 JSON 清单，之后是各市索引文本的 UTF-8 字节。
  // 入参是文件头部的字节（可能被截断——清单行没读全时返回 null，调用方加大读取量重试）。
  // 返回 {manifest, dataStart}，dataStart 是正文的字节偏移（按字节算，市名里的重音字符不影响）。
  function parsePackHeader(bytes) {
    if (!bytes || bytes.length < 12) return null;
    var i, i1 = -1, i2 = -1;
    for (i = 0; i < bytes.length; i++) { if (bytes[i] === 10) { i1 = i; break; } }
    if (i1 < 0) return null;
    var magic = new TextDecoder().decode(bytes.subarray(0, i1)).replace(/\r$/, '');
    if (magic !== 'QCROLLPACK1') return null;
    for (i = i1 + 1; i < bytes.length; i++) { if (bytes[i] === 10) { i2 = i; break; } }
    if (i2 < 0) return null;
    try {
      var manifest = JSON.parse(new TextDecoder().decode(bytes.subarray(i1 + 1, i2)));
      if (!manifest) return null;
      var nCities = (manifest.cities || []).length;
      var nPostal = (manifest.postal || []).length;
      if (!nCities && !nPostal) return null;
      return { manifest: manifest, dataStart: i2 + 1 };
    } catch (e) { return null; }
  }
  /* 诊断日志钩子（面板注入）：记录每次查询的解析/键/命中路径，供用户复制回传定位问题 */
  var logger = null;
  function qlog() {
    if (!logger) return;
    try { logger(Array.prototype.slice.call(arguments).join(' ')); } catch (e) {}
  }
  function setLogger(fn) { logger = fn || null; }
  /* 查询 = 只查本地全省索引（不分城市、不临时下载）：没有该市索引 → noindex 提示先建立；
   * 精确命中 → 带回名册标准地址（canonical）供回填规范化；未命中 → 近似候选 candidates */
  function lookupByProvince(addressText, fetchFn) {
    var f = fetchFn || (typeof fetch !== 'undefined' ? fetch : null);
    var P = global.QCProperty;
    var parsed = P && P.parseAddressInput(addressText);
    qlog('[lookup] 输入:', JSON.stringify(addressText));
    if (!parsed) { qlog('[lookup] 解析失败 → addrformat'); return Promise.reject(codedError('addrformat')); }
    qlog('[lookup] 解析:', JSON.stringify(parsed), '| 查询键:', JSON.stringify(queryKeys(parsed)));
    var city = cityFromAddress(addressText);
    return getDirectory(f).then(function (dir) {
      var byCode = {};
      dir.forEach(function (d) { byCode[d.code] = d.name; });
      var muni = city ? resolveMunicipality(dir, city) : null;
      qlog('[lookup] 城市段:', JSON.stringify(city || ''), '→', muni ? (muni.name + ' (' + muni.code + ')') : '(无)');
      if (city && !muni) { qlog('[lookup] 结果: mamhmuni'); return { ok: false, reason: 'mamhmuni' }; }
      return loadProv().then(function (prov) {
        var noIdx = { ok: false, reason: 'noindex', muni: muni ? muni.name : '', muniCode: muni ? muni.code : '' };
        if (!prov || !prov.segs || !prov.segs.length) { qlog('[lookup] 本地索引为空 → noindex'); return noIdx; }
        qlog('[lookup] 索引: ' + prov.segs.length + ' 段 · 约 ' + Math.round(provTextBytes(prov) / 104857.6) / 10 + ' MB · 已建城市 ' +
          (prov.cities ? Object.keys(prov.cities).length : 0) + ' 个' +
          (muni ? (' · 含 ' + muni.code + ': ' + !!(prov.cities && prov.cities[muni.code])) : ''));
        if (muni && !(prov.cities && prov.cities[muni.code])) { qlog('[lookup] 该市未建索引 → noindex'); return noIdx; }
        var cityCode = muni ? muni.code : null;
        // 「单元-门牌」写法（403-1188）：范围解析先行，落空再按单元解释（门牌=后数，单元=前数）
        var altParsed = (parsed.rangeEnd && !parsed.suite)
          ? { number: parsed.rangeEnd, rangeEnd: null, letter: parsed.letter, street: parsed.street, suite: String(parsed.number) }
          : null;
        var hits = provExact(prov, parsed, cityCode);
        qlog('[lookup] 精确命中:', hits.length);
        if (!hits.length && altParsed) { hits = provExact(prov, altParsed, cityCode); qlog('[lookup] 精确(单元解释)命中:', hits.length); }
        var wrap = function (info) {
          var name = byCode[info.muniCode] || (muni ? muni.name : '');
          var bu = countBuildingUnits(prov, info);
          if (bu > 1) info.buildingUnits = bu;
          return { info: info, muni: name, muniCode: info.muniCode, canonical: buildCanonical(info, addressText, name) };
        };
        if (hits.length === 1) {
          var w = wrap(hits[0]);
          qlog('[lookup] 结果: 命中 →', w.canonical);
          return { ok: true, info: w.info, muni: w.muni, muniCode: w.muniCode, canonical: w.canonical };
        }
        if (hits.length > 1) {
          qlog('[lookup] 结果: candidates ×' + hits.length);
          return { ok: false, reason: 'candidates', muni: muni ? muni.name : '', muniCode: cityCode || '', candidates: hits.map(wrap) };
        }
        var fz = provFuzzy(prov, parsed, cityCode);
        qlog('[lookup] 模糊候选:', fz.length);
        if (altParsed) {
          var fzAlt = provFuzzy(prov, altParsed, cityCode);
          qlog('[lookup] 模糊(单元解释)候选:', fzAlt.length);
          if (fzAlt.length) {
            // 单元解释更具体（门牌+单元都对上），排前面；范围解释的候选随后，去重后最多 5 个。
            // 否则全量索引下范围解释的「同市同门牌」兜底候选会把真候选挤掉。
            var seenK = {}, merged = [];
            fzAlt.concat(fz).forEach(function (inf) {
              var kk = inf.matricule + '|' + inf.civic + '|' + (inf.suite || '');
              if (seenK[kk]) return;
              seenK[kk] = 1;
              if (merged.length < 5) merged.push(inf);
            });
            fz = merged;
          }
        }
        if (fz.length) {
          qlog('[lookup] 结果: candidates ×' + fz.length);
          return { ok: false, reason: 'candidates', muni: muni ? muni.name : '', muniCode: cityCode || '', candidates: fz.map(wrap) };
        }
        qlog('[lookup] 结果: notfound');
        return { ok: false, reason: 'notfound', muni: muni ? muni.name : '', muniCode: cityCode || '' };
      });
    }).catch(function () {
      return { ok: false, reason: 'http' };
    });
  }


  var api = {
    INDEX_URL: INDEX_URL,
    parseIndex: parseIndex,
    resolveMunicipality: resolveMunicipality,
    cityFromAddress: cityFromAddress,
    parseUnit: parseUnit,
    lookupByProvince: lookupByProvince,
    setDirectory: setDirectory,
    setLogger: setLogger,
    resolveMuniFor: resolveMuniFor,
    setStore: setStore,
    primeProv: primeProv,
    dropProvCache: dropProvCache,
    primePostal: primePostal,
    dropPostalCache: dropPostalCache,
    lookupByPostal: lookupByPostal,
    normPostalCode: normPostalCode,
    buildIndex: buildIndex,
    mergeProvText: mergeProvText,
    removeCityLines: removeCityLines,
    removeCitiesLines: removeCitiesLines,
    sortIndexText: sortIndexText,
    buildStreetRanges: buildStreetRanges,
    buildCanonical: buildCanonical,
    parsePackHeader: parsePackHeader
  };
  global.QCMamh = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
