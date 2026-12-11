// @ts-check
// Reads a JavaScript or TypeScript function's parameters and its doc comment,
// so that an exported function can be described to an AI as a tool.
// No parser dependency: parameter lists and JSDoc are small and regular enough.

/**
 * @typedef {object} Param
 * @property {string} name
 * @property {boolean} required
 * @property {string} [type]         JSON Schema type: string, number, integer, boolean, array, object
 * @property {string} [items]        item type for arrays
 * @property {any[]} [enum]
 * @property {any} [default]
 * @property {string} [description]
 * @property {boolean} [inferred]     the type was guessed from a default value, so a written type wins
 * @property {boolean} [rest]         a ...rest parameter: the array is spread into the call
 *
 * @typedef {object} Signature
 * @property {Param[]} params
 * @property {'positional' | 'object'} style   'object': the function takes one destructured object
 * @property {string} [description]
 */

const IDENT = '[A-Za-z_$][\\w$]*';

/**
 * Remove // and /* *\/ comments, leaving strings alone.
 * @param {string} text
 */
export function stripComments(text) {
  let out = '';
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      out += ch;
      if (ch === '\\') out += text[++i] ?? '';
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 1;
      out += ' ';
      continue;
    }
    out += ch;
  }
  return out;
}

/**
 * Split at a separator that is not inside brackets or strings. "=>" does not close a bracket.
 * @param {string} text
 * @param {string} [sep]
 */
export function splitTopLevel(text, sep = ',') {
  /** @type {string[]} */
  const out = [];
  let depth = 0;
  let quote = '';
  let cur = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      cur += ch;
      if (ch === '\\') cur += text[++i] ?? '';
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '=' && text[i + 1] === '>') {
      cur += '=>';
      i++;
      continue;
    }
    if ('([{<'.includes(ch)) depth++;
    else if (')]}>'.includes(ch)) depth = Math.max(0, depth - 1);
    if (depth === 0 && sep.includes(ch)) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

/**
 * Index of the bracket that closes the one at `open`, or -1.
 * @param {string} text
 * @param {number} open
 */
export function matchBracket(text, open) {
  const pairs = /** @type {Record<string, string>} */ ({ '(': ')', '[': ']', '{': '}' });
  const close = pairs[text[open]];
  if (!close) return -1;
  let depth = 0;
  let quote = '';
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 1;
      continue;
    }
    if (ch === text[open]) depth++;
    else if (ch === close && --depth === 0) return i;
  }
  return -1;
}

/**
 * Split "name: Type = default" into its parts. The "=" of "=>" and of "==" is not a default.
 * @param {string} text
 * @returns {{ head: string, type: string, def: string | undefined }}
 */
function splitParam(text) {
  let depth = 0;
  let quote = '';
  let colon = -1;
  let eq = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if ('([{<'.includes(ch)) depth++;
    else if (')]}>'.includes(ch) && !(ch === '>' && text[i - 1] === '=')) depth = Math.max(0, depth - 1);
    if (depth !== 0) continue;
    if (ch === ':' && colon < 0 && eq < 0) colon = i;
    if (ch === '=' && text[i + 1] !== '>' && text[i + 1] !== '=' && !'=!<>'.includes(text[i - 1] || '') && eq < 0) eq = i;
  }
  const headEnd = colon >= 0 ? colon : eq >= 0 ? eq : text.length;
  const head = text.slice(0, headEnd).trim();
  const type = colon >= 0 ? text.slice(colon + 1, eq >= 0 ? eq : text.length).trim() : '';
  const def = eq >= 0 ? text.slice(eq + 1).trim() : undefined;
  return { head, type, def };
}

/**
 * The value of a simple literal default, or undefined when it is an expression.
 * @param {string | undefined} text
 */
export function literalValue(text) {
  if (text === undefined) return undefined;
  const t = text.trim();
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  if (t === 'true' || t === 'True') return true;
  if (t === 'false' || t === 'False') return false;
  if (t === 'null' || t === 'None') return null;
  if (/^(['"`])[\s\S]*\1$/.test(t) && !/\$\{/.test(t)) {
    return t
      .slice(1, -1)
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t')
      .replace(/\\(['"`\\])/g, '$1');
  }
  if (t === '[]') return [];
  if (t === '{}') return {};
  return undefined;
}

/**
 * Map a TypeScript or JSDoc type to a JSON Schema fragment.
 * @param {string | undefined} raw
 * @returns {{ type?: string, items?: string, enum?: any[], optional?: boolean }}
 */
export function schemaType(raw) {
  if (!raw) return {};
  let t = raw.trim().replace(/^\?/, '').replace(/=$/, '').replace(/^Promise<(.+)>$/, '$1').trim();
  /** @type {{ type?: string, items?: string, enum?: any[], optional?: boolean }} */
  const out = {};
  // Drop "| undefined" / "| null": the value is optional.
  const parts = splitTopLevel(t, '|').filter((p) => {
    if (p === 'undefined' || p === 'null' || p === 'void') {
      out.optional = true;
      return false;
    }
    return true;
  });
  if (parts.length > 1 && parts.every((p) => /^(['"]).*\1$/.test(p))) {
    return { ...out, type: 'string', enum: parts.map((p) => p.slice(1, -1)) };
  }
  if (parts.length > 1 && parts.every((p) => /^-?\d+(\.\d+)?$/.test(p))) {
    return { ...out, type: 'number', enum: parts.map(Number) };
  }
  if (parts.length !== 1) return out;
  t = parts[0];
  if (/^(['"]).*\1$/.test(t)) return { ...out, type: 'string', enum: [t.slice(1, -1)] };
  const arr = /^(.+)\[\]$/.exec(t) || /^(?:Array|ReadonlyArray)<(.+)>$/.exec(t);
  if (arr) {
    const inner = schemaType(arr[1]);
    return { ...out, type: 'array', ...(inner.type && inner.type !== 'array' && inner.type !== 'object' ? { items: inner.type } : {}) };
  }
  const lower = t.toLowerCase();
  if (lower === 'string' || lower === 'date') return { ...out, type: 'string' };
  if (lower === 'number' || lower === 'float' || lower === 'double') return { ...out, type: 'number' };
  if (lower === 'integer' || lower === 'int' || lower === 'bigint') return { ...out, type: 'integer' };
  if (lower === 'boolean' || lower === 'bool') return { ...out, type: 'boolean' };
  if (lower === 'array') return { ...out, type: 'array' };
  if (lower === 'object' || /^record</i.test(t) || /^\{[\s\S]*\}$/.test(t) || lower === 'map') return { ...out, type: 'object' };
  return out; // any, unknown, *, or a named type we cannot see: leave it open
}

/**
 * Parse the members of an object type literal ("{ city: string; days?: number }").
 * @param {string} text
 * @returns {Map<string, { type: string, optional: boolean }>}
 */
function typeLiteralMembers(text) {
  const map = new Map();
  const t = text.trim();
  if (!t.startsWith('{') || !t.endsWith('}')) return map;
  for (const part of splitTopLevel(t.slice(1, -1), ',;')) {
    const m = new RegExp(`^(${IDENT}|'[^']*'|"[^"]*")(\\?)?\\s*:\\s*([\\s\\S]+)$`).exec(part.trim());
    if (m) map.set(m[1].replace(/^['"]|['"]$/g, ''), { type: m[3].trim(), optional: !!m[2] });
  }
  return map;
}

/**
 * The definition of a TypeScript type name declared in the same file
 * (`type Shape = { ... }`, `interface Shape { ... }`, `type Units = 'a' | 'b'`), or null.
 * @param {string} source
 * @param {string | undefined} name
 */
export function resolveTypeName(source, name) {
  const n = (name || '').trim();
  if (!source || !new RegExp(`^${IDENT}$`).test(n)) return null;
  const re = new RegExp(`(?:^|[\\s;])(?:export\\s+)?(?:type\\s+${n.replace(/\$/g, '\\$')}\\s*=\\s*|interface\\s+${n.replace(/\$/g, '\\$')}\\s*(?:extends\\s+[^{]*)?(?=\\{))`);
  const m = re.exec(source);
  if (!m) return null;
  let i = m.index + m[0].length;
  while (i < source.length && /\s/.test(source[i])) i++;
  if (source[i] === '{') {
    const close = matchBracket(source, i);
    return close > 0 ? source.slice(i, close + 1) : null;
  }
  const rest = source.slice(i);
  const end = rest.search(/;|\n\s*(?:(?:export|type|interface|function|const|let|var|class)\b|\/\*\*)|\n\s*\n/);
  const text = (end < 0 ? rest : rest.slice(0, end)).trim();
  return text || null;
}

/**
 * Parse a parameter list (the text between the parentheses).
 * @param {string} listText
 * @param {string} [source] the whole file, to look up type names declared in it
 * @returns {Signature}
 */
export function parseParams(listText, source = '') {
  const named = (/** @type {string | undefined} */ t) => resolveTypeName(source, t) || t;
  const parts = splitTopLevel(stripComments(listText));
  /** @type {Param[]} */
  const params = [];
  // One destructured object: its keys become the tool's arguments.
  if (parts.length === 1 && parts[0].trim().startsWith('{')) {
    const text = parts[0].trim();
    const close = matchBracket(text, 0);
    if (close > 0) {
      const pattern = text.slice(1, close);
      const rest = text.slice(close + 1);
      const { type: annotation } = splitParam('x' + rest);
      const members = typeLiteralMembers(named(annotation) || '');
      for (const entry of splitTopLevel(pattern)) {
        if (entry.startsWith('...')) continue;
        const { head, def } = splitParam(entry);
        const key = head.replace(/^['"]|['"]$/g, '');
        if (!new RegExp(`^${IDENT}$`).test(key)) continue;
        const member = members.get(key);
        const st = schemaType(named(member?.type));
        const value = literalValue(def);
        params.push(
          clean({
            name: key,
            required: def === undefined && !member?.optional && !st.optional,
            type: st.type || typeOfValue(value),
            inferred: !st.type,
            items: st.items,
            enum: st.enum,
            default: value,
          }),
        );
      }
      return { params, style: 'object' };
    }
  }
  parts.forEach((raw, index) => {
    let text = raw.trim();
    if (text.startsWith('...')) {
      const { head, type } = splitParam(text.slice(3));
      const st = schemaType(type);
      params.push(clean({ name: head || `rest`, required: false, type: 'array', items: st.items, rest: true }));
      return;
    }
    if (text.startsWith('[') || text.startsWith('{')) {
      const close = matchBracket(text, 0);
      const { type, def } = splitParam('x' + text.slice(close + 1));
      const st = schemaType(type);
      params.push(clean({ name: `arg${index + 1}`, required: def === undefined, type: st.type || (text.startsWith('[') ? 'array' : 'object') }));
      return;
    }
    const { head, type, def } = splitParam(text);
    const optional = head.endsWith('?');
    const name = head.replace(/\?$/, '').trim();
    if (!new RegExp(`^${IDENT}$`).test(name)) return;
    const st = schemaType(named(type));
    const value = literalValue(def);
    params.push(
      clean({
        name,
        required: def === undefined && !optional && !st.optional,
        type: st.type || typeOfValue(value),
        inferred: !st.type,
        items: st.items,
        enum: st.enum,
        default: value,
      }),
    );
  });
  return { params, style: 'positional' };
}

/** @param {any} v */
function typeOfValue(v) {
  if (v === undefined || v === null) return undefined;
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  if (typeof v === 'boolean') return 'boolean';
  if (typeof v === 'string') return 'string';
  if (typeof v === 'object') return 'object';
  return undefined;
}

/**
 * @template {Record<string, any>} T
 * @param {T} o
 * @returns {T}
 */
function clean(o) {
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

/**
 * Parse a JSDoc block: the description and the parameter tags.
 * @param {string} comment the text between /** and *\/ (or the whole comment)
 * @returns {{ description: string, params: Map<string, { type?: string, optional: boolean, def?: string, description: string }> }}
 */
export function parseJsDoc(comment) {
  const body = comment
    .replace(/^\s*\/\*\*?/, '')
    .replace(/\*\/\s*$/, '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*\*\s?/, ''))
    .join('\n');
  const tagAt = body.search(/^\s*@\w+/m);
  const description = (tagAt < 0 ? body : body.slice(0, tagAt)).trim();
  /** @type {Map<string, { type?: string, optional: boolean, def?: string, description: string }>} */
  const params = new Map();
  if (tagAt >= 0) {
    const tags = body.slice(tagAt).split(/^(?=\s*@\w+)/m);
    for (const tag of tags) {
      const m = /^\s*@(?:param|arg|argument)\s+([\s\S]*)$/.exec(tag);
      if (!m) continue;
      let rest = m[1].trim();
      /** @type {string | undefined} */
      let type;
      if (rest.startsWith('{')) {
        const close = matchBracket(rest, 0);
        if (close > 0) {
          type = rest.slice(1, close).trim();
          rest = rest.slice(close + 1).trim();
        }
      }
      let optional = false;
      /** @type {string | undefined} */
      let def;
      let name = '';
      if (rest.startsWith('[')) {
        const close = rest.indexOf(']');
        const inner = rest.slice(1, close < 0 ? undefined : close);
        optional = true;
        const eq = inner.indexOf('=');
        name = (eq < 0 ? inner : inner.slice(0, eq)).trim();
        if (eq >= 0) def = inner.slice(eq + 1).trim();
        rest = close < 0 ? '' : rest.slice(close + 1);
      } else {
        const nm = /^([\w$.]+)/.exec(rest);
        if (!nm) continue;
        name = nm[1];
        rest = rest.slice(nm[1].length);
      }
      if (type && /=$/.test(type)) optional = true;
      const text = rest.replace(/^\s*-\s*/, '').replace(/\s+/g, ' ').trim();
      params.set(name, { type, optional, def, description: text });
    }
  }
  return { description, params };
}

/**
 * Where a function named `name` is declared in the source, and its parameter text.
 * @param {string} source
 * @param {string} name
 * @returns {{ start: number, params: string } | null}
 */
export function findDeclaration(source, name) {
  const n = name.replace(/[$]/g, '\\$');
  const typeParams = '(?:<[^>()]*>\\s*)?';
  const patterns = [
    new RegExp(`(?:^|[^\\w$.])(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?function\\s*\\*?\\s*${n}\\s*${typeParams}\\(`, 'g'),
    new RegExp(`(?:^|[^\\w$.])(?:export\\s+)?(?:const|let|var)\\s+${n}\\s*(?::[^=;]+)?=\\s*(?:async\\s+)?(?:function\\b\\s*\\*?\\s*[\\w$]*\\s*)?${typeParams}\\(`, 'g'),
    new RegExp(`(?:^|[^\\w$])(?:module\\.)?exports\\.${n}\\s*=\\s*(?:async\\s+)?(?:function\\b\\s*\\*?\\s*[\\w$]*\\s*)?\\(`, 'g'),
    new RegExp(`(?:^|[\\s,{])${n}\\s*:\\s*(?:async\\s+)?(?:function\\b\\s*\\*?\\s*[\\w$]*\\s*)?\\(`, 'g'),
    new RegExp(`(?:^|[\\s,{])(?:async\\s+)?${n}\\s*${typeParams}\\(`, 'g'),
  ];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(source))) {
      const open = m.index + m[0].length - 1;
      const close = matchBracket(source, open);
      if (close < 0) continue;
      // A declaration, not a call: the parameter list is followed by a body or an arrow.
      const after = source.slice(close + 1, close + 400);
      if (!/^\s*(?::\s*[^{=]+?)?\s*(\{|=>)/.test(after)) continue;
      const start = m.index + (/^[^\w$]/.test(m[0]) ? 1 : 0);
      return { start, params: source.slice(open + 1, close) };
    }
  }
  // const name = x => ...
  const bare = new RegExp(`(?:^|[^\\w$.])(?:export\\s+)?(?:const|let|var)\\s+${n}\\s*=\\s*(?:async\\s+)?(${IDENT})\\s*=>`).exec(source);
  if (bare) return { start: bare.index + (/^[^\w$]/.test(bare[0]) ? 1 : 0), params: bare[1] };
  return null;
}

/**
 * The doc comment right above `start`: a /** block, or consecutive // lines.
 * @param {string} source
 * @param {number} start
 */
export function docBefore(source, start) {
  const before = source.slice(0, start).replace(/\s+$/, '');
  if (before.endsWith('*/')) {
    const open = before.lastIndexOf('/*');
    if (open >= 0) return before.slice(open);
  }
  const lines = before.split(/\r?\n/);
  const doc = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^\s*\/\/\s?(.*)$/.exec(lines[i]);
    if (!m) break;
    doc.unshift(m[1]);
  }
  return doc.length ? doc.join('\n') : '';
}

/**
 * Describe an exported function from its source (types, docs) and its runtime text (names).
 * @param {string} source the module's source text
 * @param {string} name the export name
 * @param {Function} fn the function
 * @returns {Signature}
 */
export function describeFunction(source, name, fn) {
  const decl = findDeclaration(source, name) || findDeclaration(source, fn.name || name);
  /** @type {Signature} */
  let sig;
  /** @type {ReturnType<typeof parseJsDoc> | null} */
  let doc = null;
  if (decl) {
    sig = parseParams(decl.params, source);
    const comment = docBefore(source, decl.start);
    if (comment) doc = parseJsDoc(comment);
  } else {
    sig = parseParams(runtimeParams(fn));
  }
  if (doc) {
    sig.description = doc.description || undefined;
    // `@param {{ city: string, units?: 'a' | 'b' }} options` describes a destructured object parameter.
    if (sig.style === 'object') {
      for (const tag of doc.params.values()) {
        const literal = resolveTypeName(source, tag.type) || tag.type || '';
        if (!literal.trim().startsWith('{')) continue;
        const members = typeLiteralMembers(literal);
        for (const p of sig.params) {
          const m = members.get(p.name);
          if (!m) continue;
          const st = schemaType(resolveTypeName(source, m.type) || m.type);
          if (st.type && (!p.type || p.inferred)) {
            p.type = st.type;
            p.inferred = false;
          }
          if (!p.items && st.items) p.items = st.items;
          if (!p.enum && st.enum) p.enum = st.enum;
          if (m.optional || st.optional) p.required = false;
        }
        break;
      }
    }
    for (const p of sig.params) {
      const tag = doc.params.get(p.name) || [...doc.params.entries()].find(([k]) => k.endsWith('.' + p.name))?.[1];
      if (!tag) continue;
      if (tag.description) p.description = tag.description;
      const st = schemaType(tag.type);
      if (st.type && (!p.type || p.inferred)) p.type = st.type;
      if (!p.items && st.items) p.items = st.items;
      if (!p.enum && st.enum) p.enum = st.enum;
      if (tag.optional || st.optional) p.required = false;
      if (p.default === undefined && tag.def !== undefined) {
        const v = literalValue(tag.def);
        if (v !== undefined) p.default = v;
      }
    }
  }
  return sig;
}

/**
 * The parameter list text of a function, from Function.prototype.toString.
 * @param {Function} fn
 */
export function runtimeParams(fn) {
  const text = Function.prototype.toString.call(fn);
  const arrow = new RegExp(`^(?:async\\s+)?(${IDENT})\\s*=>`).exec(text);
  if (arrow) return arrow[1];
  const open = text.indexOf('(');
  if (open < 0) return '';
  const close = matchBracket(text, open);
  return close < 0 ? '' : text.slice(open + 1, close);
}

/**
 * JSON Schema for a signature's parameters.
 * @param {Param[]} params
 */
export function inputSchema(params) {
  /** @type {Record<string, any>} */
  const properties = {};
  for (const p of params) {
    /** @type {Record<string, any>} */
    const s = {};
    // Some apps (Gemini among them) reject a property without a type: an unknown type is a string.
    s.type = p.type || 'string';
    if (p.type === 'array') s.items = p.items ? { type: p.items } : {};
    if (p.enum) s.enum = p.enum;
    if (p.description) s.description = p.description;
    if (p.default !== undefined && p.default !== null) s.default = p.default;
    properties[p.name] = s;
  }
  const required = params.filter((p) => p.required).map((p) => p.name);
  return { type: 'object', properties, ...(required.length ? { required } : {}) };
}

/**
 * Turn the AI's argument values into what the function expects ("3" → 3 for a number).
 * @param {Param} p
 * @param {any} v
 */
export function coerce(p, v) {
  if (v === undefined || v === null) return v;
  if ((p.type === 'number' || p.type === 'integer') && typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v))) return Number(v);
  if (p.type === 'boolean' && typeof v === 'string') {
    if (/^(true|yes|1)$/i.test(v)) return true;
    if (/^(false|no|0)$/i.test(v)) return false;
  }
  if ((p.type === 'array' || p.type === 'object') && typeof v === 'string') {
    try {
      const parsed = JSON.parse(v);
      if (p.type === 'array' ? Array.isArray(parsed) : parsed && typeof parsed === 'object') return parsed;
    } catch {
      if (p.type === 'array') return v.split(',').map((s) => s.trim());
    }
  }
  if (p.type === 'string' && typeof v !== 'string' && typeof v !== 'object') return String(v);
  return v;
}
