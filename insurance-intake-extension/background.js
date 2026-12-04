/* MV3 默认不让内容脚本读 chrome.storage.session（仅可信上下文），
 * 名册驱动（内容脚本）靠 session 里的 ewQuery 工作，必须先放行。 */
try {
  if (chrome.storage && chrome.storage.session && chrome.storage.session.setAccessLevel) {
    var _p = chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' });
    if (_p && _p.catch) _p.catch(function () {});
  }
} catch (e) {}
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((error) => console.error(error));
