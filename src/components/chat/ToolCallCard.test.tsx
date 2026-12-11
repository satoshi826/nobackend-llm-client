// @vitest-environment jsdom
// A failed tool's card says why while closed, on one line, and in full once opened
import { describe, expect, it } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { ToolCallCard } from './ToolCallCard';
import type { ToolPart } from '../extensions';

const failed: ToolPart = { type: 'tool', toolCallId: 't1', name: 'some_tool', argsText: '{}', state: 'output-error', error: 'HTTP 404 from files.example.' };

describe('a failed tool card', () => {
  it('shows the reason on one line while closed, and only in full once opened', async () => {
    const box = document.createElement('div');
    render(<ToolCallCard p={failed} live={false} />, box);
    const button = box.querySelector('button')!;
    const shown = () => [...box.querySelectorAll('span, p')].filter((el) => el.textContent === failed.error && !el.closest('[aria-hidden="true"]'));
    expect(shown().map((el) => el.closest('button') === button && el.classList.contains('truncate'))).toEqual([true]);
    await act(() => button.click());
    expect(shown().map((el) => el.tagName)).toEqual(['P']);
    expect(button.textContent).not.toContain(failed.error);
  });

  it('shows a call of a tool the app no longer has (run_javascript) by its name, as done', () => {
    const box = document.createElement('div');
    render(<ToolCallCard p={{ type: 'tool', toolCallId: 'r1', name: 'run_javascript', argsText: '{"code":"1"}', input: { code: '1' }, state: 'output-available', modelOutput: '1', uiDetails: { code: 0, stdout: '1\n', stderr: '' } }} live={false} />, box);
    expect(box.textContent).toContain('run_javascript');
    expect(box.querySelector('.text-danger')).toBeNull();
  });

  it('adds no line to a card that did not fail', () => {
    const box = document.createElement('div');
    render(<ToolCallCard p={{ ...failed, state: 'output-denied', error: undefined, approval: { approved: false, reason: 'Not now', auto: false } }} live={false} />, box);
    expect(box.querySelector('button')!.querySelector('.text-danger')).toBeNull();
  });
});
