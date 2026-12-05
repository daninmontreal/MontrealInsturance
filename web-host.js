/* 网页版宿主：案件快照的保存与恢复（面板本身不存案件，由宿主代劳，
 * 与油猴版同一套路）。快照只存本机浏览器 localStorage，关掉浏览器也在；
 * 驾照号不进快照（与录入助手的既定隐私规则一致）。 */
(function () {
  var INPUT_IDS = ['ccSurname', 'ccFirst', 'ccDob'];
  function snapshot() {
    var cards = window.QCPanelTest.serializeCards();
    (cards.drivers || []).forEach(function (rec) { delete rec.number; });
    var s = { cards: cards, inputs: {} };
    INPUT_IDS.forEach(function (id) {
      var el = document.getElementById(id);
      if (el) s.inputs[id] = el.value;
    });
    return s;
  }
  function save() {
    try { chrome.storage.local.set({ panelState: snapshot() }); } catch (e) {}
  }
  document.addEventListener('DOMContentLoaded', function () {
    setInterval(save, 1500);
    document.addEventListener('change', save, true);
    document.addEventListener('visibilitychange', function () { if (document.hidden) save(); });
    try {
      chrome.storage.local.get('panelState', function (res) {
        var s = res && res.panelState;
        if (!s) return;
        Object.keys(s.inputs || {}).forEach(function (id) {
          var el = document.getElementById(id);
          if (el && s.inputs[id]) el.value = s.inputs[id];
        });
        if (s.cards) window.QCPanelTest.restoreCards(s.cards);
        var lic = document.getElementById('licNum');
        if (lic && lic.value) lic.dispatchEvent(new Event('input'));
      });
    } catch (e) {}
  });
})();

/* 网页版专属：一键建立全省索引 —— 从同目录下载 qc-packs.zip（建包工具预建，
 * 与站点同源发布），流式导入本地库。用户只点一次，不用选区域、不用手动导文件。
 * （Dawa 2026-12-05 定：直接全省，先提供手动创建。） */
(function () {
  var L = {
    zh: { btn: '⬇ 一键建立全省索引（下载约 84 MB）', dl: '下载中 ', imp: '正在导入索引包…', done: '✅ 全省索引已建立', fail: '建立失败：' },
    fr: { btn: "⬇ Construire l'index provincial (téléchargement ≈ 84 Mo)", dl: 'Téléchargement ', imp: "Importation des paquets d'index…", done: '✅ Index provincial prêt', fail: 'Échec : ' },
    en: { btn: '⬇ Build the province index (download ≈ 84 MB)', dl: 'Downloading ', imp: 'Importing index packs…', done: '✅ Province index ready', fail: 'Failed: ' }
  };
  function lang() {
    try { return JSON.parse(localStorage.getItem('qcweb.local.uiLang') || '"en"'); } catch (e) { return 'en'; }
  }
  function t() { return L[lang()] || L.en; }
  function status(msg) {
    var el = document.getElementById('libBulkStatus');
    if (el) el.textContent = msg;
  }
  var busy = false;
  function build(btn) {
    if (busy) return;
    var T = window.QCPanelTest;
    if (!T || !T.importFileEach || !T.libImportPack) { status(t().fail + 'panel not ready'); return; }
    busy = true; btn.disabled = true;
    var chunks = [], got = 0, total = 0;
    function toImport() {
      status(t().imp);
      var file = new File(chunks, 'qc-packs.zip', { type: 'application/zip' });
      return T.importFileEach(file, function (pf) { return T.libImportPack(pf); });
    }
    fetch('qc-packs.zip').then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      total = parseInt(res.headers.get('Content-Length') || '0', 10) || 0;
      if (!res.body || !res.body.getReader) {
        return res.blob().then(function (b) { chunks = [b]; return toImport(); });
      }
      var reader = res.body.getReader();
      function pump() {
        return reader.read().then(function (r) {
          if (r.done) return toImport();
          chunks.push(r.value); got += r.value.length;
          if (total) status(t().dl + Math.round(got / total * 100) + '%');
          return pump();
        });
      }
      return pump();
    }).then(function () {
      status(t().done);
    }).catch(function (e) {
      status(t().fail + (e && e.message ? e.message : String(e)));
    }).then(function () {
      busy = false; btn.disabled = false;
    });
  }
  function inject() {
    var anchor = document.getElementById('libImportBtn');
    if (!anchor || document.getElementById('webBuildIdxBtn')) return !!anchor;
    var btn = document.createElement('button');
    btn.id = 'webBuildIdxBtn'; btn.type = 'button'; btn.className = 'btn primary';
    btn.style.marginLeft = '8px';
    btn.textContent = t().btn;
    btn.addEventListener('click', function () { build(btn); });
    anchor.insertAdjacentElement('afterend', btn);
    document.addEventListener('click', function (e) {
      if (e.target && e.target.hasAttribute && e.target.hasAttribute('data-lang-btn')) {
        setTimeout(function () { btn.textContent = t().btn; }, 80);
      }
    });
    return true;
  }
  var tries = 0;
  var iv = setInterval(function () {
    tries++;
    if (inject() || tries > 30) clearInterval(iv);
  }, 500);
})();
