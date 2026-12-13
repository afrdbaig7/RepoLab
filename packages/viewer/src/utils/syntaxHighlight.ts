export interface HighlightToken {
  type: 'plain' | 'keyword' | 'string' | 'comment' | 'number' | 'type';
  text: string;
}

const KEYWORDS = new Set([
  'import',
  'export',
  'from',
  'as',
  'type',
  'interface',
  'enum',
  'const',
  'let',
  'var',
  'function',
  'class',
  'extends',
  'implements',
  'return',
  'if',
  'else',
  'for',
  'while',
  'switch',
  'case',
  'break',
  'continue',
  'default',
  'async',
  'await',
  'new',
  'try',
  'catch',
  'throw',
  'typeof',
  'keyof',
  'readonly',
  'public',
  'private',
  'protected',
  'true',
  'false',
  'null',
  'undefined',
  'require',
  'def',
  'elif',
  'except',
  'finally',
  'global',
  'lambda',
  'nonlocal',
  'pass',
  'raise',
  'with',
  'yield',
  'None',
  'True',
  'False',
]);

export function tokenizeLine(line: string): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  let i = 0;

  while (i < line.length) {
    // Line comment (JS/TS // or Python #)
    if ((line[i] === '/' && line[i + 1] === '/') || line[i] === '#') {
      tokens.push({ type: 'comment', text: line.slice(i) });
      break;
    }

    // String literal
    const ch = line[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line[j] === ch) {
          j += 1;
          break;
        }
        j++;
      }
      tokens.push({ type: 'string', text: line.slice(i, j) });
      i = j;
      continue;
    }

    // Number
    if (/[0-9]/.test(ch) && (i === 0 || !/[a-zA-Z0-9_$]/.test(line[i - 1]))) {
      let j = i + 1;
      while (j < line.length && /[0-9._xXa-fA-F]/.test(line[j])) j++;
      tokens.push({ type: 'number', text: line.slice(i, j) });
      i = j;
      continue;
    }

    // Identifier / keyword
    if (/[a-zA-Z_$]/.test(ch)) {
      let j = i + 1;
      while (j < line.length && /[a-zA-Z0-9_$]/.test(line[j])) j++;
      const word = line.slice(i, j);
      if (KEYWORDS.has(word)) {
        tokens.push({ type: 'keyword', text: word });
      } else if (/^[A-Z]/.test(word)) {
        tokens.push({ type: 'type', text: word });
      } else {
        tokens.push({ type: 'plain', text: word });
      }
      i = j;
      continue;
    }

    // Punctuation / whitespace
    let j = i + 1;
    while (j < line.length && !/[a-zA-Z0-9_$'"`\/]/.test(line[j])) j++;
    tokens.push({ type: 'plain', text: line.slice(i, j) });
    i = j;
  }

  return tokens;
}
