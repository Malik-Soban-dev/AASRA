import { defineConfig } from 'astro/config';

export default defineConfig({
  // Static output for Cloudflare Workers Assets without trailing slashes
  output: 'static',
  trailingSlash: 'never',
  build: { format: 'file' },
  root: '.',
  public: 'public',
});
