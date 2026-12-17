/* Import adaptation runs without executing source scripts or making network requests. */
var NoriParserImport = (function () {
  function native(operation, args) {
    var result = JSON.parse(__native(JSON.stringify({operation: operation, arguments: args})));
    if (result.error) throw new Error(result.error);
    return result.value;
  }
  function string(value, fallback) { return typeof value === 'string' ? value : (fallback || ''); }
  function url(value, base, forceHTTPS, appendPath) {
    return native('url', {value: value, base: base || null, forceHTTPS: !!forceHTTPS, appendPath: appendPath || null});
  }
  function digest(value) { return native('digest', {value: value}); }

  // Optional import API. No new host call is made by normalize or loginMetadata.
  function webURL(value) {
    var text = string(value).trim();
    return text ? native('webURL', {value: text}) : null;
  }
  function staticPageURL(raw) {
    if (raw.sourceUrl != null && typeof raw.sourceUrl !== 'string') return null;
    if (string(raw.sourceUrl).trim()) return webURL(raw.sourceUrl);
    var sort = string(raw.sortUrl).trim();
    if (!sort || /<js>|^@js:/i.test(sort)) return null;
    var entries;
    if (sort.startsWith('[')) {
      try { entries = JSON.parse(sort); } catch (_) { return null; }
    } else {
      entries = sort.split(/&&|[\r\n\u0085\u2028\u2029]/);
    }
    for (var entry of entries) {
      var candidate = typeof entry === 'string' ? entry : string(entry && entry.url);
      if (/<js>|@js:/i.test(candidate)) continue;
      var parts = candidate.split('::');
      if (parts.length > 2) continue;
      var page = webURL(parts[parts.length - 1]);
      if (page) return page;
    }
    return null;
  }
  function classify(document) {
    var items = Array.isArray(document) ? document : [document];
    var unsupported = ['replaceRule', 'httpTTS', 'theme', 'readConfig', 'dictRule', 'replacement',
      'speakUrl', 'themeName', 'textSize', 'dictName', 'ttsUrl'];
    var kind = null, keys = new Set(), entries = [];
    for (var raw of items) {
      var fields = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
      if (unsupported.some(function (key) { return key in fields; })) {
        return {error: '随阅暂不支持此类规则，仅支持导入书源与网页订阅'};
      }
      var book = 'bookSourceName' in fields || 'bookSourceUrl' in fields;
      var web = 'sourceName' in fields || 'sourceUrl' in fields || 'sortUrl' in fields;
      if ((book && web) || (book && kind === 'page') || (web && kind === 'source')
          || fields.format === 'nori-source' || fields.format === 'nori-collection') {
        return {error: '文件包含多种资源，请分开导入。'};
      }
      if (book) {
        kind = 'source';
        var key = string(fields.bookSourceUrl), name = string(fields.bookSourceName);
        if (key.trim() && name.trim()) {
          if (keys.has(key)) entries.push({skip: {name: name, reason: '重复书源'}});
          else {
            keys.add(key);
            entries.push({source: {}});
          }
          continue;
        }
      } else if (web) {
        kind = 'page';
        var title = string(fields.sourceName).trim(), address = staticPageURL(fields);
        if (title && address) {
          var js = fields.enableJs;
          entries.push({page: {name: title, url: address, group: string(fields.sourceGroup).trim() || null,
            icon: webURL(fields.sourceIcon), enableJS: js !== false && js !== 0 && string(js).trim().toLowerCase() !== 'false'}});
          continue;
        }
      }
      entries.push({skip: {name: '未识别', reason: '缺少名称或有效入口'}});
    }
    return {entries: entries};
  }
  function pageMetadata() {
    var title = native('htmlFirst', {selector: 'title'});
    var icon = native('htmlFirst', {selector: 'link[rel*=icon][href]', attribute: 'href'});
    return {title: string(title).trim(), icon: string(icon).trim() || '/favicon.ico'};
  }
  function localVersion(raw) {
    for (var field of ['jsLib', 'loginUrl']) {
      var match = string(raw[field]).match(/localVersion\s*=\s*["'][^"']+["']/);
      if (match) {
        var version = match[0].split(/["']/)[1];
        if (version) return version;
      }
    }
    return null;
  }
  function isShushanV6(raw) {
    var version = localVersion(raw);
    if (version && /^[+-]?\d+$/.test(version.split('.')[0])) return Number(version.split('.')[0]) >= 6;
    return string(raw.bookUrlPattern).includes('/api/detail') || string(raw.searchUrl).includes('/api/search')
      || string(raw.header).includes('buildHeaders') || string(raw.jsLib).includes('function getHosts');
  }
  function loginMetadata(entry, base) {
    var raw = entry.raw, out = {}, loginUI = null;
    var ui = raw.loginUi == null ? raw.loginUI : raw.loginUi;
    if (typeof ui === 'string') {
      var trimmed = ui.trim();
      if (trimmed && trimmed !== '[]') loginUI = trimmed;
    } else if (Array.isArray(ui) && ui.length && ui.every(function (item) { return item && typeof item === 'object' && !Array.isArray(item); })) {
      loginUI = entry.loginUI;
    }
    var original = string(raw.loginUrl), login = original.trim();
    if (login) {
      var options = null;
      if (login.startsWith('{')) {
        try { var parsed = JSON.parse(login); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) options = parsed; } catch (_) {}
      }
      var address = string(options && options.url, login).trim();
      if (!(options && (!address || address === 'null'))) {
        if (!address.includes('\n') && (/^https?:\/\//.test(address) || address.startsWith('/') || options)) {
          var candidate = url(address, base, true), home = url(base);
          if (candidate && candidate.scheme === 'https') {
            var sameHome = candidate.host.toLowerCase() === home.host.toLowerCase()
              && candidate.path.replace(/^\/+|\/+$/g, '') === home.path.replace(/^\/+|\/+$/g, '') && !candidate.query;
            var inspectable = [candidate.host, candidate.path, candidate.query, candidate.fragment].join('/');
            var looksLikeLogin = /(?:^|[./?&#=_-])(login|userlogin|signin|sign-in|sign_in|auth|oauth|passport|account|user|member|session|sso|register|my|me|ucenter|denglu)(?:$|[./?&#=_-])/i.test(inspectable);
            if (!sameHome && (loginUI != null || looksLikeLogin)) out.loginURL = candidate.url;
          }
        } else if (loginUI != null || /putLoginHeader|putLoginInfo|getLoginInfoMap|removeCookie|setCookie/.test(login)) {
          out.loginScript = original;
        }
      }
    }
    if (loginUI != null) out.loginUI = loginUI;
    if (Object.keys(out).length && typeof raw.loginCheckJs === 'string' && raw.loginCheckJs) out.loginCheckJs = raw.loginCheckJs;
    return out;
  }
  function normalize(input) {
    var entries = input.entries;
    if (!entries.length) return {error: '书源列表为空'};
    var sites = [], definitions = [], domains = new Set(), settings = [], authentication = null;
    var addressPattern = /https?:\/\/[A-Za-z0-9.\-]+(?::[0-9]+)?/g;
    entries.forEach(function (entry, index) {
      var raw = entry.raw, name = raw.bookSourceName, key = raw.bookSourceUrl;
      if (typeof name !== 'string' || !name || typeof key !== 'string' || !key) {
        if (entries.length === 1) {
          var missing = ['bookSourceName', 'bookSourceUrl'].filter(function (field) { return typeof raw[field] !== 'string' || !raw[field]; });
          throw new Error('以下必填字段缺少、为空或类型错误：\n' + missing.map(function (field) { return '- ' + field; }).join('\n'));
        }
        return;
      }
      var kind = entry.sourceType, siteKind = kind === 2 ? 'comic' : kind === 1 ? 'audio' : 'novel';
      (entry.serialized.match(addressPattern) || []).forEach(function (address) { var parsed = url(address); if (parsed && parsed.validHost) domains.add(parsed.host); });
      var id = 'legado.' + digest(key), shushan = key === '书山聚合', v6 = shushan && isShushanV6(raw);
      var legacy = shushan && !v6, hosts = [];
      if (legacy) {
        var serverList = string(raw.jsLib).match(/(?:var|let|const)\s+hosts?\s*=\s*\[[\s\S]*?\]/);
        hosts = ((serverList && serverList[0].match(addressPattern)) || []).map(function (address) { return url(address); })
          .filter(function (address) { return address && address.scheme === 'https'; });
      }
      var base = url(key);
      if (!base || base.scheme !== 'https') base = hosts[0] || url(key.replace(/http:\/\//g, 'https://'));
      if (!base || base.scheme !== 'https' || !base.validHost) base = url('https://' + id + '.invalid/');
      domains.add(base.host);
      var capabilities = ['detail', 'content'];
      if (string(raw.searchUrl)) capabilities.push('search');
      if (string(raw.exploreUrl)) capabilities.push('home', 'catalog');
      var site = {id: id, name: name, kind: siteKind, homepage: base.url, group: string(raw.bookSourceGroup, '阅读书源'), capabilities: capabilities,
        searchKinds: [0, 1, 2].includes(kind) ? [siteKind] : []};
      if (capabilities.includes('catalog')) site.catalog = {filters: [], searchFilters: [], dynamicFilters: true};
      if (string(raw.bookSourceComment)) site.comment = raw.bookSourceComment;
      var cover = typeof raw.coverUrl === 'string' ? raw.coverUrl : raw.bookSourceCover;
      var coverURL = typeof cover === 'string' ? url(cover) : null;
      if (coverURL) site.coverURL = coverURL.url;
      Object.assign(site, loginMetadata(entry, base.url));
      sites.push(site);
      definitions.push({id: id, homepage: base.url, sourceIndex: index, shushan: shushan, shushanV6: v6});
      if (legacy) {
        var seen = new Set(), servers = hosts.filter(function (host) { if (seen.has(host.url)) return false; seen.add(host.url); return true; });
        settings = [
          {id: 'customSource', title: '自定义源站', type: 'input', defaultValue: ''},
          {id: 'imgstyle', title: '段评图标大小', type: 'select', defaultValue: 'TEXT', options: [{value: 'TEXT', title: '大号'}, {value: 'text', title: '小号'}]}
        ];
        if (servers.length) settings.unshift({id: 'server', title: '服务器', type: 'select', defaultValue: base.url,
          options: servers.map(function (server, i) { return {value: server.url, title: '服务器 ' + (i + 1)}; })});
        authentication = {serverSetting: 'server', url: url(base.url, null, false, 'login').url,
          usernameLabel: '邮箱', usernameField: 'email', passwordField: 'password', tokenPath: 'data.user.api_key', header: 'X-Api-Key', base64: true};
      }
    });
    var ids = new Set();
    sites = sites.filter(function (site) { if (ids.has(site.id)) return false; ids.add(site.id); return true; });
    definitions = definitions.filter(function (definition) { return ids.has(definition.id); });
    if (!sites.length) return {error: '未找到可用的 HTTPS 书源'};
    if (authentication && entries.length !== 1) return {error: '请将需要登录的书山源单独导入'};
    var first = entries[0], rawFirst = first.raw;
    var manifest = {apiVersion: 2, id: entries.length === 1 ? sites[0].id : 'legado.collection.' + digest(sites.map(function (site) { return site.id; }).sort().join('\n')),
      name: entries.length === 1 ? sites[0].name : '阅读书源合集', version: localVersion(rawFirst) || first.versionText,
      format: 'legado', domains: Array.from(domains).sort(), sites: sites, settings: settings};
    if (entries.length === 1 && string(rawFirst.bookSourceComment)) manifest.comment = rawFirst.bookSourceComment;
    var cover = typeof rawFirst.coverUrl === 'string' ? rawFirst.coverUrl : rawFirst.bookSourceCover;
    var coverURL = typeof cover === 'string' ? url(cover) : null;
    if (coverURL) manifest.coverURL = coverURL.url;
    if (entries.length === 1) ['loginURL', 'loginUI', 'loginScript', 'loginCheckJs'].forEach(function (field) {
      if (sites[0][field] != null) manifest[field] = sites[0][field];
    });
    if (authentication) manifest.authentication = authentication;
    return {manifest: manifest, definitions: definitions};
  }
  return {
    classify: classify,
    pageMetadata: pageMetadata,
    normalize: function (input) { try { return normalize(input); } catch (error) { return {error: String(error.message || error)}; } },
    loginMetadata: function (input) { return loginMetadata(input.entries[0], input.base); }
  };
})();
