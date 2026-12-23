/* Reading/Legado rules run in bounded QuickJS; source-private login state is supplied by the host from secure storage. */
var Legado = (function (host) {
  function codec(name, value) { return host.call('legadoCodec', [name, String(value == null ? '' : value)]); }
  function json(value) { return typeof value === 'string' ? JSON.parse(value) : value; }
  function text(value) { return value == null ? '' : value instanceof String ? String(value) : typeof value === 'object' ? JSON.stringify(value) : String(value); }
  function nonempty(value) { return value != null && value !== '' && (!Array.isArray(value) || value.length > 0); }
  function contentKindLabel(value) {
    var label = String(value || '').replace(/[^A-Za-z\u4e00-\u9fff]/g, '').replace(/模式$/, '').toLowerCase();
    if (/^(小说|文字|文本|novel|text)$/.test(label)) return 'novel';
    if (/^(漫画|comic|comics|manga)$/.test(label)) return 'comic';
    if (/^(听书|有声|音频|有声书|audio|audiobook)$/.test(label)) return 'audio';
    return null;
  }
  function unsupported(name) { throw new Error('NORI_LEGADO_UNSUPPORTED: ' + name); }
  function normalizeJS(code) {
    return String(code).replace(/(\b(?:map|forEach|filter|find|some|every|flatMap)\s*\()\s*(\[[^\]\r\n]+\])\s*=>/g, '$1($2)=>');
  }
  function path(value, expression) {
    var object = typeof value === 'string' ? json(value) : value;
    var tokens = expression.replace(/\.\./g, '.**.').replace(/^\$\.?/, '').replace(/\[['"]([^'"]+)['"]\]/g, '.$1')
      .replace(/\[(\d+|\*)\]/g, '.$1').split('.').filter(Boolean);
    function walk(current, index) {
      if (index === tokens.length) return current;
      if (current == null) return null;
      var token = tokens[index];
      if (token === '**') {
        var matches = [];
        function visit(node) {
          if (node == null || typeof node !== 'object') return;
          var found = walk(node, index + 1);
          if (nonempty(found)) matches.push(found);
          Object.keys(node).forEach(function (key) { visit(node[key]); });
        }
        visit(current);
        return matches.flat();
      }
      if (token === '*') return Object.keys(current).map(function (key) { return walk(current[key], index + 1); }).flat();
      if (/[?()]/.test(token)) return unsupported('JSONPath expression');
      return walk(current[token], index + 1);
    }
    return walk(object, 0);
  }
  function create(payload) {
    var manifest = payload.manifest;
    var persistentCache = {};
    var persistentJava = {};
    var runtimeSnapshot;
    function engine(input) {
      var definition = payload.definitions.find(function (item) { return item.id === input.siteID; });
      if (!definition) throw new Error('Unknown JSON source');
      var raw = definition.raw, settings = input.settings || {}, session = input.session || {};
      var shushanV6 = !!definition.shushanV6;
      var shushanLegacy = !!definition.shushan && !shushanV6;
      var home = (shushanLegacy && settings.server) || definition.homepage;
      var requestBase = /\.invalid\/?$/.test(home) ? '' : home;
      if (!definition.shushan && /^https?:\/\//i.test(raw.bookSourceUrl)) requestBase = raw.bookSourceUrl;
      var configuration = shushanLegacy ? [{host: home, gender: 'boy', source: '小说', tag: '多元', yunpara: 'off', book_sync: 'off', imgstyle: settings.imgstyle || 'TEXT'}] : null;
      var savedState = input.loginState || {};
      var currentState = input.runtimeState || savedState;
      var variables = currentState.variable || '', notice = '', notices = [], context, run, requestFailure = null, lastAuthSignal = false;
      var loginHeader = savedState.header || '';
      var bearerToken = savedState.bearerToken || null;
      var loginInfo = Object.assign({}, savedState.info || {});
      var sourceValues = Object.assign({}, savedState.sourceValues || {}, currentState.sourceValues || {});
      var cacheExpirations = Object.assign({}, savedState.cacheExpirations || {}, currentState.cacheExpirations || {});
      var readingBookState = input.bookState || input.book && input.book.legadoBookState || input.chapter && input.chapter.legadoBookState || null;
      var bookVariables = Object.assign({}, readingBookState && readingBookState.bookVariables || {});
      var effects = [], browserRequested = false, refreshTocRequested = false;
      var ruleVariables = Object.assign({}, input.book && input.book.legadoVariables || {}, input.chapter && input.chapter.legadoVariables || {});
      var chapterVariables = Object.assign({}, readingBookState && (!input.chapter || !readingBookState.chapterUrl || readingBookState.chapterUrl === input.chapter.url)
        ? readingBookState.chapterVariables || {} : {}, input.chapter && input.chapter.legadoChapterVariables || {});
      if (shushanLegacy && settings.customSource) loginInfo['自定义源站'] = settings.customSource;
      persistentCache = Object.assign({}, currentState.cache || persistentCache);
      persistentJava = Object.assign({}, currentState.java || persistentJava);
      function sourceState() {
        return {info:loginInfo,variable:variables,header:loginHeader,cache:persistentCache,java:persistentJava,
          sourceValues:sourceValues,cacheExpirations:cacheExpirations,cookies:savedState.cookies || [],
          bearerToken:bearerToken,noriSessions:savedState.noriSessions || null};
      }
      function bookState() {
        if (!readingBookState) return null;
        return Object.assign({}, readingBookState, {name:book.name,author:book.author || '',
          bookUrl:book.bookUrl ? wrap(book.bookUrl) : readingBookState.bookUrl,
          tocUrl:book.tocUrl || null,bookType:book.type,durChapterIndex:book.durChapterIndex >= 0 ? book.durChapterIndex : null,
          chapterTitle:context.chapter.title || readingBookState.chapterTitle || null,
          chapterUrl:input.chapter && input.chapter.url || readingBookState.chapterUrl || null,
          bookVariables:bookVariables,chapterVariables:chapterVariables});
      }
      runtimeSnapshot = function () { return {variable:variables,cache:persistentCache,java:persistentJava,
        sourceValues:sourceValues,cacheExpirations:cacheExpirations,loginState:sourceState(),bookState:bookState(),effects:effects}; };
      function infoMap(value) {
        Object.defineProperty(value, 'get', {value:function(key){return this[key];}, enumerable:false, configurable:true});
        return value;
      }
      loginInfo = infoMap(loginInfo);
      if (shushanLegacy && variables && settings.server) {
        try { var current = JSON.parse(variables); current[0].host = home; variables = JSON.stringify(current); } catch (_) {}
      }
      function cookieHeader(url) {
        return host.call('legadoCookie', ['get', String(url)]);
      }
      function cookieValue(url, name) {
        var target = String(name), entries = String(cookieHeader(url) || '').split(';');
        for (var i = 0; i < entries.length; i++) {
          var separator = entries[i].indexOf('=');
          if (separator < 0) continue;
          if (entries[i].slice(0, separator).trim() === target) return entries[i].slice(separator + 1).trim();
        }
        return '';
      }
      var sourceBridge = Object.assign({}, raw, {
        key: raw.bookSourceUrl,
        tag: raw.bookSourceName,
        getVariable: function (key) { return arguments.length ? sourceValues[String(key)] || '' : variables || (configuration ? JSON.stringify(configuration) : ''); },
        setVariable: function (value) { variables = String(value); },
        get: function (key) { return sourceValues[String(key)] || ''; },
        put: function (key, value) { sourceValues[String(key)] = text(value); return value; },
        putVariable: function (key, value) {
          if (arguments.length === 1) { variables = text(key); return key; }
          sourceValues[String(key)] = text(value); return value;
        },
        getName: function () { return raw.bookSourceName; },
        getKey: function () { return raw.bookSourceUrl; },
        getLoginInfoMap: function () { return Object.keys(loginInfo).length ? loginInfo : null; },
        getLoginInfo: function () { return JSON.stringify(loginInfo); },
        putLoginInfo: function (value) { loginInfo = infoMap(typeof value === 'string' ? JSON.parse(value) : value); return true; },
        removeLoginInfo: function () { loginInfo = infoMap({}); },
        getLoginHeader: function () { return input.loginState ? loginHeader : (shushanLegacy && session.authenticated ? 'nori-native-session' : ''); },
        putLoginHeader: function (value) { loginHeader = text(value); },
        removeLoginHeader: function () { loginHeader = ''; bearerToken = null; }
      });
      var book = {type: readingBookState && typeof readingBookState.bookType === 'number' ? readingBookState.bookType : raw.bookSourceType || 0,
        name: readingBookState && readingBookState.name || input.book && input.book.title || '',
        author:readingBookState && readingBookState.author || input.book && input.book.author || '',
        bookUrl:readingBookState && readingBookState.bookUrl ? unwrap(readingBookState.bookUrl) : input.book && input.book.detailURL ? unwrap(input.book.detailURL) : '',
        durChapterIndex:readingBookState && typeof readingBookState.durChapterIndex === 'number' ? readingBookState.durChapterIndex : -1,
        tocUrl:readingBookState && readingBookState.tocUrl || '', readConfig: {},
        setUseReplaceRule: function (value) { this.readConfig.useReplaceRule = !!value; },
        setReverseToc: function (value) { this.reverseToc = !!value; },
        getVariable: function (key) { return bookVariables[String(key)] || ''; },
        putVariable: function (key, value) { bookVariables[String(key)] = text(value); return value; }};
      var discoveryHosts = null;
      var java = {
        ajax: function (url) {
          var response = request(url);
          if (discoveryHosts) {
            var origin = /^https:\/\/([^\/:?#@]+)\//i.exec(response.url);
            if (origin && response.body.includes('http://' + origin[1] + '/')) discoveryHosts.add(origin[1]);
          }
          return response.body;
        },
        ajaxAll: function (urls) { return urls.map(function (url) { return connectionResponse(String(url), null, null, null, true); }); },
        getWebViewUA: function () { return 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1'; },
        deviceID: function () { return session.deviceID || 'NoriReader'; },
        androidId: function () { return session.deviceID || 'NoriReader'; },
        base64Encode: function (value) { return codec('base64Encode', value); },
        base64Decode: function (value) { return codec('base64Decode', value); },
        base64DecodeToByteArray: function (value) { return codec('base64DecodeToByteArray', value); },
        hexDecodeToString: function (value) { return codec('hexDecodeToString', value); },
        hexDecodeToByteArray: function (value) { return codec('hexDecodeToByteArray', value); },
        rsaSignBase64: function (value, key) { return host.call('legadoCodec', ['rsaSign', text(value), key]); },
        md5Encode: function (value) { return codec('md5Encode', value); },
        md5Encode16: function (value) { return codec('md5Encode16', value); },
        randomUUID: function () { return codec('randomUUID', ''); },
        sleep: function (milliseconds) { return host.call('legadoSleep', [Number(milliseconds)]); },
        tripleDESEncodeBase64Str: function (value, key, mode, padding, iv) {
          return host.call('legadoCodec', ['tripleDESEncodeBase64Str', text(value), text(key), mode || 'CBC', padding || 'PKCS5Padding', text(iv)]);
        },
        HMacHex: function (value, algorithm, key) { return host.call('legadoCodec', ['hmac', text(value), algorithm, key, 'hex']); },
        HMacBase64: function (value, algorithm, key) { return host.call('legadoCodec', ['hmac', text(value), algorithm, key, 'base64']); },
        aesBase64DecodeToString: function (str, key, transformation, iv) {
          return java.createSymmetricCrypto(transformation || 'AES/CBC/PKCS5Padding', key, iv || '').decryptStr(str);
        },
        desEncodeToBase64String: function (str, key, transformation, iv) {
          return java.createSymmetricCrypto(transformation || 'DES/CBC/PKCS5Padding', key, iv || '').encryptBase64(str);
        },
        createSymmetricCrypto: function (algorithm, key, iv) {
          return {
            encryptBase64: function (value) { return host.call('legadoCodec', ['crypto', algorithm, key, iv, 'encryptBase64', value]); },
            encrypt: function (value) { return host.call('legadoCodec', ['crypto', algorithm, key, iv, 'encryptBytes', value]); },
            decryptStr: function (value) { return host.call('legadoCodec', ['crypto', algorithm, key, iv, 'decryptStr', value]); },
            decrypt: function (value) { return host.call('legadoCodec', ['crypto', algorithm, key, iv, 'decryptBytes', value]); }
          };
        },
        strToBytes: function (value, enc) { return host.call('legadoCodec', ['strToBytes', text(value), enc || 'UTF-8']); },
        bytesToStr: function (bytes, enc) { return host.call('legadoCodec', ['bytesToStr', bytes || [], enc || 'UTF-8']); },
        encodeURI: function (value) { return encodeURIComponent(text(value)); },
        setContent: function (content, baseUrl) {
          context.result = content;
          context.src = content;
          if (baseUrl != null) context.baseUrl = String(baseUrl);
        },
        getString: function (ruleStr, mContent) {
          return text(readRule(ruleStr, arguments.length > 1 ? mContent : context.src));
        },
        getStringList: function (ruleStr, mContent) {
          var values = readRule(ruleStr, arguments.length > 1 ? mContent : context.src, true, true);
          var strings = Array.isArray(values) ? values.map(text) : text(values).split('\n').filter(Boolean);
          Object.defineProperties(strings, {
            size: {value: function () { return strings.length; }},
            get: {value: function (index) { return strings[index]; }}
          });
          return strings;
        },
        getElements: function (ruleStr) {
          var items = readRule(ruleStr, context.src, false, true, true);
          var list = Array.isArray(items) ? items : (items ? [items] : []);
          return list.map(function (item) {
            var html = text(item);
            return {
              attr: function (name) { return (host.call('legadoHTML', [html, 'body > *', String(name)]) || [])[0] || ''; },
              text: function () { return (host.call('legadoHTML', [html, 'body > *', 'text']) || [])[0] || ''; },
              html: function () { return html; },
              outerHtml: function () { return html; },
              select: function (css) {
                var prev = context.result;
                context.result = html;
                var sub = java.getElements(css);
                context.result = prev;
                return sub;
              },
              toString: function () { return html; }
            };
          });
        },
        t2s: function (value) { return codec('t2s', text(value)); },
        s2t: function (value) { return codec('s2t', text(value)); },
        toast: function (value) { notice = text(value); notices.push(notice); },
        longToast: function (value) { notice = text(value); notices.push(notice); },
        log: function () {},
        getSource: function () { return sourceBridge; },
        upLoginData: function (value) { Object.assign(loginInfo, value || {}); },
        refreshTocUrl: function () { refreshTocRequested = true; },
        reLoginView: function () {},
        qread: function () { return '0'; },
        timeFormat: function (value) { return new Date(Number(value)).toLocaleString(); },
        timeFormatUTC: function (value, format, offset) { return host.call('legadoCodec', ['timeFormatUTC', String(Number(value)), format, offset || 0]); },
        toNumChapter: function (value) {
          return String(value).replace(/第([零〇一二两三四五六七八九十百千万\d]+)章/, function (_, digits) {
            if (/^\d+$/.test(digits)) return '第' + Number(digits) + '章';
            var number = 0, section = 0, digit = 0, numerals = '零一二三四五六七八九';
            digits.replace(/〇/g, '零').replace(/两/g, '二').split('').forEach(function (character) {
              var index = numerals.indexOf(character);
              if (index >= 0) digit = index;
              else if (character === '万') { number += (section + digit) * 10000; section = digit = 0; }
              else { section += (digit || 1) * ({十: 10, 百: 100, 千: 1000}[character]); digit = 0; }
            });
            return '第' + (number + section + digit) + '章';
          });
        },
        startBrowser: function (url, title, html) { return queueBrowser(url, title, html); },
        showBrowser: function (url, html, script, options) { return queueBrowser(url, '', html, script, options); },
        showReadingBrowser: function (url, html, script, options) { return queueBrowser(url, '', html, script, options); },
        open: function (kind, url, title) {
          if (kind !== 'explore') return unsupported('open.' + kind);
          effects.push({type:'explore',request:{url:String(url),title:String(title || '')}});
        },
        searchBook: function (query) { effects.push({type:'search',request:{query:String(query)}}); },
        refreshExplore: function () {}
      };
      function browserRequest(url, title, html, script, options) {
        if (typeof options === 'string' && options.trim()) options = JSON.parse(options);
        return {url:String(url),title:String(title || raw.bookSourceName || ''),
          html:typeof html === 'string' ? html : null,javaScript:script == null ? null : String(script),
          options:options || null,userAgent:options && (options.userAgent || options.ua) || null};
      }
      function queueBrowser(url, title, html, script, options) {
        var request = browserRequest(url, title, html, script, options);
        if (!/^(https?:\/\/|data:text\/html[;,])/i.test(request.url)
            && !(request.url === 'about:blank' && request.html != null)) throw new Error('NORI_LEGADO_INVALID_BROWSER_URL');
        effects.push({type:'browser',request:request});
      }
      if (input.loginAction === true) {
        function browse(url, title, html, script, options) {
          // startBrowserAwait(url,title,canGoBack,html) also appears in exported sources.
          if (typeof html === 'boolean') { html = typeof script === 'string' ? script : null; script = null; }
          browserRequested = true;
          var response = host.call('loginBrowser', [browserRequest(url, title, html, script, options)]);
          return {body:function(){return typeof response === 'string' ? response : response.body;},
            url:function(){return typeof response === 'string' ? String(url) : response.url || String(url);}};
        }
        java.startBrowserAwait = browse;
        java.startBrowser = browse;
        java.startBrowserDp = browse;
        java.showBrowser = function(url, html, script, options) { return browse(url, '', html, script, options); };
        java.showReadingBrowser = java.showBrowser;
        java.post = function(url, body, headers) {
          var response = request(url + ',' + JSON.stringify({method:'POST',body:body,headers:headers}));
          return {body:function(){return response.body;}};
        };
      }
      function connectionResponse(url, method, body, headers, followRedirects) {
        var separator = url.search(/,\s*\{(?!\{)/);
        var options = separator < 0 ? {} : optionsJSON(url.slice(separator + 1));
        if (separator >= 0) url = url.slice(0, separator);
        if (method) options.method = method;
        if (body != null) options.body = body;
        if (headers) options.headers = Object.assign({}, options.headers || {}, headers);
        options.followRedirects = followRedirects === true;
        var response = performRequest(url + ',' + JSON.stringify(options), true);
        var wrapped = {
          body: function () { return response.body; },
          statusCode: function () { return response.status; },
          code: function () { return response.status; },
          header: function (name) {
            var values = response.headers || {}, key = Object.keys(values).find(function (key) { return key.toLowerCase() === String(name).toLowerCase(); });
            return key == null ? '' : values[key];
          },
          headers: function (name) {
            var value = wrapped.header(name), values = Array.isArray(value) ? value.slice() : value ? [value] : [];
            Object.defineProperties(values, {
              toArray: {value:function(){return values.slice();}},
              get: {value:function(index){return values[index];}},
              size: {value:function(){return values.length;}}
            });
            return values;
          },
          url: function () { return response.url; },
          raw: function () { return wrapped; },
          request: function () { return wrapped; }
        };
        return wrapped;
      }
      java.get = function (key, headers) {
        if (arguments.length > 1) return connectionResponse(String(key), 'GET', null, headers, false);
        if (key === 'title') return context.chapter.title;
        if (key === 'bookName') return context.book.name;
        if (Object.prototype.hasOwnProperty.call(ruleVariables, key)) return ruleVariables[key];
        return Object.prototype.hasOwnProperty.call(persistentJava, key) ? persistentJava[key] : "";
      };
      java.post = function (url, body, headers) { return connectionResponse(String(url), 'POST', body, headers, false); };
      java.head = function (url, headers) { return connectionResponse(String(url), 'HEAD', null, headers, false); };
      java.connect = function (url, headers) { return connectionResponse(String(url), null, null, headers, true); };
      java.importScript = function (url) { return java.ajax(String(url)); };
      java.put = function (key, val) { persistentJava[key] = String(val == null ? "" : val); return val; };
      java.getCookie = function (url, name) {
        return arguments.length < 2 || name == null ? cookieHeader(url) : cookieValue(url, name);
      };
      Object.defineProperty(java, 'ruleUrl', {
        get: function () { return context.baseUrl; }
      });
      var cacheBridge = {
        get: function (key) {
          if (cacheExpirations[key] != null && cacheExpirations[key] <= Date.now()) cacheBridge.delete(key);
          return Object.prototype.hasOwnProperty.call(persistentCache, key) ? persistentCache[key] : null;
        },
        put: function (key, val, seconds) {
          persistentCache[key] = text(val);
          if (Number(seconds) > 0) cacheExpirations[key] = Date.now() + Number(seconds) * 1000;
          else delete cacheExpirations[key];
          return val;
        },
        delete: function (key) { delete persistentCache[key]; delete cacheExpirations[key]; },
        getFromMemory: function (key) { return cacheBridge.get(key); },
        putMemory: function (key, val, seconds) { return cacheBridge.put(key, val, seconds); },
        deleteMemory: function (key) { cacheBridge.delete(key); }
      };
      var cookieBridge = {
        getCookie: cookieHeader,
        getKey: function (url, name) {
          return arguments.length < 2 ? raw.bookSourceUrl : cookieValue(url, name);
        },
        setCookie: function (url, value) { return host.call('legadoCookie', ['set', String(url), String(value)]); },
        removeCookie: function (url) { return host.call('legadoCookie', ['remove', String(url)]); }
      };
      context = {
        java: java, source: sourceBridge, book: book, chapter: {
          index: input.chapter && input.chapter.legadoBookState && typeof input.chapter.legadoBookState.durChapterIndex === 'number'
            ? input.chapter.legadoBookState.durChapterIndex : input.chapter ? book.durChapterIndex : -1,
          title: input.chapter && input.chapter.title || '', url: input.chapter && input.chapter.url ? unwrap(input.chapter.url) : '',
          putVariable: function (key, value) { chapterVariables[key] = text(value); return value; },
          getVariable: function (key) { return chapterVariables[key] || ''; }},
        cookie: cookieBridge,
        cache: cacheBridge,
        result: "", src: "", title: "", host: undefined, baseUrl: requestBase || raw.bookSourceUrl, key: input.query || "", page: 1, infoMap: {}
      };
      context.nextChapterUrl = input.chapter && input.chapter.legadoNextChapterURL ? unwrap(input.chapter.legadoNextChapterURL) : '';
      function domElements(values, remove, removeOne) {
        var elements = values.map(function (html, index) { return domElement(html, false, function () { if (removeOne) removeOne(index); }); });
        Object.defineProperties(elements, {
          get: {value: function (index) { return elements[index]; }},
          size: {value: function () { return elements.length; }},
          first: {value: function () { return elements[0] || null; }},
          last: {value: function () { return elements[elements.length - 1] || null; }},
          text: {value: function () { return elements.map(function (element) { return element.text(); }).join(' '); }},
          html: {value: function () { return elements.map(function (element) { return element.html(); }).join('\n'); }},
          eachText: {value: function () {
            var values = elements.map(function (element) { return element.text(); });
            Object.defineProperties(values, {size: {value: function () { return values.length; }}, get: {value: function (index) { return values[index]; }}});
            return values;
          }},
          remove: {value: function () { if (remove) remove(); return elements; }},
          hasClass: {value: function (name) { return elements.some(function (element) { return element.hasClass(name); }); }},
          select: {value: function (selector) { return domElements(elements.flatMap(function (element) { return Array.from(element.select(selector)).map(String); })); }},
          attr: {value: function (name) { return elements.length ? elements[0].attr(name) : ''; }}
        });
        return elements;
      }
      function domElement(html, document, remove) {
        var element = new String(html);
        function operation(name, argument) { return host.call('legadoDOM', [html, name, argument || '', !!document]); }
        Object.defineProperties(element, {
          toString: {value: function () { return html; }},
          valueOf: {value: function () { return html; }},
          attr: {value: function (name) { return operation('attr', name); }},
          text: {value: function () { return operation('text'); }},
          ownText: {value: function () { return operation('ownText'); }},
          hasClass: {value: function (name) { return (' ' + element.attr('class') + ' ').indexOf(' ' + name + ' ') >= 0; }},
          remove: {value: function () { if (remove) remove(); return element; }},
          html: {value: function () { return operation('html'); }},
          outerHtml: {value: function () { return String(element); }},
          select: {value: function (selector) {
            var removed = [];
            return domElements(operation('select', selector), function () { html = operation('remove', selector); },
              function (index) {
                if (removed.indexOf(index) >= 0) return;
                var position = index - removed.filter(function (previous) { return previous < index; }).length;
                html = host.call('legadoDOM', [html, 'removeAt', selector, !!document, position]);
                removed.push(index);
              });
          }},
          selectFirst: {value: function (selector) { return element.select(selector).first(); }},
          getElementsByTag: {value: function (tag) { return element.select(tag); }},
          getElementsByClass: {value: function (name) { return element.select('.' + name); }},
          getElementById: {value: function (id) { return element.select('#' + id).first(); }}
        });
        return element;
      }
      context.org = {jsoup: {
        Jsoup: {parse: function (html) { return domElement(text(html), true); }},
        parser: {Parser: {unescapeEntities: function (value, attribute) { return host.call('legadoDOM', [text(value), 'unescape', '', !!attribute]); }}}
      }};
      // Only the implemented DOM facade is exposed, not arbitrary Java packages.
      context.Packages = {org: context.org};
      function strResponse(url, body) {
        return {url: function () { return text(url); }, body: function () { return text(body); }};
      }
      context.Packages.io = {legado: {app: {help: {http: {StrResponse: strResponse}}}}};
      java.getElement = function (expression) {
        var items = rule(expression, context.src, false, true, true);
        return domElements(Array.isArray(items) ? items.map(text) : []);
      };
      var library = String(raw.jsLib || '');
      if (library.trim().charAt(0) === '{') {
        var libraries = JSON.parse(library);
        library = Object.keys(libraries).map(function (name) {
          var response = host.request({url: libraries[name], charset: 'auto'});
          if (response.status < 200 || response.status >= 300) throw new Error('NORI_SOURCE_HTTP_' + response.status);
          return response.body;
        }).join('\n');
      }
      // Libraries commonly destructure java/source from `this`, including when called as plain functions.
      var bindings = [];
      library.replace(/function\s+([A-Za-z_$][\w$]*)\s*\(/g, function (_, name) {
        bindings.push('if(typeof ' + name + '==="function"){' + name + '=' + name + '.bind(ctx);ctx["' + name + '"]=' + name + ';}');
        return _;
      });
      // Packed libraries may declare helpers through direct eval after the static scan.
      // Resolve those lexical functions lazily without rewriting their program or importing native classes.
      var resolvingLibraryFunction = false;
      function libraryFunction(key, receiver) {
        if (!run || resolvingLibraryFunction || typeof key !== 'string'
            || !/^[A-Za-z_$][\w$]*$/.test(key) || Object.prototype.hasOwnProperty.call(globalThis, key)) return undefined;
        resolvingLibraryFunction = true;
        try {
          var value = run.call(receiver, 'typeof ' + key + ' === "function" ? ' + key + ' : undefined');
          return typeof value === 'function' ? value.bind(receiver) : undefined;
        } finally { resolvingLibraryFunction = false; }
      }
      context = new Proxy(context, {
        has: function (target, key) {
          if (Reflect.has(target, key)) return true;
          var value = libraryFunction(key, context);
          if (value) { target[key] = value; return true; }
          return false;
        },
        get: function (target, key, receiver) {
          if (Reflect.has(target, key)) return Reflect.get(target, key, receiver);
          var value = libraryFunction(key, receiver);
          if (value) target[key] = value;
          return value;
        }
      });
      var layoutDeclarations = '';
      if (input.loginControls === true) {
        var loginProgram = String(raw.loginUrl || '').trim().replace(/^@js:/, '').replace(/^<js>/, '').replace(/<\/js>\s*$/, '');
        if (loginProgram && !/^https?:\/\//.test(loginProgram)) {
          var loginOptions;
          try { loginOptions = JSON.parse(loginProgram); } catch (_) {}
          if (!loginOptions || typeof loginOptions.url !== 'string') layoutDeclarations = normalizeJS(loginProgram);
        }
      }
      function globalContext(work) {
        var previous = {}, initial = {}, keys = Object.keys(context);
        keys.forEach(function (key) {
          previous[key] = {exists: Object.prototype.hasOwnProperty.call(globalThis, key), value: globalThis[key]};
          initial[key] = context[key];
          globalThis[key] = context[key];
        });
        try { return work(); }
        finally {
          keys.forEach(function (key) {
            if (globalThis[key] !== initial[key]) context[key] = globalThis[key];
            if (previous[key].exists) globalThis[key] = previous[key].value;
            else delete globalThis[key];
          });
        }
      }
      // A var initializer can observe eval-local `content` without replacing the script's completion value.
      var contentCompletion = '\nvar __noriContentCompletion = __noriCaptureContent(typeof content === "string" ? content : undefined);';
      run = globalContext(function () {
        return Function('ctx', 'with(ctx){\n' + normalizeJS(library) + '\n' + bindings.join('\n') +
          // Function declarations are hoisted; statements after this return never run when rendering a layout.
          '\nreturn function(code,__noriCaptureContent){return eval(code+(__noriCaptureContent?' + JSON.stringify(contentCompletion) + ':""));\n' + layoutDeclarations + '\n};\n}').call(context, context);
      });
      function execute(code, captureContent) { return globalContext(function () { return run.call(context, normalizeJS(code), captureContent); }); }
      function readRule(expression, value, expandTemplates, asList, elementsOnly) {
        var result = context.result, src = context.src;
        try { return rule(expression, value, expandTemplates, asList, elementsOnly); }
        finally { context.result = result; context.src = src; }
      }
      function optionsJSON(value) {
        try { return JSON.parse(value); }
        catch (_) { return host.call('legadoCodec', ['parseJSON', String(value)]); }
      }
      function replacementRegex(pattern) {
        var flags = 'g';
        pattern = String(pattern).replace(/^\(\?([ims]+)\)/, function (_, enabled) {
          enabled.split('').forEach(function (flag) { if (flags.indexOf(flag) < 0) flags += flag; });
          return '';
        });
        return new RegExp(pattern, flags);
      }
      function interpolate(value, data) {
        var previous = context.result;
        if (arguments.length < 2) data = previous;
        var out = String(value).replace(/@get:\{([^}]+)\}/gi, function (_, key) { return text(java.get(key.trim())); });
        out = out.replace(/\{\{([\s\S]*?)\}\}/g, function (_, expression) {
          context.result = data;
          var replacement = /^(?:@|\$[.\[]|\/\/)/.test(expression.trim()) ? rule(expression, data) : execute(expression);
          context.result = previous;
          return text(replacement);
        });
        return out.replace(/\{(\$[^{}]*)\}/g, function (_, expression) {
          context.result = data;
          var replacement = plain(expression, data, false);
          context.result = previous;
          return text(replacement);
        });
      }
      function parseLegadoCSS(term, elementsOnly) {
        var clean = term.replace(/^@css:/i, '');
        var parts = clean.split('@').map(function (p) { return p.trim(); }).filter(Boolean);
        var attribute = 'html';
        if (parts.length > 1 && !elementsOnly) {
          var last = parts[parts.length - 1];
          if (!/^(class|tag|id)\./i.test(last) && !/^[.#\[]/.test(last)) attribute = parts.pop();
        }
        return {attribute: attribute, parts: parts};
      }
      function selectCSS(value, term, elementsOnly) {
        term = term.replace(/^@@/, '');
        if (!elementsOnly && /^@[\w-]+$/.test(term)) {
          return {values: host.call('legadoHTML', [text(value), 'body > *', term.slice(1)]), attribute: term.slice(1)};
        }
        if (/^(text|ownText|textNodes|html|href|src|content|value|title|alt|data-[\w-]+)$/.test(term)) {
          return {values: host.call('legadoHTML', [text(value), 'body > *', term]), attribute: term};
        }
        var parsed = parseLegadoCSS(term, elementsOnly), fragments = [text(value)];
        parsed.parts.forEach(function (part, stage) {
          var selection = part.match(/^(.*?)(?:\.(-?\d+(?::-?\d+)*)|!(-?\d+(?::-?\d+)*))$/);
          var indices = selection ? (selection[2] == null ? selection[3] : selection[2]).split(':').map(Number) : null;
          var exclude = selection && selection[3] != null;
          if (selection) part = selection[1].replace(/\.$/, '');
          if (/^class\./i.test(part)) part = '.' + part.slice(6).trim().split(/\s+/).join('.');
          else if (/^id\./i.test(part)) part = '#' + part.slice(3).trim();
          else if (/^tag\./i.test(part)) part = part.slice(4).trim();
          else if (/^text\./i.test(part)) part = ':contains(' + part.slice(5) + ')';
          var attribute = stage === parsed.parts.length - 1 ? parsed.attribute : 'html';
          fragments = fragments.flatMap(function (fragment) {
            var values = host.call('legadoHTML', [fragment, part, attribute]);
            if (indices == null) return values;
            var positions = indices.map(function (index) { return index < 0 ? values.length + index : index; });
            return exclude ? values.filter(function (_, offset) { return positions.indexOf(offset) < 0; })
              : positions.filter(function (position) { return values[position] != null; }).map(function (position) { return values[position]; });
          });
        });
        return {values: fragments, attribute: parsed.attribute};
      }
      function plain(expression, value, asList, elementsOnly) {
        var clean = expression.trim();
        if (clean.indexOf('@@') === 0) clean = clean.slice(2);
        if (!clean) return value;
        if (clean.indexOf('{{') >= 0 || /\{\$/.test(clean)) return interpolate(expression, value);
        var replacements = clean.split('##'), selector = replacements.shift();
        var alternatives = selector.split('||'), selected = null;
        for (var i = 0; i < alternatives.length; i++) {
          var term = alternatives[i].trim();
          if (term.charAt(0) === '<' || /^https?:\/\//i.test(term) || /^\/(?!\/|html\b|body\b)/i.test(term)) selected = term;
          else if (term.indexOf('&&') >= 0) {
            var combined = term.split('&&').map(function (part) { return plain(part, value, asList, elementsOnly); });
            selected = asList ? combined.flat() : combined.map(text).filter(Boolean).join('\n');
            if (nonempty(selected)) break;
            continue;
          }
          else if (/^@json:/i.test(term)) selected = path(value, term.slice(6).trim());
          else if (term.charAt(0) === '$' || (/^[\w.\[\]*]+$/.test(term) &&
            ((value && typeof value === 'object' && !(value instanceof String)) || (typeof value === 'string' && /^\s*[\[{]/.test(value))))) selected = path(value, term);
          else if (/^@XPath:/i.test(term) || term.indexOf('//') === 0 || term.indexOf('/html') === 0 || term.indexOf('/body') === 0) {
            var xpathClean = term.replace(/^@XPath:/i, '');
            var suffix = xpathClean.match(/[^/]@([\w-]+)$/);
            var attribute = suffix ? suffix[1] : '';
            var xpathExpr = suffix ? xpathClean.slice(0, -attribute.length - 1) : xpathClean;
            var values = host.call('legadoXPath', [text(value), xpathExpr, attribute || 'html']);
            selected = (!asList || (attribute && attribute !== 'html')) ? values.join('\n') : values;
          }
          else if (term.indexOf('@') >= 0 || /^[.#]|^(class|tag|id)\./i.test(term) || asList || /^\s*</.test(text(value))) {
            var selection = selectCSS(value, term, elementsOnly);
            selected = (!asList || selection.attribute !== 'html') ? selection.values.join('\n') : selection.values;
          } else selected = clean;
          if (nonempty(selected)) break;
        }
        // Legado list selectors return an empty list for empty or missing JSON paths, including alternatives.
        if (asList && selected == null) selected = [];
        if (!asList && Array.isArray(selected)) selected = selected.map(text).join('\n');
        if (replacements.length) selected = text(selected).replace(replacementRegex(replacements[0]), replacements[1] || '');
        return selected;
      }
      function rule(expression, value, expandTemplates, asList, elementsOnly, preserveLocalContent) {
        if (!expression) return '';
        var previousFailure = requestFailure;
        context.result = value;
        context.src = value;
        expression = String(expression).replace(/@put:(\{[^}]+\})/gi, function (_, definitions) {
          definitions.slice(1, -1).split(',').forEach(function (entry) {
            var separator = entry.indexOf(':');
            if (separator < 0) throw new Error('NORI_SOURCE_VALUE_PARSE_FAILED:rule.put');
            var key = entry.slice(0, separator).trim().replace(/^["']|["']$/g, '');
            var selector = entry.slice(separator + 1).trim();
            if (selector.charAt(0) === '"') selector = JSON.parse(selector);
            else selector = selector.replace(/^'|'$/g, '');
            ruleVariables[key] = text(rule(selector, value));
          });
          context.result = value;
          context.src = value;
          return '';
        });
        if (expandTemplates !== false) {
          var literalTemplate = /\{\{|@get:\{/i.test(expression.split('##')[0]) && !/<js>|@js:/i.test(expression);
          expression = interpolate(expression, value);
          if (literalTemplate) {
            var replacement = expression.split('##'), literal = replacement.shift();
            return replacement.length ? literal.replace(replacementRegex(replacement[0]), replacement[1] || '') : literal;
          }
        }
        var pattern = /<js>([\s\S]*?)<\/js>|@js:([\s\S]*)/gi, match, start = 0, output = value;
        while ((match = pattern.exec(expression))) {
          var before = expression.slice(start, match.index);
          if (before.trim()) { context.result = output; output = plain(before.trim(), output, asList, elementsOnly); }
          context.result = output;
          var localContent = undefined;
          var evaluated = execute(match[1] == null ? match[2] : match[1],
            preserveLocalContent ? function (value) { localContent = value; } : undefined);
          // A trailing skipped branch can return undefined after the rule has assigned its result.
          // Content rules can instead assign lexical `content` while `result` still holds the API object.
          // Preserve explicit completions and scalar result assignments, including empty values.
          if (evaluated !== undefined) output = evaluated;
          else if (localContent !== undefined && (context.result === output || (context.result !== null && typeof context.result === 'object'))) output = localContent;
          else output = context.result !== output ? context.result : evaluated;
          start = pattern.lastIndex;
        }
        if (start < expression.length) {
          var remaining = expression.slice(start);
          // Some list scripts catch every failed route and feed an empty string to $.data.
          if (asList && output === '' && requestFailure && requestFailure !== previousFailure &&
              /^\s*(?:@json:|\$)/i.test(remaining)) throw requestFailure;
          if (remaining.trim()) { context.result = output; output = plain(remaining.trim(), output, asList, elementsOnly); }
        }
        context.result = output;
        return output;
      }
      function request(address) {
        try { return performRequest(address); }
        catch (error) { requestFailure = error; throw error; }
      }
      function responseJSON(value) {
        try { return JSON.parse(value); }
        catch (_) { throw new Error('NORI_SOURCE_INVALID_RESPONSE'); }
      }
      function performRequest(address, allowHTTPError) {
        if (/^\s*(<js>|@js:)/i.test(String(address))) address = rule(String(address), '');
        var url = String(address), options = {}, split = url.search(/,\s*\{(?!\{)/);
        if (split >= 0) { options = optionsJSON(url.slice(split + 1)); url = url.slice(0, split); }
        url = url.replace(/<([^<>]*),([^<>]*)>/g, function (_, first, following) { return context.page > 1 ? following : first; });
        url = interpolate(url).trim();
        if (url.indexOf('data:') === 0) {
          var encoded = url.match(/^data:[^,]*;base64,([A-Za-z0-9+/=]+)/);
          if (!encoded) return unsupported('data URI');
          var decoded = codec('base64Decode', encoded[1]);
          return {url: url, body: options.type ? codec('hexEncode', decoded) : decoded};
        }
        if (!/^https?:\/\//i.test(url) && !requestBase) throw new Error('NORI_SOURCE_VALUE_PARSE_FAILED:request.url');
        url = host.url(url, requestBase || home + '/');
        if (!url || !/^https?:\/\//i.test(url)) throw new Error('NORI_SOURCE_VALUE_PARSE_FAILED:request.url');
        var headers = {};
        if (raw.header) {
          var configured = String(raw.header).trim();
          if (configured.charAt(0) !== '{') configured = rule(configured, '');
          if (configured) headers = optionsJSON(text(configured));
        }
        var extraHeaders = options.headers;
        if (typeof extraHeaders === "string") {
          extraHeaders = optionsJSON(interpolate(extraHeaders));
        }
        Object.assign(headers, extraHeaders || {});
        Object.keys(headers).forEach(function(name){
          if (name.toLowerCase() === 'cookie') {
            host.call('legadoCookie', ['set', url, String(headers[name])]);
            delete headers[name];
          }
        });
        Object.keys(headers).forEach(function (name) { headers[name] = interpolate(headers[name]); });
        // Legado helpers may attach a default {} to every method. URLSession rejects GET with a body.
        var method = String(options.method || 'GET').toUpperCase();
        var body = method === 'GET' || method === 'HEAD' ? null : options.body;
        if (body != null && typeof body !== 'string') {
          body = JSON.stringify(body);
        }
        if (typeof body === 'string') body = interpolate(body);
        if (body && !Object.keys(headers).some(function (name) { return name.toLowerCase() === 'content-type'; })) {
          headers['Content-Type'] = /^\s*[\[{]/.test(body) ? 'application/json' : /^\s*</.test(body) ? 'application/xml' : 'application/x-www-form-urlencoded';
        }
        var response = host.request({url: url, method: method, headers: headers,
          body: body == null ? null : body, charset: options.charset || 'auto', followRedirects: options.followRedirects !== false,
          concurrentRate: raw.concurrentRate || null, rateLimitKey: definition.id});
        // Login actions implement their own status/message handling, as java.ajax does upstream.
        if (input.loginAction === true) {
          var loginTrimmed = String(response.body || '').trim();
          if (response.status >= 200 && response.status < 300 && loginTrimmed.charAt(0) === '{') {
            try {
              var loginPayload = JSON.parse(loginTrimmed);
              var loginData = loginPayload && loginPayload.data && typeof loginPayload.data === 'object' ? loginPayload.data : loginPayload;
              var isJwt = function (value) {
                if (typeof value !== 'string') return false;
                var parts = value.trim().split('.');
                return parts.length === 3 && parts.every(function (part) { return part.length > 0; });
              };
              var candidateJwt = loginData && (
                loginData.jwt || loginData.jwt_token || loginData.spa_jwt || loginData.access_token || loginData.accessToken
                || (isJwt(loginData.auth_token) ? loginData.auth_token : '')
                || (isJwt(loginData.token) ? loginData.token : '')
              );
              if (typeof candidateJwt === 'string' && candidateJwt.trim()) bearerToken = candidateJwt.trim();
            } catch (_) {}
          }
          return response;
        }
        if (allowHTTPError) {
          if (!lastAuthSignal && (response.status === 401 || (response.status === 403 && isUnauthenticated()) || responseHasLoginSignal(response.body))) {
            lastAuthSignal = true;
          }
          return response;
        }
        if (response.status === 401) throw new Error('NORI_SOURCE_LOGIN_REQUIRED');
        if (response.status < 200 || response.status >= 300) throw new Error('NORI_SOURCE_HTTP_' + response.status);
        var trimmed = response.body.trim();
        if (definition.shushan && trimmed.charAt(0) === '{') {
          var parsed = responseJSON(trimmed);
          if ([401, 40101, 40102, 40110, 40111].includes(Number(parsed.code))) throw new Error('NORI_SOURCE_LOGIN_REQUIRED');
          if (parsed.code === 403 || parsed.code === '403') throw new Error('NORI_SOURCE_ACCESS_DENIED');
          if (parsed.code === 429 || parsed.code === '429') throw new Error('NORI_SOURCE_RATE_LIMITED');
          if (parsed.code != null && ![0, 200, '0', '200'].includes(parsed.code) && (parsed.message || parsed.msg)) throw new Error('NORI_SOURCE_SERVICE_REJECTED');
        }
        if (!lastAuthSignal && responseHasLoginSignal(trimmed)) lastAuthSignal = true;
        return response;
      }
      function load(address) {
        var response = request(address);
        if (/^https?:\/\//i.test(response.url)) requestBase = response.url;
        context.baseUrl = response.url;
        if (raw.loginCheckJs) {
          context.result = {body: function () { return response.body; }, url: function () { return response.url; }};
          var checked = execute(String(raw.loginCheckJs));
          if (checked && typeof checked.body === 'function') response.body = text(checked.body());
        }
        context.result = response.body;
        context.src = response.body;
        return response.body;
      }
      function wrap(address) {
        var value = text(address);
        var locator = definition.homepage.replace(/[?#][\s\S]*$/, '').replace(/\/$/, '') + '/.nori-legado#';
        if (value.indexOf('data:') === 0) return locator + encodeURIComponent(value);
        var separator = value.search(/,\s*\{(?!\{)/), options = separator < 0 ? '' : value.slice(separator);
        var resolved = host.url(separator < 0 ? value : value.slice(0, separator), context.baseUrl) || '';
        return resolved.indexOf('http://') === 0 || options
          ? locator + encodeURIComponent(resolved + options) : resolved;
      }
      function unwrap(address) {
        var marker = '/.nori-legado#', index = address.indexOf(marker);
        return index < 0 ? address : decodeURIComponent(address.slice(index + marker.length));
      }
      function field(rules, key, value) { return text(rule(rules[key], value)); }
      function urlValues(value) {
        var values = Array.isArray(value) ? value : [value];
        return values.flatMap(function (item) {
          var address = text(item).trim();
          return /,\s*\{(?!\{)/.test(address) ? [address] : address.split(/\r?\n/).map(function (line) { return line.trim(); });
        }).filter(function (address, index, all) { return address && all.indexOf(address) === index; });
      }
      function urlField(rules, key, value) { return urlValues(rule(rules[key], value))[0] || ''; }
      function optionalField(rules, key, value) {
        if (!rules || !rules[key]) return '';
        try { return field(rules, key, value); }
        catch (error) {
          var message = String((error && error.message) || error || '');
          if (message.indexOf('NORI_') >= 0 || message.indexOf('Host operation failed') >= 0 || message.indexOf('Cancelled') >= 0) throw error;
          return '';
        }
      }
      function configuredMediaHeaders(includePageReferer) {
        var out = includePageReferer !== false && /^https?:\/\//i.test(context.baseUrl) ? {Referer: context.baseUrl} : {};
        if (!raw.header) return Object.keys(out).length ? out : null;
        var parsed = null;
        try {
          var configured = String(raw.header).trim();
          if (configured.charAt(0) !== '{') configured = rule(configured, '');
          if (configured) parsed = json(configured);
        } catch (e) { parsed = null; }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return Object.keys(out).length ? out : null;
        Object.keys(parsed).forEach(function (name) {
          var lower = String(name).toLowerCase();
          if (['user-agent', 'referer', 'origin', 'accept', 'accept-language'].indexOf(lower) >= 0) {
            var val = String(parsed[name] == null ? '' : parsed[name]).trim();
            if (val || lower === 'referer') {
              Object.keys(out).forEach(function (key) { if (key.toLowerCase() === lower) delete out[key]; });
              out[name] = val;
            }
          }
        });
        return Object.keys(out).length ? out : null;
      }
      function cleanImageURL(value) { return String(value || '').replace(/,\s*\{[\s\S]*$/, '').trim(); }
      function inferredContentKind(row, currentBook) {
        if (raw.bookSourceType === 1) return 'audio';
        if (raw.bookSourceType === 2) return 'comic';
        var typeVal = currentBook && typeof currentBook.type === 'number' ? currentBook.type
          : (row && typeof row === 'object' && typeof row.type === 'number' ? row.type : null);
        if (typeVal === 1 || (typeVal != null && (typeVal & 32) !== 0)) return 'audio';
        if (typeVal === 2 || (typeVal != null && (typeVal & 64) !== 0)) return 'comic';
        if (typeof row === 'string' && /^\s*\{/.test(row)) row = responseJSON(row);
        if (row && typeof row === 'object') {
          var namedType = typeof row.type === 'string' ? contentKindLabel(row.type) : null;
          if (namedType) return namedType;
          var tab = String(row.tab || row.mediaType || row.bookType || '').trim().toLowerCase();
          if (tab === 'audio' || tab === 'audiobook' || /听书|有声|音频/.test(tab)) return 'audio';
          if (tab === 'comic' || tab === 'manga' || /漫画/.test(tab)) return 'comic';
          var srcName = String(row.source || '').trim();
          if (/听书|畅听/.test(srcName)) return 'audio';
        }
        return null;
      }
      function mergeAudioHeaders(baseHeaders, extraHeaders, resolvedUrl) {
        var out = {};
        function assignFrom(sourceObj) {
          if (!sourceObj || typeof sourceObj !== 'object' || Array.isArray(sourceObj)) return;
          Object.keys(sourceObj).forEach(function (key) {
            var value = sourceObj[key];
            if (value == null) return;
            var textValue = String(value).trim();
            if (!textValue && String(key).toLowerCase() !== 'referer') return;
            var lower = String(key).toLowerCase();
            Object.keys(out).forEach(function (existing) {
              if (existing.toLowerCase() === lower) delete out[existing];
            });
            out[key] = textValue;
          });
        }
        assignFrom(baseHeaders);
        assignFrom(extraHeaders);
        var hasCookie = Object.keys(out).some(function (k) { return k.toLowerCase() === 'cookie'; });
        if (!hasCookie && resolvedUrl) {
          try {
            var cookie = cookieHeader(resolvedUrl);
            if (cookie) out.Cookie = cookie;
          } catch (_) {}
        }
        return Object.keys(out).length ? out : null;
      }
      function hasConfiguredLogin() {
        return Boolean(raw.loginUrl || raw.loginUi || raw.loginUI);
      }
      function isUnauthenticated() {
        return !session.authenticated && !loginHeader && !bearerToken;
      }
      function isLoginPromptText(value) {
        var trimmed = String(value || '').replace(/\s+/g, ' ').trim();
        if (!trimmed || trimmed.length > 240) return false;
        if (/(?:请先|需要|尚未|还未|没有|请|先|未)[\s：:，,]*登[录陆]/i.test(trimmed)) return true;
        if (/登[录陆](?:后|失败|过期|失效|已过期|状态|账号|查看|观看|收听|解锁|再试)/i.test(trimmed)) return true;
        if (/(?:token|cookie|session|登录态|认证|授权)[\s：:，,]*(?:失效|过期|无效|缺失|未提供)/i.test(trimmed)) return true;
        if (/\b(?:unauthorized|login\s*required|not\s*logged\s*in)\b/i.test(trimmed)) return true;
        return false;
      }
      function responseHasLoginSignal(body) {
        var trimmed = String(body || '').trim();
        if (!trimmed || trimmed.charAt(0) !== '{') return false;
        var parsed = responseJSON(trimmed);
        if (!parsed || typeof parsed !== 'object') return false;
        var code = parsed.code;
        var numericCode = code == null || code === '' ? NaN : Number(code);
        if ([401, 40101, 40102, 40110, 40111].includes(numericCode)) return true;
        if (parsed.needLogin === true || parsed.need_login === true || parsed.loginRequired === true) return true;
        var message = parsed.msg || parsed.message || parsed.error || '';
        if (numericCode === 403 && (isUnauthenticated() || isLoginPromptText(message))) return true;
        if (code != null && ![0, 200, '0', '200'].includes(code) && isLoginPromptText(message)) return true;
        return false;
      }
      function parseAudioLine(line, isKnownAudio) {
        var trimmed = String(line || '').trim();
        if (!trimmed) return null;
        if (trimmed.charAt(0) === '"' && trimmed.charAt(trimmed.length - 1) === '"') {
          try { trimmed = String(JSON.parse(trimmed) || '').trim(); } catch (_) {}
        }
        var extraHeaders = null;
        var urlPart = trimmed;
        var optMatch = trimmed.match(/^((?:https?:)?\/\/[^\s,]+?)\s*,\s*(\{[\s\S]*\})$/i);
        if (optMatch) {
          urlPart = optMatch[1].trim();
          try {
            var parsedOpt = optionsJSON(optMatch[2]);
            if (parsedOpt && parsedOpt.headers) {
              extraHeaders = typeof parsedOpt.headers === 'string' ? optionsJSON(parsedOpt.headers) : parsedOpt.headers;
            }
          } catch (_) {}
        }
        if (!/^(?:https?:)?\/\/\S+$/i.test(urlPart)) return null;
        var isImageUrl = /\.(?:jpe?g|png|webp|gif|avif|bmp|svg|ico)(?:[?#]|$)/i.test(urlPart);
        if (isImageUrl) return null;
        var looksLikeComicImage = !isKnownAudio && /\/(?:img|image|images|pic|pics|cover|comic|manga)\b/i.test(urlPart)
          && !/\.(?:mp3|m4a|aac|ogg|opus|wav|flac|m3u8|mp4|ts)(?:[?#]|$)/i.test(urlPart);
        if (looksLikeComicImage) return null;
        return {candidate: urlPart, extraHeaders: extraHeaders};
      }
      function extractAudioMedia(rawValue, isKnownAudio) {
        var trimmed = String(rawValue || '').trim();
        if (!trimmed) return null;
        var isKnownComic = raw.bookSourceType === 2 || book.type === 2 || (book.type & 64) !== 0;
        if (isKnownComic && !isKnownAudio) return null;
        var candidate = null;
        var extraHeaders = null;
        var trailingLines = [];
        var audioTag = trimmed.match(/<(?:audio|source)\b[^>]*?\bsrc\s*=\s*(["'])([^"']+)\1/i);
        if (audioTag) {
          candidate = audioTag[2].trim();
        } else if (trimmed.indexOf('<') < 0) {
          var lines = trimmed.split(/\r?\n/).map(function (line) { return line.trim(); }).filter(Boolean);
          var single = lines.length === 1 ? parseAudioLine(lines[0], isKnownAudio) : null;
          if (single) {
            candidate = single.candidate;
            extraHeaders = single.extraHeaders;
          } else if (lines.length > 1) {
            var firstLine = parseAudioLine(lines[0], isKnownAudio);
            if (firstLine) {
              candidate = firstLine.candidate;
              extraHeaders = firstLine.extraHeaders;
              trailingLines = lines.slice(1);
            }
          }
        }
        if (!candidate) return null;
        var resolved = host.url(candidate, context.baseUrl || home + '/');
        if (!resolved || !/^https?:\/\//i.test(resolved)) return null;
        return {
          url: resolved,
          // Audio CDNs can reject an unrelated API-page Referer. Preserve only the source's explicit audio headers.
          headers: mergeAudioHeaders(configuredMediaHeaders(false), extraHeaders, resolved),
          trailingLines: trailingLines
        };
      }
      function reportSkipped(stage, index, reason, parentIndex) {
        host.call('legadoDiagnostic', [{stage: stage, index: index, reason: reason, parentIndex: parentIndex}]);
      }
      function normalizeBook(value, rules) {
        var previousVariables = ruleVariables;
        ruleVariables = {};
        try {
          if (typeof value === 'string' && /^\s*</.test(value)) value = domElement(value);
          var name = field(rules, 'name', value), url = urlField(rules, 'bookUrl', value);
          var cover = cleanImageURL(optionalField(rules, 'coverUrl', value)), attributes = [];
          var wordCount = optionalField(rules, 'wordCount', value), kind = optionalField(rules, 'kind', value);
          var lastChapter = optionalField(rules, 'lastChapter', value), updateTime = optionalField(rules, 'updateTime', value);
          if (wordCount) attributes.push({name: '字数', value: wordCount});
          if (kind) attributes.push({name: '分类', value: kind});
          if (lastChapter) attributes.push({name: '最新章节', value: lastChapter});
          if (updateTime) attributes.push({name: '更新时间', value: updateTime});
          if (value && value.source) attributes.push({name: '源站', value: String(value.source)});
          var detectedKind = inferredContentKind(value, null) || context.contentKind || input.contentKind || null;
          return {sourceID: definition.id, title: name, author: optionalField(rules, 'author', value), detailURL: wrap(url),
            coverURL: cover ? host.url(cover, home + '/') : null, summary: optionalField(rules, 'intro', value), attributes: attributes,
            legadoVariables: Object.keys(ruleVariables).length ? Object.assign({}, ruleVariables) : null,
            contentKind: detectedKind};
        } finally { ruleVariables = previousVariables; }
      }
      function bookPage(address, rules) {
        if (!rules || !String(rules.bookList || '').trim()) throw new Error('NORI_SOURCE_MISSING_KEY:bookList');
        if (!String(rules.name || '').trim()) throw new Error('NORI_SOURCE_MISSING_KEY:name');
        if (!String(rules.bookUrl || '').trim()) throw new Error('NORI_SOURCE_MISSING_KEY:bookUrl');
        var response = load(address);
        var metadata = response.trim().charAt(0) === '{' ? responseJSON(response) : null;
        var rows = rule(rules.bookList, response, true, true, true);
        if (typeof rows === 'string') rows = responseJSON(rows);
        if (Array.isArray(rows) && rows.length === 1 && Array.isArray(rows[0])) rows = rows[0];
        if (!Array.isArray(rows)) throw new Error('NORI_SOURCE_BOOK_LIST_MISSING');
        if (!rows.length && metadata && (metadata.success === false || (metadata.data == null && Number(metadata.code) < 0))) {
          throw new Error('NORI_SOURCE_SERVICE_REJECTED');
        }
        var parsed = [], firstFailure;
        rows.forEach(function (row, index) {
          try {
            var book = normalizeBook(row, rules);
            if (!book.title || !book.detailURL) throw new Error('NORI_SOURCE_VALUE_PARSE_FAILED:bookList[' + index + ']');
            parsed.push(book);
          } catch (error) {
            if (!firstFailure) {
              var message = String(error && error.message || error);
              firstFailure = /NORI_|Host operation failed|Cancelled/.test(message) ? error
                : new Error('NORI_SOURCE_VALUE_PARSE_FAILED:bookList[' + index + ']');
            }
            reportSkipped('book', index, 'ruleFailed');
          }
        });
        // An entirely broken list is a parsing failure, not a successful empty search.
        if (rows.length && !parsed.length) throw firstFailure;
        return {books: parsed,
          metadata: metadata, rowCount: rows.length};
      }
      function books(address, rules) { return bookPage(address, rules).books; }
      function nextCatalogCursor(address, page, loaded) {
        // Legado declares discovery pagination through {{page}} expressions in its request template.
        if (!/\{\{[^}]*\bpage\b[^}]*\}\}/.test(address) || !loaded.books.length) return null;
        var metadata = loaded.metadata;
        if (metadata && metadata.data && !Array.isArray(metadata.data)) metadata = metadata.data;
        if (metadata) {
          if ([false, 0, '0'].includes(metadata.has_more) || [false, 0, '0'].includes(metadata.hasMore)) return null;
          var url = interpolate(address);
          var offset = /[?&]offset=(\d+)/.exec(url);
          var index = /[?&]page_index=(\d+)/.exec(url), count = /[?&]page_count=(\d+)/.exec(url);
          var start = offset ? Number(offset[1]) : index && count ? Number(index[1]) * Number(count[1]) : null;
          if (metadata.total_count != null && start != null && start + loaded.rowCount >= Number(metadata.total_count)) return null;
        }
        return String(page + 1);
      }
      function applyControls(filters) {
        var controls = Object.keys(filters || {}).filter(function (key) { return key.indexOf('control:') === 0; }).map(function (key) {
          var option = JSON.parse(filters[key]);
          context.infoMap[key.slice(8)] = option.label;
          var kind = contentKindLabel(option.label);
          if (kind) context.contentKind = kind;
          return option;
        });
        // JSON dictionaries do not preserve the source's parent-before-child control order.
        controls.sort(function (a, b) { return (a.order || 0) - (b.order || 0); }).forEach(function (option) {
          // A select action is a change event, not an initializer for every selected value.
          if (option.selected == null || option.label !== option.selected) execute(option.action);
        });
      }
      function isDiscoveryAction(url) {
        // Login and download buttons can be encoded as a URL template without an explicit button type.
        return /^\s*(?:\{\{|@js:|<js>)\s*(?:java\.(?:longToast|toast)\s*\([^;]*\)\s*;\s*)*java\.(?:startBrowser(?:Await|Dp)?|show(?:Reading)?Browser)\s*\(/i.test(url);
      }
      function explorationChoices() {
        // Explore JS builds URL templates for later pages; expand those when requesting the URL.
        var expression = String(raw.exploreUrl || '').trim();
        if (!expression) throw new Error('NORI_SOURCE_MISSING_KEY:exploreUrl');
        var output, hosts = new Set();
        if (/^\s*(<js>|@js:)/i.test(expression)) {
          discoveryHosts = hosts;
          try { output = rule(expression, '', false); }
          finally { discoveryHosts = null; }
        } else {
          output = expression.charAt(0) === '[' ? optionsJSON(expression) : expression;
        }
        if (typeof output === 'string') {
          if (output.trim().charAt(0) === '[') output = optionsJSON(output);
          else output = output.split(/\r?\n|&&/).map(function (entry) {
            var separator = entry.indexOf('::');
            return separator < 0 ? null : {title: entry.slice(0, separator).trim(), url: entry.slice(separator + 2).trim()};
          }).filter(Boolean);
        }
        if (!Array.isArray(output)) throw new Error('NORI_SOURCE_INVALID_RESPONSE');
        var choices = [], controls = new Set(), directories = new Set(), firstFailure;
        output.forEach(function (item, index) {
          try {
            if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.title !== 'string' || !item.title.trim()) {
              throw new Error('NORI_SOURCE_VALUE_PARSE_FAILED:exploreUrl[' + index + ']');
            }
            var choice = Object.assign({}, item);
            if (choice.type === 'select') {
              if (!Array.isArray(choice.chars) || (choice.action != null && typeof choice.action !== 'string')) {
                throw new Error('NORI_SOURCE_VALUE_PARSE_FAILED:exploreUrl[' + index + '].chars/action');
              }
              var labels = new Set();
              choice.chars.forEach(function (label, optionIndex) {
                if (typeof label !== 'string') { reportSkipped('option', optionIndex, 'invalidValue', index); return; }
                if (labels.has(label)) { reportSkipped('option', optionIndex, 'duplicateValue', index); return; }
                labels.add(label);
              });
              choice.chars = Array.from(labels);
              if (!choice.chars.length) throw new Error('NORI_SOURCE_VALUE_PARSE_FAILED:exploreUrl[' + index + '].chars');
              if (controls.has(choice.title)) { reportSkipped('discovery', index, 'duplicateValue'); return; }
              controls.add(choice.title);
            } else if (!choice.type && choice.url != null && choice.url !== '') {
              if (typeof choice.url !== 'string') throw new Error('NORI_SOURCE_VALUE_PARSE_FAILED:exploreUrl[' + index + '].url');
              if (isDiscoveryAction(choice.url)) return;
              // HTTPS discovery APIs behind a proxy can return their own links with an HTTP scheme.
              var origin = /^http:\/\/([^\/:?#@]+)\//i.exec(choice.url);
              if (origin && hosts.has(origin[1])) choice.url = 'https:' + choice.url.slice(5);
              var key = JSON.stringify({title: choice.title, url: choice.url});
              if (directories.has(key)) { reportSkipped('discovery', index, 'duplicateValue'); return; }
              directories.add(key);
            }
            choices.push(choice);
          } catch (error) {
            if (!firstFailure) firstFailure = error;
            reportSkipped('discovery', index, 'invalidValue');
          }
        });
        if (output.length && !choices.length) throw firstFailure;
        return choices;
      }
      function exploration(filters) {
        var choices = explorationChoices();
        var requested = Object.keys(filters || {}).filter(function (key) { return key.indexOf('control:') === 0; }).map(function (key) {
          return {title: key.slice(8), option: JSON.parse(filters[key])};
        });
        requested.sort(function (left, right) { return (left.option.order || 0) - (right.option.order || 0); });
        requested.forEach(function (selection) {
          choices.forEach(function (item) {
            if (item.type === 'select' && Array.isArray(item.chars)) {
              context.infoMap[item.title] = item.chars.includes(item.default) ? item.default : item.chars[0];
            }
          });
          var control = choices.find(function (item) { return item.type === 'select' && item.title === selection.title; });
          if (!control || !control.chars.includes(selection.option.label)) return;
          if (context.infoMap[control.title] === selection.option.label) return;
          context.infoMap[control.title] = selection.option.label;
          execute(control.action);
          choices = explorationChoices();
        });
        choices.forEach(function (control) {
          if (control.type !== 'select' || !Array.isArray(control.chars) || !control.chars.some(contentKindLabel)) return;
          var selected = requested.find(function (item) { return item.title === control.title && control.chars.includes(item.option.label); });
          context.contentKind = contentKindLabel(selected ? selected.option.label : control.default || control.chars[0]);
        });
        return choices;
      }
      function selectedDirectory(filters) {
        if (filters && filters.explore) {
          var selected = JSON.parse(filters.explore);
          if (!isDiscoveryAction(selected.url)) { applyControls(filters); return selected; }
        }
        var choices = exploration(filters);
        var directories = choices.filter(function (item) { return item.url && !item.type; });
        if (!directories.length && choices.some(function (item) { return !item.url && /请先登[录陆]|需要登[录陆]|未登[录陆]|登[录陆]后/.test(String(item.title || '')); })) {
          throw new Error('NORI_SOURCE_LOGIN_REQUIRED');
        }
        // Personalized shelves require a separate upstream account; prefer a public catalog initially.
        return directories.find(function (item) { return !/[?&](session|sessionid)=(&|$)/.test(item.url) && item.url.indexOf('/tab/cai') < 0; }) || directories[0];
      }
      function filters(input) {
        if (input.query && !input.contentKind) return [];
        if (input.query && !raw.exploreUrl) return [];
        var choices = exploration(input.filters), result = [];
        var selectControls = choices.filter(function (item) {
          return item.type === 'select' && Array.isArray(item.chars) && item.chars.length > 0 && !/段评|气泡/.test(item.title);
        });
        if (input.query) selectControls = selectControls.filter(function (control) {
          return control.chars.some(function (label) {
            return contentKindLabel(label) != null;
          });
        });
        selectControls.forEach(function (control, index) {
          var selectedTitle = control.chars.includes(control.default) ? control.default : control.chars[0];
          var options = control.chars.map(function (label) { return {value: JSON.stringify({label: label, action: control.action, order: index, selected: selectedTitle}), title: label, contentKind: contentKindLabel(label)}; });
          if (options.length) {
            var defaultOption = options.find(function (option) { return option.title === selectedTitle; }) || options[0];
            result.push({id: 'control:' + control.title, title: control.title,
              defaultValue: defaultOption.value, options: options});
          }
        });
        if (input.query) return result;
        var directories = choices.filter(function (item) { return item.url && !item.type; });
        if (directories.length) {
          var selected = directories.find(function (item) { return !/[?&](session|sessionid)=(&|$)/.test(item.url) && item.url.indexOf('/tab/cai') < 0; }) || directories[0];
          result.push({id: 'explore', title: '分类', defaultValue: JSON.stringify({title: selected.title, url: selected.url}),
            options: directories.map(function (item) { return {value: JSON.stringify({title: item.title, url: item.url}), title: item.title}; })});
        }
        return result;
      }
      function search(page) {
        if (!String(raw.searchUrl || '').trim()) throw new Error('NORI_SOURCE_MISSING_KEY:searchUrl');
        if (!raw.ruleSearch || !String(raw.ruleSearch.bookList || '').trim()) throw new Error('NORI_SOURCE_MISSING_KEY:ruleSearch.bookList');
        if (!String(raw.ruleSearch.name || '').trim()) throw new Error('NORI_SOURCE_MISSING_KEY:ruleSearch.name');
        if (!String(raw.ruleSearch.bookUrl || '').trim()) throw new Error('NORI_SOURCE_MISSING_KEY:ruleSearch.bookUrl');
        context.page = page;
        var address = /^\s*(<js>|@js:)/i.test(raw.searchUrl) ? rule(raw.searchUrl, '') : raw.searchUrl;
        if (!String(address || '').trim()) throw new Error('NORI_SOURCE_VALUE_PARSE_FAILED:searchUrl');
        return books(address, raw.ruleSearch);
      }
      function chapterPage(address, chapterRules) {
        if (!chapterRules || !String(chapterRules.chapterList || '').trim()) throw new Error('NORI_SOURCE_MISSING_KEY:ruleToc.chapterList');
        if (!String(chapterRules.chapterName || '').trim()) throw new Error('NORI_SOURCE_MISSING_KEY:ruleToc.chapterName');
        if (!String(address || '').trim()) throw new Error('NORI_SOURCE_VALUE_PARSE_FAILED:ruleBookInfo.tocUrl');
        var listRule = String(chapterRules.chapterList).trim();
        var reverseChapters = false;
        if (listRule.charAt(0) === '-') {
          reverseChapters = true;
          listRule = listRule.slice(1).trim();
        } else if (listRule.charAt(0) === '+') {
          listRule = listRule.slice(1).trim();
        }
        var response = load(address), rows = rule(listRule, response, true, true, true);
        if (typeof rows === 'string') rows = responseJSON(rows);
        if (Array.isArray(rows) && rows.length === 1 && Array.isArray(rows[0])) rows = rows[0];
        if (!Array.isArray(rows)) throw new Error('NORI_SOURCE_CHAPTER_LIST_MISSING');
        var bookVariables = Object.assign({}, ruleVariables);
        var parsedChapters = rows.map(function (row) { return typeof row === 'string' && /^\s*</.test(row) ? domElement(row) : row; })
          .filter(function (row) { return !chapterRules.isVolume || !rule(chapterRules.isVolume, row); }).map(function (row) {
          ruleVariables = Object.assign({}, bookVariables);
          chapterVariables = {};
          if (typeof row === 'string' && /^\s*</.test(row)) row = domElement(row);
          var vip = chapterRules.isVip ? rule(chapterRules.isVip, row) : false;
          var paid = chapterRules.isPay ? rule(chapterRules.isPay, row) : false;
          var updateTime = chapterRules.updateTime ? field(chapterRules, 'updateTime', row) : '';
          var chapterName = field(chapterRules, 'chapterName', row);
          var chUrl = chapterRules.chapterUrl ? urlField(chapterRules, 'chapterUrl', row) : '';
          return {title: chapterName, url: wrap(chUrl || context.baseUrl || address),
            isLocked: (vip === true || vip === 'true') && !(paid === true || paid === 'true'),
            updateTime: updateTime || null, legadoVariables: Object.keys(ruleVariables).length ? Object.assign({}, ruleVariables) : null,
            legadoChapterVariables: Object.keys(chapterVariables).length ? Object.assign({}, chapterVariables) : null};
        }).filter(function (chapter) { return Boolean(chapter.title && chapter.url); });
        ruleVariables = bookVariables;
        var remainingCounts = {};
        for (var i = 0; i < parsedChapters.length; i++) {
          var chapterURL = parsedChapters[i].url;
          remainingCounts[chapterURL] = (remainingCounts[chapterURL] || 0) + 1;
        }
        var duplicatePrefix = 0;
        while (duplicatePrefix < parsedChapters.length) {
          var prefixURL = parsedChapters[duplicatePrefix].url;
          if (remainingCounts[prefixURL] <= 1) break;
          remainingCounts[prefixURL] -= 1;
          duplicatePrefix++;
        }
        var startIndex = (duplicatePrefix >= 2 || (duplicatePrefix === 1 && parsedChapters.length >= 3 && parsedChapters[0].url === parsedChapters[parsedChapters.length - 1].url))
          ? duplicatePrefix : 0;
        var seen = {};
        var firstIndex = {};
        var chapters = [];
        for (var j = startIndex; j < parsedChapters.length; j++) {
          var chapter = parsedChapters[j];
          if (seen[chapter.url]) continue;
          seen[chapter.url] = true;
          firstIndex[chapter.url] = j;
          chapters.push(chapter);
        }
        var latestRaw = startIndex > 0 ? parsedChapters.slice(0, startIndex) : [];
        if (startIndex === 0) {
          var trailingCount = 0;
          for (var k = parsedChapters.length - 1; k >= 0; k--) {
            var prevIndex = firstIndex[parsedChapters[k].url];
            if (typeof prevIndex !== 'number' || prevIndex >= k) break;
            trailingCount++;
          }
          if (trailingCount >= 2) {
            latestRaw = parsedChapters.slice(parsedChapters.length - trailingCount);
          }
        }
        var latestSeen = {};
        var latestChapters = [];
        for (var m = 0; m < latestRaw.length; m++) {
          var latestItem = latestRaw[m];
          if (latestSeen[latestItem.url]) continue;
          latestSeen[latestItem.url] = true;
          latestChapters.push(latestItem);
        }
        if (reverseChapters || book.reverseToc) chapters.reverse();
        chapters.forEach(function (chapter, index) { chapter.legadoNextChapterURL = index + 1 < chapters.length ? chapters[index + 1].url : null; });
        if (latestChapters.length >= 2) {
          var chapterOrder = {};
          for (var n = 0; n < chapters.length; n++) chapterOrder[chapters[n].url] = n;
          var firstOrder = chapterOrder[latestChapters[0].url];
          var lastOrder = chapterOrder[latestChapters[latestChapters.length - 1].url];
          if (typeof firstOrder === 'number' && typeof lastOrder === 'number' && firstOrder < lastOrder) {
            latestChapters.reverse();
          }
        }
        var next = chapterRules.nextTocUrl ? urlValues(rule(chapterRules.nextTocUrl, response)).find(function (url) {
          return host.url(url, context.baseUrl) !== context.baseUrl;
        }) : '';
        return {chapters: chapters, latestChapters: latestChapters.length ? latestChapters : null, nextCursor: next ? wrap(next) : null};
      }
      function detail(input) {
        var address = unwrap(input.book.detailURL), response = load(address), rules = raw.ruleBookInfo || {};
        Object.assign(book, {bookUrl: address, name: input.book.title, author: input.book.author || ''});
        if (input.book.contentKind === 'audio' && book.type === 0) book.type = 1;
        else if (input.book.contentKind === 'comic' && book.type === 0) book.type = 2;
        var data = rules.init ? rule(rules.init, response) : response;
        var title = (input.book.title ? optionalField(rules, 'name', data) : field(rules, 'name', data)) || input.book.title;
        var info = Object.assign({}, input.book, {title: title,
          author: optionalField(rules, 'author', data), summary: optionalField(rules, 'intro', data)});
        var cover = cleanImageURL(optionalField(rules, 'coverUrl', data));
        if (cover) info.coverURL = host.url(cover, home + '/');
        var attributes = Array.isArray(input.book.attributes) ? input.book.attributes.slice() : [];
        function setAttr(name, val) {
          if (!val) return;
          var idx = attributes.findIndex(function (a) { return a.name === name; });
          if (idx >= 0) attributes[idx] = {name: name, value: val};
          else attributes.push({name: name, value: val});
        }
        var words = optionalField(rules, 'wordCount', data);
        if (words) setAttr('字数', words);
        var kind = optionalField(rules, 'kind', data);
        if (kind) setAttr('分类', kind);
        var lastChapter = optionalField(rules, 'lastChapter', data);
        if (lastChapter) setAttr('最新章节', lastChapter);
        var updateTime = optionalField(rules, 'updateTime', data);
        if (updateTime) setAttr('更新时间', updateTime);
        info.attributes = attributes;
        info.legadoVariables = Object.keys(ruleVariables).length ? Object.assign({}, ruleVariables) : null;
        var resources = [];
        if (rules.downloadUrls) {
          var downloads = rule(rules.downloadUrls, data);
          if (typeof downloads === 'string') downloads = downloads.split(/\r?\n/).filter(Boolean);
          if (Array.isArray(downloads)) {
            downloads.forEach(function (item, idx) {
              var downloadStr = String(item).trim();
              if (!downloadStr) return;
              var parts = downloadStr.split(/[,，\t]/);
              var dUrl = parts.length > 1 ? parts[1].trim() : parts[0].trim();
              var dName = parts.length > 1 ? parts[0].trim() : (info.title + ' (离线下载 ' + (idx + 1) + ')');
              var ext = (dUrl.match(/\.(txt|epub|mobi|azw3|pdf|cbz|zip)(?:[?#]|$)/i) || [])[1] || '';
              var filename = /\.(txt|epub|mobi|azw3|pdf|cbz|zip)$/i.test(dName) || !ext ? dName : (dName + '.' + ext);
              var fullUrl = host.url(dUrl, home + '/');
              // Some rules return an internal book locator here; only expose supported download URLs.
              if (fullUrl && fullUrl.indexOf('https://') === 0) {
                resources.push({title: dName, kind: 'download', filename: filename, url: fullUrl});
              }
            });
          }
        }
        if ((context.book.type & 128) !== 0) return {book: info, chapters: [], resources: resources.length ? resources : null};
        var toc = (rules.tocUrl ? urlField(rules, 'tocUrl', data) : '') || address;
        context.book.tocUrl = toc;
        var page = chapterPage(toc, raw.ruleToc);
        var resolvedKind = inferredContentKind(data, context.book) || input.book.contentKind || null;
        if (resolvedKind) {
          info.contentKind = resolvedKind;
          if (book.type === 0 && resolvedKind === 'audio') book.type = 1;
          else if (book.type === 0 && resolvedKind === 'comic') book.type = 2;
        }
        return {book: info, chapters: page.chapters, latestChapters: page.latestChapters, resources: resources.length ? resources : null, nextChapterCursor: page.nextCursor};
      }
      function content(input) {
        if (input.deferReadingEffects !== true || context.chapter.index < 0) return contentBody(input);
        var actualIndex = book.durChapterIndex;
        // Prepare chapter-dependent players during fetch; Core presents their effects only after the chapter is displayed.
        // Keep the real reading position intact, including when this request is a prefetch.
        book.durChapterIndex = context.chapter.index;
        try { return contentBody(input); }
        finally { book.durChapterIndex = actualIndex; }
      }
      function contentBody(input) {
        if (definition.shushan && !session.authenticated && !loginHeader) throw new Error('NORI_SOURCE_LOGIN_REQUIRED');
        if (!raw.ruleContent || !String(raw.ruleContent.content || '').trim()) throw new Error('NORI_SOURCE_MISSING_KEY:ruleContent.content');
        lastAuthSignal = false;
        notice = '';
        notices = [];
        context.chapter.title = input.chapter.title;
        context.title = input.chapter.title;
        context.chapter.url = unwrap(input.chapter.url);
        var currentUrl = context.chapter.url;
        var allParagraphs = [], allImages = [], allBlocks = [];
        var chapterTitle = input.chapter.title;
        var visited = {};
        var maxPages = 15;
        while (currentUrl && !visited[currentUrl] && maxPages-- > 0) {
          visited[currentUrl] = true;
          var response = load(currentUrl);
          visited[context.baseUrl] = true;
          if (raw.ruleContent.title) {
            var extractedTitle = text(rule(raw.ruleContent.title, response)).trim();
            if (extractedTitle.indexOf('<') >= 0) {
              var firstTitleFragment = extractedTitle.split(/\r?\n/).find(function (part) {
                return host.call('legadoHTML', [part]).text.trim().length > 0;
              }) || extractedTitle;
              extractedTitle = host.call('legadoHTML', [firstTitleFragment]).text.replace(/\s+/g, ' ').trim();
            }
            if (extractedTitle) chapterTitle = extractedTitle;
          }
          var value = text(rule(raw.ruleContent.content, response, true, false, false, true));
          if (definition.shushan && value.length > 256 && /^[A-Za-z0-9+/=]+$/.test(value)) throw new Error('NORI_LEGADO_ENCODED_CONTENT');
          var replacement = raw.ruleContent.replaceRegex;
          if (replacement) {
            var replacements = Array.isArray(replacement) ? replacement : [replacement];
            replacements.forEach(function (rep) {
              if (typeof rep === 'string' && rep) {
                var parts = rep.replace(/^##/, '').split('##');
                value = value.replace(replacementRegex(parts[0]), parts[1] || '');
              }
            });
          }
          var isKnownAudio = raw.bookSourceType === 1 || book.type === 1 || (book.type & 32) !== 0;
          var audioMedia = extractAudioMedia(value, isKnownAudio);
          if (audioMedia) {
            var subParagraphs = Array.isArray(audioMedia.trailingLines) ? audioMedia.trailingLines.slice() : [];
            if (raw.ruleContent.subContent && String(raw.ruleContent.subContent).trim()) {
              try {
                var rawSub = text(rule(raw.ruleContent.subContent, response, true, false, false, true));
                if (rawSub) {
                  var subText = rawSub.indexOf('<') >= 0 ? host.call('legadoHTML', [rawSub]).text : rawSub;
                  subParagraphs = String(subText || '').split(/\r?\n/).map(function (line) { return line.trim(); }).filter(Boolean);
                }
              } catch (_) {}
            }
            return {
              title: chapterTitle,
              paragraphs: subParagraphs,
              pages: [],
              blocks: subParagraphs.length ? subParagraphs.map(function (t) { return {kind: 'text', text: t}; }) : null,
              audioURL: audioMedia.url,
              audioHeaders: audioMedia.headers
            };
          }
          var imageOptions = {};
          var cachedCommentHost = null, cachedCommentSession = null;
          function resolveShushanCommentURL(rawArgs) {
            var decoded = String(rawArgs || '')
              .replace(/&quot;/gi, '"')
              .replace(/&#39;|&apos;/gi, "'")
              .replace(/\\(['"])/g, '$1');
            var parts = [], matcher = /(?:'([^']*)'|"([^"]*)"|([^,\s]+))/g, m;
            while ((m = matcher.exec(decoded)) !== null) {
              parts.push(m[1] != null ? m[1] : m[2] != null ? m[2] : m[3]);
            }
            if (parts.length < 3) return null;
            if (cachedCommentHost === null) {
              cachedCommentHost = '';
              try {
                var hostValue = execute('typeof getHost==="function"?getHost.call(this):""');
                if (typeof hostValue === 'string' && /^https?:\/\//i.test(hostValue.trim())) {
                  cachedCommentHost = hostValue.trim().replace(/\/+$/, '');
                }
              } catch (_) {}
              if (!cachedCommentHost && /^https?:\/\//i.test(requestBase || '')) {
                var originMatch = String(requestBase).match(/^(https?:\/\/[^\/?#]+)/i);
                if (originMatch) cachedCommentHost = originMatch[1];
              }
              if (!cachedCommentHost && /^https?:\/\//i.test(home || '') && !/\.invalid\/?$/.test(home)) {
                cachedCommentHost = String(home).replace(/\/+$/, '');
              }
            }
            if (!cachedCommentHost) return null;
            if (cachedCommentSession === null) {
              cachedCommentSession = '';
              try {
                var sessionValue = execute('(typeof getSessionId==="function"?getSessionId.call(this):"")||(typeof getSessionIdFromCookie==="function"?getSessionIdFromCookie.call(this):"")||""');
                if (typeof sessionValue === 'string') cachedCommentSession = sessionValue.trim();
              } catch (_) {}
            }
            var query = 'tab=paras'
              + '&book_id=' + encodeURIComponent(parts[0] || '')
              + '&item_id=' + encodeURIComponent(parts[1] || '')
              + '&para=' + encodeURIComponent(parts[2] || '')
              + '&source=' + encodeURIComponent(parts[4] || '');
            if (cachedCommentSession) query += '&session=' + encodeURIComponent(cachedCommentSession);
            return cachedCommentHost + '/comment?' + query;
          }
          function rewriteShowCmtCalls(fragment, outerQuote) {
            return String(fragment).replace(/showCmt\s*\(([^)]*)\)/g, function (full, rawArgs) {
              var commentUrl = resolveShushanCommentURL(rawArgs);
              if (!commentUrl) return full;
              var innerQuote = outerQuote === "'" ? '"' : "'";
              return 'showPara(' + innerQuote + commentUrl + innerQuote + ')';
            });
          }
          value = value.replace(/(<img\b[^>]*?\bsrc=)(["'])([^"'<>]*),\s*(\{(?:[^{}]|\{[^{}]*\})*\})\2/gi, function (match, prefix, quote, url, options) {
            var hasCommentAction = /['"]?(?:click|js)['"]?\s*:/i.test(options);
            var parsedOptions = null;
            try { parsedOptions = optionsJSON(options); } catch (_) {}
            if (hasCommentAction || (parsedOptions && (parsedOptions.click || parsedOptions.js))) {
              var rewrittenOptions = rewriteShowCmtCalls(options, quote);
              return prefix + quote + url + ',' + rewrittenOptions + quote;
            }
            if (parsedOptions) {
              var resolved = host.url(url, context.baseUrl || home + '/');
              imageOptions[resolved] = typeof parsedOptions.headers === 'string' ? optionsJSON(parsedOptions.headers) : parsedOptions.headers || {};
            }
            return prefix + quote + url + quote;
          });
          value = value.replace(/(\b(?:onPress|onclick)\s*=\s*)(["'])([^"'<>]*showCmt\s*\([^)]*\)[^"'<>]*)\2/gi, function (_, prefix, quote, expr) {
            return prefix + quote + rewriteShowCmtCalls(expr, quote) + quote;
          });
          var isKnownComic = raw.bookSourceType === 2 || book.type === 2 || (book.type & 64) !== 0;
          // Aggregates also return bare page URLs, sometimes joined with literal backslash-n markers.
          var imageLines = isKnownComic && value.indexOf('<') < 0
            ? value.split(/\r?\n|\\r\\n|\\n|\\r/).map(function (line) { return line.trim(); }).filter(function (line) { return /^https?:\/\//i.test(line); }) : [];
          var parsed = imageLines.length ? {text: '', images: imageLines, blocks: []} : host.call('legadoHTML', [value]);
          var paragraphs = parsed.text.split(/\r?\n/).map(function (line) { return line.trim(); }).filter(Boolean);
          var images = parsed.images.map(function (url) {
            var cleanUrl = cleanImageURL(url);
            return cleanUrl ? host.url(cleanUrl, context.baseUrl || home + '/') : null;
          }).filter(Boolean);
          allParagraphs = allParagraphs.concat(paragraphs);
          allImages = allImages.concat(images);
          if (Array.isArray(parsed.blocks)) {
            allBlocks = allBlocks.concat(parsed.blocks);
            if (images.length) {
              allBlocks = allBlocks.concat(images.map(function (u) { return {kind: 'image', url: u, imageHeaders: imageOptions[u] || null}; }));
            }
          }
          if (raw.ruleContent.nextContentUrl) {
            var next = urlValues(rule(raw.ruleContent.nextContentUrl, response)).find(function (url) {
              var resolved = host.url(url, context.baseUrl);
              return resolved && !visited[resolved] && resolved !== context.nextChapterUrl;
            });
            if (next && next !== currentUrl) {
              var nextResolved = host.url(next, context.baseUrl);
              currentUrl = nextResolved !== currentUrl ? nextResolved : null;
            } else {
              currentUrl = null;
            }
          } else {
            currentUrl = null;
          }
        }
        if (allParagraphs.length && !allImages.length) {
          var joinedContent = allParagraphs.join('\n').trim();
          if (joinedContent.length <= 240 && (isLoginPromptText(joinedContent) || (lastAuthSignal && hasConfiguredLogin() && isUnauthenticated()))) {
            throw new Error('NORI_SOURCE_LOGIN_REQUIRED');
          }
        }
        if (!allParagraphs.length && !allImages.length) {
          if (requestFailure) throw requestFailure;
          if (lastAuthSignal || notices.some(isLoginPromptText) || (hasConfiguredLogin() && isUnauthenticated())) throw new Error('NORI_SOURCE_LOGIN_REQUIRED');
          throw new Error('NORI_SOURCE_VALUE_PARSE_FAILED:ruleContent.content');
        }
        return {title: chapterTitle, paragraphs: allParagraphs, pages: allImages, blocks: allBlocks.length ? allBlocks : null, imageHeaders: configuredMediaHeaders()};
      }
      function loginControls() {
        var value = raw.loginUi || raw.loginUI;
        if (!value || value === '[]' || (Array.isArray(value) && !value.length)) {
          return [{name:'用户名',type:'text'},{name:'密码',type:'password'}];
        }
        // Legado also accepts array literals with comments, trailing commas and unquoted keys.
        if (!Array.isArray(value)) {
          value = String(value).trim().charAt(0) === '[' ? execute('(' + value + ')') : rule(String(value), '', false);
          if (typeof value === 'string') value = JSON.parse(value);
        }
        if (!shushanV6 || !Array.isArray(value)) return value;
        return value.flatMap(function (control) {
          if (control.type !== 'button' || !/^\s*user\s*\(\s*\)\s*;?\s*$/.test(control.action || '')) return [control];
          return [control, {name:'重新登录网页',type:'button',action:control.action,refreshesWebSession:true}];
        });
      }
      function loginAction() {
        var script = String(raw.loginUrl || '').replace(/^@js:/, '').replace(/^<js>/, '').replace(/<\/js>\s*$/, '');
        var action = input.action == null ? "if(typeof login!=='function')throw new Error('Login function missing');login.call(this);" : String(input.action);
        context.result = infoMap(Object.assign({}, loginInfo));
        if (/^https?:\/\//.test(action)) java.startBrowserAwait(action, raw.bookSourceName || '');
        else {
          var simpleAction = action.match(/^\s*([A-Za-z_$][\w$]*)\s*\(\s*\)\s*;?\s*$/);
          var invocation = simpleAction ? '(typeof ' + simpleAction[1] + ' === "undefined" ? null : (' + simpleAction[1] + '(), true))' : action;
          var executed = execute((/^https?:\/\//.test(script) ? '' : script) + '\n;\n' + invocation);
          // Some web-only panels declare an obsolete button name after opening their page at top level.
          // Only accept that missing no-argument action when this invocation actually opened the browser.
          if (simpleAction && executed === null && !browserRequested) throw new ReferenceError(simpleAction[1] + ' is not defined');
        }
        return {state:sourceState(),messages:notices};
      }
      function readingAction() {
        var rules = raw.ruleContent || {}, paying = input.event === 'pay';
        if (paying && input.userInitiated !== true) throw new Error('NORI_LEGADO_PAYMENT_REQUIRES_CONFIRMATION');
        var program = paying ? rules.payAction : rules.callBackJs;
        if (!String(program || '').trim()) return {handled:false,messages:[]};
        context.event = input.event;
        context.buttonID = input.buttonID || '';
        context.baseUrl = context.chapter.url || book.bookUrl || context.baseUrl;
        context.result = false;
        var value = execute(String(program).replace(/^\s*@js:/, '').replace(/^\s*<js>/, '').replace(/<\/js>\s*$/, ''));
        var handled = paying ? value === true || context.result === true
          : typeof value === 'boolean' ? value : context.result === true || effects.length > 0 || notices.length > 0;
        return {handled:handled,messages:notices};
      }
      function preUpdate() {
        var program = raw.ruleToc && raw.ruleToc.preUpdateJs;
        if (!String(program || '').trim()) return {handled:false,messages:[]};
        execute(String(program).replace(/^\s*@js:/, '').replace(/^\s*<js>/, '').replace(/<\/js>\s*$/, ''));
        if (refreshTocRequested) book.tocUrl = '';
        return {handled:true,messages:notices};
      }
      function imageDecode() {
        var bytes = input.result || [], program = raw.ruleContent && raw.ruleContent.imageDecode;
        if (!String(program || '').trim()) return {bytes:bytes};
        context.src = input.src || '';
        context.result = bytes;
        var decoded = execute(String(program).replace(/^\s*@js:/, '').replace(/^\s*<js>/, '').replace(/<\/js>\s*$/, ''));
        if (decoded === undefined) decoded = context.result;
        if (decoded instanceof ArrayBuffer) decoded = new Uint8Array(decoded);
        if (!Array.isArray(decoded) && !ArrayBuffer.isView(decoded)) throw new Error('NORI_LEGADO_INVALID_IMAGE_BYTES');
        return {bytes:Array.from(decoded)};
      }
      function readingExplore() {
        var page = input.cursor ? Number(input.cursor) : 1;
        context.page = page;
        var rules = raw.ruleExplore && raw.ruleExplore.bookList ? raw.ruleExplore : raw.ruleSearch || {};
        var loaded = bookPage(input.url, rules);
        return {books:loaded.books,nextCursor:nextCatalogCursor(input.url, page, loaded)};
      }
      return {filters: filters, search: search, detail: detail, content: content, loginControls:loginControls, loginAction:loginAction,
        readingAction:readingAction,preUpdate:preUpdate,imageDecode:imageDecode,readingExplore:readingExplore,
        chapterPage: function (input) { return chapterPage(unwrap(input.cursor), raw.ruleToc); },
        catalog: function (input) {
          var page = input.cursor ? Number(input.cursor) : 1;
          if (input.query) {
            // refreshExplore can derive request parameters from the changed mode (for example a search tab).
            if (raw.exploreUrl && Object.keys(input.filters || {}).some(function (key) { return key.indexOf('control:') === 0; })) exploration(input.filters);
            else applyControls(input.filters);
            return {books: search(page)};
          }
          context.page = page;
          var directory = selectedDirectory(input.filters);
          if (!directory) {
            // Some source scripts turn a failed discovery request into an empty notice row.
            if (requestFailure) throw requestFailure;
            throw new Error('NORI_SOURCE_CATALOG_UNAVAILABLE');
          }
          var address = directory.url;
          // Shushan 5.66 uses an offset where this API requires a zero-based page index.
          if (shushanLegacy && /^https:\/\/fanqienovel\.com\/api\/node\/publication\/list\?/.test(address)) {
            address = address.replace(/([?&]page_index=)[^&]*/, '$1{{page-1}}');
          }
          var exploreRules = (raw.ruleExplore && raw.ruleExplore.bookList) ? raw.ruleExplore : (raw.ruleSearch || {});
          var explorePrefix = (raw.ruleExplore && raw.ruleExplore.bookList) ? 'ruleExplore' : 'ruleSearch';
          if (!exploreRules || !String(exploreRules.bookList || '').trim()) throw new Error('NORI_SOURCE_MISSING_KEY:ruleExplore.bookList');
          if (!String(exploreRules.name || '').trim()) throw new Error('NORI_SOURCE_MISSING_KEY:' + explorePrefix + '.name');
          if (!String(exploreRules.bookUrl || '').trim()) throw new Error('NORI_SOURCE_MISSING_KEY:' + explorePrefix + '.bookUrl');
          var loaded = bookPage(address, exploreRules);
          return {books: loaded.books, title: directory.title, nextCursor: nextCatalogCursor(address, page, loaded)};
        }};
    }
    return {manifest: manifest,
      runtimeState: function () { return runtimeSnapshot ? runtimeSnapshot() : null; },
      readingCapabilities: function(input) {
        var definition = payload.definitions.find(function(item){return item.id === input.siteID;});
        if (!definition) throw new Error('Unknown JSON source');
        var raw = definition.raw, rules = raw.ruleContent || {}, callback = String(rules.callBackJs || '');
        var events = ['read','addBookShelf','delBookShelf','clickCustomButton','clickAuthor','clickBookName','longClickAuthor'];
        var declared = callback ? events.filter(function(event){return new RegExp('[\'\"]' + event + '[\'\"]').test(callback);}) : [];
        return {events:callback && !declared.length ? events : declared,
          customButton:!!raw.customButton,payAction:!!String(rules.payAction || '').trim(),
          imageDecode:!!String(rules.imageDecode || '').trim(),preUpdate:!!String(raw.ruleToc && raw.ruleToc.preUpdateJs || '').trim()};
      },
      readingAction:function(input){return engine(input).readingAction();},
      preUpdate:function(input){return engine(input).preUpdate();},
      imageDecode:function(input){return engine(input).imageDecode();},
      readingExplore:function(input){return engine(input).readingExplore();},
      loginControls:function(input){input.loginControls=true;return engine(input).loginControls();},
      loginAction:function(input){input.loginAction=true;return engine(input).loginAction();},
      catalogFilters: function (input) { return engine(input).filters(input); },
      catalog: function (input) { return engine(input).catalog(input); },
      search: function (input) { return engine(input).search(input.page || 1); },
      home: function (input) { var page = engine(input).catalog(input); return [{id: 'explore', title: page.title || '', tabTitle: page.title || '', books: page.books}]; },
      detail: function (input) { return engine(input).detail(input); },
      chapters: function (input) { return engine(input).chapterPage(input); },
      content: function (input) { return engine(input).content(input); }
    };
  }
  return {create: create};
})(host);
