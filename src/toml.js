// @ts-check
// A small TOML reader, used to read the MCP servers in Codex's config.toml.
// Tables, arrays of tables, dotted keys, basic/literal/multi-line strings,
// arrays (also across lines), inline tables, numbers, booleans, dates (kept as strings).

/**
 * @param {string} text
 * @returns {Record<string, any>}
 */
export function parseToml(text) {
  const src = text.replace(/\r\n/g, '\n');
  let i = 0;
  /** @type {Record<string, any>} */
  const root = {};
  /** @type {Record<string, any>} */
  let current = root;

  const peek = () => src[i];
  const eof = () => i >= src.length;
  const skipWs = () => {
    while (!eof() && (src[i] === ' ' || src[i] === '\t')) i++;
  };
  const skipComment = () => {
    if (src[i] === '#') while (!eof() && src[i] !== '\n') i++;
  };
  const skipWsNl = () => {
    for (;;) {
      skipWs();
      skipComment();
      if (src[i] === '\n') i++;
      else break;
    }
  };
  const fail = (/** @type {string} */ msg) => {
    const line = src.slice(0, i).split('\n').length;
    throw new Error(`TOML line ${line}: ${msg}`);
  };

  const readKeyPart = () => {
    skipWs();
    const c = peek();
    if (c === '"' || c === "'") return readString();
    const m = /^[A-Za-z0-9_-]+/.exec(src.slice(i));
    if (!m) fail('expected a key');
    i += /** @type {RegExpExecArray} */ (m)[0].length;
    return /** @type {RegExpExecArray} */ (m)[0];
  };
  const readKey = () => {
    const parts = [readKeyPart()];
    skipWs();
    while (peek() === '.') {
      i++;
      parts.push(readKeyPart());
      skipWs();
    }
    return parts;
  };

  function readString() {
    const q = src[i];
    const triple = src.startsWith(q.repeat(3), i);
    if (triple) {
      i += 3;
      if (src[i] === '\n') i++;
      const end = src.indexOf(q.repeat(3), i);
      if (end < 0) fail('unterminated string');
      let raw = src.slice(i, end);
      i = end + 3;
      while (src[i] === q) {
        raw += q;
        i++;
      }
      if (q === "'") return raw;
      return unescape(raw.replace(/\\\n\s*/g, ''));
    }
    i++;
    let out = '';
    while (!eof() && src[i] !== q) {
      if (src[i] === '\n') fail('newline in string');
      if (q === '"' && src[i] === '\\') {
        out += src.slice(i, i + 2);
        i += 2;
        if (src[i - 1] === 'u') {
          out += src.slice(i, i + 4);
          i += 4;
        } else if (src[i - 1] === 'U') {
          out += src.slice(i, i + 8);
          i += 8;
        }
        continue;
      }
      out += src[i++];
    }
    if (eof()) fail('unterminated string');
    i++;
    return q === '"' ? unescape(out) : out;
  }

  /** @param {string} s */
  function unescape(s) {
    return s.replace(/\\(u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)/g, (_, e) => {
      if (e[0] === 'u' || e[0] === 'U') return String.fromCodePoint(parseInt(e.slice(1), 16));
      return { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '"': '"', '\\': '\\' }[e] ?? e;
    });
  }

  /** @returns {any} */
  function readValue() {
    skipWs();
    const c = peek();
    if (c === '"' || c === "'") return readString();
    if (c === '[') {
      i++;
      const arr = [];
      for (;;) {
        skipWsNl();
        if (peek() === ']') {
          i++;
          return arr;
        }
        arr.push(readValue());
        skipWsNl();
        if (peek() === ',') i++;
        else if (peek() === ']') {
          i++;
          return arr;
        } else fail('expected , or ] in array');
      }
    }
    if (c === '{') {
      i++;
      /** @type {Record<string, any>} */
      const obj = {};
      skipWs();
      if (peek() === '}') {
        i++;
        return obj;
      }
      for (;;) {
        const key = readKey();
        skipWs();
        if (peek() !== '=') fail('expected =');
        i++;
        setPath(obj, key, readValue());
        skipWs();
        if (peek() === ',') {
          i++;
          continue;
        }
        if (peek() === '}') {
          i++;
          return obj;
        }
        fail('expected , or } in inline table');
      }
    }
    const m = /^[^\s,\]}#]+(?: [0-9:.+\-Z]+)?/.exec(src.slice(i));
    if (!m) fail('expected a value');
    const raw = /** @type {RegExpExecArray} */ (m)[0];
    i += raw.length;
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    if (/^[+-]?(\d[\d_]*)$/.test(raw)) return Number(raw.replace(/_/g, ''));
    if (/^[+-]?(\d[\d_]*)?(\.\d[\d_]*)?([eE][+-]?\d+)?$/.test(raw) && /\d/.test(raw)) return Number(raw.replace(/_/g, ''));
    if (/^0x[0-9a-fA-F_]+$/.test(raw)) return parseInt(raw.slice(2).replace(/_/g, ''), 16);
    return raw; // dates, inf, nan: keep the text
  }

  /**
   * @param {Record<string, any>} obj
   * @param {string[]} path
   * @param {any} value
   */
  function setPath(obj, path, value) {
    let o = obj;
    for (const k of path.slice(0, -1)) {
      if (o[k] == null) o[k] = {};
      o = Array.isArray(o[k]) ? o[k][o[k].length - 1] : o[k];
    }
    o[path[path.length - 1]] = value;
  }

  /** @param {string[]} path */
  function tableAt(path, arrayItem) {
    let o = root;
    path.forEach((k, idx) => {
      const last = idx === path.length - 1;
      if (last && arrayItem) {
        if (!Array.isArray(o[k])) o[k] = [];
        const item = {};
        o[k].push(item);
        o = item;
        return;
      }
      if (o[k] == null) o[k] = {};
      o = Array.isArray(o[k]) ? o[k][o[k].length - 1] : o[k];
    });
    return o;
  }

  while (!eof()) {
    skipWsNl();
    if (eof()) break;
    if (peek() === '[') {
      const arrayItem = src[i + 1] === '[';
      i += arrayItem ? 2 : 1;
      const path = readKey();
      skipWs();
      if (src[i] !== ']' || (arrayItem && src[i + 1] !== ']')) fail('expected ] after table name');
      i += arrayItem ? 2 : 1;
      current = tableAt(path, arrayItem);
    } else {
      const key = readKey();
      skipWs();
      if (peek() !== '=') fail('expected = after key');
      i++;
      setPath(current, key, readValue());
    }
    skipWs();
    skipComment();
    if (!eof() && peek() !== '\n') fail('unexpected text after value');
  }
  return root;
}

