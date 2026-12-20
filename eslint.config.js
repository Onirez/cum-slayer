'use strict';
const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  { ignores: ['node_modules/**', 'data/**', 'scripts/data/**'] },
  js.configs.recommended,
  {
    languageOptions: { sourceType: 'commonjs', ecmaVersion: 2025, globals: { ...globals.node, fetch: 'readonly' } },
    // Les filtres de caractères de contrôle et d'espaces spéciaux sont voulus ; un échappement en trop dans une regex est inoffensif.
    rules: {
      'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }],
      'no-control-regex': 'off',
      'no-useless-escape': 'off',
      'no-irregular-whitespace': 'off',
    },
  },
  { files: ['site/public/**/*.js'], languageOptions: { sourceType: 'script', globals: { ...globals.browser } } },
];
