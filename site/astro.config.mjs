import { fileURLToPath } from 'node:url';
import react from '@astrojs/react';
import starlight from '@astrojs/starlight';
import agentMarkdown from 'astro-agent-markdown';
import { defineConfig } from 'astro/config';

const corePkg = fileURLToPath(new URL('../packages/core/src/', import.meta.url));
const dataPkg = fileURLToPath(new URL('../packages/data/src/', import.meta.url));
const formPkg = fileURLToPath(new URL('../packages/form/src/', import.meta.url));
const placePkg = fileURLToPath(new URL('../packages/place/src/', import.meta.url));
const umbrellaPkg = fileURLToPath(new URL('../packages/pantrykit/src/', import.meta.url));

export default defineConfig({
  site: 'https://pantrykit.novlabs.cc',
  redirects: {
    '/data/api': '/docs/data/operations/',
    '/data/runs': '/docs/data/runs-and-lanes/',
    '/data/plugins': '/docs/data/plugins/',
    '/data/together': '/data/',
    '/data/docs': '/docs/data/',
    '/data/docs/quick-start': '/docs/data/',
    '/data/docs/guide': '/docs/data/operations/',
    '/data/docs/plugins': '/docs/data/plugins/',
    '/data/docs/testing': '/docs/data/testing/',
    '/forms': '/form/',
    '/places': '/place/',
  },
  integrations: [
    starlight({
      title: 'PantryKit',
      logo: { src: './public/brand/pantrykit-mark.svg', alt: '' },
      favicon: '/favicon.svg',
      head: [
        { tag: 'link', attrs: { rel: 'icon', href: '/favicon.ico', sizes: '32x32' } },
        {
          tag: 'link',
          attrs: { rel: 'alternate', type: 'text/markdown', href: '/llms.txt', title: 'LLMs.txt' },
        },
      ],
      components: { Head: './src/components/starlight/Head.astro' },
      customCss: ['./src/styles/fonts.css', './src/styles/tokens.css', './src/styles/starlight.css'],
      social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/n0vit/pantrykit' }],
      sidebar: [
        {
          label: 'Getting Started',
          items: [
            { label: 'Overview & Install', link: '/docs/' },
            { label: 'Architecture: Hooks vs. Controllers', link: '/docs/architecture/' },
            { label: 'Comparisons & FAQ', link: '/docs/comparisons/' },
            { label: 'Full-Stack Example', link: '/docs/pantrykit/examples/' },
          ],
        },
        {
          label: 'Pantry Data',
          items: [
            { label: 'Quick Start', link: '/docs/data/' },
            {
              label: 'Guides',
              items: [
                { label: 'Caching & Invalidation', link: '/docs/data/guides/caching-and-invalidation/' },
                { label: 'Serial Lanes & Runs', link: '/docs/data/guides/lanes-and-runs/' },
                { label: 'Plugins Cookbook', link: '/docs/data/guides/plugins-cookbook/' },
              ],
            },
            { label: 'Operations & Contracts', link: '/docs/data/operations/' },
            { label: 'Runs, Lanes & Dedupe', link: '/docs/data/runs-and-lanes/' },
            { label: 'Plugins', link: '/docs/data/plugins/' },
            { label: 'React Integration', link: '/docs/data/react/' },
            { label: 'Testing', link: '/docs/data/testing/' },
            { label: 'Compiled Examples', link: '/docs/data/examples/' },
          ],
        },
        {
          label: 'Pantry Form',
          items: [
            { label: 'Quick Start', link: '/docs/form/' },
            {
              label: 'Guides',
              items: [
                { label: 'Sync & Validation', link: '/docs/form/guides/sync-and-validation/' },
                { label: 'Lists, Unions & Persist', link: '/docs/form/guides/lists-unions-and-persist/' },
              ],
            },
            { label: 'FormSchema DSL', link: '/docs/form/schema/' },
            { label: 'Fields, Sync & Checks', link: '/docs/form/fields-and-lifecycle/' },
            { label: 'React Hooks & Codecs', link: '/docs/form/react/' },
            { label: 'Incremental Persistence', link: '/docs/form/persist/' },
            { label: 'Testing & Fact Replay', link: '/docs/form/testing/' },
            { label: 'Compiled Examples', link: '/docs/form/examples/' },
          ],
        },
        {
          label: 'Pantry Place',
          items: [
            { label: 'Quick Start', link: '/docs/place/' },
            {
              label: 'Guides',
              items: [
                { label: 'Lifecycles & Guards', link: '/docs/place/guides/lifecycles-and-guards/' },
                { label: 'Data Presence & Wiring', link: '/docs/place/guides/data-presence-and-architecture/' },
              ],
            },
            { label: 'Groups, Guards & Controllers', link: '/docs/place/groups-and-controllers/' },
            { label: 'React 19 Hosts & Hooks', link: '/docs/place/react/' },
            { label: 'Data Run Presence', link: '/docs/place/data/' },
            { label: 'Compiled Examples', link: '/docs/place/examples/' },
          ],
        },
        {
          label: 'Pantry Core',
          items: [{ label: 'Primitives Reference', link: '/docs/core/' }],
        },
        {
          label: 'Overview Pages',
          items: [
            { label: 'Home', link: '/' },
            { label: 'Data Showcase', link: '/data/' },
            { label: 'Form Showcase', link: '/form/' },
            { label: 'Place Showcase', link: '/place/' },
          ],
        },
      ],
    }),
    react(),
    agentMarkdown({
      llmsTxt: false,
      outputPath: 'sibling',
      alternateLink: true,
      contentNegotiation: true,
      cloudflare: false,
      frontmatter: ['title', 'description', 'url'],
      jsonLd: false,
      exclude: [
        '/404',
        '/data/api',
        '/data/runs',
        '/data/plugins',
        '/data/together',
        '/data/docs',
        '/data/docs/**',
        '/forms',
        '/places',
        '/docs/place/groups-and-views',
      ],
      removeSelectors: [
        '.sl-anchor-link',
        '.pagination-links',
        '.copy',
        '.pk-shelf',
        '.pk-stage',
        '.pk-guide',
        '.hero-flip-hint',
      ],
      keepSelectors: ['.pk-codetabs-panel'],
      transform: (markdown) =>
        markdown
          .replace(/<!--(?:astro:end|\s*)-->\n?/g, '')
          .replace(/\n{3,}/g, '\n\n')
          .trimStart(),
    }),
  ],
  vite: {
    // The site imports the libraries from source, so examples always match the code in this repo.
    resolve: {
      alias: [
        { find: /^@pantrykit\/core$/, replacement: `${corePkg}index.ts` },
        { find: /^@pantrykit\/data\/plugins$/, replacement: `${dataPkg}plugins/index.ts` },
        { find: /^@pantrykit\/data\/react$/, replacement: `${dataPkg}react.ts` },
        { find: /^@pantrykit\/data$/, replacement: `${dataPkg}index.ts` },
        { find: /^@pantrykit\/form\/persist$/, replacement: `${formPkg}persist/index.ts` },
        { find: /^@pantrykit\/form\/react$/, replacement: `${formPkg}react.ts` },
        { find: /^@pantrykit\/form\/testing$/, replacement: `${formPkg}testing/index.ts` },
        { find: /^@pantrykit\/form$/, replacement: `${formPkg}index.ts` },
        { find: /^@pantrykit\/place\/data$/, replacement: `${placePkg}data/index.ts` },
        { find: /^@pantrykit\/place\/react$/, replacement: `${placePkg}react.tsx` },
        { find: /^@pantrykit\/place$/, replacement: `${placePkg}index.ts` },
        { find: /^pantrykit\/core$/, replacement: `${umbrellaPkg}core/index.ts` },
        { find: /^pantrykit\/data\/plugins$/, replacement: `${umbrellaPkg}data/plugins.ts` },
        { find: /^pantrykit\/data\/react$/, replacement: `${umbrellaPkg}data/react.ts` },
        { find: /^pantrykit\/data$/, replacement: `${umbrellaPkg}data/index.ts` },
        { find: /^pantrykit\/form\/persist$/, replacement: `${umbrellaPkg}form/persist.ts` },
        { find: /^pantrykit\/form\/react$/, replacement: `${umbrellaPkg}form/react.ts` },
        { find: /^pantrykit\/form\/testing$/, replacement: `${umbrellaPkg}form/testing.ts` },
        { find: /^pantrykit\/form$/, replacement: `${umbrellaPkg}form/index.ts` },
        { find: /^pantrykit\/place\/data$/, replacement: `${umbrellaPkg}place/data.ts` },
        { find: /^pantrykit\/place\/react$/, replacement: `${umbrellaPkg}place/react.ts` },
        { find: /^pantrykit\/place$/, replacement: `${umbrellaPkg}place/index.ts` },
        { find: /^pantrykit$/, replacement: `${umbrellaPkg}index.ts` },
      ],
      dedupe: ['effect', '@effect/atom-react', 'react', 'react-dom'],
    },
  },
});
