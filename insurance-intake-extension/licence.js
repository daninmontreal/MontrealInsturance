/*
 * 保险录入助手 — 核心逻辑（魁省驾照号码解码/预测 + AAMVA 条码内容解析）
 * 纯函数，可在浏览器和 Node 测试中复用。
 *
 * 魁省驾照号结构（SAAQ 官方：姓首字母 + 12 位数字）：
 *   位置 1      : 姓的首字母
 *   位置 2-4    : 姓的辅音编码（Soundex 变体，见 surnameCode）
 *   位置 5      : 名首字母编码（见 firstNameDigit）
 *   位置 6-11   : 出生日期 JJMMAA（日/月/年各两位）
 *   位置 12-13  : 顺序号（无编码含义）
 * 验证样本（SAAQ 官方文件）：LAPOINTE, Anne-Marie, 1968-12-17 -> L1531-171268-08
 */
(function (global) {
  'use strict';

  function stripAccents(s) {
    return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '');
  }

  function lettersOnly(s) {
    return stripAccents(s).toUpperCase().replace(/[^A-Z]/g, '');
  }

  var SURNAME_DIGIT = {};
  'BFPV'.split('').forEach(function (c) { SURNAME_DIGIT[c] = '1'; });
  'CGKJQSXZ'.split('').forEach(function (c) { SURNAME_DIGIT[c] = '2'; });
  'DT'.split('').forEach(function (c) { SURNAME_DIGIT[c] = '3'; });
  'L'.split('').forEach(function (c) { SURNAME_DIGIT[c] = '4'; });
  'MN'.split('').forEach(function (c) { SURNAME_DIGIT[c] = '5'; });
  'R'.split('').forEach(function (c) { SURNAME_DIGIT[c] = '6'; });
  var SURNAME_DROPPED = 'AEIOUYHW';

  /* 姓的 3 位编码：去掉首字母后，删去 AEIOUYHW、删去连续重复字母，
   * 再按上表映射为数字，取前 3 位，不足右侧补 0。 */
  function surnameCode(surname) {
    var letters = lettersOnly(surname).slice(1);
    var kept = '';
    for (var i = 0; i < letters.length; i++) {
      var ch = letters[i];
      if (SURNAME_DROPPED.indexOf(ch) >= 0) continue;
      if (kept.length && kept[kept.length - 1] === ch) continue;
      kept += ch;
    }
    var out = '';
    for (var j = 0; j < kept.length && out.length < 3; j++) {
      out += SURNAME_DIGIT[kept[j]] || '';
    }
    while (out.length < 3) out += '0';
    return out;
  }

  var FIRSTNAME_DIGIT = {};
  'AB'.split('').forEach(function (c) { FIRSTNAME_DIGIT[c] = '1'; });
  'C'.split('').forEach(function (c) { FIRSTNAME_DIGIT[c] = '2'; });
  'DEF'.split('').forEach(function (c) { FIRSTNAME_DIGIT[c] = '3'; });
  'GHI'.split('').forEach(function (c) { FIRSTNAME_DIGIT[c] = '4'; });
  'JKL'.split('').forEach(function (c) { FIRSTNAME_DIGIT[c] = '5'; });
  'MNO'.split('').forEach(function (c) { FIRSTNAME_DIGIT[c] = '6'; });
  'PQR'.split('').forEach(function (c) { FIRSTNAME_DIGIT[c] = '7'; });
  'ST'.split('').forEach(function (c) { FIRSTNAME_DIGIT[c] = '8'; });
  'UVWXYZ'.split('').forEach(function (c) { FIRSTNAME_DIGIT[c] = '9'; });

  function firstNameDigit(firstName) {
    var letters = lettersOnly(firstName);
    if (!letters) return '';
    return FIRSTNAME_DIGIT[letters[0]] || '';
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  /* JJMMAA 六位 -> {y, m, d}；年份用滑动窗口：大于当前年份的两位 -> 19xx，否则 20xx */
  function parseDobDigits(six) {
    if (!/^\d{6}$/.test(six)) return null;
    var d = parseInt(six.slice(0, 2), 10);
    var m = parseInt(six.slice(2, 4), 10);
    var yy = parseInt(six.slice(4, 6), 10);
    var nowYy = new Date().getFullYear() % 100;
    var y = yy > nowYy ? 1900 + yy : 2000 + yy;
    if (m < 1 || m > 12 || d < 1 || d > 31) return null;
    var dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
    return { y: y, m: m, d: d };
  }

  function fmtDate(p) {
    if (!p) return '';
    return p.y + '-' + pad2(p.m) + '-' + pad2(p.d);
  }

  function ageOn(p, ref) {
    if (!p) return null;
    ref = ref || new Date();
    var age = ref.getFullYear() - p.y;
    var md = (ref.getMonth() + 1) * 100 + ref.getDate();
    if (md < p.m * 100 + p.d) age -= 1;
    return age;
  }

  function normalizeLicenceNumber(raw) {
    return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  function formatLicenceNumber(num) {
    var n = normalizeLicenceNumber(num);
    if (n.length !== 13) return n;
    return n.slice(0, 5) + '-' + n.slice(5, 11) + '-' + n.slice(11, 13);
  }

  /* 解码一个驾照号；返回 {ok, errors[], fields{...}} */
  function decodeLicenceNumber(raw) {
    var n = normalizeLicenceNumber(raw);
    var out = { ok: false, errors: [], number: n, formatted: formatLicenceNumber(n) };
    if (n.length !== 13) { out.errors.push('长度应为 13 位（1 字母 + 12 数字），现在 ' + n.length + ' 位'); return out; }
    if (!/^[A-Z]/.test(n)) { out.errors.push('第一位应为姓的首字母'); return out; }
    if (!/^\d{12}$/.test(n.slice(1))) { out.errors.push('后 12 位应全是数字'); return out; }
    var dob = parseDobDigits(n.slice(5, 11));
    if (!dob) { out.errors.push('中间 6 位不是合法出生日期（JJMMAA）'); return out; }
    out.ok = true;
    out.surnameInitial = n[0];
    out.surnameCode = n.slice(1, 4);
    out.firstNameDigit = n[4];
    out.dob = dob;
    out.dobStr = fmtDate(dob);
    out.age = ageOn(dob);
    out.serial = n.slice(11, 13);
    return out;
  }

  /* 由姓名 + 出生日期预测驾照号前 11 位（第 12-13 位顺序号无法预测） */
  function expectedPrefix(surname, firstName, dobParts) {
    var s = lettersOnly(surname);
    if (!s || !dobParts) return '';
    var digit = firstNameDigit(firstName);
    if (!digit) return '';
    return s[0] + surnameCode(surname) + digit +
      pad2(dobParts.d) + pad2(dobParts.m) + pad2(dobParts.y % 100);
  }

  /* 逐段核对：输入的号码 vs 姓名/生日预测值 */
  function crossCheck(rawNumber, surname, firstName, dobParts) {
    var dec = decodeLicenceNumber(rawNumber);
    var exp = expectedPrefix(surname, firstName, dobParts);
    var res = { decoded: dec, expected: exp, segments: [] };
    if (!dec.ok) { res.ok = false; return res; }
    if (!exp) { res.ok = null; return res; } // 资料不足，无法核对
    var n = dec.number;
    res.segments = [
      { label: '姓首字母', match: n[0] === exp[0], actual: n[0], expected: exp[0] },
      { label: '姓编码', match: n.slice(1, 4) === exp.slice(1, 4), actual: n.slice(1, 4), expected: exp.slice(1, 4) },
      { label: '名首字母编码', match: n[4] === exp[4], actual: n[4], expected: exp[4] },
      { label: '出生日期', match: n.slice(5, 11) === exp.slice(5, 11), actual: dec.dobStr, expected: fmtDate(dobParts) }
    ];
    res.ok = res.segments.every(function (s) { return s.match; });
    return res;
  }

  /* ---------- AAMVA 条码（PDF417）内容解析 ---------- */

  var EYE_COLOURS = {
    BLK: '黑色', BLU: '蓝色', BRO: '棕色', GRY: '灰色', GRN: '绿色',
    HAZ: '榛色', MAR: '栗色', PNK: '粉色', DIC: '异色'
  };

  /* 条码日期：加拿大用 YYYYMMDD，美国用 MMDDYYYY；两种都兼容 */
  function parseBarcodeDate(v) {
    var s = String(v || '').replace(/\D/g, '');
    if (s.length !== 8) return '';
    var y, m, d;
    if (/^(19|20)\d{2}/.test(s)) { y = +s.slice(0, 4); m = +s.slice(4, 6); d = +s.slice(6, 8); }
    else { m = +s.slice(0, 2); d = +s.slice(2, 4); y = +s.slice(4, 8); }
    if (m < 1 || m > 12 || d < 1 || d > 31) return '';
    var dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return '';
    return fmtDate({ y: y, m: m, d: d });
  }

  function formatPostal(v) {
    var s = String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (s.length > 6) s = s.slice(0, 6);
    return s.length === 6 ? s.slice(0, 3) + ' ' + s.slice(3) : s;
  }

  /* 解析 PDF417 解出的原始文本，提取 DL 子文件字段为有序列表 */
  function parseAAMVA(text) {
    if (!text) return null;
    var fields = {};
    var body = String(text);
    // 定位 DL 子文件：ANSI 头里有子文件目录（类型+偏移+长度）
    var dlBody = null;
    var ansiIdx = body.indexOf('ANSI ');
    if (ansiIdx >= 0) {
      var dirStart = ansiIdx + 5 + 6 + 2 + 2; // "ANSI " + IIN + 版本 + 司法区版本
      var count = parseInt(body.substr(dirStart, 2), 10);
      dirStart += 2;
      if (!isNaN(count)) {
        for (var i = 0; i < count; i++) {
          var type = body.substr(dirStart + i * 10, 2);
          var off = parseInt(body.substr(dirStart + i * 10 + 2, 4), 10);
          var len = parseInt(body.substr(dirStart + i * 10 + 6, 4), 10);
          if (type === 'DL' && !isNaN(off) && !isNaN(len)) { dlBody = body.substr(off, len); break; }
        }
      }
    }
    if (!dlBody) {
      // 兜底：从第一个字段标识开始截取
      var m = body.search(/D[A-Z]{2}/);
      dlBody = m >= 0 ? body.slice(m) : body;
    }
    // 子文件内容以类型标识 "DL" 开头（后面紧跟第一个字段），先剥掉
    if (dlBody && dlBody.slice(0, 2) === 'DL' && dlBody.charAt(2) === 'D') {
      dlBody = dlBody.slice(2);
    }
    var lines = dlBody.split(/\n|\r/);
    lines.forEach(function (line) {
      line = line.replace(/^\s+/, '');
      if (line.length > 3) fields[line.slice(0, 3)] = line.slice(3).trim();
    });
    if (!fields.DAQ && !fields.DCS && !fields.DAA) return null;

    var out = [];
    function push(label, value) { if (value) out.push({ label: label, value: value }); }

    var lastName = fields.DCS || '';
    var firstName = fields.DAC || '';
    if (!lastName && fields.DAA) {
      var parts = fields.DAA.split(',');
      lastName = (parts[0] || '').trim();
      firstName = (parts[1] || '').trim();
    }
    push('姓', lastName);
    push('名', firstName);
    if (fields.DAD) push('中间名', fields.DAD);
    if (fields.DAQ) push('驾照号', formatLicenceNumber(fields.DAQ));
    var dob = parseBarcodeDate(fields.DBB);
    push('出生日期', dob);
    if (fields.DBC) push('性别', (fields.DBC === '1' || fields.DBC === 'M') ? '男' : (fields.DBC === '2' || fields.DBC === 'F') ? '女' : fields.DBC);
    if (fields.DAG) push('地址', fields.DAG);
    if (fields.DAI) push('城市', fields.DAI);
    if (fields.DAJ) push('省份', fields.DAJ);
    if (fields.DAK) push('邮编', formatPostal(fields.DAK));
    if (fields.DCA) push('驾照等级', fields.DCA);
    if (fields.DAU) {
      var h = fields.DAU;
      var hm = h.match(/(\d+)\s*(CM|IN)/i);
      if (hm) push('身高', hm[2].toUpperCase() === 'CM' ? hm[1] + ' cm' : Math.round(parseInt(hm[1], 10) * 2.54) + ' cm (' + hm[1] + ' in)');
      else push('身高', h);
    }
    if (fields.DAY) push('眼睛颜色', EYE_COLOURS[fields.DAY.toUpperCase()] || fields.DAY);
    push('发证日期', parseBarcodeDate(fields.DBD));
    push('到期日期', parseBarcodeDate(fields.DBA));
    return { raw: fields, list: out, dob: dob };
  }

  /* ---------- 正面照片 OCR 文本解析 ---------- */

  var FRONT_STOPWORDS = ('PERMIS CONDUITE CONDUCTEUR QUEBEC CANADA SAAQ CLASSE CLASSES COND ' +
    'SEXE TAILLE YEUX NAISSANCE ADRESSE REFERENCE VALIDE EXPIRE PAIEMENT EXIGE CHAQUE ANNEE ' +
    'ANNIVERSAIRE SOCIETE ASSURANCE AUTOMOBILE PLUS DATE SIGNATURE').split(' ');

  function isStopword(w) { return FRONT_STOPWORDS.indexOf(w) >= 0; }

  /* 在 OCR 文本里找驾照号；找不到严格格式时，尝试修复数字位常见的 OCR 误读（O->0, I->1 等） */
  function findLicenceNumber(text) {
    var compact = String(text || '').toUpperCase().replace(/[^A-Z0-9]/g, ' ');
    var m = compact.match(/[A-Z]\d{4}\d{6}\d{2}/);
    if (m && decodeLicenceNumber(m[0]).ok) return m[0];
    var squashed = compact.replace(/ /g, '');
    var REPAIR = { O: '0', Q: '0', I: '1', L: '1', S: '5', B: '8', G: '6', Z: '2' };
    for (var i = 0; i + 13 <= squashed.length; i++) {
      var win = squashed.substr(i, 13);
      if (!/^[A-Z]/.test(win[0])) continue;
      var fixed = win[0];
      var bad = false;
      for (var j = 1; j < 13; j++) {
        var c = win[j];
        if (/\d/.test(c)) fixed += c;
        else if (REPAIR[c]) fixed += REPAIR[c];
        else { bad = true; break; }
      }
      if (!bad && decodeLicenceNumber(fixed).ok) return fixed;
    }
    return '';
  }

  var EYE_WORDS = { BLEU: '蓝色', BRUN: '棕色', VERT: '绿色', GRIS: '灰色', NOIR: '黑色', PERS: '蓝绿色', NOISETTE: '榛色' };

  /* 解析驾照正面 OCR 文本。以驾照号为锚：生日由号码解码（最可靠），
   * 姓名用号码里的姓名编码反查校验，地址用邮编定位。 */
  function parseLicenceFrontText(text) {
    var raw = String(text || '');
    var upper = stripAccents(raw).toUpperCase();
    var number = findLicenceNumber(upper);
    if (!number) return { ok: false, reason: 'noNumber' };
    var dec = decodeLicenceNumber(number);
    var out = [];
    var warnings = [];
    function push(label, value) { if (value) out.push({ label: label, value: value }); }

    push('驾照号', dec.formatted);
    push('出生日期', dec.dobStr);

    // 姓名：按号码编码反查
    var tokens = upper.match(/[A-Z]{2,}/g) || [];
    var surname = '', firstName = '';
    for (var i = 0; i < tokens.length; i++) {
      var t = tokens[i];
      if (isStopword(t)) continue;
      if (!surname && t[0] === dec.surnameInitial && surnameCode(t) === dec.surnameCode) { surname = t; continue; }
      if (surname && !firstName && t !== surname && firstNameDigit(t) === dec.firstNameDigit) { firstName = t; break; }
    }
    push('姓', surname);
    push('名', firstName);
    if (!surname) warnings.push('warnName');

    // 卡面日期：出生日期（核对）、到期（与生日月日相同）、发证（其余）
    var dates = [];
    var dm;
    var dateRe = /(19|20)\d{2}[-/](0[1-9]|1[0-2])[-/](0[1-9]|[12]\d|3[01])/g;
    while ((dm = dateRe.exec(upper)) !== null) {
      var ds = dm[0].replace(/\//g, '-');
      if (dates.indexOf(ds) < 0) dates.push(ds);
    }
    var others = dates.filter(function (d) { return d !== dec.dobStr; });
    var expiry = '', issue = '';
    others.forEach(function (d) {
      if (d.slice(5) === dec.dobStr.slice(5)) expiry = d; else issue = d;
    });
    if (expiry && issue && issue > expiry) { var tmp = expiry; expiry = issue; issue = tmp; }
    push('发证日期', issue);
    push('到期日期', expiry);

    // 地址：邮编定位城市行，向上找街道行。真实照片 OCR 常有噪声（竖线误读成 |、
    // 字段序号混入、邻栏碎字粘连），故先清洗再校验：宁可留空也不填垃圾。
    var lines = upper.split(/\n/).map(function (s) { return s.trim(); }).filter(Boolean);
    var postal = '', city = '', street = '', province = '';
    var postalRe = /[A-Z]\d[A-Z]\s?\d[A-Z]\d/;
    function cleanAddrLine(s) {
      // 去掉竖线类 OCR 噪声、纯符号碎块 token（如 "¥"、"$"）
      return String(s || '').replace(/[|¦]/g, ' ')
        .split(/\s+/)
        .filter(function (tok) { return !tok || /[A-Z0-9]/.test(tok) || tok === '#'; })
        .join(' ');
    }
    function cleanCityName(s) {
      // 城市名行首常粘上短碎块（照片边缘/水印读出的 "PO" 等）：剥掉行首
      // ≤2 字母且非法语地名冠词的 token（LA/DE/ST 等真实开头保留）
      var KEEP = { LA: 1, LE: 1, LES: 1, DE: 1, DES: 1, DU: 1, AU: 1, AUX: 1, SUR: 1, SOUS: 1, ST: 1, STE: 1, SAINT: 1, SAINTE: 1 };
      var toks = String(s || '').split(/\s+/).filter(Boolean);
      while (toks.length > 1 && toks[0].length <= 2 && !KEEP[toks[0]] && !/\d/.test(toks[0])) toks.shift();
      return toks.join(' ');
    }
    function peelCityFromStreet(s) {
      // 街道行尾粘着城市名时剥出城市：仅当尾 token 是带连字符的纯字母词
      // （如 MONT-ROYAL、SAINT-JEROME），且剥后街道仍含类型词 + 至少一个名称 token
      var TYPE = /^(RUE|AVENUE|AVE|AV|BOULEVARD|BOUL|CHEMIN|CH|ROUTE|RTE|MONTEE|IMPASSE|PLACE|RANG|TERRASSE|CROISSANT|ALLEE)$/;
      var toks = s.split(/\s+/).filter(Boolean);
      if (toks.length < 4) return null;
      var tail = toks[toks.length - 1];
      if (tail.indexOf('-') < 0 || !/^[A-Z' .-]+$/.test(tail) || TYPE.test(tail)) return null;
      var ti = -1;
      for (var i = 1; i < toks.length - 1; i++) { if (TYPE.test(toks[i])) { ti = i; break; } }
      if (ti < 0 || toks.length - 1 < ti + 2) return null;
      return { street: toks.slice(0, toks.length - 1).join(' '), city: cleanCityName(tail) };
    }
    for (var li = 0; li < lines.length; li++) {
      var pm = lines[li].match(postalRe);
      if (!pm) continue;
      postal = pm[0].length === 6 ? pm[0].slice(0, 3) + ' ' + pm[0].slice(3) : pm[0];
      if (/\(\s*QC\s*\)/.test(lines[li])) province = 'QC';
      var cityCand = cleanCityName(cleanAddrLine(lines[li].replace(pm[0], '').replace(/\(\s*QC\s*\)/g, '').replace(/[(),:]/g, ' ')));
      // 城市名校验：只含字母/空格/连字符/撇号，且不能全是 ≤2 字母的碎词（OCR 垃圾）
      var cityToks = cityCand.split(/[\s-]+/).filter(Boolean);
      var cityOk = /^[A-Z' .-]+$/.test(cityCand) && cityToks.length > 0 &&
        !cityToks.every(function (w) { return w.length <= 2; });
      city = cityOk ? cityCand : '';
      // 街道/城市：从邮编行往上最多看 4 行。真实卡片有两种版式：城市与邮编同行
      // （QUEBEC (QC) G1K 8J6），或城市单独一行夹在街道与邮编之间
      // （XXXX av Johnson / MONT-ROYAL / (QC) H4P 1C3）—— 后者要先收城市行再继续找街道。
      var streetMain = '', suiteLine = '', cityAbove = '';
      for (var up = li - 1; up >= 0 && up >= li - 4 && !streetMain; up--) {
        var L2 = lines[up];
        if (/(19|20)\d{2}[-/](0[1-9]|1[0-2])[-/]/.test(L2)) break;
        if (/NAISSANCE|VALIDE|EXPIRE|REFERENCE/.test(L2)) break;
        if (number && L2.replace(/[^A-Z0-9]/g, '').indexOf(number) >= 0) break;
        if (surname && (L2 === surname || L2 === firstName)) break;
        var cl = cleanAddrLine(L2).replace(/^\d{1,2}\s+(?=\d)/, ''); // 剥字段序号（如地址行前的 "8"）
        // 字段号/噪点数字也可能挂到城市行前（如 "4 MONT-ROYAL"）：其后无数字、
        // 且去掉开头的 SAINT 后不含街道类型词时，它不是门牌号 —— 剥掉，按文字行处理
        var om = cl.match(/^(\d{1,2})\s+(.+)$/);
        if (om && !/\d/.test(om[2]) &&
            !/\b(RUE|AVENUE|AVE|AV|BOULEVARD|BOUL|CHEMIN|CH|ROUTE|RTE|MONTEE|IMPASSE|PLACE|RANG|TERRASSE|CROISSANT|ALLEE)\b/
              .test(om[2].replace(/^(SAINT|SAINTE|ST)[-\s]+/, ''))) {
          cl = om[2];
        }
        if (/^(APP|APT|SUITE|STE|UNITE|UNIT)\.?\s*#?\s*\d/.test(cl) || /^#\s*\d/.test(cl)) {
          if (!suiteLine) suiteLine = cl;
          continue;
        }
        var cm = null, cmDigits = 0, m2;
        var civicRe = /\d{1,6}[A-Z]?[,\s]\s*[A-Z]/g;
        while ((m2 = civicRe.exec(cl)) !== null) {
          var dlen = m2[0].match(/^\d+/)[0].length;
          // 门牌号至少 2 位：1 位数字多半是字段号/碎块（如城市行里的 "3"、"4"），不能当街道
          if (dlen >= 2 && dlen > cmDigits) { cm = m2; cmDigits = dlen; }
        }
        if (cm) { streetMain = cl.slice(cm.index).replace(/,$/, ''); break; }
        // 城市：整行无数字时整行就是候选；行首粘了带数字的碎块时
        // （如 ": 3 DM 4 MONT-ROYAL"），取行尾连续的纯字母 token 作候选
        if (!cityAbove) {
          var toksA = cl.split(/\s+/).filter(Boolean);
          var tailToks = [];
          for (var tix = toksA.length - 1; tix >= 0; tix--) {
            if (/^[A-Z' .-]+$/.test(toksA[tix])) tailToks.unshift(toksA[tix]);
            else break;
          }
          var tailStr = cleanCityName(tailToks.join(' '));
          var tt = tailStr.split(/[\s-]+/).filter(Boolean);
          var tailOk = tailStr && tt.length &&
            !tt.every(function (w) { return w.length <= 2; }) &&
            !/PERMIS|CONDUIRE|DATE|SEXE|TAILLE|YEUX|CLASSE|PAIEMENT|SIGNATURE/.test(tailStr) &&
            !(surname && tailToks.indexOf(surname) >= 0) &&
            !(firstName && tailToks.indexOf(firstName) >= 0);
          if (tailOk) { cityAbove = tailStr; continue; }
        }
        if (!/\d/.test(cl)) break;
        // 有数字但不是街道行：继续往上找
      }
      if (!city && cityAbove) city = cityAbove;
      street = [streetMain, suiteLine].filter(Boolean).join(', ');
      // 兜底一：街道有了、城市没有 — 城市名可能粘在街道行尾（OCR 把两行并成一行）
      if (street && !city) {
        var peeled = peelCityFromStreet(street);
        if (peeled) { street = peeled.street; city = peeled.city; }
      }
      // 兜底二：街道也没找到 — 街道和城市可能都粘在邮编行里（整段一行）
      if (!street) {
        var remnant = cleanAddrLine(lines[li].replace(pm[0], ' ').replace(/\(\s*QC\s*\)/g, ' '));
        var rm = null, rmD = 0, mm;
        var civicRe2 = /\d{1,6}[A-Z]?[,\s]\s*[A-Z]/g;
        while ((mm = civicRe2.exec(remnant)) !== null) {
          var dl = mm[0].match(/^\d+/)[0].length;
          if (dl >= 2 && dl > rmD) { rm = mm; rmD = dl; }
        }
        if (rm) {
          var s0 = remnant.slice(rm.index).replace(/,$/, '');
          var p0 = !city ? peelCityFromStreet(s0) : null;
          if (p0) { street = p0.street; city = p0.city; } else { street = s0; }
        }
      }
      break;
    }
    push('地址', street);
    push('城市', city);
    if (province) push('省份', province);
    push('邮编', postal);
    if (postal && (!street || !city)) warnings.push('warnAddress');

    // 性别 / 身高 / 眼睛
    var sexM = upper.match(/SEXE\s*:?\s*([MF])\b/);
    if (sexM) push('性别', sexM[1] === 'M' ? '男' : '女');
    var hM = upper.match(/TAILLE\s*\(?CM\)?\s*:?\s*(\d{3})/) || upper.match(/(\d{3})\s*CM\b/);
    if (hM) push('身高', hM[1] + ' cm');
    var eM = upper.match(/YEUX\s*:?\s*(BLEU|BRUN|VERT|GRIS|NOIR|PERS|NOISETTE)/);
    if (eM) push('眼睛颜色', EYE_WORDS[eM[1]] || eM[1]);

    // 等级：CLASSE 行的等级记号（超过 5 个多半是图例，跳过）
    var classTokens = [];
    lines.forEach(function (L3) {
      if (/CLASSE/.test(L3)) {
        var toks = L3.replace(/.*CLASSE\(?S?\)?\s*:?/, '').match(/\b(4A|4B|4C|6A|6B|6C|6D|6E|[123578])\b/g);
        if (toks) classTokens = toks;
      }
    });
    if (classTokens.length && classTokens.length <= 5) push('驾照等级', classTokens.join(' '));
    else if (classTokens.length > 5) warnings.push('warnClass');

    return { ok: true, list: out, number: dec.formatted, dob: dec.dobStr, warnings: warnings };
  }

  // 照片方向不对（竖着拍/倒着拍）时 Tesseract 读不出文字：按 0°→90°→270°→180°
  // 依次旋转重试，parseLicenceFrontText 成功即停（解析器以驾照号为锚，是可靠的成功判据）。
  // recognize(image) -> Promise<{data:{text}}> 或 Promise<string>；
  // imageForAngle(deg) -> 该方向待识别的图（可同步返回或 Promise）。
  // 全部方向都失败时返回 0° 的解析结果（错误提示与原来一致）。recognize 抛错则整体 reject。
  var OCR_ANGLES = [0, 90, 270, 180];
  function recognizeLicenceFront(recognize, imageForAngle) {
    var firstParsed = null, firstText = '';
    function attempt(i) {
      if (i >= OCR_ANGLES.length) return Promise.resolve({ parsed: firstParsed, angle: 0, text: firstText });
      return Promise.resolve()
        .then(function () { return imageForAngle(OCR_ANGLES[i]); })
        .then(function (img) { return recognize(img); })
        .then(function (res) {
          var text = typeof res === 'string' ? res : (res && res.data && res.data.text) || '';
          var parsed = parseLicenceFrontText(text);
          if (i === 0) { firstParsed = parsed; firstText = text; }
          if (parsed.ok) return { parsed: parsed, angle: OCR_ANGLES[i], text: text };
          return attempt(i + 1);
        });
    }
    return attempt(0);
  }

  var api = {
    surnameCode: surnameCode,
    firstNameDigit: firstNameDigit,
    decodeLicenceNumber: decodeLicenceNumber,
    expectedPrefix: expectedPrefix,
    crossCheck: crossCheck,
    parseAAMVA: parseAAMVA,
    parseLicenceFrontText: parseLicenceFrontText,
    recognizeLicenceFront: recognizeLicenceFront,
    OCR_ANGLES: OCR_ANGLES,
    findLicenceNumber: findLicenceNumber,
    formatLicenceNumber: formatLicenceNumber,
    parseDobDigits: parseDobDigits
  };
  global.QCLicence = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
