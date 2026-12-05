'use strict';
/* Evalweb（montreal.ca 名册）结果页解析。
 * 结果页是法语标签的结构化页面；这里提供两路解析：
 *  1) parseResultatPairs([{label, value}]) — 内容脚本从 dt/dd、表格行等结构里抽出的标签值对；
 *  2) parseResultatText(text) — 退路：按页面 innerText 逐行找标签。
 * 两路共用同一套标签匹配与数字清洗。 */
(function (global) {
  function normLabel(s) {
    return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
      .toLowerCase().replace(/['’]/g, "'").replace(/\s+/g, ' ').trim().replace(/:$/, '');
  }

  // "909 200 $" / "909200$" / "1 308 800 $" -> "909200"
  function parseMoney(s) {
    if (!s) return '';
    var m = String(s).replace(/ /g, ' ').match(/([\d][\d\s]*)\s*\$/);
    if (!m) return '';
    return m[1].replace(/\s/g, '');
  }

  // "542,8 m²" -> "542.8"
  function parseArea(s) {
    if (!s) return '';
    var m = String(s).replace(/ /g, ' ').match(/([\d][\d\s]*([.,]\d+)?)\s*m/);
    if (!m) return '';
    return m[1].replace(/\s/g, '').replace(',', '.');
  }

  function parseIntStr(s) {
    if (!s) return '';
    var m = String(s).match(/\d+/);
    return m ? m[0] : '';
  }

  // 标签别名（归一化后）→ 字段
  var LABELS = [
    ['lot', ['numero de lot']],
    ['matricule', ['numero de matricule']],
    ['compte', ['numero de compte foncier']],
    ['usage', ['utilisation predominante']],
    ['ownerAddress', ['adresse postale']],
    ['inscription', ["date d'inscription au role"]],
    ['terrainArea', ['superficie du terrain', 'superficie']],
    ['buildingArea', ["aire d'etages", 'superficie du batiment']],
    ['floors', ["nombre d'etages"]],
    ['year', ['annee de construction']],
    ['units', ['nombre de logements']],
    ['genre', ['genre de construction']],
    ['lien', ['lien physique']],
    ['valLand', ['valeur du terrain']],
    ['valBuilding', ['valeur du batiment']],
    ['valTotal', ["valeur de l'immeuble"]],
    ['valPrevTotal', ["valeur de l'immeuble au role anterieur", 'valeur au role anterieur']]
  ];

  function emptyResult() {
    return {
      owner: '', ownerAddress: '', lot: '', matricule: '', compte: '', usage: '',
      terrainArea: '', buildingArea: '', floors: '', year: '', units: '',
      genre: '', lien: '', valLand: '', valBuilding: '', valTotal: '', valPrevTotal: '',
      inscription: ''
    };
  }

  function assign(out, key, rawValue) {
    if (rawValue == null || out[key]) return;
    var v = String(rawValue).trim();
    if (!v || v === '-') return;
    switch (key) {
      case 'valLand': case 'valBuilding': case 'valTotal': case 'valPrevTotal':
        out[key] = parseMoney(v); break;
      case 'terrainArea': case 'buildingArea':
        out[key] = parseArea(v); break;
      case 'floors': case 'units': case 'year':
        out[key] = parseIntStr(v); break;
      default:
        out[key] = v.replace(/\s+/g, ' ');
    }
  }

  function matchLabel(label) {
    var n = normLabel(label);
    for (var i = 0; i < LABELS.length; i++) {
      if (LABELS[i][1].indexOf(n) >= 0) return LABELS[i][0];
    }
    return null;
  }

  function parseResultatPairs(pairs) {
    var out = emptyResult();
    (pairs || []).forEach(function (p) {
      var key = matchLabel(p.label);
      if (key) assign(out, key, p.value);
      // 业主：标签含 proprietaire 且值像人名，或标签就是 nom
      var nl = normLabel(p.label);
      if (!out.owner && (nl.indexOf('proprietaire') >= 0 || nl === 'nom') && p.value) {
        var v = String(p.value).trim();
        if (v && v !== '-') out.owner = v.replace(/\s+/g, ' ');
      }
    });
    return out;
  }

  var NAME_RE = /^[A-ZÀ-Ÿ][A-ZÀ-Ÿ' -]*,\s*[A-ZÀ-Ÿ][A-ZÀ-Ÿ' -]*$/;

  function parseResultatText(text) {
    var lines = String(text || '').split(/\n/).map(function (s) { return s.trim(); }).filter(Boolean);
    var pairs = [];
    var out = emptyResult();
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      // 形如 "Label : valeur" 同行，或 "Label" 独占一行、值在下一行
      var key = matchLabel(line);
      if (!key) {
        var colon = line.match(/^(.{3,60}?)\s*:\s*(.+)$/);
        if (colon) { key = matchLabel(colon[1]); if (key) pairs.push({ label: colon[1], value: colon[2] }); }
      } else if (i + 1 < lines.length) {
        pairs.push({ label: line, value: lines[i + 1] });
      }
      // 业主姓名：在 "propriétaire" 段落附近找 "姓, 名" 形态的行
      if (!out.owner && /propri[ée]taire/i.test(line)) {
        for (var j = i + 1; j < Math.min(i + 6, lines.length); j++) {
          if (NAME_RE.test(lines[j])) {
            out.owner = lines[j].replace(/\s+/g, ' ');
            // 紧接着的第二位业主
            if (j + 1 < lines.length && NAME_RE.test(lines[j + 1])) out.owner += ' / ' + lines[j + 1].replace(/\s+/g, ' ');
            break;
          }
          if (/adresse postale|statut/i.test(lines[j])) break;
        }
      }
    }
    var fromPairs = parseResultatPairs(pairs);
    Object.keys(fromPairs).forEach(function (k) { if (!out[k]) out[k] = fromPairs[k]; });
    return out;
  }

  var api = {
    parseResultatText: parseResultatText,
    parseResultatPairs: parseResultatPairs,
    parseMoney: parseMoney,
    parseArea: parseArea,
    normLabel: normLabel
  };
  global.QCEvalweb = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
