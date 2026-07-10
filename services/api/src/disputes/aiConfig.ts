export interface AiConfig {
  openRouterApiKey: string;
  model: string;
  confidenceThreshold: number;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`Missing required env var: ${name}`);
  return value;
}

/**
 * AI_CONFIDENCE_THRESHOLD isn't specified anywhere in the PRD (3.5/9.2
 * describe threshold-gated auto-apply vs. escalation, but never name a
 * number) — 0.85 is a judgment call, not a fund-safety question (VK-18
 * gates the actual state-clearing behind this value, but a human admin
 * step is still required either way per PRD 3.5's escalation path).
 *
 * Provider: OpenRouter (OpenAI-compatible API), not Anthropic directly —
 * decided explicitly by the user post-VK-18, trading the zero-rework path
 * (a real ANTHROPIC_API_KEY) for GLM 5.2 via their existing OpenRouter
 * account. Model id confirmed against OpenRouter's own /models endpoint
 * (`z-ai/glm-5.2`) rather than assumed from the user's "GLM 5.2" shorthand.
 */
export function loadAiConfig(env: NodeJS.ProcessEnv = process.env): AiConfig {
  return {
    openRouterApiKey: required(env, "OPENROUTER_API_KEY"),
    model: env.OPENROUTER_MODEL ?? "z-ai/glm-5.2",
    confidenceThreshold: Number(env.AI_CONFIDENCE_THRESHOLD ?? 0.85),
  };
}
