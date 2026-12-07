// Pakira stranicu u dist/ (to poslužuje GitHub Pages).
// `--serve` pokreće razvojni poslužitelj s automatskim osvježavanjem: promjene u src/ ponovno
// izrađuju paket, promjene u project/ ili public/ kopiraju se u dist/, a otvorena stranica
// se osvježava (i ponovno pokreće simulaciju ako je radila).
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, watch, writeFileSync } from 'node:fs';
import * as esbuild from 'esbuild';

const serve = process.argv.includes('--serve');

/** Datoteke MicroPython projekta: samo obične datoteke (bez __pycache__ iz Python testova). */
const projectFiles = () =>
  readdirSync('project').filter((name) => !name.startsWith('.') && statSync(`project/${name}`).isFile());

const FLASH_START = 0x10000000;

/**
 * UF2 datoteka sastoji se od blokova od 512 bajtova, a svaki nosi 256 bajtova flasha, pa je
 * dvostruko veća od svog sadržaja. Stranica dobiva samo sadržaj flasha (`.bin`); praznine se
 * čitaju kao 0xFF, kao izbrisani flash. Testovi i `npm run sim` i dalje koriste izvorni UF2
 * iz public/firmware.
 */
function uf2ToFlashImage(uf2) {
  const chunks = [];
  let end = 0;
  for (let off = 0; off + 512 <= uf2.length; off += 512) {
    if (uf2.readUInt32LE(off + 8) & 1) continue; // zastavica "not main flash"
    const address = uf2.readUInt32LE(off + 12) - FLASH_START;
    const size = uf2.readUInt32LE(off + 16);
    chunks.push([address, uf2.subarray(off + 32, off + 32 + size)]);
    end = Math.max(end, address + size);
  }
  const image = Buffer.alloc(end, 0xff);
  for (const [address, data] of chunks) data.copy(image, address);
  return image;
}

function copyStatic() {
  cpSync('public', 'dist', { recursive: true, filter: (src) => !src.endsWith('.uf2') });
  mkdirSync('dist/firmware', { recursive: true });
  for (const name of readdirSync('public/firmware').filter((n) => n.endsWith('.uf2'))) {
    const out = `dist/firmware/${name.replace(/\.uf2$/, '.bin')}`;
    if (!existsSync(out)) writeFileSync(out, uf2ToFlashImage(readFileSync(`public/firmware/${name}`)));
  }
  rmSync('dist/project', { recursive: true, force: true });
  mkdirSync('dist/project', { recursive: true });
  const names = projectFiles();
  for (const name of names) cpSync(`project/${name}`, `dist/project/${name}`);
  writeFileSync('dist/project/files.json', JSON.stringify(names));
  cpSync('node_modules/littlefs/dist/littlefs.wasm', 'dist/littlefs.wasm');
}

// Povećava se pri svakoj promjeni u project/ ili public/, da se paket promijeni i da esbuild
// pošalje događaj za automatsko osvježavanje iako se TypeScript nije mijenjao.
let staticVersion = 0;
const staticVersionPlugin = {
  name: 'static-version',
  setup(build) {
    build.onResolve({ filter: /^virtual:static-version$/ }, (args) => ({ path: args.path, namespace: 'static-version' }));
    build.onLoad({ filter: /.*/, namespace: 'static-version' }, () => ({
      contents: `export default ${staticVersion};`,
      loader: 'js',
    }));
  },
};

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });
copyStatic();

const options = {
  entryPoints: ['src/main.ts'],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  // Vezni kod za littlefs wasm koristi ih samo pod Nodeom.
  external: ['fs', 'path', 'crypto'],
  target: 'es2022',
  outfile: 'dist/app.js',
  sourcemap: serve, // 1.1 MB; objavljenoj stranici ne treba
  minify: !serve,
  define: { __DEV__: JSON.stringify(serve) },
  plugins: [staticVersionPlugin],
};

if (serve) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  // PORT=8081 npm run dev bira drugi port.
  const wanted = Number(process.env.PORT) || 8080;
  let port;
  try {
    ({ port } = await ctx.serve({ servedir: 'dist', port: wanted }));
  } catch (e) {
    console.error(`Could not serve on port ${wanted}: ${e.message.split('\n')[0]}`);
    console.error('Close the other server (often an earlier npm run dev), or use another port: PORT=8081 npm run dev');
    await ctx.dispose();
    process.exit(1);
  }

  let timer = null;
  const onStaticChange = (dir) => (_event, file) => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        copyStatic();
        staticVersion++;
        await ctx.rebuild();
        console.log(`${dir}/${file ?? ''} changed: copied, page reloading`);
      } catch (e) {
        console.error(`copy after ${dir} change failed:`, e.message);
      }
    }, 120);
  };
  const ignore = (handler) => (event, file) => (String(file ?? '').includes('__pycache__') ? undefined : handler(event, file));
  watch('project', { recursive: true }, ignore(onStaticChange('project')));
  watch('public', { recursive: true }, onStaticChange('public'));

  console.log(`http://localhost:${port}/  (live reload: src/, project/, public/)`);
} else {
  await esbuild.build(options);
  console.log('built dist/');
}
