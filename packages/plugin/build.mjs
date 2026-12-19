import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { zipSync } from 'fflate';
import globals from 'globals';
import project from '../../package.json' with { type: 'json' };
import pkg from './package.json' with { type: 'json' };
import { logo } from './logo.mjs';

const root = import.meta.dirname;
const read = async (file) => (await readFile(join(root, file), 'utf8')).replaceAll('\r\n', '\n');
const menu = [
  {
    id: 'zeroscrap',
    title: '零废板',
    menuItems: [
      { id: 'zeroscrap-check', title: '核验当前板', registerFn: 'openPanel' },
      { id: 'zeroscrap-about', title: '关于', registerFn: 'about' },
    ],
  },
];
const homepage = project.repository.url.replace(/\.git$/, '');
const manifest = {
  name: 'zeroscrap',
  displayName: '零废板 ZeroScrap',
  description: '在本机对照 PCB 工程核验生产文件，定位差异并生成报告。',
  uuid: 'fb06b6f89733458390986f718ca1de3a',
  version: pkg.version,
  license: pkg.license,
  publisher: 'zeroscrap',
  engines: { eda: '^4.1.128' },
  homepage,
  bugs: homepage + '/issues',
  repository: project.repository.url,
  categories: 'PCB',
  keywords: ['PCB', 'Gerber', 'BOM', '生产包核验'],
  images: { logo: './images/logo.png' },
  activationEvents: {},
  dependentExtensions: {},
  entry: './dist/index',
  headerMenus: { pcb: menu, sch: menu, home: menu },
};

const template = await read('../eda/scripts/export-production.js');
// 使用仓库相对路径作为模块标识，避免打包器扫描工作区上级目录或写入机器路径。
function resolveModule(name) {
  const url =
    name === 'yaml'
      ? new URL('browser/index.js', import.meta.resolve('yaml/package.json'))
      : import.meta.resolve(name === 'fflate' ? 'fflate/browser' : name);
  return relative(root, fileURLToPath(url)).replaceAll('\\', '/');
}
async function bundle(entry, globalName) {
  const { outputFiles } = await build({
    absWorkingDir: root,
    entryPoints: [entry],
    write: false,
    bundle: true,
    platform: 'browser',
    format: 'iife',
    globalName,
    minify: false,
    target: 'es2022',
    charset: 'utf8',
    plugins: [
      {
        name: 'production-template',
        setup(builder) {
          builder.onResolve({ filter: /^\.\/template\.js$/ }, () => ({
            path: 'export-production',
            namespace: 'eda',
          }));
          builder.onLoad({ filter: /.*/, namespace: 'eda' }, () => ({
            contents: 'export async function exportProduction(__CLI__) {\n' + template + '\n}',
          }));
          builder.onResolve({ filter: /.*/ }, ({ path, importer }) => ({
            namespace: 'source',
            path: !importer
              ? path
              : path.startsWith('.')
                ? posix.join(posix.dirname(importer), path)
                : resolveModule(path),
          }));
          builder.onLoad({ filter: /.*/, namespace: 'source' }, async ({ path }) => ({
            contents: await read(path),
            loader: posix.extname(path).slice(1),
          }));
        },
      },
    ],
  });
  return outputFiles[0].text;
}
// 编辑器沙箱代理全局访问。只在 IIFE 内缓存 ECMAScript 内建对象，
// 包括 esbuild 辅助函数及第三方库使用的对象，宿主 API 保持动态查找。
function cacheBuiltins(code) {
  const start = 'var edaEsbuildExportName = (() => {\n';
  if (!code.startsWith(start)) throw new Error('扩展入口的 IIFE 格式已改变');
  const identifiers = new Set(code.match(/[\w$]+/g));
  const names = Object.keys(globals.builtin).filter(
    (name) => name !== 'globalThis' && name !== 'eval' && identifiers.has(name),
  );
  return start + '  const { ' + names.join(', ') + ' } = globalThis;\n' + code.slice(start.length);
}
const main = cacheBuiltins(await bundle('src/index.ts', 'edaEsbuildExportName'));
const panel = await bundle('src/panel.ts');
const zip = zipSync(
  {
    'extension.json': Buffer.from(JSON.stringify(manifest, null, 2) + '\n'),
    'dist/index.js': Buffer.from(main),
    'iframe/index.html': Buffer.from(await read('iframe/index.html')),
    'iframe/panel.js': Buffer.from(panel),
    'iframe/panel.css': Buffer.from(await read('iframe/panel.css')),
    'images/logo.png': logo(),
  },
  { level: 9, mtime: new Date(2000, 0, 1) },
);
const dir = join(root, 'build');
await mkdir(dir, { recursive: true });
const path = join(dir, 'zeroscrap_v' + pkg.version + '.eext');
await writeFile(path, zip);
await writeFile(
  join(dir, 'verify-board.js'),
  main + '\nreturn await edaEsbuildExportName.probe(__CLI__.args?.board ?? "");\n',
);
console.log(path, zip.length + ' bytes');
