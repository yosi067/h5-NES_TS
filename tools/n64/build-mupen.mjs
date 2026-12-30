// N64 核心：取得固定版本的原始碼、套上 patches/ 的補丁、用固定版本的編譯器（Docker）建好放進 artifacts/。
//
//   npm run n64:source    只準備原始碼
//   npm run n64:patches   把原始碼資料夾裡的修改存回 patches/
//   npm run n64:build     準備原始碼並建置
//
// 選項：--source <資料夾>（預設 .cache/n64/mupen64plus-web）、--out <資料夾>（預設 artifacts/n64/…）
//       --test 建給 npm run n64:check 用的測試版，放在 artifacts/n64/test，不會放上網站
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = resolve(HERE, '../..'), PATCHES = join(HERE, 'patches');
const REPOSITORY = 'https://github.com/cheinr/mupen64plus-web.git';
const COMMIT = '7f0ebbf78c16da0d41fe80f0e98f17523d4bf793';
const EMSDK_IMAGE = 'emscripten/emsdk:3.1.25';
const INITIAL_MEMORY_BYTES = 64 * 1024 * 1024;

const { values: options, positionals: [action = 'build'] } = parseArgs({
  allowPositionals: true,
  options: { source: { type: 'string' }, out: { type: 'string' }, test: { type: 'boolean' } },
});
const source = resolve(options.source ?? join(ROOT, '.cache/n64/mupen64plus-web'));
const out = resolve(options.out ?? join(ROOT, 'artifacts/n64', options.test ? 'test' : 'mupen64plus-web-1.5.7-baseline'));

// 不讓 Windows 上的 git 改換行：編譯在 Linux 裡進行，補丁也是照原始的換行做的。
const env = { ...process.env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.autocrlf', GIT_CONFIG_VALUE_0: 'false' };
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { env, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'inherit'] });

/** 補丁檔名就是要套用的子專案；`mupen64plus-web` 是最外層。 */
const patches = () => readdirSync(PATCHES).filter((name) => name.endsWith('.patch')).sort()
  .map((name) => ({ name, file: join(PATCHES, name), dir: name === 'mupen64plus-web.patch' ? source : join(source, name.slice(0, -'.patch'.length)) }));

/** 資料夾裡的檔案是不是正好等於固定版本加上這個補丁（不給補丁就是還沒改過）。 */
function isPatched(dir, patch) {
  const index = join(tmpdir(), `n64-patch-check-${process.pid}`);
  const ok = (...args) => spawnSync('git', ['-C', dir, ...args], { env: { ...env, GIT_INDEX_FILE: index } }).status === 0;
  const same = ok('read-tree', 'HEAD') && (!patch || ok('apply', '--cached', '--whitespace=nowarn', patch))
    && ok('diff', '--quiet', '--ignore-submodules', '--', '.', ':(exclude)img');
  rmSync(index, { force: true });
  return same;
}

function prepareSource() {
  if (!existsSync(join(source, '.git'))) {
    if (existsSync(source)) throw new Error(`資料夾已經存在，但不是 git 專案：${source}`);
    mkdirSync(dirname(source), { recursive: true });
    git(ROOT, 'clone', '--filter=blob:none', '--no-checkout', REPOSITORY, source);
    // img/ 有 Windows 不能用的檔名，建置也用不到。
    git(source, 'sparse-checkout', 'set', '--no-cone', '/*', '!/img/');
    git(source, '-c', 'advice.detachedHead=false', 'checkout', '--detach', COMMIT);
  }
  const head = git(source, 'rev-parse', 'HEAD').trim();
  if (head !== COMMIT) throw new Error(`原始碼應該是 ${COMMIT}，現在是 ${head}：${source}`);
  // 子專案記的是 SSH 網址，改用不必登入的 HTTPS。
  git(source, 'config', 'url.https://github.com/.insteadOf', 'git@github.com:');
  git(source, '-c', 'url.https://github.com/.insteadOf=git@github.com:', 'submodule', 'update', '--init', '--recursive', '--jobs', '8');

  for (const { name, file, dir } of patches()) {
    if (isPatched(dir, file)) continue;
    if (!isPatched(dir)) throw new Error(`${dir} 裡有和 ${name} 不同的修改：先用 npm run n64:patches 存成補丁，或刪掉整個原始碼資料夾重來。`);
    git(dir, 'apply', '--whitespace=nowarn', file);
    console.log(`已套用 ${name}`);
  }
  console.log(`原始碼在 ${source}`);
}

function savePatches() {
  for (const { name, file, dir } of patches()) {
    git(dir, 'add', '--intent-to-add', '.');
    writeFileSync(file, git(dir, 'diff', '--no-ext-diff', '--no-color', '--full-index', '--ignore-submodules', 'HEAD'));
    console.log(`已更新 ${name}`);
  }
}

/**
 * Emscripten 有幾個監聽掛在網頁上就不拿掉。它們抓著整顆核心，每開一款就多佔 64 MB 以上，
 * 開過幾款之後手機就沒有記憶體。改成網站說這一局結束了（Module.stopped）就一起取消。
 */
function dropListeners(code) {
  const changes = [
    [/(document\.addEventListener\("\w*pointerlockchange",pointerLockChange,)false\)/g, '$1{signal:Module["stopped"]})', 4],
    [/(object\.addEventListener\(event,func,\{"once":true)\}\)/g, '$1,signal:Module["stopped"]})', 1],
  ];
  return changes.reduce((text, [pattern, replacement, count]) => {
    const found = text.match(pattern)?.length ?? 0;
    if (found !== count) throw new Error(`編譯出來的程式應該有 ${count} 個 ${pattern}，找到 ${found} 個`);
    return text.replace(pattern, replacement);
  }, code);
}

async function build() {
  // 主核心每次都重新編譯：make 看不出上次是不是用別的參數（測試版）編的。
  const command = "git config --global --add safe.directory '*' && npm install --prefix /tmp/n64-build-tools --no-save --no-audit --no-fund yargs@17.2.0 && " +
    'rm -rf mupen64plus-core-web-netplay/projects/unix/_obj-web && ' +
    'NODE_PATH=/tmp/n64-build-tools/node_modules make -j4 web config=release video=rice ' +
    `OPT_LEVEL='-O2${options.test ? ' -DWASM_JIT_TEST=1' : ''}' INITIAL_MEMORY=${INITIAL_MEMORY_BYTES}`;
  execFileSync('docker', [
    'run', '--rm', '--platform', 'linux/amd64', '--mount', `type=bind,source=${source},target=/src`, '--workdir', '/src',
    EMSDK_IMAGE, 'bash', '-lc', command,
  ], { stdio: 'inherit' });

  const built = join(source, 'bin/web'), files = readdirSync(built);
  const only = (pattern) => {
    const found = files.filter((name) => pattern.test(name));
    if (found.length !== 1) throw new Error(`${built} 裡應該剛好有一個 ${pattern}，找到 ${found.length} 個`);
    return found[0];
  };
  const glue = join(built, only(/^index\.\w+\.js$/)); // main.js 會把它包進來；有兩個就是混到別的版本了
  const runtime = [only(/^index\.\w+\.wasm$/), only(/^index\.\w+\.data$/)];

  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const { build: bundle } = await import('esbuild');
  await bundle({
    entryPoints: [join(built, 'main.js')], outfile: join(out, 'main.bundle.js'),
    bundle: true, format: 'esm', platform: 'browser', nodePaths: [join(ROOT, 'node_modules')], // axios
    plugins: [{ name: 'drop-listeners', setup: ({ onLoad }) => onLoad({ filter: /[\\/]index\.\w+\.js$/ }, ({ path }) => path === glue ? { contents: dropListeners(readFileSync(path, 'utf8')) } : null) }],
  });
  for (const name of runtime) writeFileSync(join(out, name), readFileSync(join(built, name)));

  // 說明檔最後才寫：有它就代表整份都建好了。
  writeFileSync(join(out, 'h5-nes-build.json'), `${JSON.stringify({
    assetVersion: /N64_REBUILT_ASSET_VERSION = '([^']+)'/.exec(readFileSync(join(ROOT, 'src/n64/runtime-assets.ts'), 'utf8'))[1],
    sourceCommit: COMMIT,
    patches: patches().map(({ name, file }) => ({ name, sha256: createHash('sha256').update(readFileSync(file)).digest('hex') })),
    emsdkImage: EMSDK_IMAGE,
    initialMemoryBytes: INITIAL_MEMORY_BYTES,
    buildCommand: command,
    builtAt: new Date().toISOString(),
  }, null, 2)}\n`);
  console.log(`建好了：${out}`);
}

if (action === 'patches') savePatches();
else {
  prepareSource();
  if (action === 'build') await build();
}
