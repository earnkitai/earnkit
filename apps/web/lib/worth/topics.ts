export const TOPICS = ["AI", "Crypto", "Dev tools", "Design", "Startups"] as const;
export type Topic = (typeof TOPICS)[number];

export const TOPIC_KEYWORDS: Record<Topic, string[]> = {
  AI: ["ai", "llm", "agent", "gpt", "claude", "model"],
  Crypto: ["crypto", "onchain", "base", "eth", "defi", "web3", "token"],
  "Dev tools": ["dev", "api", "sdk", "cli", "open source", "github", "code"],
  Design: ["design", "figma", "ui", "ux", "brand"],
  Startups: ["founder", "startup", "yc", "saas", "mrr", "launch", "indie"],
};
