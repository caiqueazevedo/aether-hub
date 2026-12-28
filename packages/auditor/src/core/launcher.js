import { spawn } from 'node:child_process';

export async function isReachable(url, timeoutMs = 3000) {
  try {
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    await response.body?.cancel();
    return true;
  } catch {
    return false;
  }
}

export async function ensureSiteRunning(config, log) {
  if (await isReachable(config.url)) {
    log(`Site já está no ar em ${config.url}`);
    return { started: false, stop: async () => {} };
  }
  if (!config.start?.command) {
    throw new Error(`O site não responde em ${config.url} e nenhum comando "start.command" foi configurado.`);
  }
  const { command, cwd = process.cwd(), env = {}, timeoutMs = 120000 } = config.start;
  log(`Site fora do ar, iniciando: ${command}`);
  const child = spawn(command, {
    cwd,
    shell: true,
    detached: process.platform !== 'win32',
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const output = [];
  const collect = (chunk) => {
    output.push(chunk.toString());
    if (output.length > 200) output.shift();
  };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  let exited = false;
  child.on('exit', () => {
    exited = true;
  });

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (exited) throw new Error(`O comando de start terminou antes do site responder:\n${output.join('').slice(-2000)}`);
    if (await isReachable(config.url, 2000)) {
      log(`Site respondeu em ${config.url}`);
      return { started: true, stop: () => stopProcess(child) };
    }
    await delay(500);
  }
  await stopProcess(child);
  throw new Error(`O site não respondeu em ${timeoutMs / 1000}s.\n${output.join('').slice(-2000)}`);
}

async function stopProcess(child) {
  if (child.exitCode !== null) return;
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F']);
    else process.kill(-child.pid, 'SIGTERM');
  } catch {
    child.kill('SIGTERM');
  }
  await Promise.race([new Promise((resolve) => child.once('exit', resolve)), delay(5000)]);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
