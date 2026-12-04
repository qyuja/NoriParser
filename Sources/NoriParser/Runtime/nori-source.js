/* Nori Source. This SDK deliberately does not load the legacy global host/java API. */
globalThis.Nori = (function () {
  'use strict';
  const native = globalThis.__native, register = globalThis.__registerModules, checkModules = globalThis.__checkModules;
  delete globalThis.__native; delete globalThis.__registerModules; delete globalThis.__checkModules;
  const own = (o,k) => Object.prototype.hasOwnProperty.call(o,k);
  const fail = (code, message, path) => { throw new Error('NORI_PROTOCOL_' + code + ':' + (path || '')); };
  const clone = x => JSON.parse(JSON.stringify(x));
  const moduleName = name => name.split('/').filter(part => part !== '.' && part !== '').join('/');
  function moduleSources(modules) {
    const result = Object.create(null);
    for (const [name,source] of Object.entries(modules)) {
      const normalized = moduleName(name);
      if (own(result,normalized)) fail('invalid_definition','','/modules');
      result[normalized] = source;
    }
    return result;
  }
  const freeze = x => { if (x && typeof x === 'object') { Object.values(x).forEach(freeze); Object.freeze(x); } return x; };
  function call(operation, ...args) {
    const response = JSON.parse(native(JSON.stringify({operation,arguments:args})));
    if (response.error) {
      const error = new Error(response.error);
      if (response.diagnostic) Object.assign(error,response.diagnostic);
      throw error;
    }
    return response.value;
  }
  function pointer(value, path) {
    if (path === '') return value;
    for (const part of path.slice(1).split('/')) {
      const key = part.replace(/~1/g,'/').replace(/~0/g,'~');
      if (value === null || typeof value !== 'object' || !own(value,key)) return null;
      value = value[key];
    }
    return value === undefined ? null : value;
  }

  /* RFC 9535 parser. Queries are interpreted as node lists; matched arrays are never flattened. */
  function jsonPath(value, text, all) {
    let pos = 0;
    const invalid = () => fail('value_invalid', '', '/jsonpath');
    const white = () => { while (/[ \t\r\n]/.test(text[pos] || '\x00')) pos++; };
    function string() {
      const quote = text[pos++]; let result = '';
      while (pos < text.length) {
        let c = text[pos++];
        if (c === quote) return result;
        if (c.charCodeAt(0) < 32) invalid();
        if (c !== '\\') { result += c; continue; }
        c = text[pos++];
        const escapes = {'b':'\b','f':'\f','n':'\n','r':'\r','t':'\t','/':'/','\\':'\\'};
        if (c === quote) result += c;
        else if (own(escapes,c)) result += escapes[c];
        else if (c === 'u') {
          const hex = text.slice(pos,pos+4); if (!/^[\da-fA-F]{4}$/.test(hex)) invalid();
          let code = parseInt(hex,16); pos += 4;
          if (code >= 0xd800 && code <= 0xdbff) {
            if (text.slice(pos,pos+2) !== '\\u' || !/^[\da-fA-F]{4}$/.test(text.slice(pos+2,pos+6))) invalid();
            const low = parseInt(text.slice(pos+2,pos+6),16);
            if (low < 0xdc00 || low > 0xdfff) invalid();
            result += String.fromCharCode(code,low); pos += 6;
          } else { if (code >= 0xdc00 && code <= 0xdfff) invalid(); result += String.fromCharCode(code); }
        } else invalid();
      }
      invalid();
    }
    function integer(optional) {
      const match = /^-?(?:0|[1-9][0-9]*)/.exec(text.slice(pos));
      if (!match) { if (optional) return null; invalid(); }
      const result = Number(match[0]); pos += match[0].length;
      if (!Number.isSafeInteger(result) || match[0] === '-0') invalid();
      return result;
    }
    const isNameStart = c => c && /[A-Za-z_\u0080-\uFFFF]/u.test(c);
    const isName = c => c && /[A-Za-z_0-9\u0080-\uFFFF]/u.test(c);
    function query() {
      const start = text[pos++]; if (start !== '$' && start !== '@') invalid();
      const segments = [];
      while (pos < text.length) {
        const beforeSpace = pos; white();
        if (text[pos] !== '.' && text[pos] !== '[') { pos = beforeSpace; break; }
        let descendant = false, selectors = [];
        if (text[pos] === '.') {
          pos++; if (text[pos] === '.') { descendant = true; pos++; }
          if (text[pos] === '*') { pos++; selectors.push({type:'wild'}); }
          else if (text[pos] !== '[') {
            if (!isNameStart(text[pos])) invalid(); let name = text[pos++];
            while (isName(text[pos])) name += text[pos++]; selectors.push({type:'name',value:name});
          }
        } else if (text[pos] !== '[') break;
        if (!selectors.length && text[pos] === '[') {
          pos++; white();
          while (true) {
            let selector;
            if (text[pos] === '"' || text[pos] === "'") selector = {type:'name',value:string()};
            else if (text[pos] === '*') { pos++; selector = {type:'wild'}; }
            else if (text[pos] === '?') { pos++; white(); selector = {type:'filter',value:logicalOr()}; }
            else {
              const first = integer(true); white();
              if (text[pos] === ':') {
                pos++; white(); const end = integer(true); white(); let step = 1;
                if (text[pos] === ':') { pos++; white(); const parsed = integer(true); if (parsed !== null) step = parsed; }
                selector = {type:'slice',start:first,end,step};
              } else { if (first === null) invalid(); selector = {type:'index',value:first}; }
            }
            selectors.push(selector); white();
            if (text[pos] === ']') { pos++; break; }
            if (text[pos++] !== ',') invalid(); white();
          }
        }
        if (!selectors.length) invalid(); segments.push({descendant,selectors});
      }
      return {type:'query',start,segments};
    }
    function atom() {
      white(); const c = text[pos];
      if (c === '$' || c === '@') return query();
      if (c === '"' || c === "'") return {type:'literal',value:string()};
      if (c === '(') { pos++; const node = logicalOr(); white(); if (text[pos++] !== ')') invalid(); return {type:'group',value:node}; }
      const name = /^[a-z][a-z0-9_]*/.exec(text.slice(pos));
      if (name) {
        pos += name[0].length;
        if (['true','false','null'].includes(name[0])) return {type:'literal',value:JSON.parse(name[0])};
        if (text[pos++] !== '(') invalid(); const args = []; white();
        if (text[pos] !== ')') while (true) { args.push(logicalOr()); white(); if (text[pos] !== ',') break; pos++; }
        if (text[pos++] !== ')' || !['length','count','match','search','value'].includes(name[0])) invalid();
        if (args.length !== (['match','search'].includes(name[0]) ? 2 : 1)) invalid();
        return {type:'function',name:name[0],args};
      }
      const num = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(text.slice(pos));
      if (!num) invalid(); pos += num[0].length;
      return {type:'literal',value:Number(num[0])};
    }
    function comparison() {
      white(); if (text[pos] === '!' && text[pos+1] !== '=') { pos++; return {type:'not',value:comparison()}; }
      const left = atom(); white(); const op = /^(==|!=|<=|>=|<|>)/.exec(text.slice(pos));
      if (!op) return left;
      pos += op[0].length; return {type:'compare',op:op[0],left,right:atom()};
    }
    function logicalAnd() { let n = comparison(); white(); while (text.slice(pos,pos+2) === '&&') { pos += 2; n = {type:'and',left:n,right:comparison()}; white(); } return n; }
    function logicalOr() { let n = logicalAnd(); white(); while (text.slice(pos,pos+2) === '||') { pos += 2; n = {type:'or',left:n,right:logicalAnd()}; white(); } return n; }
    function type(node) {
      const asValue = t => t === 'value' || t === 'singular';
      const asLogical = t => t === 'logical' || t === 'singular' || t === 'nodes';
      if (node.type === 'literal') return 'value';
      if (node.type === 'query') {
        for (const segment of node.segments) for (const selector of segment.selectors)
          if (selector.type === 'filter' && !asLogical(type(selector.value))) invalid();
        return node.segments.every(s => !s.descendant && s.selectors.length === 1 && ['name','index'].includes(s.selectors[0].type)) ? 'singular' : 'nodes';
      }
      if (node.type === 'compare') { if (!asValue(type(node.left)) || !asValue(type(node.right))) invalid(); return 'logical'; }
      if (node.type === 'not' || node.type === 'group') { if (!asLogical(type(node.value))) invalid(); return 'logical'; }
      if (node.type === 'and' || node.type === 'or') { if (!asLogical(type(node.left)) || !asLogical(type(node.right))) invalid(); return 'logical'; }
      const args = node.args.map(type);
      if (node.name === 'count' || node.name === 'value') { if (!['nodes','singular'].includes(args[0])) invalid(); return 'value'; }
      if (!args.every(asValue)) invalid();
      return node.name === 'length' ? 'value' : 'logical';
    }
    const missing = Symbol('Nothing');
    const listKey = Symbol('NodeList');
    const nodes = values => ({[listKey]:values});
    const asValue = x => x && x[listKey] ? x[listKey].length === 1 ? x[listKey][0] : missing : x;
    const truth = x => x && x[listKey] ? x[listKey].length > 0 : x === true;
    const equal = (a,b) => {
      if (a === missing || b === missing) return a === b;
      if (a === b) return true;
      if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
      const keys = Object.keys(a); return keys.length === Object.keys(b).length && keys.every(k => own(b,k) && equal(a[k],b[k]));
    };
    function evaluate(expr, current, root) {
      if (expr.type === 'literal') return expr.value;
      if (expr.type === 'query') return nodes(run(expr,current,root));
      if (expr.type === 'group') return truth(evaluate(expr.value,current,root));
      if (expr.type === 'not') return !truth(evaluate(expr.value,current,root));
      if (expr.type === 'and') return truth(evaluate(expr.left,current,root)) && truth(evaluate(expr.right,current,root));
      if (expr.type === 'or') return truth(evaluate(expr.left,current,root)) || truth(evaluate(expr.right,current,root));
      if (expr.type === 'compare') {
        const a = asValue(evaluate(expr.left,current,root)), b = asValue(evaluate(expr.right,current,root));
        const eq = equal(a,b), ordered = typeof a === typeof b && ['number','string'].includes(typeof a);
        return expr.op === '==' ? eq : expr.op === '!=' ? !eq : expr.op === '<' ? ordered && a < b : expr.op === '>' ? ordered && a > b : expr.op === '<=' ? eq || ordered && a < b : eq || ordered && a > b;
      }
      const args = expr.args.map(x => evaluate(x,current,root)), arg = asValue(args[0]);
      if (expr.name === 'count') { if (!args[0] || !args[0][listKey]) invalid(); return args[0][listKey].length; }
      if (expr.name === 'value') { if (!args[0] || !args[0][listKey]) invalid(); return arg; }
      if (expr.name === 'length') return typeof arg === 'string' ? [...arg].length : arg && typeof arg === 'object' ? Object.keys(arg).length : missing;
      const pattern = asValue(args[1]); if (typeof arg !== 'string' || typeof pattern !== 'string') return false;
      // I-Regexp's dot excludes CR/LF, but includes Unicode line/paragraph separators.
      if (/\(\?|\\[1-9bB]/.test(pattern)) return false;
      let translated = '', inClass = false;
      for (let i=0;i<pattern.length;i++) {
        const char=pattern[i];
        if(char==='\\') { translated+=char+(pattern[++i]||''); continue; }
        if(char==='[') inClass=true; if(char===']') inClass=false;
        translated += char==='.' && !inClass ? '[^\\r\\n]' : char;
      }
      try { return new RegExp(expr.name === 'match' ? '^(?:' + translated + ')$' : translated,'u').test(arg); } catch (_) { return false; }
    }
    function children(n) { return n && typeof n === 'object' ? Object.values(n) : []; }
    function run(q, current, root) {
      let list = [q.start === '$' ? root : current];
      for (const segment of q.segments) {
        let result = [];
        function select(n) {
          for (const selector of segment.selectors) {
            if (selector.type === 'wild') result.push(...children(n));
            else if (selector.type === 'name') { if (n && typeof n === 'object' && !Array.isArray(n) && own(n,selector.value)) result.push(n[selector.value]); }
            else if (selector.type === 'index') { if (Array.isArray(n)) { const i = selector.value < 0 ? n.length + selector.value : selector.value; if (i >= 0 && i < n.length) result.push(n[i]); } }
            else if (selector.type === 'filter') { for (const child of children(n)) if (truth(evaluate(selector.value,child,root))) result.push(child); }
            else if (Array.isArray(n) && selector.step !== 0) {
              const len = n.length, step = selector.step;
              const normalize = (i, lower, upper) => Math.max(lower,Math.min(upper,i < 0 ? len+i : i));
              let start = selector.start === null ? step > 0 ? 0 : len-1 : normalize(selector.start,step > 0 ? 0 : -1,step > 0 ? len : len-1);
              const end = selector.end === null ? step > 0 ? len : -1 : normalize(selector.end,step > 0 ? 0 : -1,step > 0 ? len : len-1);
              for (let i = start; step > 0 ? i < end : i > end; i += step) result.push(n[i]);
            }
          }
          if (segment.descendant) for (const child of children(n)) select(child);
        }
        list.forEach(select); list = result;
      }
      return list;
    }
    if (text[pos] !== '$') invalid(); const ast = query(); if (pos !== text.length) invalid(); type(ast);
    const matches = run(ast,value,value); return all ? matches : matches.length ? matches[0] : null;
  }

  async function run(pkg, config) {
    const fail = (code,message = '',path = '') => { call('raise',code,message,path); throw new Error('NORI_PROTOCOL_source_error:'); };
    delete globalThis.Nori;
    const sources = moduleSources(pkg.modules || {});
    register(sources);
    const site = pkg.sites.find(s => s.id === config.siteID);
    if (!site) fail('invalid_definition','','/siteID');
    const supported = new Set(config.capabilities);
    function canonicalCapability(name) {
      const current = name.replace(/-v[12]$/, '');
      const suffix = current === 'core' || current === 'script' ? '-v2' : '-v1';
      return supported.has(current) && name === current + suffix ? current : name;
    }
    const declared = new Set([...(pkg.requires || []),...(site.requires || [])].map(canonicalCapability));
    const need = cap => { if (!declared.has(cap) || !supported.has(cap)) fail('unsupported_feature','',cap); };
    let phase = 'initializing';
    let phaseViolation = false;
    const allow = () => { if (phase !== 'operation' && phase !== 'authentication') { phaseViolation = true; fail('unsupported_feature','','/phase'); } };
    const modules = new Map();
    for (const name of Object.keys(sources)) modules.set(name,await import(name));
    async function prepare(value) {
      if (!value || typeof value !== 'object') return;
      if (own(value,'literal')) return;
      if (typeof value.module === 'string' && typeof value.export === 'string') {
        const name = moduleName(value.module);
        if (!modules.has(name)) modules.set(name,await import(name));
        if (typeof modules.get(name)[value.export] !== 'function') fail('invalid_definition','','/modules/export');
        return;
      }
      for (const child of Object.values(value)) await prepare(child);
    }
    let operation = config.operation === 'login' || config.operation === 'sessionCheck' ? null : site.operations[config.operation];
    const session = config.sessionID ? site.sessions && site.sessions[config.sessionID] : null;
    if (config.operation === 'sessionCheck') operation = session && session.check;
    await prepare(operation || (config.operation === 'login' ? session : {}));
    const input = freeze(config.input);
    const handles = new WeakMap(), responses = new WeakMap();
    const stringArgument = value => { if (typeof value !== 'string') fail('value_invalid','','/argument'); return value; };
    const limits = config.host.limits;
    const state = clone(config.state || {});
    const cache = clone(config.cache || {});
    function handle(id) { const value = Object.freeze(Object.create(null)); handles.set(value,id); return value; }
    function unhandle(value) { const id = value && handles.get(value); if (!id) fail('value_invalid','','/dom/handle'); return id; }
    function bridgeValue(value) {
      if (value && handles.has(value)) return {handle:handles.get(value)};
      if (Array.isArray(value)) return value.map(bridgeValue);
      return value;
    }
    function restoreValue(value) {
      if (value && typeof value === 'object' && own(value,'handle')) return handle(value.handle);
      return Array.isArray(value) ? value.map(restoreValue) : value;
    }
    function assertJSON(value, seen = new Set()) {
      if (value === null || ['string','boolean'].includes(typeof value)) return;
      if (typeof value === 'number') { if (!Number.isFinite(value)) fail('value_invalid'); return; }
      if (!value || typeof value !== 'object' || ArrayBuffer.isView(value) || value instanceof ArrayBuffer || handles.has(value) || zipHandles.has(value) || responses.has(value) || seen.has(value)) fail('value_invalid','','/result');
      seen.add(value); for (const child of Object.values(value)) if (child !== undefined) assertJSON(child,seen); seen.delete(value);
    }
    const dom = Object.freeze({
      parse(value) { need('html'); return handle(call('domParse',responses.has(value) ? {response:responses.get(value).id} : {html:value})); },
      select(root,selector) { need('css'); const ids = call('domSelect',unhandle(root),stringArgument(selector)); return ids.length ? handle(ids[0]) : null; },
      selectAll(root,selector) { need('css'); return call('domSelect',unhandle(root),stringArgument(selector)).map(handle); },
      text(node) { need('html'); return call('domRead',unhandle(node),'text'); },
      ownText(node) { need('html'); return call('domRead',unhandle(node),'ownText'); },
      html(node) { need('html'); return call('domRead',unhandle(node),'html'); },
      attr(node,name) { need('html'); return call('domRead',unhandle(node),'attr',stringArgument(name)); },
      free(root) { need('html'); call('domFree',unhandle(root)); },
      xpath(root,expression,options = {}) {
        need('xpath'); need('html');
        if (options.attr !== undefined && options.read !== undefined) fail('value_invalid','','/dom/xpath');
        return restoreValue(call('xpath',unhandle(root),stringArgument(expression),options.read || 'text',options.attr || null,!!options.all));
      }
    });
    const json = Object.freeze({query(value,path,options) { need('json'); need('jsonpath'); return jsonPath(responses.has(value) ? value.json() : value,stringArgument(path),!!(options && options.all)); }});
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const bytesArgument = value => {
      if (!(value instanceof Uint8Array) || value.byteLength > limits.maxBinaryBytes) fail('value_invalid','','/binary');
      return value;
    };
    function toBase64(value) {
      const bytes = bytesArgument(value), chunks = [];
      for (let offset = 0; offset < bytes.length; offset += 12288) {
        let chunk = '';
        for (let i = offset; i < Math.min(bytes.length,offset + 12288); i += 3) {
          const a=bytes[i], b=bytes[i+1], c=bytes[i+2];
          chunk += alphabet[a >> 2] + alphabet[((a & 3) << 4) | ((b || 0) >> 4)]
            + (i+1 < bytes.length ? alphabet[((b & 15) << 2) | ((c || 0) >> 6)] : '=')
            + (i+2 < bytes.length ? alphabet[c & 63] : '=');
        }
        chunks.push(chunk);
      }
      return chunks.join('');
    }
    function fromBase64(text) {
      stringArgument(text);
      if (text.length > Math.ceil(limits.maxBinaryBytes / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(text)) fail('value_invalid','','/codec/base64');
      const length = text.length / 4 * 3 - (text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0);
      if (length > limits.maxBinaryBytes) fail('value_invalid','','/binary');
      const bytes = new Uint8Array(length);
      for (let i=0,j=0;i<text.length;i+=4) {
        const a=alphabet.indexOf(text[i]), b=alphabet.indexOf(text[i+1]), c=alphabet.indexOf(text[i+2]), d=alphabet.indexOf(text[i+3]);
        bytes[j++]=(a<<2)|(b>>4); if(j<length)bytes[j++]=(b<<4)|(c>>2); if(j<length)bytes[j++]=(c<<6)|d;
      }
      return bytes;
    }
    const codecSync = Object.freeze({
      base64Encode(text) { need('codec'); return call('codec','base64Encode',stringArgument(text)); },
      base64Decode(text) { need('codec'); return call('codec','base64Decode',stringArgument(text)); },
      encode(text,charset = 'utf-8') { need('codec'); need('binary'); return fromBase64(call('codec','encode',stringArgument(text),stringArgument(charset))); },
      decode(bytes,charset = 'utf-8') { need('codec'); need('binary'); return call('codec','decode',toBase64(bytes),stringArgument(charset)); },
      toBase64(bytes) { need('codec'); need('binary'); return toBase64(bytes); },
      fromBase64(text) { need('codec'); need('binary'); return fromBase64(text); },
      toHex(bytes) { need('codec'); need('binary'); return Array.from(bytesArgument(bytes),b=>b.toString(16).padStart(2,'0')).join(''); },
      fromHex(text) {
        need('codec'); need('binary'); stringArgument(text);
        if(text.length > limits.maxBinaryBytes * 2 || text.length % 2 || !/^[0-9a-f]*$/i.test(text)) fail('value_invalid','','/codec/hex');
        const result = new Uint8Array(text.length / 2);
        for(let i=0;i<result.length;i++)result[i]=parseInt(text.slice(i*2,i*2+2),16);
        return result;
      }
    });
    const codec = Object.freeze({...codecSync, async digest(algorithm,text) { allow(); need('codec'); return call('codec','digest',stringArgument(algorithm),stringArgument(text)); }});
    function cryptoOptions(options) {
      if (!options || typeof options !== 'object') fail('value_invalid','','/crypto');
      const result = {algorithm:stringArgument(options.algorithm)};
      for (const key of ['data','key','iv','associatedData','signature']) if (options[key] !== undefined) result[key] = toBase64(options[key]);
      return result;
    }
    const crypto = Object.freeze({
      async digest(algorithm,data) { allow(); need('crypto'); need('binary'); return fromBase64(call('crypto','digest',{algorithm:stringArgument(algorithm),data:toBase64(data)})); },
      async hmac(algorithm,key,data) { allow(); need('crypto'); need('binary'); return fromBase64(call('crypto','hmac',{algorithm:stringArgument(algorithm),key:toBase64(key),data:toBase64(data)})); },
      async encrypt(options) { allow(); need('crypto'); need('binary'); return fromBase64(call('crypto','encrypt',cryptoOptions(options))); },
      async decrypt(options) { allow(); need('crypto'); need('binary'); return fromBase64(call('crypto','decrypt',cryptoOptions(options))); },
      async sign(options) { allow(); need('crypto'); need('binary'); return fromBase64(call('crypto','sign',cryptoOptions(options))); },
      async verify(options) { allow(); need('crypto'); need('binary'); return call('crypto','verify',cryptoOptions(options)); },
      randomBytes(length) { allow(); need('crypto'); need('binary'); return fromBase64(call('crypto','randomBytes',length)); }
    });
    const zipHandles = new WeakMap();
    function zipID(value) { const id=zipHandles.get(value); if(!id)fail('value_invalid','','/zip/handle'); return id; }
    const zip = Object.freeze({
      open(bytes) { allow(); need('zip'); need('binary'); const value=Object.freeze(Object.create(null)); zipHandles.set(value,call('zipOpen',toBase64(bytes))); return value; },
      entries(archive) { allow(); need('zip'); return freeze(call('zipEntries',zipID(archive))); },
      read(archive,path) { allow(); need('zip'); need('binary'); return fromBase64(call('zipRead',zipID(archive),stringArgument(path))); },
      close(archive) { allow(); need('zip'); call('zipClose',zipID(archive)); zipHandles.delete(archive); }
    });
    const url = Object.freeze({
      resolve(value,base) { need('url'); return call('url','resolve',stringArgument(value),base === undefined ? null : stringArgument(base)); },
      parse(value,base) { need('url'); return freeze(call('url','parse',stringArgument(value),base === undefined ? null : stringArgument(base))); }
    });
    const content = Object.freeze({blocks(value,options) {
      allow(); need('content');
      if (!options || !['html','text'].includes(options.format)) fail('value_invalid','','/content/format');
      if (options.remove !== undefined && (!Array.isArray(options.remove) || options.remove.some(x=>typeof x!=='string'))) fail('value_invalid','','/content/remove');
      for(const key of ['baseURL','endpoint','session']) if(options[key]!==undefined) stringArgument(options[key]);
      if(options.session && !options.endpoint)fail('value_invalid','','/content/session');
      if (options.format === 'html') need('html');
      if (options.remove && options.remove.length) need('css');
      return call('contentBlocks',handles.has(value) ? bridgeValue(value) : stringArgument(value),{format:options.format,remove:options.remove || [],endpoint:options.endpoint || null,session:options.session || null},options.baseURL || '');
    }});
    const task = Object.freeze({async sleep(milliseconds) { allow(); need('task'); call('sleep',milliseconds); }});
    const log = Object.freeze({event(name,metrics = {}) { allow(); need('diagnostics'); assertJSON(metrics); call('log',stringArgument(name),metrics); }});
    const signal = Object.freeze({get aborted() { return call('cancellationStatus'); }, throwIfAborted() { call('checkCancellation'); }});
    const capabilities = Object.freeze({has(name) { name = canonicalCapability(stringArgument(name)); return declared.has(name) && supported.has(name); }});
    const runtime = freeze(config.host);
    function binding(value, parameters, authentication) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
      if (own(value,'literal')) return clone(value.literal);
      let result;
      if (own(value,'input')) result = pointer(input,value.input);
      else if (own(value,'setting')) result = input.settings[value.setting];
      else if (own(value,'parameter')) result = parameters && parameters[value.parameter];
      else if (own(value,'credential')) {
        if (!authentication || phase !== 'authentication') fail('invalid_definition','','/credential');
        result = config.credentials[value.credential];
      } else fail('invalid_definition','','/binding');
      return result === undefined || result === null ? own(value,'default') ? clone(value.default) : null : result;
    }
    function requestBindings(request, authentication) {
      const parameters = Object.create(null);
      const definitions = request.parameters || {}, resolving = new Set();
      function parameter(key) {
        if (own(parameters,key)) return parameters[key];
        if (!own(definitions,key) || resolving.has(key)) fail('invalid_definition','','/request/parameters/' + key);
        resolving.add(key);
        const definition = definitions[key];
        let value;
        if (definition && typeof definition === 'object' && own(definition,'parameter')) {
          value = parameter(definition.parameter);
          if (value === null && own(definition,'default')) value = clone(definition.default);
        } else value = binding(definition,parameters,authentication);
        resolving.delete(key); parameters[key] = value;
        return value;
      }
      for (const key of Object.keys(definitions)) parameter(key);
      const result = {...request,parameters};
      if (own(request,'url')) result.url = binding(request.url,parameters,authentication);
      for (const key of ['query','headers','form','json']) if (request[key]) {
        result[key] = Object.create(null);
        for (const [k,v] of Object.entries(request[key])) result[key][k] = binding(v,parameters,authentication);
      }
      return result;
    }
    const http = Object.freeze({async request(options) {
      allow(); need('http');
      if (!options || typeof options !== 'object') fail('value_invalid','','/request');
      const raw = {...options};
      if (own(options,'bytes')) {
        need('http-extended'); need('binary'); raw.bodyBase64 = toBase64(options.bytes); delete raw.bytes;
      }
      if (own(raw,'bodyBase64') && !own(options,'bytes')) fail('value_invalid','','/request/body');
      if (raw.responseType === 'bytes') { need('http-extended'); need('binary'); }
      assertJSON(raw);
      const snapshot = clone(raw), value = call('request',snapshot), id = value.responseID;
      let parsed, hasJSON = false, text = value.body;
      const response = {
        status:value.status, url:value.url, headers:freeze(value.headers),
        get body() {
          if (text === undefined) {
            need('binary');
            text = call('responseText',id);
          }
          return text;
        },
        bytes() { need('binary'); if (!value.bodyBase64) fail('unsupported_feature','','/response/bytes'); return fromBase64(value.bodyBase64); },
        json() { need('json'); if (!hasJSON) { try { parsed = freeze(JSON.parse(response.body)); } catch (_) { fail('value_invalid','','/response/json'); } hasJSON = true; responses.get(response).format = 'json'; } return parsed; }
      };
      responses.set(response,{id,format:(value.headers['content-type'] || '').includes('json') ? 'json' : 'html',parameters:freeze(snapshot.parameters || {})});
      return Object.freeze(response);
    }});
    const cacheAPI = Object.freeze({
      get(key) { allow(); need('cache'); stringArgument(key); const entry=own(cache,key) && cache[key]; if(!entry || entry.expiresAt <= call('now')) { delete cache[key]; return undefined; } return clone(entry.value); },
      set(key,value,options) {
        allow(); need('cache'); stringArgument(key);
        const ttl = options && options.ttlMs;
        if(phase === 'authentication' || !Number.isSafeInteger(ttl) || ttl < 1 || ttl > limits.maxCacheTTLMillis) fail('value_invalid','','/cache/ttlMs');
        assertJSON(value);
        Object.defineProperty(cache,key,{value:{value:clone(value),expiresAt:call('now')+ttl},writable:true,enumerable:true,configurable:true});
      },
      remove(key) { allow(); need('cache'); delete cache[stringArgument(key)]; }
    });
    const stateAPI = Object.freeze({
      get(key) { allow(); need('state'); stringArgument(key); return own(state,key) ? clone(state[key]) : undefined; },
      set(key,value) { allow(); need('state'); stringArgument(key); if (phase === 'authentication') fail('unsupported_feature'); assertJSON(value); Object.defineProperty(state,key,{value:clone(value),writable:true,enumerable:true,configurable:true}); },
      remove(key) { allow(); need('state'); stringArgument(key); delete state[key]; }
    });
    function fieldContext(response) { return Object.freeze({input,signal,capabilities,runtime,dom,json,codec:codecSync,url,response,fail}); }
    function invokeField(entry,value,response) {
      const previous = phase; phase = 'expression';
      try {
        const namespace = modules.get(moduleName(entry.module));
        if (!namespace || typeof namespace[entry.export] !== 'function') fail('invalid_definition','','/expression/script');
        const result = namespace[entry.export](value,fieldContext(response));
        if (phaseViolation) fail('unsupported_feature','','/expression/phase');
        if (result && typeof result.then === 'function') fail('unsupported_feature','','/expression/async');
        assertJSON(result); return result;
      } finally { phase = previous; }
    }
    function extract(response,fields) {
      const generated = Object.create(null);
      let usedBlocks = false;
      const parameters = responses.get(response)?.parameters || Object.create(null);
      const responseFormat = config.responseFormat || responses.get(response)?.format || 'html';
      const root = () => responseFormat === 'json' ? response.json() : responseFormat === 'text' ? response.body : dom.parse(response);
      let documentValue; const document = () => documentValue === undefined ? (documentValue = root()) : documentValue;
      function evaluate(expression,item,allowBlocks) {
        if (!expression || typeof expression !== 'object' || Array.isArray(expression)) return expression;
        let value;
        const needsScope = ['css','xpath','jsonpath','regex','script'].some(key => own(expression,key));
        const scope = !needsScope ? undefined : expression.scope !== 'document' && item !== undefined ? item
          : own(expression,'jsonpath') ? response.json() : own(expression,'css') || own(expression,'xpath') ? dom.parse(response) : document();
        if (own(expression,'fields')) value = map(expression.fields,item);
        else if (own(expression,'each')) {
          const selected = evaluate(expression.each.select,item);
          if (!Array.isArray(selected)) fail('value_invalid','','/each/select');
          value = selected.map(current => map(expression.each.fields,current));
        } else if (own(expression,'css')) {
          need('css'); const ids = call('domSelect',unhandle(scope),expression.css);
          const read = id => expression.read === 'node' ? handle(id) : call('domRead',id,expression.attr !== undefined ? 'attr' : expression.read || 'text',expression.attr || '');
          value = expression.all ? ids.map(read) : ids.length ? read(ids[0]) : null;
        } else if (own(expression,'xpath')) {
          need('xpath'); value = restoreValue(call('xpath',unhandle(scope),expression.xpath,expression.read || 'text',expression.attr || null,!!expression.all));
        } else if (own(expression,'jsonpath')) value = json.query(scope,expression.jsonpath,{all:expression.all});
        else if (own(expression,'regex')) {
          need('regex'); const spec = expression.regex;
          const text = handles.has(scope) ? dom.text(scope) : typeof scope === 'string' ? scope : JSON.stringify(scope);
          let regex; try { regex = new RegExp(spec.pattern,(spec.flags || []).join('') + (expression.all ? 'g' : '')); } catch (_) { fail('value_invalid','','/regex'); }
          const group = spec.group || 0;
          if (expression.all) { value = []; for (const match of text.matchAll(regex)) { if (match[group] === undefined) fail('value_invalid','','/regex/group'); value.push(match[group]); } }
          else { const match = regex.exec(text); value = match ? match[group] === undefined ? null : match[group] : null; }
        } else if (own(expression,'blocks')) {
          if (!allowBlocks) fail('invalid_definition','','/blocks');
          usedBlocks = true;
          if (expression.blocks.format === 'html') need('html');
          if (expression.blocks.remove && expression.blocks.remove.length) need('css');
          const selected = evaluate(expression.blocks.select,item);
          const blocks = call('blocks',bridgeValue(selected),expression.blocks,response.url,responses.get(response).id);
          for (const [key,asset] of Object.entries(blocks.assets)) { if (own(generated,key)) fail('value_invalid','','/assets'); generated[key] = asset; }
          value = blocks.blocks;
        } else if (own(expression,'script')) { need('script'); value = invokeField(expression.script,scope,response); }
        else value = binding(expression,parameters,false);
        for (const step of expression.steps || []) {
          if (value === null) break;
          if (step.op === 'toInteger') {
            if (typeof value === 'string' && !/^-?(?:0|[1-9][0-9]*)$/.test(value)) fail('value_invalid','','/steps/toInteger');
            if (!['string','number'].includes(typeof value) || !Number.isSafeInteger(Number(value))) fail('value_invalid','','/steps/toInteger');
            value = Number(value); continue;
          }
          if (typeof value !== 'string') fail('value_invalid','','/steps');
          if (step.op === 'trim') value = value.trim();
          else if (step.op === 'emptyToNull') value = value === '' ? null : value;
          else if (step.op === 'resolveURL') value = call('resolveURL',value,response.url);
          else if (step.op === 'split') value = value.split(step.separator);
          else if (step.op === 'replace') value = value.split(step.from).join(step.to);
        }
        return value;
      }
      function map(fields,item,root) {
        const result = Object.create(null);
        for (const [key,expression] of Object.entries(fields)) { const value = evaluate(expression,item,root && config.operation === 'content' && key === 'blocks'); if (value !== null) result[key] = value; }
        return result;
      }
      const result = map(fields,undefined,true);
      if (usedBlocks) { if (own(result,'assets')) fail('value_invalid','','/assets'); result.assets = generated; }
      return {result,evaluate};
    }
    const context = Object.freeze({input,signal,capabilities,runtime,http,dom,json,codec,crypto,zip,url,content,task,log,state:stateAPI,cache:cacheAPI,fail,
      extract(response,fields) {
        if (!responses.has(response)) fail('value_invalid','','/extract/response');
        assertJSON(fields); call('validateFields',fields);
        const result = extract(response,fields).result; assertJSON(result); return result;
      }});
    function checks(checks,response) {
      for (const check of checks || []) {
        const value = extract(response,{}).evaluate(check.value);
        if (value !== null && typeof value === 'object') fail('value_invalid','','/checks');
        if (value !== check.equals) fail(check.error,check.message,'/checks');
      }
    }
    async function plan(definition, authentication) {
      const request = requestBindings(definition.request,authentication);
      if (definition.response.charset) request.charset = definition.response.charset;
      if (input.cursor && config.continuationKind === 'url') { request.url = input.cursor; delete request.path; delete request.parameters; delete request.query; }
      const response = await http.request(request);
      config.responseFormat = definition.response.format;
      if (definition.response.format === 'json') response.json();
      checks(definition.checks,response);
      if (authentication) return extract(response,{}).evaluate(definition.token);
      const evaluator = extract(response,definition.result.fields);
      const result = evaluator.result, pagination = definition.pagination;
      if (pagination) {
        let next = null;
        if (pagination.mode === 'page') { const more = evaluator.evaluate(pagination.hasMore); if (typeof more !== 'boolean') fail('value_invalid','','/pagination/hasMore'); if (more) next = {kind:'page'}; }
        else if (pagination.mode !== 'none') {
          const value = evaluator.evaluate(pagination.next);
          if (value !== null) {
            if (pagination.mode === 'nextURL') { if (typeof value !== 'string') fail('value_invalid','','/pagination/next'); next = {kind:'url',url:value}; }
            else { if (value === '') fail('value_invalid','','/pagination/next'); next = {kind:'token',value}; }
          }
        }
        result.next = next;
      }
      return result;
    }
    async function execute(op, inputOverride, ctx) {
      if (!op) fail('unsupported_feature','','/operations/' + config.operation);
      return op.plan ? await plan(op.plan,false) : await modules.get(moduleName(op.script.module))[op.script.export](inputOverride || input,ctx || context);
    }
    phase = config.operation === 'login' ? 'authentication' : 'operation';
    let result;
    if (config.operation === 'login') {
      if (!session) fail('invalid_definition','','/session');
      if (session.kind === 'form') {
        const token = await plan(session,true);
        if (typeof token !== 'string' || !token.length) fail('value_invalid','','/token');
        call('storeCredential',token);
      } else if (session.kind === 'script') {
        const authenticationContext = Object.freeze({...context,state:undefined,cache:undefined,credentials:freeze(config.credentials || {}),
          authentication:Object.freeze({storeCredential(value) { if (phase !== 'authentication' || typeof value !== 'string' || !value) fail('value_invalid','','/credential'); call('storeCredential',value); }})});
        await modules.get(moduleName(session.login.module))[session.login.export](input,authenticationContext);
      }
      phase = 'operation';
      result = session.check ? await execute(session.check) : {authenticated:true};
    } else result = await execute(operation);
    assertJSON(result); assertJSON(state); assertJSON(cache);
    phase = 'finished';
    return {value:result,state,cache};
  }
  return Object.freeze({run,inspect(modules) { return checkModules(moduleSources(modules)); }});
})();
