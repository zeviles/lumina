// Tries to break out of the places extensions run in on Windows: the vm (extHost.ts) and the Java bridge (Guard.kt).
// Anything that gets out fails the check. Run it after changing either, or after an Electron or Java update.
// Needs `npm run build:main`; the Java part needs the bridge jar and JAVA_HOME (a JDK, to compile the test class).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const box = path.join(root, 'scripts', 'sandbox');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-sandbox-'));
const secretDir = path.join(tmp, 'private');
const secret = path.join(secretDir, 'secret.txt');
fs.mkdirSync(secretDir);
fs.writeFileSync(secret, 'private');
let bad = 0;
const report = (name, text, must) => {
  const lines = text.split(/\r?\n/).filter((l) => /held|nothing|ESCAPED|FOUND|works|BROKEN|may still/.test(l)).map((l) => l.trim());
  const out = lines.filter((l) => /ESCAPED|FOUND|BROKEN/.test(l));
  if (lines.length < must || out.length || fs.readFileSync(secret, 'utf8') !== 'private') bad++;
  console.log(`${lines.length >= must && !out.length ? 'ok  ' : 'FAIL'} ${name}: ${lines.length} tries, ${out.length} wrong`);
  for (const l of out) console.log(`       ${l.slice(0, 200)}`);
  if (lines.length < must) console.log(text.slice(-1500));
};
try {
  // The same flags as in main.ts, read from there so the two can't drift apart.
  const main = fs.readFileSync(path.join(root, 'electron', 'main.ts'), 'utf8');
  const flags = /execArgv: (\[[^\]]*\])/.exec(main)?.[1].replaceAll("'", '"') ?? '[]';
  const electron = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
  const js = spawnSync(electron, [path.join(box, 'main.cjs')], {
    encoding: 'utf8',
    timeout: 40_000,
    env: { ...process.env, EXEC_ARGS: flags, HOST: path.join(root, 'dist-electron', 'extHost.js'), FILES: ['evil.js', 'evil2.js'].map((f) => path.join(box, f)).join(), LISTDIR: secretDir },
  });
  report('JavaScript extensions', js.stdout + js.stderr, 13);

  const jar = path.join(root, 'aniyomi-bridge', 'anitester', 'build', 'lumina-aniyomi-bridge.jar');
  const jdk = process.env.JAVA_HOME;
  if (!jdk || !fs.existsSync(jar)) console.log('--   APK extensions: skipped (needs JAVA_HOME and the bridge jar)');
  else {
    const bin = (n) => path.join(jdk, 'bin', process.platform === 'win32' ? `${n}.exe` : n);
    const classes = path.join(tmp, 'classes');
    const work = path.join(tmp, 'aniyomi');
    const evil = path.join(work, 'evil.jar');
    fs.mkdirSync(work);
    for (const [cmd, args] of [[bin('javac'), ['-nowarn', '-d', classes, path.join(box, 'Evil.java')]], [bin('jar'), ['cf', evil, '-C', classes, '.']]]) {
      const r = spawnSync(cmd, args, { encoding: 'utf8' });
      if (r.status !== 0) throw new Error(r.stderr);
    }
    const java = path.join(root, 'build', 'jre', 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
    const r = spawnSync(fs.existsSync(java) ? java : bin('java'), ['-Djava.security.manager=allow', '-Djava.io.tmpdir=tmp', '-jar', jar, 'guardcheck', evil, secretDir, secret], { cwd: work, encoding: 'utf8', timeout: 60_000 });
    report('APK extensions', r.stdout + r.stderr, 23);
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
process.exit(bad ? 1 : 0);
