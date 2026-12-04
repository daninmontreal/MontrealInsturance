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
    var err = byVar['Error Code'];
    if (err && err !== '0') return { ok: false, reason: 'vinfail' };
    if (!byVar['Make'] && !byVar['Model']) return { ok: false, reason: 'vinnotfound' };
    var info = {};
    FIELDS.forEach(function (pair) { info[pair[0]] = byVar[pair[1]] || ''; });
    // 产地拼上城市更好读
    if (byVar['Plant City'] && info.plant) info.plant = byVar['Plant City'] + ', ' + info.plant;
    return { ok: true, info: info };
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
      if (r.ok) r.vin = vin;
      return r;
    });
  }

  var api = {
    API: API,
    normalizeVin: normalizeVin,
    validateVin: validateVin,
    mapVpic: mapVpic,
    decodeVin: decodeVin,
    FIELDS: FIELDS
  };
  global.QCVin = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
