import fs from "node:fs";
import { randomUUID } from "node:crypto";

/** Replace a JSON file only after its complete contents are written. */
export function writeJsonFile(filePath: string, value: unknown): void {
  const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, JSON.stringify(value, null, 2), {
      flag: "wx",
    });
    fs.renameSync(temporaryPath, filePath);
  } finally {
    fs.rmSync(temporaryPath, { force: true });
  }
}
