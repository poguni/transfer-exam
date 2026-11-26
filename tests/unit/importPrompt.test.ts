import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EVENT_TYPES } from '../../src/lib/constants';
import { IMPORT_PROMPT, IMPORT_REQUEST_TEMPLATE } from '../../src/lib/importPrompt';
import { parseImport } from '../../src/lib/importer';

describe('클로드 AI 프롬프트', () => {
  it('프롬프트의 JSON 예시가 앱 검사를 그대로 통과함', () => {
    const r = parseImport(IMPORT_PROMPT);
    expect(r.issues).toEqual([]);
    expect(r.data!.universities[0].events).toHaveLength(2);
  });
  it('앱의 일정 종류 10가지를 모두 설명함', () => {
    for (const t of Object.keys(EVENT_TYPES)) expect(IMPORT_PROMPT).toContain(`| ${t} |`);
  });
  it('docs 안내 문서의 프롬프트·질문 양식이 앱과 같음', () => {
    const doc = readFileSync('docs/모집요강 가져오기 안내.md', 'utf8').replace(/\r\n/g, '\n');
    expect(doc).toContain(`~~~~text\n${IMPORT_PROMPT}\n~~~~`);
    expect(doc).toContain(`~~~~text\n${IMPORT_REQUEST_TEMPLATE}\n~~~~`);
  });
});
