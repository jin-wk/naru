import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseRecipients, splitCsvLine } from '@notifyhub/shared';

describe('splitCsvLine', () => {
  it('handles quoted commas and doubled quotes', () => {
    assert.deepEqual(splitCsvLine('a@x.com,"Kim, Min","say ""hi"""'), [
      'a@x.com',
      'Kim, Min',
      'say "hi"',
    ]);
  });
});

describe('parseRecipients', () => {
  it('treats each non-empty line as a recipient without variables', () => {
    const { recipients, errors } = parseRecipients('a@x.com\n\n  b@x.com  \r\n');

    assert.deepEqual(recipients, [{ to: 'a@x.com' }, { to: 'b@x.com' }]);
    assert.deepEqual(errors, []);
  });

  it('maps columns to variables by the header and skips empty cells', () => {
    const { recipients, errors } = parseRecipients(
      'To,name,plan\na@x.com,가,pro\nb@x.com,나,\nc@x.com',
      ['name', 'plan'],
    );

    assert.deepEqual(recipients, [
      { to: 'a@x.com', variables: { name: '가', plan: 'pro' } },
      { to: 'b@x.com', variables: { name: '나' } },
      { to: 'c@x.com', variables: {} },
    ]);
    assert.deepEqual(errors, []);
  });

  it('reports a bad header, unknown variables and empty recipients with line numbers', () => {
    const bad = parseRecipients('email,nope\na@x.com,1', ['name']);

    assert.deepEqual(
      bad.errors.map((error) => error.line),
      [1, 1],
    );

    const empty = parseRecipients('to,name\n\n,가', ['name']);

    assert.deepEqual(empty.errors, [{ line: 3, message: '받는 사람이 비어 있습니다' }]);
    assert.deepEqual(empty.recipients, []);
  });
});
