'use strict';
/* 名册站（montreal.ca/role-evaluation-fonciere）内容脚本。
 * 职责（v0.9.0 起改为表单提交驱动）：
 *  1) 面板点「一键查询」后把待查地址放在 chrome.storage.session（ewQuery）；
 *     本脚本在地址页填表+选街道后对官网表单调 requestSubmit（验证码由官网
 *     自己的提交流程现取），在列表页对结果行的真表单调 requestSubmit。
 *     不合成点击任何按钮/卡片（旧界面驱动已删；直连 POST 因验证码评分被退回）。
 *  2) 结果页（/resultat）出现时提取摘录，回传面板。 */
(function () {
  if (window.__qcEvalwebLoaded) return;
  window.__qcEvalwebLoaded = true;

  var BASE = '/role-evaluation-fonciere';
  var query = null;      // {number, street, streetToken, unit, ts}
  var extracted = false;

  function norm(s) {
    return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
      .toLowerCase().replace(/\s+/g, ' ').trim();
  }
  function nowFresh(ts) { return ts && (Date.now() - ts) < 10 * 60 * 1000; }
  // 把驱动进度写进 session 暂存，手机版外壳会显示在悬浮按钮上（真机排障用）
  var lastDriveState = '';
  function driveState(detail) {
    if (detail === lastDriveState) return;
    lastDriveState = detail;
    try { chrome.storage.session.set({ driveState: { detail: detail, ts: Date.now() } }); } catch (e) {}
  }
  /* ---------- 表单提交驱动（v0.9.0） ----------
   * 直连 POST 已被真机证明走不通：脚本自己 grecaptcha.execute 取到的 token
   * 被服务器退回（无真人交互痕迹，v3 评分不过）。能过的只有官网表单自己的
   * 提交流程（它在 submit 处理里现取 token）。所以这里不点任何按钮/卡片，
   * 只做两件确定性的事：
   *  1) 地址页：填门牌号、在街道框输入并点选建议项（v0.6.1 真机验证过），
   *     然后对表单调 requestSubmit() —— 官网自己的验证码包装会接管提交；
   *  2) 列表页：找到结果行里那个含 evalUnitId 的真表单，调它的 requestSubmit()
   *     （这正是结果卡片 onClick 内部做的事），不再合成点击卡片。
   * 结果页提取仍由 stepResultat 负责。 */
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function realClick(el) {
    if (!el) return;
    ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach(function (t) {
      try { el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window })); } catch (e) {}
    });
  }
  function setVal(el, val) {
    if (!el) return;
    try {
      var proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      var setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, val);
    } catch (e) { el.value = val; }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function typeVal(el, val) {
    setVal(el, val);
    ['keydown', 'keyup'].forEach(function (type) {
      el.dispatchEvent(new KeyboardEvent(type, { bubbles: true, key: val.slice(-1) || 'a' }));
    });
  }
  function inputForLabel(labelText) {
    var target = norm(labelText);
    var nodes = document.querySelectorAll('label, div, span');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var t = norm(el.textContent);
      if (t !== target && t.indexOf(target) !== 0) continue;
      if (el.htmlFor) { var byId = document.getElementById(el.htmlFor); if (byId) return byId; }
      var inp = el.querySelector ? el.querySelector('input') : null;
      if (inp) return inp;
      var parent = el.parentElement;
      if (parent) { inp = parent.querySelector('input'); if (inp) return inp; }
    }
    return null;
  }
  function findCivicInput() {
    return document.querySelector('input[name="civicNumber"]') ||
      inputForLabel('numéro civique') || inputForLabel("numéro d'immeuble") || inputForLabel('numero');
  }
  function findStreetInput() {
    return document.querySelector('input[name="streetNameCombobox"]') ||
      document.querySelector('input[role="combobox"]') || inputForLabel('nom de la rue');
  }
  function findSuiteInput() {
    return document.querySelector('input[name="suiteNumber"]') || inputForLabel('appartement');
  }
  function pickSuggestion(q) {
    var opts = document.querySelectorAll('[role="option"]');
    var want = q.officialNames && q.officialNames[0] ? norm(q.officialNames[0]) : '';
    var city = q.cityHint ? norm(q.cityHint) : '';
    var best = null, bestScore = -1;
    opts.forEach(function (o) {
      var t = norm(o.textContent);
      if (!t || t.length > 60) return;
      var score = -1;
      if (want && t === want) score = 3;
      else if (q.streetToken && t.indexOf(q.streetToken) >= 0) {
        score = 2;
        if (city && t.indexOf(city) >= 0) score = 3;
      }
      if (score > bestScore) { bestScore = score; best = o; }
    });
    if (best && bestScore >= 2) { realClick(best); return true; }
    return false;
  }

  var formTs = 0, formBusy = false;
  function stepForm2(q) {
    if (formBusy || formTs === q.ts) return;
    formTs = q.ts; formBusy = true;
    (async function () {
      try {
        driveState('Form: waiting…');
        var civic = null, street = null, suite = null;
        for (var i = 0; i < 24 && !(civic && street); i++) {
          civic = findCivicInput(); street = findStreetInput(); suite = findSuiteInput();
          if (!(civic && street)) await sleep(500);
        }
        if (!civic || !street) { driveState('Form failed: inputs not found'); return; }
        var form = (civic.closest && civic.closest('form')) || document.querySelector('form');
        setVal(civic, String(q.number) + (q.letter || ''));
        if (suite && q.unit) setVal(suite, q.unit);
        driveState('Form: picking street…');
        // 逐个试候选街道名：先打核心名，再打官方全名（带/不带市镇后缀），
        // 一个不出建议就换下一个，不要在第一个上死等（"Saint-Antoine O" 官网不认）
        var queries = [];
        function addQ(x) { x = String(x || '').trim(); if (x && queries.indexOf(x) < 0) queries.push(x); }
        addQ(q.streetQuery || q.street);
        (q.officialNames || []).forEach(addQ);
        if (q.streetToken) addQ(q.streetToken);
        var picked = false;
        for (var qi = 0; qi < queries.length && !picked; qi++) {
          if (qi > 0) await sleep(300);
          typeVal(street, queries[qi]);
          for (var j = 0; j < 12 && !picked; j++) {
            await sleep(400);
            picked = pickSuggestion(q);
          }
        }
        if (!picked) { driveState('Form failed: street not selected'); return; }
        await sleep(300);
        setVal(civic, String(q.number) + (q.letter || ''));
        if (suite && q.unit) setVal(suite, q.unit);
        driveState('Form: submitting…');
        if (form && form.requestSubmit) form.requestSubmit();
        else if (form) form.submit();
        else { driveState('Form failed: form not found'); return; }
        // 官网的验证码包装在无真人手势时可能不完成提交（真机 v0.9.0 验证）：
        // 3 秒后还停在本页，就明说请她点一下 Rechercher —— 点完列表/提取全自动。
        await sleep(3000);
        driveState('Filled ✓ — please tap Rechercher');
      } finally { formBusy = false; }
    })();
  }

  function resultatForms() {
    var out = [];
    document.querySelectorAll('form').forEach(function (f) {
      var action = f.getAttribute('action') || '';
      if (action.indexOf('/resultat') < 0) return;
      if (!f.querySelector('input[name="evalUnitId"]')) return;
      var text = '';
      var up = f;
      for (var i = 0; i < 6 && up; i++) {
        up = up.parentElement;
        if (!up) break;
        var t = String(up.textContent || '').replace(/\s+/g, ' ').trim();
        if (t.length > 30) { text = t; if (norm(t).indexOf('matricule') >= 0) break; }
      }
      out.push({ form: f, text: text });
    });
    return out;
  }
  function pickFormRow(rows, q) {
    var i, t;
    if (q.matricule) {
      var want = String(q.matricule).replace(/\D/g, '');
      for (i = 0; i < rows.length; i++) {
        if (String(rows[i].text).replace(/\D/g, '').indexOf(want) >= 0) return rows[i].form;
      }
    }
    for (i = 0; i < rows.length; i++) {
      t = norm(rows[i].text);
      if (t.indexOf(String(q.number)) >= 0 && (!q.streetToken || t.indexOf(q.streetToken) >= 0)) return rows[i].form;
    }
    return rows.length === 1 ? rows[0].form : null;
  }

  var listeTs = 0, listeBusy = false;
  function stepListe2(q) {
    if (listeBusy || listeTs === q.ts) return;
    listeBusy = true;
    (async function () {
      try {
        for (var i = 0; i < 24; i++) {
          var rows = resultatForms();
          if (rows.length) {
            var form = pickFormRow(rows, q);
            if (!form) { driveState('List failed: no matching row'); return; }
            listeTs = q.ts;
            driveState('List: opening result…');
            if (form.requestSubmit) form.requestSubmit(); else form.submit();
            return;
          }
          await sleep(500);
        }
        driveState('List failed: result form not found');
      } finally { listeBusy = false; }
    })();
  }

  /* ---------- 结果页提取 ---------- */
  function collectPairs(root) {
    var doc = root || document;
    var pairs = [];
    doc.querySelectorAll('dt').forEach(function (dt) {
      var dd = dt.nextElementSibling;
      if (dd && dd.tagName === 'DD') pairs.push({ label: dt.textContent, value: dd.textContent });
    });
    doc.querySelectorAll('tr').forEach(function (tr) {
      var cells = tr.querySelectorAll('th, td');
      if (cells.length === 2) pairs.push({ label: cells[0].textContent, value: cells[1].textContent });
    });
    return pairs;
  }
  function stepResultat() {
    if (extracted) return;
    var P = window.QCEvalweb;
    if (!P || !document.body) return;
    var fromPairs = P.parseResultatPairs(collectPairs());
    var fromText = P.parseResultatText(document.body.innerText || '');
    var data = {};
    Object.keys(fromText).forEach(function (k) { data[k] = fromPairs[k] || fromText[k]; });
    if (!data.matricule && !data.valTotal && !data.owner) return; // 还没渲染完，下一轮再试
    extracted = true;
    var propId = (query && query.propId) || '';
    try { chrome.runtime.sendMessage({ type: 'EVALWEB_RESULT', data: data, propId: propId }); } catch (e) {}
    try { chrome.storage.session.set({ ewResult: { data: data, ts: Date.now(), propId: propId } }); } catch (e) {}
    try { chrome.storage.session.remove('ewQuery'); } catch (e) {}
  }

  var announcedTs = 0;
  function route() {
    try { chrome.storage.session.set({ heartbeat: Date.now() }); } catch (e) {}
    var path = location.pathname;
    if (query && query.ts !== announcedTs) {
      announcedTs = query.ts;
      driveState('Address received: ' + query.number + ' ' + query.street);
    }
    if (path.indexOf('/resultat') >= 0) { stepResultat(); return; }
    if (path.indexOf('/liste') >= 0) {
      if (query && nowFresh(query.ts)) stepListe2(query);
      return;
    }
    if (/\/adresse\/?$/.test(path)) {
      if (query && nowFresh(query.ts)) stepForm2(query);
      return;
    }
    // 其余页面不做自动操作
  }

  function init() {
    try {
      chrome.storage.session.get('ewQuery', function (res) {
        if (res && res.ewQuery && nowFresh(res.ewQuery.ts)) query = res.ewQuery;
        route();
      });
    } catch (e) { route(); }
    // 轮询路由分发；每轮重读待查地址（同页新查询也要接管，不能只在 query 为空时读）
    setInterval(function () {
      try {
        chrome.storage.session.get('ewQuery', function (res) {
          var stored = (res && res.ewQuery && nowFresh(res.ewQuery.ts)) ? res.ewQuery : null;
          if (stored && (!query || stored.ts !== query.ts)) query = stored;
          if (!stored && extracted) query = null;
          route();
        });
      } catch (e) { route(); }
    }, 1200);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
