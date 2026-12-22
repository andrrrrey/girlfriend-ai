/**
 * Запуск сайта в Docker: стандартный сервер Next плюс проброс WebSocket /live/ws в API.
 *
 * /api-proxy — обычный обработчик Next и WebSocket не умеет, а наружу открыт только web.
 * Поэтому соединение /live/ws передаём в API здесь, и балансировщик настраивать не нужно.
 */

const http = require('http');

const LIVE_WS_PATH = '/live/ws';
const CONNECT_TIMEOUT_MS = 5000;
const API_URL = process.env.API_INTERNAL_URL || 'http://localhost:8080';

function proxyLiveWs(req, socket, head) {
  const fail = () => socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  // Заголовки идут как есть: API сверяет Origin и Host и берёт IP зрителя из X-Forwarded-For.
  const upstream = http.request(new URL(LIVE_WS_PATH, API_URL), { headers: req.headers, timeout: CONNECT_TIMEOUT_MS });

  const writeHead = (res) => {
    const lines = [`HTTP/1.1 ${res.statusCode} ${res.statusMessage}`];
    for (let i = 0; i < res.rawHeaders.length; i += 2) lines.push(`${res.rawHeaders[i]}: ${res.rawHeaders[i + 1]}`);
    socket.write(`${lines.join('\r\n')}\r\n\r\n`);
  };

  upstream.on('upgrade', (res, apiSocket, apiHead) => {
    apiSocket.setTimeout(0);
    apiSocket.setNoDelay(true);
    socket.setNoDelay(true);
    writeHead(res);
    if (apiHead.length) socket.write(apiHead);
    if (head.length) apiSocket.write(head);
    apiSocket.on('error', () => socket.destroy());
    apiSocket.on('close', () => socket.destroy());
    socket.on('close', () => apiSocket.destroy());
    apiSocket.pipe(socket).pipe(apiSocket);
  });
  // API отказал в соединении (чужой Origin, лимит, эфир выключен).
  upstream.on('response', (res) => {
    writeHead(res);
    res.resume();
    socket.end();
  });
  upstream.on('timeout', () => upstream.destroy(new Error('timeout')));
  upstream.on('error', (err) => {
    console.error(`live ws: API недоступен: ${err.message}`);
    fail();
  });
  socket.on('error', () => upstream.destroy());
  socket.on('close', () => upstream.destroy());
  upstream.end();
}

// server.js от Next сам создаёт http-сервер, поэтому перехватываем его создание.
const createServer = http.createServer;
http.createServer = function createServerWithLiveWs(...args) {
  const server = createServer.apply(http, args);
  const emit = server.emit;
  server.emit = function emitWithLiveWs(event, ...params) {
    if (event === 'upgrade' && params[0].url.split('?')[0] === LIVE_WS_PATH) {
      proxyLiveWs(...params);
      return true;
    }
    return emit.call(this, event, ...params);
  };
  return server;
};

require('./server.js');
