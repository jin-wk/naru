import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractVariables, renderTemplate } from '@notifyhub/shared';

test('extractVariables returns unique names across subject and body', () => {
  assert.deepEqual(extractVariables('{{ name }}님', '{{name}} {{order_id}} {{ 1+2 }} {{}} {x}'), [
    'name',
    'order_id',
  ]);
  assert.deepEqual(extractVariables(null, '없음'), []);
});

test('renderTemplate replaces every occurrence and ignores extra variables', () => {
  assert.deepEqual(
    renderTemplate(
      { subject: '{{ name }}', body: '{{name}}, {{name}} {{ 1+2 }}' },
      { name: 'Kim', unused: 'x' },
    ),
    { ok: true, subject: 'Kim', body: 'Kim, Kim {{ 1+2 }}' },
  );
});

test('renderTemplate substitutes once and keeps replacement patterns literal', () => {
  const result = renderTemplate({ body: '{{a}} {{b}}' }, { a: '{{b}}', b: "$& $1 <b>'" });

  assert.deepEqual(result, { ok: true, subject: null, body: "{{b}} $& $1 <b>'" });
});

test('renderTemplate reports all missing names, including object property names', () => {
  assert.deepEqual(renderTemplate({ subject: '{{x}}', body: '{{constructor}} {{y}}' }, {}), {
    ok: false,
    missing: ['x', 'constructor', 'y'],
  });
});
