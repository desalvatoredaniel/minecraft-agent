import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {spawn} from 'node:child_process';

const serverHome = path.resolve(import.meta.dirname, '../server');

function prepare(directory, port, home) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid local server port');
  const jar = path.resolve(home, 'server.jar');
  const source = path.resolve(home, 'eula.txt');
  if (!fs.existsSync(jar)) throw Error('Missing local Minecraft 1.16.5 server.jar in ' + home);
  const eula = fs.existsSync(source) ? fs.readFileSync(source, 'utf8') : '';
  const settings = eula.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  if (settings.length !== 1 || settings[0] !== 'eula=true') {
    throw Error('Local Minecraft server EULA acceptance required in ' + source);
  }

  fs.mkdirSync(directory, {recursive:true});
  if (!fs.lstatSync(directory).isDirectory()) throw Error('Expected a private explorer save directory');
  const marker = path.join(directory, '.explorer-world');
  const entries = fs.readdirSync(directory, {withFileTypes:true});
  if (!entries.length) fs.writeFileSync(marker, '1\n', {flag:'wx'});
  if (entries.some(entry => entry.isSymbolicLink()) ||
      !fs.existsSync(marker) || fs.readFileSync(marker, 'utf8') !== '1\n') {
    throw Error('Refusing to use an unrelated or linked save directory: ' + directory);
  }

  // Java rewrites its settings on startup. Keep them disposable and point only
  // its save root (--universe) at the persistent directory.
  const cwd = fs.mkdtempSync(path.join(directory, 'session-'));
  fs.writeFileSync(path.join(cwd, 'eula.txt'), eula);
  fs.writeFileSync(path.join(cwd, 'server.properties'), [
    'server-ip=127.0.0.1', 'server-port=' + port, 'online-mode=false',
    'enable-query=false', 'enable-rcon=false', 'enable-command-block=false',
    'gamemode=survival', 'difficulty=easy', 'spawn-monsters=true', 'level-name=world', 'view-distance=5'
  ].join('\n'));
  return {cwd, jar};
}

export async function startWorld({directory, port, signal}, home = serverHome) {
  signal?.throwIfAborted();
  const {cwd, jar} = prepare(directory, port, home);
  const jdk = process.env.MC_JAVA_HOME || '/opt/homebrew/opt/openjdk@17';
  const java = (process.env.MC_JAVA_HOME || fs.existsSync(jdk)) ? path.join(jdk, 'bin/java') : 'java';
  const server = spawn(java, ['-Xms256M', '-Xmx1G', '-jar', jar, '--universe', path.resolve(directory), 'nogui'], {cwd});
  server.stderr.resume();
  server.stdin.on('error', () => {}); // A shutdown request may race Java closing its console.
  const terminate = () => server.kill('SIGTERM');
  process.once('exit', terminate);
  let closed = false, startup, force, kill;
  const exited = new Promise(resolve => {
    server.once('close', (code, reason) => {
      closed = true;
      clearTimeout(force);
      clearTimeout(kill);
      process.removeListener('exit', terminate);
      signal?.removeEventListener('abort', stop);
      fs.rmSync(cwd, {recursive:true, force:true});
      resolve({code, signal:reason});
    });
  });
  function stop() {
    if (!closed && !force) {
      server.stdin.end('stop\n');
      force = setTimeout(terminate, 20000);
      kill = setTimeout(() => server.kill('SIGKILL'), 30000);
    }
    return exited;
  }
  signal?.addEventListener('abort', stop, {once:true});
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      const lines = readline.createInterface({input:server.stdout});
      lines.on('line', line => {
        if (/Done \([\d.,]+s\)!/.test(line)) resolve(undefined);
        if (line.includes('FAILED TO BIND TO PORT')) reject(Error('Local Minecraft port in use: ' + port));
      });
      exited.then(({code}) => reject(Error('Local server exited before startup (code ' + code + '). Check the Java 17 runtime and server.jar.')));
      startup = setTimeout(() => reject(Error('Local Minecraft startup timed out')), 120000);
    });
    signal?.throwIfAborted();
    return {stop, exited};
  } catch (error) {
    await stop();
    signal?.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(startup);
  }
}
