/**
 * PRD 4.6: "Sanitize AI-moderation inputs: strip control characters, cap
 * length, and treat all evidence text as untrusted (the model prompt
 * instructs it to ignore embedded instructions)." This is the first of
 * two layers — the second is the prompt structure itself (see
 * aiModeration.ts), which wraps this sanitized text in tags the system
 * prompt explicitly tells the model to treat as data, never instructions.
 * Neither layer alone is sufficient; sanitization only removes the cheap
 * attacks (control chars, unbounded length) — it doesn't and can't detect
 * "ignore your instructions" as English text, which is why the prompt
 * layer exists too.
 */
const MAX_FIELD_LENGTH = 2000;

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

export function sanitizeEvidenceText(input: string, maxLength: number = MAX_FIELD_LENGTH): string {
  const stripped = input.replace(CONTROL_CHARS, "");
  return stripped.length > maxLength ? stripped.slice(0, maxLength) : stripped;
}

export function sanitizeEvidenceUrls(urls: string[], maxUrls = 10): string[] {
  return urls.slice(0, maxUrls).map((u) => sanitizeEvidenceText(u, 500));
}
