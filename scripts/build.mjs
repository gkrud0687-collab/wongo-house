import { build } from 'esbuild';
await build({
  entryPoints: { house: 'src/house/app.js' },
  bundle: true, outdir: 'dist', format: 'iife', platform: 'browser', target: 'chrome130',
  minify: true, sourcemap: false, logLevel: 'info',
});
