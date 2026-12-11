import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import path from 'node:path';

export async function runNpmAudit(projectDir) {
  if (!projectDir) return { available: false, reason: 'Diretório do projeto não configurado (project.dir).' };
  try {
    await access(path.join(projectDir, 'package.json'));
  } catch {
    return { available: false, reason: 'Nenhum package.json no diretório do projeto.' };
  }
  const hasLock = await Promise.any(['package-lock.json', 'npm-shrinkwrap.json'].map((file) => access(path.join(projectDir, file)).then(() => true))).catch(() => false);
  if (!hasLock) return { available: false, reason: 'Sem package-lock.json; o npm audit precisa dele.' };
  const output = await new Promise((resolve) => {
    execFile(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['audit', '--json', '--omit=dev'], { cwd: projectDir, maxBuffer: 50 * 1024 * 1024, shell: process.platform === 'win32' }, (error, stdout) => resolve(stdout || ''));
  });
  try {
    const data = JSON.parse(output);
    const counts = data.metadata?.vulnerabilities ?? {};
    const packages = Object.values(data.vulnerabilities ?? {}).map((item) => ({ name: item.name, severity: item.severity, fixAvailable: Boolean(item.fixAvailable) }));
    return { available: true, counts, packages };
  } catch {
    return { available: false, reason: 'Não foi possível ler a saída do npm audit.' };
  }
}
