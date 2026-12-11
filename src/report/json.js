import { writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function writeJsonReport(report) {
  const file = path.join(report.outputDir, 'report.json');
  await writeFile(file, JSON.stringify(report, null, 2));
  return file;
}
