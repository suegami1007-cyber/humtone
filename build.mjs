// 依存ゼロのビルド: src/ の ES モジュールを1つの HTML にまとめて dist/index.html を作る。
// できあがったファイルは、それだけを GitHub Pages や Firebase Hosting に置けば動く。
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFile(join(root, p), 'utf8');

// 依存の順番どおりに並べる (後ろのモジュールほど前のモジュールを import する)
const ORDER = ['notes', 'pitch', 'midi', 'wav', 'demo', 'instruments', 'app'];

export async function build() {
  const workletSrc = await read('src/recorder-worklet.js');
  const sections = [];

  for (const name of ORDER) {
    let src = await read(`src/${name}.js`);
    const imports = [];

    // import { a, b } from './x.js';  →  const { a, b } = M_x;
    src = src.replace(/import\s*\{([\s\S]*?)\}\s*from\s*'\.\/([\w-]+)\.js';\n?/g, (_, names, mod) => {
      imports.push(`const { ${names.trim()} } = M_${mod};`);
      return '';
    });

    // AudioWorklet は URL ではなく、埋め込んだソースから Blob URL を作る (単一ファイルで動かすため)
    src = src.replace(
      /new URL\('\.\/recorder-worklet\.js', import\.meta\.url\)/g,
      () => `URL.createObjectURL(new Blob([${JSON.stringify(workletSrc)}], { type: 'text/javascript' }))`,
    );

    // export const/function/async function → 宣言だけ残し、名前を集めておく
    const exported = [];
    src = src.replace(/export\s+((?:async\s+)?(?:function|const|let))\s+(\w+)/g, (_, kw, id) => {
      exported.push(id);
      return `${kw} ${id}`;
    });

    if (/^\s*import\s/m.test(src) || /\bexport\s/.test(src)) {
      throw new Error(`${name}.js に未対応の import/export があります`);
    }

    // 各モジュールを関数で包み、衝突する名前 (例: clamp) が混ざらないようにする
    sections.push(
      `const M_${name} = (() => {\n${imports.join('\n')}\n${src}\nreturn { ${exported.join(', ')} };\n})();`,
    );
  }

  const html = await read('index.html');
  const css = await read('style.css');
  const js = `${sections.join('\n\n')}\n`.replace(/<\/script/gi, '<\\/script');

  const out = html
    .replace('<link rel="stylesheet" href="style.css">', () => `<style>\n${css}</style>`)
    .replace('<script type="module" src="src/app.js"></script>', () => `<script type="module">\n${js}</script>`);

  if (out.includes('src="src/') || out.includes('href="style.css"')) {
    throw new Error('外部ファイルへの参照が残っています');
  }

  await mkdir(join(root, 'dist'), { recursive: true });
  await writeFile(join(root, 'dist/index.html'), out);
  return join(root, 'dist/index.html');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = await build();
  console.log(`built: ${file}`);
}
