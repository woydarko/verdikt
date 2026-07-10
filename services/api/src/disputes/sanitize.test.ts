import { describe, expect, it } from "vitest";
import { sanitizeEvidenceText, sanitizeEvidenceUrls } from "./sanitize.js";

describe("sanitizeEvidenceText", () => {
  it("strips control characters", () => {
    const input = "hello\x00world\x1Bfoo\x7Fbar";
    expect(sanitizeEvidenceText(input)).toBe("helloworldfoobar");
  });

  it("preserves normal whitespace (space, newline, tab)", () => {
    const input = "line one\nline two\tindented";
    expect(sanitizeEvidenceText(input)).toBe(input);
  });

  it("caps length at the default max", () => {
    const input = "a".repeat(3000);
    expect(sanitizeEvidenceText(input).length).toBe(2000);
  });

  it("caps length at a custom max", () => {
    const input = "a".repeat(100);
    expect(sanitizeEvidenceText(input, 10)).toBe("a".repeat(10));
  });

  it("leaves short, clean text untouched", () => {
    expect(sanitizeEvidenceText("the opponent disconnected in game 3")).toBe(
      "the opponent disconnected in game 3",
    );
  });
});

describe("sanitizeEvidenceUrls", () => {
  it("caps the number of URLs", () => {
    const urls = Array.from({ length: 20 }, (_, i) => `https://example.com/${i}`);
    expect(sanitizeEvidenceUrls(urls)).toHaveLength(10);
  });

  it("sanitizes each URL individually", () => {
    const urls = [`https://example.com/\x00proof.png`];
    expect(sanitizeEvidenceUrls(urls)).toEqual(["https://example.com/proof.png"]);
  });
});
