// Builds the Aniyomi bridge (aniyomi-bridge/ → aniyomi-bridge/anitester/build/lumina-aniyomi-bridge.jar)
// and, with --jre, a trimmed Java runtime in build/jre that the installer ships.
// Needs JDK 17–21 for Gradle: set JAVA_HOME to it (newer JDKs are too new for this Gradle version).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridgeDir = path.join(root, 'aniyomi-bridge');
const win = process.platform === 'win32';
const run = (cmd, args, cwd, shell = false) => {
  // Only gradlew.bat needs a shell; jlink's path has spaces (Program Files), so it runs directly.
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit', shell });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

// Full, quoted path: some shells don't look in the current folder (NoDefaultCurrentDirectoryInExePath).
run(win ? `"${path.join(bridgeDir, 'gradlew.bat')}"` : './gradlew', [':anitester:shadowJar', '--console=plain'], bridgeDir, win);
const jar = path.join(bridgeDir, 'anitester', 'build', 'lumina-aniyomi-bridge.jar');
if (!fs.existsSync(jar)) {
  console.error(`Expected ${jar}`);
  process.exit(1);
}
// Android stub methods throw "Stub!"; make constructors and void methods harmless (see StubPatcher.kt).
{
  const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', win ? 'java.exe' : 'java') : 'java';
  const tmp = `${jar}.patched`;
  run(java, ['-jar', jar, 'patchstubs', jar, tmp], root);
  fs.renameSync(tmp, jar);
}
console.log(`Bridge jar: ${jar}`);

if (process.argv.includes('--jre')) {
  const javaHome = process.env.JAVA_HOME;
  if (!javaHome) {
    console.error('Set JAVA_HOME to a JDK to build the bundled runtime.');
    process.exit(1);
  }
  const out = path.join(root, 'build', 'jre');
  fs.rmSync(out, { recursive: true, force: true });
  const modules = [
    'java.base', 'java.desktop', 'java.logging', 'java.management', 'java.naming', 'java.net.http',
    'java.prefs', 'java.scripting', 'java.security.jgss', 'java.sql', 'java.xml', 'jdk.charsets',
    'jdk.crypto.ec', 'jdk.localedata', 'jdk.unsupported', 'jdk.zipfs',
  ];
  run(path.join(javaHome, 'bin', win ? 'jlink.exe' : 'jlink'), [
    '--add-modules', modules.join(','), '--strip-debug', '--no-man-pages', '--no-header-files',
    '--compress=zip-6', '--output', out,
  ], root);
  // Java's own classes, checked and saved: it starts faster, and Lumina's quick-start file builds on it (main.ts).
  run(path.join(out, 'bin', win ? 'java.exe' : 'java'), ['-Xshare:dump'], root);
  console.log(`Runtime: ${out}`);
}
