import { spawn } from 'node:child_process';

export function execute(command, args, { signal, timeout, maxBuffer = 1024 * 1024, cwd, env } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);

    const child = spawn(command, args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'], cwd, env });
    const output = { stdout: [], stderr: [] };
    let size = 0;
    let failure;

    function terminate(error) {
      if (failure) return;
      failure = error;
      if (!child.pid) return;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch (killError) {
        if (killError.code !== 'ESRCH') child.kill('SIGKILL');
      }
    }

    const abort = () => terminate(signal.reason);
    signal?.addEventListener('abort', abort, { once: true });
    const timer = timeout && setTimeout(() => {
      terminate(Object.assign(new Error('Processo excedeu o prazo.'), { killed: true }));
    }, timeout);

    for (const key of ['stdout', 'stderr']) {
      child[key].on('data', chunk => {
        if (failure) return;
        size += chunk.length;
        if (size > maxBuffer) {
          terminate(Object.assign(new Error('Saída do processo excedeu o limite.'), { code: 'MAX_BUFFER' }));
          return;
        }
        output[key].push(chunk);
      });
    }
    child.on('error', error => { failure ??= error; });
    child.on('close', (code, exitSignal) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      const stdout = Buffer.concat(output.stdout).toString('utf8');
      const stderr = Buffer.concat(output.stderr).toString('utf8');
      if (failure) return reject(failure);
      if (code !== 0) {
        return reject(Object.assign(new Error('Processo de mídia falhou.'), { code: code ?? exitSignal, stderr }));
      }
      resolve({ stdout, stderr });
    });
  });
}
