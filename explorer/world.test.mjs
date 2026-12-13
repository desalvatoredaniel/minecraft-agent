import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {startWorld} from './world.mjs';

// A fake Java executable exercises the child process lifecycle without requiring
// a game installation, a network socket or user files.
function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'explorer-world-'));
  const directory = path.join(home, 'save');
  const previous = process.env.MC_JAVA_HOME;
  process.env.MC_JAVA_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.MC_JAVA_HOME;
    else process.env.MC_JAVA_HOME = previous;
    fs.rmSync(home, {recursive:true, force:true});
  });
  fs.mkdirSync(path.join(home, 'bin'));
  const executable = path.join(home, 'bin/java');
  fs.writeFileSync(executable, `#!/usr/bin/env node
    const fs = require('node:fs');
    const path = require('node:path');
    const world = path.join(process.argv[process.argv.indexOf('--universe')+1], 'world');
    fs.mkdirSync(world, {recursive:true});
    fs.copyFileSync('server.properties', path.join(world, 'settings'));
    fs.copyFileSync('eula.txt', path.join(world, 'eula'));
    console.log('Done (2.00s)!');
    process.stdin.on('data', data => fs.appendFileSync(path.join(world, 'commands'), data));
  `, {mode:0o700});
  fs.writeFileSync(path.join(home, 'server.jar'), '');
  fs.writeFileSync(path.join(home, 'eula.txt'), '# test fixture\neula=true\n');
  const controller = new AbortController();
  t.after(() => controller.abort());
  const start = () => startWorld({directory, port:25589, signal:controller.signal}, home);
  return {home, directory, executable, start, controller};
}

test('private server uses fresh loopback settings, resumes its save and stops exactly once', async t => {
  const {directory, start, controller} = fixture(t);
  const read = file => fs.readFileSync(path.join(directory, 'world', file), 'utf8');
  const server = await start();
  assert.deepEqual(await server.stop(), {code:0, signal:null});
  await server.stop();
  assert.equal(read('commands'), 'stop\n');
  assert.equal(read('eula'), '# test fixture\neula=true\n');
  const settings = read('settings').split('\n');
  for (const line of ['gamemode=survival','difficulty=easy','spawn-monsters=true','server-ip=127.0.0.1',
    'server-port=25589','online-mode=false','enable-rcon=false','enable-query=false']) {
    assert.ok(settings.includes(line), line);
  }
  assert.ok(!settings.some(line => line.startsWith('level-seed=')));
  const next = await start();
  controller.abort();
  assert.equal((await next.exited).code, 0);
  assert.equal(read('commands'), 'stop\nstop\n');
  assert.deepEqual(fs.readdirSync(directory).sort(), ['.explorer-world', 'world']);
});

test('server requires explicit acceptance and leaves unrelated worlds alone', async t => {
  const {home, directory, start} = fixture(t);
  const eula = path.join(home, 'eula.txt');
  fs.writeFileSync(eula, 'eula=true\neula=false');
  await assert.rejects(start(), /EULA/);
  assert.equal(fs.existsSync(directory), false);
  fs.writeFileSync(eula, 'eula=true');
  fs.mkdirSync(directory);
  fs.writeFileSync(path.join(directory, 'server.properties'), 'custom');
  await assert.rejects(start(), /unrelated/);
  assert.equal(fs.readFileSync(path.join(directory, 'server.properties'), 'utf8'), 'custom');
});

test('failure to launch cleans the private session and returns the original error', async t => {
  const {directory, executable, start} = fixture(t);
  fs.unlinkSync(executable);
  await assert.rejects(start(), {code:'ENOENT'});
  assert.deepEqual(fs.readdirSync(directory), ['.explorer-world']);
});
