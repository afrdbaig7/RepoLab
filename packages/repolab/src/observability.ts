import { randomUUID } from 'node:crypto';

export interface MaintainerTraceSpan {
  traceId: string;
  spanId: string;
  name: string;
  startTimeMs: number;
  endTimeMs: number;
  durationMs: number;
  status: 'ok' | 'error';
  attributes: Record<string, string | number | boolean>;
}

export interface ObservabilityOptions {
  enabled?: boolean;
  captureSource?: boolean;
  maxSpans?: number;
}

export class MaintainerTraceRecorder {
  readonly enabled: boolean;
  readonly captureSource: boolean;
  private readonly maxSpans: number;
  private readonly spans: MaintainerTraceSpan[] = [];

  constructor(options: ObservabilityOptions = {}) {
    this.enabled = options.enabled ?? process.env.REPOLAB_TRACE_ENABLED === '1';
    // Privacy rule (GV10): source capture is disabled by default unless explicitly opted in.
    this.captureSource =
      options.captureSource === true && process.env.REPOLAB_TRACE_CAPTURE_SOURCE === '1';
    this.maxSpans = Math.max(10, options.maxSpans ?? 500);
  }

  recordSpan<T>(
    name: string,
    attributes: Record<string, string | number | boolean>,
    fn: () => T,
  ): T {
    if (!this.enabled) return fn();
    const startTimeMs = Date.now();
    const safeAttrs = this.sanitizeAttributes(attributes);
    try {
      const res = fn();
      const endTimeMs = Date.now();
      this.pushSpan({
        traceId: randomUUID().replace(/-/g, ''),
        spanId: randomUUID().slice(0, 16),
        name,
        startTimeMs,
        endTimeMs,
        durationMs: endTimeMs - startTimeMs,
        status: 'ok',
        attributes: safeAttrs,
      });
      return res;
    } catch (err) {
      const endTimeMs = Date.now();
      this.pushSpan({
        traceId: randomUUID().replace(/-/g, ''),
        spanId: randomUUID().slice(0, 16),
        name,
        startTimeMs,
        endTimeMs,
        durationMs: endTimeMs - startTimeMs,
        status: 'error',
        attributes: {
          ...safeAttrs,
          errorMessage: (err as Error).message.slice(0, 200),
        },
      });
      throw err;
    }
  }

  private sanitizeAttributes(
    attrs: Record<string, string | number | boolean>,
  ): Record<string, string | number | boolean> {
    const out: Record<string, string | number | boolean> = {};
    for (const [k, v] of Object.entries(attrs)) {
      const lower = k.toLowerCase();
      if (lower.includes('token') || lower.includes('secret') || lower.includes('key') || lower.includes('password')) {
        continue;
      }
      if (!this.captureSource && (lower.includes('source') || lower.includes('snippet') || lower.includes('code'))) {
        continue;
      }
      out[k] = v;
    }
    return out;
  }

  private pushSpan(span: MaintainerTraceSpan): void {
    this.spans.push(span);
    if (this.spans.length > this.maxSpans) {
      this.spans.shift();
    }
  }

  getSpans(): MaintainerTraceSpan[] {
    return [...this.spans];
  }
}
