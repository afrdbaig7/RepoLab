export const MAX_NOTEBOOK_BYTES = 2 * 1024 * 1024;
export const MAX_NOTEBOOK_CELLS = 500;

interface NotebookCell {
  cell_type?: string;
  source?: string | string[];
}

interface RawNotebook {
  cells?: NotebookCell[];
  metadata?: {
    kernelspec?: {
      language?: string;
      name?: string;
    };
    language_info?: {
      name?: string;
    };
  };
}

export interface ExtractedNotebook {
  codeText: string;
  language: 'python' | 'js';
  cellCount: number;
  truncated: boolean;
}

export function extractNotebookCodeCells(rawJson: string): ExtractedNotebook {
  if (Buffer.byteLength(rawJson, 'utf8') > MAX_NOTEBOOK_BYTES) {
    throw new Error(`Notebook exceeds max size limit (${MAX_NOTEBOOK_BYTES} bytes).`);
  }

  let parsed: RawNotebook;
  try {
    parsed = JSON.parse(rawJson) as RawNotebook;
  } catch (err) {
    throw new Error(`Malformed Jupyter notebook JSON: ${(err as Error).message}`);
  }

  const cells = Array.isArray(parsed.cells) ? parsed.cells : [];
  const rawLang = (
    parsed.metadata?.language_info?.name ??
    parsed.metadata?.kernelspec?.language ??
    parsed.metadata?.kernelspec?.name ??
    'python'
  ).toLowerCase();

  const language: 'python' | 'js' =
    rawLang.includes('javascript') || rawLang.includes('typescript') || rawLang === 'js' || rawLang === 'ts'
      ? 'js'
      : 'python';

  const truncated = cells.length > MAX_NOTEBOOK_CELLS;
  const boundedCells = cells.slice(0, MAX_NOTEBOOK_CELLS);

  const commentPrefix = language === 'js' ? '//' : '#';
  const chunks: string[] = [
    language === 'js'
      ? '// repolab-notebook-lang: js'
      : '# repolab-notebook-lang: python',
  ];

  let codeCellCount = 0;
  for (let i = 0; i < boundedCells.length; i++) {
    const cell = boundedCells[i];
    if (cell?.cell_type !== 'code') continue;
    codeCellCount++;

    const lines = Array.isArray(cell.source)
      ? cell.source
      : typeof cell.source === 'string'
        ? cell.source.split(/\r?\n/)
        : [];

    chunks.push(`${commentPrefix} --- cell ${i + 1} ---`);
    for (const rawLine of lines) {
      const line = rawLine.replace(/\r?\n$/, '');
      const trimmed = line.trimStart();
      // Neutralize IPython magics / shell escapes so Tree-sitter parses cleanly
      if (language === 'python' && (trimmed.startsWith('%') || trimmed.startsWith('!'))) {
        chunks.push(`# [notebook-magic] ${line}`);
      } else {
        chunks.push(line);
      }
    }
  }

  return {
    codeText: chunks.join('\n') + '\n',
    language,
    cellCount: codeCellCount,
    truncated,
  };
}
