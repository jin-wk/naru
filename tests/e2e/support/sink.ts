// 로컬 HTTP sink: Provider 웹훅 대신 요청을 받아 기록하고, 경로별로 성공/실패를 흉내 낸다.
// 사용(tests/ 에서): node e2e/support/sink.ts   (PORT 환경 변수, 기본 4010)
//   POST /<provider>/ok     200
//   POST /<provider>/400    400 (영구 실패)
//   POST /<provider>/500    500 (재시도 가능 실패)
//   POST /<provider>/429    429 + Retry-After: 2
//   POST /<provider>/slow   15초 후 200 (타임아웃 검증)
//   POST /<provider>/flaky/<N>/<아무 값>   같은 경로의 처음 N번은 500, 이후 200 (재시도 검증)
//   POST /<provider>/hang/<N>/<아무 값>    같은 경로의 처음 N번은 15초 지연, 이후 200 (Worker 중단 검증)
//   POST /<provider>/redirect  302 (리다이렉트 미추적 검증)
//   GET  /requests          지금까지 받은 요청 목록(JSON, 헤더 포함)
import { createServer, type IncomingHttpHeaders, type OutgoingHttpHeaders } from 'node:http';
import type { SinkRequest } from './types.ts';

const received: (Omit<SinkRequest, 'path' | 'headers'> & {
  path?: string;
  headers: IncomingHttpHeaders;
})[] = [];

createServer((request, response) => {
  if (request.method === 'GET' && request.url === '/requests') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(received));

    return;
  }

  let raw = '';
  request.on('data', (chunk) => {
    raw += chunk;
  });

  request.on('end', () => {
    received.push({
      at: new Date().toISOString(),
      path: request.url,
      headers: request.headers,
      body: raw,
    });

    const [, mode, argument] = request.url?.split('/').filter(Boolean) ?? [];
    const reply = (status: number, headers: OutgoingHttpHeaders = {}, body = 'ok') => {
      response.writeHead(status, headers);
      response.end(body);
    };

    switch (mode) {
      case '400':
        return reply(400, {}, 'invalid_payload');
      case '500':
        return reply(500, {}, 'internal');
      case '429':
        return reply(429, { 'retry-after': '2' }, 'rate_limited');
      case 'redirect':
        return reply(302, { location: '/webhook/ok/redirected' });
      case 'flaky': {
        const seen = received.filter((entry) => entry.path === request.url).length;

        return seen <= Number(argument) ? reply(500, {}, 'internal') : reply(200);
      }
      case 'hang': {
        const seen = received.filter((entry) => entry.path === request.url).length;

        return seen <= Number(argument) ? void setTimeout(() => reply(200), 15_000) : reply(200);
      }
      case 'slow':
        return void setTimeout(() => reply(200), 15_000);
      default:
        return reply(200);
    }
  });
}).listen(Number(process.env.PORT ?? 4010), () => console.log('sink listening'));
