import { fileURLToPath } from 'node:url';
import react from '@astrojs/react';
import starlight from '@astrojs/starlight';
import { defineConfig } from 'astro/config';

const core = fileURLToPath(new URL('../src/', import.meta.url));

export default defineConfig({
  integrations: [
    starlight({
      title: 'PantryKit',
      logo: { src: './public/brand/pantrykit-mark.svg', alt: '' },
      favicon: '/favicon.svg',
      head: [{ tag: 'link', attrs: { rel: 'icon', href: '/favicon.ico', sizes: '32x32' } }],
      components: { Head: './src/components/starlight/Head.astro' },
      customCss: ['./src/styles/fonts.css', './src/styles/tokens.css', './src/styles/starlight.css'],
      social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/n0vit/pantrykit' }],
      sidebar: [
        {
          label: 'Pantry Data',
          items: [
            { label: 'Introduction', link: '/data/docs/' },
            { label: 'Quick start', link: '/data/docs/quick-start/' },
            { label: 'Declaring operations', link: '/data/docs/guide/' },
            { label: 'Plugins', link: '/data/docs/plugins/' },
            { label: 'Testing', link: '/data/docs/testing/' },
          ],
        },
      ],
    }),
    react(),
  ],
  vite: {
    // The docs import the library from source, so examples always match the code in this repo.
    resolve: {
      alias: [
        { find: /^@pantrykit\/core\/api\/plugins$/, replacement: `${core}api/plugins/index.ts` },
        { find: /^@pantrykit\/core\/api\/react$/, replacement: `${core}api/react.ts` },
        { find: /^@pantrykit\/core\/api$/, replacement: `${core}api/index.ts` },
        { find: /^@pantrykit\/core\/(react|test)$/, replacement: `${core}$1.ts` },
        { find: /^@pantrykit\/core$/, replacement: `${core}index.ts` },
      ],
      dedupe: ['effect', '@effect/atom-react', 'react', 'react-dom'],
    },
  },
});
