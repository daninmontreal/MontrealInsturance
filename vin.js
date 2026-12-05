'use strict';
/* VIN 解码 — 数据源：NHTSA vPIC 官方免费接口（无密钥）。
 * 解出车辆规格（年份/品牌/车型/配置/车身/发动机/变速箱/燃油/驱动/产地）；
 * 不含事故/理赔历史（那是 AutoPlus/Carfax，不公开）。 */
(function (global) {
  var API = 'https://vpic.nhtsa.dot.gov/api/vehicles/decodevin/';

  function normalizeVin(text) {
    return String(text || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  // VIN 为 17 位，不含 I/O/Q。返回错误代码（err_* 词条）或 null。
  function validateVin(vin) {
    if (!vin || vin.length !== 17) return 'vinlen';
    if (/[IOQ]/.test(vin)) return 'vinchars';
    return null;
  }

  var FIELDS = [
    ['year', 'Model Year'],
    ['make', 'Make'],
    ['model', 'Model'],
    ['trim', 'Trim'],
    ['series', 'Series'],
    ['body', 'Body Class'],
    ['doors', 'Doors'],
    ['engineCyl', 'Engine Number of Cylinders'],
    ['engineL', 'Displacement (L)'],
    ['engineHp', 'Engine Brake (hp) From'],
    ['fuel', 'Fuel Type - Primary'],
    ['transmission', 'Transmission Style'],
    ['transSpeeds', 'Transmission Speeds'],
    ['drive', 'Drive Type'],
    ['plant', 'Plant Country'],
    ['vehicleType', 'Vehicle Type']
  ];

  // vPIC 返回 Results 数组（Variable/Value 对）。Error Code 非 0 视为解码失败。reason 为 err_* 代码。
  function mapVpic(data) {
    if (!data || !Array.isArray(data.Results)) return { ok: false, reason: 'http' };
    var byVar = {};
    data.Results.forEach(function (r) { if (r.Value) byVar[r.Variable] = String(r.Value).trim(); });
    // 有品牌/车型就算解出东西（警告类错误码如 7「厂商未在美注册」也可能带部分数据）；
    // 两样都没有才算失败，reason 区分错误码失败与干净利落的查无此车。
    if (!byVar['Make'] && !byVar['Model']) {
      var err = byVar['Error Code'];
      return { ok: false, reason: (err && err !== '0') ? 'vinfail' : 'vinnotfound' };
    }
    var info = {};
    FIELDS.forEach(function (pair) { info[pair[0]] = byVar[pair[1]] || ''; });
    // 产地拼上城市更好读
    if (byVar['Plant City'] && info.plant) info.plant = byVar['Plant City'] + ', ' + info.plant;
    return { ok: true, info: info };
  }

  /* 本地结构解析（vPIC 查不到时的兜底）：第 10 位是年份码（30 年一轮，按"不超过明年"定轮次），
   * 前 3 位 WMI 是厂牌；车型只有 Tesla 能从第 4 位读出（3/S/X/Y），其他品牌留空手填。 */
  var YEAR_CODES = { A: 2010, B: 2011, C: 2012, D: 2013, E: 2014, F: 2015, G: 2016, H: 2017,
    J: 2018, K: 2019, L: 2020, M: 2021, N: 2022, P: 2023, R: 2024, S: 2025, T: 2026,
    V: 2027, W: 2028, X: 2029, Y: 2030,
    '1': 2001, '2': 2002, '3': 2003, '4': 2004, '5': 2005, '6': 2006, '7': 2007, '8': 2008, '9': 2009 };
  var WMI_MAKES = {
    '5YJ': 'Tesla', 'XP7': 'Tesla', '7SA': 'Tesla', 'LRW': 'Tesla',
    '1HG': 'Honda', '2HG': 'Honda', 'JHM': 'Honda', '5J6': 'Honda', '5FN': 'Honda', '3CZ': 'Honda',
    '19U': 'Acura', 'JH4': 'Acura', '5J8': 'Acura',
    '2T1': 'Toyota', '2T3': 'Toyota', '4T1': 'Toyota', '4T3': 'Toyota', 'JTD': 'Toyota',
    'JTE': 'Toyota', '5TD': 'Toyota', '5TF': 'Toyota', '3TM': 'Toyota',
    'JTH': 'Lexus', 'JTJ': 'Lexus', '2T2': 'Lexus',
    '1FA': 'Ford', '1FM': 'Ford', '1FT': 'Ford', '2FM': 'Ford', '3FA': 'Ford', '3FT': 'Ford',
    '5LM': 'Lincoln',
    '1G1': 'Chevrolet', '2G1': 'Chevrolet', '3G1': 'Chevrolet', 'KL1': 'Chevrolet',
    '1GT': 'GMC', '3GT': 'GMC', '1GK': 'GMC', '3GK': 'GMC',
    '1G4': 'Buick', '2G4': 'Buick', 'KL4': 'Buick',
    '1G6': 'Cadillac', '1GY': 'Cadillac', '3GY': 'Cadillac',
    '1C4': 'Jeep', '3C4': 'Jeep', '1C6': 'Ram', '3C6': 'Ram',
    '1C3': 'Chrysler', '2C3': 'Chrysler', '2B3': 'Dodge', '1B3': 'Dodge',
    '1N4': 'Nissan', '1N6': 'Nissan', '3N1': 'Nissan', '3N6': 'Nissan',
    'JN1': 'Nissan', 'JN6': 'Nissan', '5N1': 'Nissan',
    'JNK': 'Infiniti',
    'KMH': 'Hyundai', 'KM8': 'Hyundai', '5NM': 'Hyundai', '5NP': 'Hyundai',
    'KNA': 'Kia', 'KND': 'Kia', 'KNE': 'Kia', '5XX': 'Kia',
    'KMU': 'Genesis',
    'JF1': 'Subaru', 'JF2': 'Subaru', '4S3': 'Subaru', '4S4': 'Subaru',
    'JM1': 'Mazda', 'JM3': 'Mazda', '3MZ': 'Mazda',
    'JA3': 'Mitsubishi', 'JA4': 'Mitsubishi',
    '1VW': 'Volkswagen', '3VW': 'Volkswagen', 'WVW': 'Volkswagen', '1V2': 'Volkswagen', '3VV': 'Volkswagen',
    'WAU': 'Audi', 'WA1': 'Audi', 'TRU': 'Audi',
    'WBA': 'BMW', 'WBS': 'BMW', 'WBX': 'BMW', '5UX': 'BMW', '3MW': 'BMW', '5YM': 'BMW',
    'WDD': 'Mercedes-Benz', 'WDC': 'Mercedes-Benz', '4JG': 'Mercedes-Benz',
    'W1N': 'Mercedes-Benz', 'W1K': 'Mercedes-Benz',
    'WP0': 'Porsche', 'WP1': 'Porsche',
    'SAL': 'Land Rover', 'SAJ': 'Jaguar',
    'YV1': 'Volvo', 'YV4': 'Volvo',
    'WMW': 'Mini', 'ZAR': 'Alfa Romeo', 'ZAM': 'Maserati', '7FC': 'Rivian'
  };
  var TESLA_MODELS = { '3': 'Model 3', S: 'Model S', X: 'Model X', Y: 'Model Y' };
  function localDecode(vin) {
    var out = { year: '', make: '', model: '', body: '' };
    if (!vin || vin.length !== 17) return out;
    var y = YEAR_CODES[vin.charAt(9)];
    if (y) {
      var now = new Date().getFullYear();
      while (y > now + 1) y -= 30;
      while (y + 30 <= now + 1) y += 30;
      out.year = String(y);
    }
    out.make = WMI_MAKES[vin.slice(0, 3)] || '';
    if (out.make === 'Tesla') {
      out.model = TESLA_MODELS[vin.charAt(3)] || '';
      if (out.model === 'Model Y' || out.model === 'Model X') out.body = 'Sport Utility Vehicle (SUV)';
      else if (out.model) out.body = 'Sedan';
    }
    return out;
  }

  function codedError(code) { var e = new Error(code); e.code = code; return e; }
  function decodeVin(text, fetchFn) {
    var f = fetchFn || (typeof fetch !== 'undefined' ? fetch : null);
    if (!f) return Promise.reject(codedError('http'));
    var vin = normalizeVin(text);
    var bad = validateVin(vin);
    if (bad) return Promise.reject(codedError(bad));
    return f(API + encodeURIComponent(vin) + '?format=json').then(function (res) {
      if (!res.ok) throw codedError('http');
      return res.json();
    }).then(function (data) {
      var r = mapVpic(data);
      var local = localDecode(vin);
      if (r.ok) {
        var filled = false;
        ['year', 'make', 'model', 'body'].forEach(function (k) {
          if (!r.info[k] && local[k]) { r.info[k] = local[k]; filled = true; }
        });
        if (filled) r.localFallback = true;
        r.vin = vin;
        return r;
      }
      if (local.year || local.make) {
        var info = {};
        FIELDS.forEach(function (pair) { info[pair[0]] = ''; });
        info.year = local.year; info.make = local.make;
        info.model = local.model; info.body = local.body;
        return { ok: true, vin: vin, info: info, localFallback: true };
      }
      return r;
    });
  }

  var api = {
    API: API,
    normalizeVin: normalizeVin,
    validateVin: validateVin,
    mapVpic: mapVpic,
    localDecode: localDecode,
    decodeVin: decodeVin,
    FIELDS: FIELDS
  };
  global.QCVin = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
