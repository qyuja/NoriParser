"use strict";
var host = Object.freeze({
  call(operation, args) {
    const result = JSON.parse(__native(JSON.stringify({operation, arguments: args})));
    if (result.error) throw new Error(result.error);
    return result.value;
  },
  request(options) { return this.call("request", [typeof options === "string" ? {url: options} : options]); },
  browserRequest(options) { return this.call("browserRequest", [options]); },
  get(url) { const r = this.request(url); if (r.status < 200 || r.status >= 300) throw new Error("HTTP " + r.status); return r; },
  select(html, selector, fields) { return this.call("select", [html, selector, fields]); },
  content(html, rules, base) { return this.call("content", [html, rules, base]); },
  url(path, base) { return this.call("resolveURL", [path, base]); }
});
