// Optional LLM features (YouTube titles/descriptions/tags, thumbnail text, the edit assistant).
// Bring-your-own-key: requests go straight from your browser to the provider you choose.
import Anthropic from '@anthropic-ai/sdk';
import { useSettings } from '../store/settings';

export const CLAUDE_MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (best)' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (faster, cheaper)' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (fastest, cheapest)' },
];

/** Models that accept server-side refusal fallbacks (`fallbacks: "default"`). */
const FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-opus-5', 'claude-fable-5-2', 'claude-fable-5-1']);
export const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

export function anthropicClient(): Anthropic {
  const key = useSettings.getState().anthropicKey.trim();
  if (!key) throw new Error('Add your Anthropic API key in Settings → AI to use Claude features.');
  // The key is stored only in this browser's localStorage and sent only to api.anthropic.com.
  return new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true });
}

/** Extra request fields for refusal fallbacks on models that support them. */
export function fallbackParams(model: string): { betas?: string[]; fallbacks?: 'default' } {
  return FALLBACK_MODELS.has(model) ? { betas: [FALLBACK_BETA], fallbacks: 'default' } : {};
}

export function describeError(e: unknown): string {
  if (e instanceof Anthropic.AuthenticationError) return 'Your Anthropic API key was rejected. Check it in Settings → AI.';
  if (e instanceof Anthropic.PermissionDeniedError) return 'This API key does not have access to that model.';
  if (e instanceof Anthropic.RateLimitError) return 'Rate limited by Anthropic — wait a moment and try again.';
  if (e instanceof Anthropic.BadRequestError) return `Request rejected: ${e.message}`;
  if (e instanceof Anthropic.APIConnectionError) return 'Could not reach the AI provider. Check your connection.';
  if (e instanceof Anthropic.APIError) return `AI provider error ${e.status}: ${e.message}`;
  return e instanceof Error ? e.message : String(e);
}

/**
 * Ask the configured LLM for JSON matching `schema`.
 * Claude uses structured outputs; Ollama uses its `format` JSON-schema option.
 */
export async function generateJson<T>(system: string, prompt: string, schema: Record<string, unknown>): Promise<T> {
  const s = useSettings.getState();
  if (s.llmProvider === 'anthropic') {
    const client = anthropicClient();
    const res = await client.beta.messages.create({
      model: s.anthropicModel,
      max_tokens: 16000,
      system,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
      messages: [{ role: 'user', content: prompt }],
      ...fallbackParams(s.anthropicModel),
    });
    if (res.stop_reason === 'refusal') throw new Error('The model declined this request. Try rephrasing your channel style.');
    if (res.stop_reason === 'max_tokens') throw new Error('The response was cut off. Try again.');
    const text = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    return JSON.parse(text) as T;
  }
  if (s.llmProvider === 'ollama') {
    const r = await fetch(`${s.ollamaUrl.replace(/\/$/, '')}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: s.ollamaModel,
        stream: false,
        format: schema,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: prompt },
        ],
      }),
    }).catch(() => {
      throw new Error(`Could not reach Ollama at ${s.ollamaUrl}. Start it with OLLAMA_ORIGINS="*" so the browser may connect.`);
    });
    if (!r.ok) throw new Error(`Ollama error ${r.status}: ${await r.text()}`);
    const j = await r.json();
    return JSON.parse(j.message?.content ?? '{}') as T;
  }
  throw new Error('Pick an AI provider in Settings → AI (Claude or a free local model via Ollama).');
}

export function llmReady(): boolean {
  const s = useSettings.getState();
  return (s.llmProvider === 'anthropic' && !!s.anthropicKey) || s.llmProvider === 'ollama';
}
