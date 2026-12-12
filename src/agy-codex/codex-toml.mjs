const BASIC = /"(?:\\[^\r\n]|[^"\\\r\n])*"/u;
const LITERAL = /'[^'\r\n]*'/u;
const MULTILINE_BASIC = /"""(?:\\[\s\S]|[^"\\]|"(?!""))*"{3,5}/u;
const MULTILINE_LITERAL = /'''(?:[^']|'(?!''))*'{3,5}/u;
const STRINGS = [MULTILINE_BASIC, MULTILINE_LITERAL, BASIC, LITERAL]
  .map((pattern) => pattern.source)
  .join('|');
const STRING_VALUE = new RegExp('^(?:' + STRINGS + ')$', 'u');
const STRUCTURAL_TOKENS = new RegExp(STRINGS + '|#[^\\r\\n]*|[\\n\\[\\]{},]', 'gu');
const KEY = '(?:[\\w-]+|' + BASIC.source + '|' + LITERAL.source + ')';
const ASSIGNMENT = new RegExp(
  '^(' + KEY + ')(?:\\s*\\.\\s*(' + KEY + '))?\\s*=\\s*([\\s\\S]*)$',
  'u'
);
const SINGLE_ASSIGNMENT = new RegExp('^(' + KEY + ')\\s*=\\s*([\\s\\S]*)$', 'u');
const TABLE = new RegExp('^\\[\\s*(' + KEY + ')\\s*\\]$', 'u');
const ESCAPES = {
  '"': '"',
  '\\': '\\',
  b: '\b',
  e: '\u001b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
};

function decodeBasicString(value) {
  return value.replace(
    /\\(?:[ \t]*\r?\n[ \t\r\n]*|u[\da-f]{4}|U[\da-f]{8}|x[\da-f]{2}|.)/giu,
    (escape) => {
      if (escape.includes('\n')) return '';
      const code = escape.slice(1);
      if (Object.hasOwn(ESCAPES, code)) return ESCAPES[code];
      const point = Number.parseInt(code.slice(1), 16);
      return point <= 0x10ffff ? String.fromCodePoint(point) : escape;
    }
  );
}

export function readTomlString(value = '') {
  if (!STRING_VALUE.test(value)) return null;
  const delimiter = value.startsWith('"""') || value.startsWith("'''") ? 3 : 1;
  const text = value.slice(delimiter, -delimiter);
  const content = delimiter === 3 ? text.replace(/^\r?\n/u, '') : text;
  return value[0] === '"' ? decodeBasicString(content) : content;
}

function keyName(key) {
  return readTomlString(key) ?? key;
}

// Split only at statement or inline-field boundaries outside strings and containers.
// This scanner collects diagnostic fields without interpreting unrelated TOML values.
function* splitTopLevel(text, separator) {
  let depth = 0;
  let start = 0;
  let pieces = [];
  for (const { 0: token, index } of text.matchAll(STRUCTURAL_TOKENS)) {
    if (token[0] === '#') {
      pieces.push(text.slice(start, index));
      start = index + token.length;
    } else if (token === '[' || token === '{') {
      depth += 1;
    } else if (token === ']' || token === '}') {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0 && token === separator) {
      pieces.push(text.slice(start, index));
      yield pieces.join('').trim();
      pieces = [];
      start = index + token.length;
    }
  }
  pieces.push(text.slice(start));
  yield pieces.join('').trim();
}

function collectInlineAgents(agents, value) {
  if (!value.startsWith('{') || !value.endsWith('}')) return;
  for (const field of splitTopLevel(value.slice(1, -1), ',')) {
    const assignment = SINGLE_ASSIGNMENT.exec(field);
    if (assignment) agents.set(keyName(assignment[1]), assignment[2].trim());
  }
}

export function scanTomlKeys(text) {
  const top = new Map();
  const agents = new Map();
  let keys = top;
  for (const statement of splitTopLevel(text, '\n')) {
    if (statement.startsWith('[')) {
      const table = TABLE.exec(statement);
      keys = table && keyName(table[1]) === 'agents' ? agents : null;
      continue;
    }
    if (!keys) continue;
    const assignment = ASSIGNMENT.exec(statement);
    if (!assignment) continue;
    const [, first, second, raw] = assignment;
    const key = keyName(first);
    const value = raw.trim();
    if (second) {
      if (keys === top && key === 'agents') agents.set(keyName(second), value);
    } else if (keys === top && key === 'agents') {
      collectInlineAgents(agents, value);
    } else {
      keys.set(key, value);
    }
  }
  return { top, agents };
}
