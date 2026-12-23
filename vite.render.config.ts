import path from 'path';
import { defineConfig, mergeConfig } from 'vite';
import app from './vite.config';

/**
 * Builds only render.html, the headless page used by colab/render.mjs.
 * It is kept out of the app build: sharing one build splits the app's
 * stylesheet and changes the order its rules apply in.
 */
export default defineConfig(env => mergeConfig(app(env), {
  publicDir: false,
  build: { outDir: 'dist-render', emptyOutDir: true, rollupOptions: { input: path.resolve(__dirname, 'render.html') } },
}));
