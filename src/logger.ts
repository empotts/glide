import fs from "node:fs";
import path from "node:path";

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface StructuredLogEvent {
  ts: string;
  level: LogLevel;
  event: string;
  message: string;
  [key: string]: unknown;
}

export class StructuredLogger {
  constructor(private readonly logPath?: string) {}

  emit(event: Omit<StructuredLogEvent, "ts">) {
    const payload: StructuredLogEvent = { ts: new Date().toISOString(), ...event } as StructuredLogEvent;

    const line = JSON.stringify(payload);
    console.log(line);

    if (this.logPath) {
      fs.mkdirSync(path.dirname(this.logPath), { recursive: true });
      fs.appendFileSync(this.logPath, `${line}\n`);
    }
  }
}
