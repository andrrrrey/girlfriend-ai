const path = require('path');

module.exports = {
  output: 'standalone',
  experimental: {
    // Required for pnpm monorepo: traces dependencies from the monorepo root
    // so that standalone output correctly includes all shared node_modules
    outputFileTracingRoot: path.join(__dirname, '../../'),
  },
  async rewrites() {
    return [
      // Проигрыватель игр-свиданий (public/quest-player, из пакета студии): адрес /play/<id>/game|chat
      // сохраняется в браузере — по нему проигрыватель узнаёт id игры.
      { source: '/play/:id/:view(game|chat)', destination: '/quest-player/:view.html' },
    ];
  },
};
