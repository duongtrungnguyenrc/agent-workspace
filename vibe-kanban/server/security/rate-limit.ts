import type { NextFunction, Request, Response } from "express";

export function createRateLimit(options: { windowMs: number; limit: number }) {
  const entries = new Map<string, { count: number; resetAt: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    if (entries.size > 1_000) {
      for (const [entryKey, value] of entries)
        if (value.resetAt <= now) entries.delete(entryKey);
    }
    const key = req.ip || req.socket.remoteAddress || "unknown";
    const current = entries.get(key);
    const entry =
      !current || current.resetAt <= now
        ? { count: 0, resetAt: now + options.windowMs }
        : current;
    entry.count += 1;
    entries.set(key, entry);
    res.setHeader("RateLimit-Limit", options.limit);
    res.setHeader(
      "RateLimit-Remaining",
      Math.max(0, options.limit - entry.count),
    );
    if (entry.count > options.limit)
      return res.status(429).json({ error: "too many requests" });
    next();
  };
}
