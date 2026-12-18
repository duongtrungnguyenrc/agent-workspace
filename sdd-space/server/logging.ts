import { redactSensitiveValue } from "./security/redaction.ts";

function write(level: string, message: string, detail?: unknown) {
  const record = redactSensitiveValue({
    timestamp: new Date().toISOString(),
    level,
    message,
    detail,
  });
  const line = JSON.stringify(record);
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export const logger = {
  info: (message: string, detail?: unknown) => write("info", message, detail),
  warn: (message: string, detail?: unknown) => write("warn", message, detail),
  error: (message: string, detail?: unknown) => write("error", message, detail),
};
