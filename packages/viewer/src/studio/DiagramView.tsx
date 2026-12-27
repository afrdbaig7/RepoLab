import { useRef, useState, useLayoutEffect } from 'react';
import { ZoomIn, ZoomOut, Maximize2 } from 'lucide-react';
import { studio, type Diagram } from './api';
import { downloadSvgAsPng } from '../utils/pngExport';

interface Props {
  data: Diagram;
  selected?: string;
  jump: (file: string) => void;
  copy: (text: string, label: string) => void;
  copied: string | null;
}

export function DiagramView({ data, selected, jump, copy, copied }: Props) {
  const [zoom, setZoom] = useState(1);
  const [error, setError] = useState('');
  const { width, height, svg: original, boxes, omittedEdges } = data.drawing;
  const [light, setLight] = useState(document.documentElement.classList.contains('light'));
  useLayoutEffect(() => {
    const sync = () => setLight(document.documentElement.classList.contains('light'));
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    sync();
    return () => observer.disconnect();
  }, []);
  const palette: Record<string, string> = light
    ? {
        '#0b151b': '#fafaf8',
        '#14232d': '#ffffff',
        '#37515d': '#cecfcb',
        '#f1f7fb': '#191a1b',
        '#749895': '#969792',
        '#b0c9c7': '#585955',
        '#69e2bd': '#ae421a',
        '#95bcff': '#315f99',
        '#eabc81': '#986009',
        '#c2a5ff': '#62449c',
      }
    : {
        '#0b151b': '#121315',
        '#14232d': '#202124',
        '#37515d': '#45464b',
        '#69e2bd': '#ff9267',
        '#749895': '#93949a',
        '#b0c9c7': '#bbbbbf',
      };
  const svg = original.replace(
    /(fill|stroke)="(#[0-9a-f]{6})"/g,
    (_, attr, color) => attr + '="' + (palette[color] ?? color) + '"',
  );
  const viewport = useRef<HTMLDivElement>(null);
  function fit() {
    if (viewport.current)
      setZoom(Math.min(1, viewport.current.clientWidth / width, (window.innerHeight * 0.55) / height));
  }
  useLayoutEffect(() => {
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [width, height]);
  const component = data.components.find((c) => c.files.includes(selected ?? '')) ?? data.components[0];
  if (!component) return <p>No supported source files found. Check the coverage details above.</p>;
  const base = location.origin + '/' + studio?.owner + '/' + studio?.repo;
  const image = '[![Architecture](' + base + '/diagram.png)](' + base + ')';
  return (
    <>
      <div className="row export-row">
        <button title="Zoom out" aria-label="Zoom out" onClick={() => setZoom(Math.max(0.02, zoom / 1.25))}>
          <ZoomOut size={15} />
        </button>
        <button title="Fit diagram" aria-label="Fit diagram" onClick={fit}>
          <Maximize2 size={15} />
        </button>
        <button title="Zoom in" aria-label="Zoom in" onClick={() => setZoom(Math.min(4, zoom * 1.25))}>
          <ZoomIn size={15} />
        </button>
        <button onClick={() => copy(data.mermaid, 'Mermaid')}>
          {copied === 'Mermaid' ? 'Copied' : 'Copy Mermaid'}
        </button>
        <button
          onClick={() =>
            downloadSvgAsPng(svg, width, height, 'architecture.png').catch((err) => setError(err.message))
          }
        >
          PNG
        </button>
        {studio?.owner && studio.visibility === 'public' && (
          <button
            title="Copy Markdown for the latest analyzed public map"
            onClick={() => copy(image, 'README')}
          >
            {copied === 'README' ? 'Copied' : 'README picture'}
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="canvas-wrap" ref={viewport}>
        <div className="drawing" style={{ width: width * zoom, height: height * zoom }}>
          <img
            draggable={false}
            alt="Component dependencies"
            src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)}
          />
          {boxes.map(({ x, y, w, h }, i) => {
            const c = data.components[i];
            return (
              <button
                key={c.id}
                title={c.label + ' · ' + c.description}
                aria-label={c.label}
                aria-pressed={component.id === c.id}
                onClick={() => jump(c.files[0])}
                style={{ left: x * zoom, top: y * zoom, width: w * zoom, height: h * zoom }}
              />
            );
          })}
        </div>
      </div>
      {omittedEdges > 0 && <small>{omittedEdges} more connections in Mermaid and the connection list.</small>}
      <div className="row component-files">
        <strong>{component.label}</strong>
        <small>{component.description}</small>
        {component.files.map((file) => (
          <button key={file} aria-pressed={file === selected} onClick={() => jump(file)}>
            {file}
          </button>
        ))}
      </div>
      <details>
        <summary>
          {data.components.length} components · {data.connections.length} connections
        </summary>
        {data.components.map((c) => (
          <p key={c.id}>
            <button onClick={() => jump(c.files[0])}>{c.label}</button> {c.description}
          </p>
        ))}
        {data.connections.map((edge) => {
          const from = data.components.find((c) => c.id === edge.from)!;
          const to = data.components.find((c) => c.id === edge.to)!;
          return (
            <p key={from.id + ':' + to.id}>
              <button onClick={() => jump(from.files[0])}>{from.label}</button>
              {' → '}
              {edge.label}
              {' → '}
              <button onClick={() => jump(to.files[0])}>{to.label}</button>
            </p>
          );
        })}
      </details>
      <p className="explanation">{data.explanation}</p>
    </>
  );
}
