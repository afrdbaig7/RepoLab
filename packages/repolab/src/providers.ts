export type ProviderKind = 'openai' | 'anthropic' | 'gemini' | 'groq' | 'local';

export type ProviderErrorCode =
  | 'missing_key'
  | 'invalid_config'
  | 'auth_failed'
  | 'rate_limited'
  | 'cancelled'
  | 'provider_error'
  | 'timeout';

export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  readonly provider: ProviderKind;
  readonly statusCode?: number;

  constructor(
    code: ProviderErrorCode,
    provider: ProviderKind,
    message: string,
    statusCode?: number,
  ) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
    this.provider = provider;
    this.statusCode = statusCode;
  }
}

export interface ProviderConfig {
  provider: ProviderKind;
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
}

export interface ProviderMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ProviderInvokeOptions {
  config: ProviderConfig;
  messages: ProviderMessage[];
  temperature?: number;
  maxTokens?: number;
  stream?: boolean;
  onChunk?: (chunk: string) => void;
  signal?: AbortSignal;
}

export interface ProviderInvokeResult {
  provider: ProviderKind;
  model: string;
  text: string;
  streamed: boolean;
}

export interface ProviderDiagnosticStatus {
  provider: ProviderKind;
  configured: boolean;
  model: string;
  baseUrl: string;
  requiresKey: boolean;
}

export const DEFAULT_PROVIDER_MODELS: Record<ProviderKind, string> = {
  openai: 'gpt-4o-mini',
  anthropic: 'claude-3-5-sonnet-latest',
  gemini: 'gemini-2.0-flash',
  groq: 'llama-3.3-70b-versatile',
  local: 'llama3.2',
};

export const DEFAULT_PROVIDER_BASE_URLS: Record<ProviderKind, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
  gemini: 'https://generativelanguage.googleapis.com',
  groq: 'https://api.groq.com/openai/v1',
  local: 'http://127.0.0.1:11434/v1',
};

const ENV_KEY_NAMES: Partial<Record<ProviderKind, string>> = {
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  gemini: 'GEMINI_API_KEY',
  groq: 'GROQ_API_KEY',
};

export function resolveProviderConfigFromEnv(
  provider: ProviderKind,
  overrides: Partial<ProviderConfig> = {},
): ProviderConfig {
  const envName = ENV_KEY_NAMES[provider];
  const envKey = envName ? process.env[envName] : undefined;
  const apiKey = overrides.apiKey ?? envKey;
  const baseUrl =
    overrides.baseUrl ??
    (provider === 'local' ? process.env.REPOLAB_LOCAL_LLM_URL : undefined) ??
    DEFAULT_PROVIDER_BASE_URLS[provider];
  const model = overrides.model ?? DEFAULT_PROVIDER_MODELS[provider];

  return {
    provider,
    apiKey: apiKey?.trim() || undefined,
    baseUrl: baseUrl.replace(/\/+$/, ''),
    model,
    timeoutMs: overrides.timeoutMs ?? 60_000,
  };
}

export function verifyProviderDiagnostics(
  providers: ProviderKind[] = ['openai', 'anthropic', 'gemini', 'groq', 'local'],
): ProviderDiagnosticStatus[] {
  return providers.map((provider) => {
    const resolved = resolveProviderConfigFromEnv(provider);
    const requiresKey = provider !== 'local';
    const configured = requiresKey
      ? Boolean(resolved.apiKey)
      : Boolean(process.env.REPOLAB_LOCAL_LLM_URL || resolved.baseUrl);
    return {
      provider,
      configured,
      model: resolved.model ?? DEFAULT_PROVIDER_MODELS[provider],
      baseUrl: resolved.baseUrl ?? DEFAULT_PROVIDER_BASE_URLS[provider],
      requiresKey,
    };
  });
}

function validateProviderConfig(config: ProviderConfig): {
  provider: ProviderKind;
  apiKey?: string;
  baseUrl: string;
  model: string;
  timeoutMs: number;
} {
  const baseUrl = (config.baseUrl ?? DEFAULT_PROVIDER_BASE_URLS[config.provider]).replace(/\/+$/, '');
  const model = config.model ?? DEFAULT_PROVIDER_MODELS[config.provider];
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(baseUrl);
  } catch {
    throw new ProviderError('invalid_config', config.provider, `Invalid provider base URL '${baseUrl}'.`);
  }
  if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
    throw new ProviderError(
      'invalid_config',
      config.provider,
      `Unsupported protocol '${parsedUrl.protocol}' for provider URL.`,
    );
  }
  if (config.provider !== 'local' && !config.apiKey?.trim()) {
    const envVar = ENV_KEY_NAMES[config.provider] ?? 'API_KEY';
    throw new ProviderError(
      'missing_key',
      config.provider,
      `Missing API key for '${config.provider}'. Configure '${envVar}' or provide a key in trusted server settings.`,
    );
  }
  return {
    provider: config.provider,
    apiKey: config.apiKey?.trim(),
    baseUrl,
    model,
    timeoutMs: config.timeoutMs ?? 60_000,
  };
}

async function readSseStream(
  body: ReadableStream<Uint8Array>,
  onEventData: (data: string) => void,
  signal: AbortSignal,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      if (signal.aborted) {
        await reader.cancel().catch(() => {});
        throw new Error('aborted');
      }
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (payload && payload !== '[DONE]') {
          onEventData(payload);
        }
      }
    }
    const tail = buffer.trim();
    if (tail.startsWith('data:')) {
      const payload = tail.slice(5).trim();
      if (payload && payload !== '[DONE]') {
        onEventData(payload);
      }
    }
  } finally {
    reader.releaseLock();
  }
}

function mapHttpFailure(provider: ProviderKind, status: number, bodyText: string): ProviderError {
  if (status === 401 || status === 403) {
    return new ProviderError(
      'auth_failed',
      provider,
      `${provider} authentication failed (HTTP ${status}).`,
      status,
    );
  }
  if (status === 429) {
    return new ProviderError(
      'rate_limited',
      provider,
      `${provider} rate limit exceeded (HTTP 429).`,
      status,
    );
  }
  const snippet = bodyText.slice(0, 240).trim();
  return new ProviderError(
    'provider_error',
    provider,
    `${provider} returned HTTP ${status}${snippet ? `: ${snippet}` : '.'}`,
    status,
  );
}

export async function invokeProvider(options: ProviderInvokeOptions): Promise<ProviderInvokeResult> {
  const cfg = validateProviderConfig(options.config);
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, cfg.timeoutMs);

  const onExternalAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) {
      clearTimeout(timer);
      throw new ProviderError('cancelled', cfg.provider, 'Request was cancelled before dispatch.');
    }
    options.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const wantStream = Boolean(options.stream);
  try {
    let url: string;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    let bodyObj: Record<string, unknown>;

    if (cfg.provider === 'openai' || cfg.provider === 'groq' || cfg.provider === 'local') {
      url = `${cfg.baseUrl}/chat/completions`;
      if (cfg.apiKey) {
        headers.Authorization = `Bearer ${cfg.apiKey}`;
      }
      bodyObj = {
        model: cfg.model,
        messages: options.messages,
        temperature: options.temperature ?? 0.2,
        max_tokens: options.maxTokens ?? 1600,
        stream: wantStream,
      };
    } else if (cfg.provider === 'anthropic') {
      url = `${cfg.baseUrl}/v1/messages`;
      headers['x-api-key'] = cfg.apiKey!;
      headers['anthropic-version'] = '2023-06-01';
      const systemText = options.messages
        .filter((m) => m.role === 'system')
        .map((m) => m.content)
        .join('\n\n');
      const chatMessages = options.messages
        .filter((m) => m.role !== 'system')
        .map((m) => ({ role: m.role, content: m.content }));
      bodyObj = {
        model: cfg.model,
        system: systemText || undefined,
        messages: chatMessages,
        max_tokens: options.maxTokens ?? 1600,
        temperature: options.temperature ?? 0.2,
        stream: wantStream,
      };
    } else {
      // Gemini
      const endpoint = wantStream ? 'streamGenerateContent?alt=sse' : 'generateContent';
      url = `${cfg.baseUrl}/v1beta/models/${encodeURIComponent(cfg.model)}:${endpoint}`;
      headers['x-goog-api-key'] = cfg.apiKey!;
      const systemText = options.messages
        .filter((m) => m.role === 'system')
        .map((m) => m.content)
        .join('\n\n');
      const contents = options.messages
        .filter((m) => m.role !== 'system')
        .map((m) => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: m.content }],
        }));
      bodyObj = {
        systemInstruction: systemText ? { parts: [{ text: systemText }] } : undefined,
        contents,
        generationConfig: {
          temperature: options.temperature ?? 0.2,
          maxOutputTokens: options.maxTokens ?? 1600,
        },
      };
    }

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(bodyObj),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw mapHttpFailure(cfg.provider, res.status, errText);
    }

    let fullText = '';
    if (wantStream && res.body) {
      await readSseStream(
        res.body,
        (payload) => {
          try {
            const parsed = JSON.parse(payload) as Record<string, unknown>;
            let piece = '';
            if (cfg.provider === 'anthropic') {
              const delta = parsed.delta as { text?: string } | undefined;
              piece = delta?.text ?? '';
            } else if (cfg.provider === 'gemini') {
              const cands = parsed.candidates as
                | Array<{ content?: { parts?: Array<{ text?: string }> } }>
                | undefined;
              piece = cands?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
            } else {
              const choices = parsed.choices as
                | Array<{ delta?: { content?: string } }>
                | undefined;
              piece = choices?.[0]?.delta?.content ?? '';
            }
            if (piece) {
              fullText += piece;
              options.onChunk?.(piece);
            }
          } catch {
            // Ignore keepalive or partial SSE metadata frames.
          }
        },
        controller.signal,
      );
      return { provider: cfg.provider, model: cfg.model, text: fullText, streamed: true };
    }

    const json = (await res.json()) as Record<string, unknown>;
    if (cfg.provider === 'anthropic') {
      const content = json.content as Array<{ text?: string }> | undefined;
      fullText = content?.map((c) => c.text ?? '').join('') ?? '';
    } else if (cfg.provider === 'gemini') {
      const cands = json.candidates as
        | Array<{ content?: { parts?: Array<{ text?: string }> } }>
        | undefined;
      fullText = cands?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
    } else {
      const choices = json.choices as Array<{ message?: { content?: string } }> | undefined;
      fullText = choices?.[0]?.message?.content ?? '';
    }
    if (fullText && options.onChunk) {
      options.onChunk(fullText);
    }
    return { provider: cfg.provider, model: cfg.model, text: fullText, streamed: false };
  } catch (err) {
    if (err instanceof ProviderError) {
      throw err;
    }
    if (controller.signal.aborted) {
      throw new ProviderError(
        timedOut ? 'timeout' : 'cancelled',
        cfg.provider,
        timedOut
          ? `${cfg.provider} request timed out after ${cfg.timeoutMs}ms.`
          : `${cfg.provider} request was cancelled.`,
      );
    }
    throw new ProviderError('provider_error', cfg.provider, (err as Error).message);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }
}
