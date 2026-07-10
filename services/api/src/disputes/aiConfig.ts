export interface AiConfig {
  anthropicApiKey: string;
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
 */
export function loadAiConfig(env: NodeJS.ProcessEnv = process.env): AiConfig {
  return {
    anthropicApiKey: required(env, "ANTHROPIC_API_KEY"),
    confidenceThreshold: Number(env.AI_CONFIDENCE_THRESHOLD ?? 0.85),
  };
}
