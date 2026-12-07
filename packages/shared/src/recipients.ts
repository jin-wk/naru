// 대량 발송의 받는 사람 목록(붙여넣은 글) 해석. 브라우저에서도 쓰므로 Node 전용 모듈을 import하지 않는다.

export interface ParsedRecipient {
  to: string;
  variables?: Record<string, string>;
}

export interface RecipientError {
  /** 1부터 세는 줄 번호. 빈 줄도 센다. */
  line: number;
  message: string;
}

export interface ParsedRecipients {
  recipients: ParsedRecipient[];
  errors: RecipientError[];
}

/** 큰따옴표로 감싼 칸 안의 쉼표와 `""`(따옴표 하나)를 지원하는 한 줄 CSV 분리. */
export function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;

  for (let index = 0; index < line.length; index++) {
    const char = line[index];

    if (quoted) {
      if (char === '"' && line[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      cells.push(cell.trim());
      cell = '';
    } else {
      cell += char;
    }
  }

  cells.push(cell.trim());

  return cells;
}

/**
 * 한 줄에 한 명. 템플릿 변수가 없으면 줄 전체가 받는 사람이다.
 * 변수가 있으면 첫 줄은 `to,name,plan`처럼 머리글이어야 하고, 이어지는 줄은 같은 순서의 값이다.
 * 같은 받는 사람이 두 번 나와도 그대로 둔다(같은 사람에게 두 번 보내는 것이 의도일 수 있다).
 */
export function parseRecipients(text: string, variableNames: string[] = []): ParsedRecipients {
  const lines = text.split(/\r?\n/);
  const recipients: ParsedRecipient[] = [];
  const errors: RecipientError[] = [];
  let header: string[] | undefined;

  for (const [offset, raw] of lines.entries()) {
    const line = offset + 1;
    const content = raw.trim();

    if (!content) {
      continue;
    }

    if (variableNames.length === 0) {
      recipients.push({ to: content });

      continue;
    }

    const cells = splitCsvLine(content);

    if (!header) {
      header = cells.map((cell) => (cell.toLowerCase() === 'to' ? 'to' : cell));

      if (header[0] !== 'to') {
        errors.push({ line, message: '첫 줄은 to로 시작하는 머리글이어야 합니다 (예: to,name)' });
      }

      for (const name of header.slice(1)) {
        if (!variableNames.includes(name)) {
          errors.push({ line, message: `템플릿에 없는 변수입니다: ${name}` });
        }
      }

      continue;
    }

    const to = cells[0] ?? '';

    if (!to) {
      errors.push({ line, message: '받는 사람이 비어 있습니다' });

      continue;
    }

    const variables: Record<string, string> = {};

    for (const [index, name] of header.slice(1).entries()) {
      const value = cells[index + 1];

      if (value) {
        variables[name] = value;
      }
    }

    recipients.push({ to, variables });
  }

  return { recipients, errors };
}
