/* 网页版垫片：在面板代码运行之前，先把 chrome.* 接口搭在浏览器原生能力上。
 * storage.local → localStorage，storage.session → sessionStorage，
 * tabs.create → 新标签页，runtime.getURL → 原样相对路径（同源文件）。
 * 所有数据只存在本机浏览器里，不经过任何服务器。 */
(function () {
  if (window.chrome && window.chrome.__qcWeb) return;
  function area(backing, prefix) {
    return {
      get: function (keys, cb) {
        var out = {};
        var list;
        if (keys == null) {
          list = [];
          for (var i = 0; i < backing.length; i++) {
            var k = backing.key(i);
            if (k && k.indexOf(prefix) === 0) list.push(k.slice(prefix.length));
          }
        } else {
          list = Array.isArray(keys) ? keys : [keys];
        }
        list.forEach(function (k) {
          try {
            var v = backing.getItem(prefix + k);
            if (v != null) out[k] = JSON.parse(v);
          } catch (e) {}
        });
        if (typeof cb === 'function') cb(out);
        return Promise.resolve(out);
      },
      set: function (obj, cb) {
        Object.keys(obj || {}).forEach(function (k) {
          try { backing.setItem(prefix + k, JSON.stringify(obj[k])); } catch (e) {}
        });
        if (typeof cb === 'function') cb();
        return Promise.resolve();
      },
      remove: function (keys, cb) {
        (Array.isArray(keys) ? keys : [keys]).forEach(function (k) {
          try { backing.removeItem(prefix + k); } catch (e) {}
        });
        if (typeof cb === 'function') cb();
        return Promise.resolve();
      }
    };
  }
  window.chrome = {
    __qcWeb: true,
    storage: {
      local: area(window.localStorage, 'qcweb.local.'),
      session: area(window.sessionStorage, 'qcweb.session.')
    },
    tabs: {
      create: function (opts) { if (opts && opts.url) window.open(opts.url, '_blank'); }
    },
    runtime: {
      getURL: function (p) { return p; },
      getManifest: function () { return { version: 'web' }; }
    }
  };
})();
