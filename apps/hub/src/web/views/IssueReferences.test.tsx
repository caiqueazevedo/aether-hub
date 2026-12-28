import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ChatCardView } from './ChatCards';
import { ChatMarkdown } from './ChatMarkdown';
import { IssueDraftReferences, IssueReferenceProvider, IssueText } from './IssueReferences';

const issue = {
  title: 'Validar publicação completa',
  description: Array.from({ length: 12 }, (_, i) => 'Parágrafo ' + (i + 1)).join('\r\n\r\n'),
};
const readIssue = async () => issue;

describe('Chat issue references', () => {
  it('recognizes only standalone issue numbers in Markdown prose, not code or link labels', () => {
    render(<IssueReferenceProvider readIssue={readIssue} openIssue={vi.fn()}>
      <ChatMarkdown text={'**#ISS-1**, (#iss-2) #123 #ISS-0 café#ISS-3 #ISS-3á #ISS-4_ #ISS-99999999999999999\n`#ISS-5` [#ISS-6](https://example.org)\n~~~\n#ISS-7\n~~~'} />
    </IssueReferenceProvider>);
    expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['#ISS-1', '#iss-2']);
    expect(screen.getByRole('link')).toHaveTextContent('#ISS-6');
  });

  it('previews the full title and only ten paragraphs on hover or focus, opens by keyboard', async () => {
    const user = userEvent.setup();
    const open = vi.fn();
    const read = vi.fn(readIssue);
    const { container } = render(<IssueReferenceProvider readIssue={read} openIssue={open}>
      <IssueText text="Ver #ISS-23" />
    </IssueReferenceProvider>);
    expect(read).not.toHaveBeenCalled();
    await user.hover(screen.getByRole('button'));
    const preview = await screen.findByRole('tooltip');
    expect(container).not.toContainElement(preview);
    expect(await within(preview).findByText(issue.title)).toBeInTheDocument();
    expect(preview.querySelectorAll('p')).toHaveLength(10);
    expect(preview).not.toHaveTextContent('Parágrafo 11');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('tooltip')).toBeNull();
    await user.tab();
    expect(await screen.findByText(issue.title)).toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(open).toHaveBeenCalledWith(23);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('keeps multiple references separate from checkbox and subtask actions', async () => {
    const user = userEvent.setup();
    const check = vi.fn(), open = vi.fn();
    render(<IssueReferenceProvider readIssue={readIssue} openIssue={open}>
      <ChatCardView card={{ kind: 'checklist', title: 'Testar #ISS-1', items: [
        { text: 'Checar #ISS-2 e #ISS-3', subtasks: ['Conferir #ISS-4'] },
      ] }} state={{ kind: 'checklist', checked: [] }} onCheck={check} onVote={vi.fn()} />
    </IssueReferenceProvider>);
    for (const button of screen.getAllByRole('button')) {
      expect(button.closest('label')).toBeNull();
      await user.click(button);
    }
    expect(open.mock.calls).toEqual([[1], [2], [3], [4]]);
    expect(check).not.toHaveBeenCalled();
    await user.click(screen.getByText('Conferir'));
    expect(check).toHaveBeenCalledWith('0.0', true);
  });

  it('deduplicates draft buttons, handles unavailable issues and does not submit a form', async () => {
    const user = userEvent.setup();
    const submit = vi.fn(), open = vi.fn();
    render(<IssueReferenceProvider readIssue={vi.fn().mockRejectedValue(new Error('denied'))} openIssue={open}>
      <form onSubmit={submit}><IssueDraftReferences text={'#ISS-3 #iss-3 `#ISS-9` [#ISS-10](https://example.org)\n  ~~~js\n#ISS-11'} /></form>
    </IssueReferenceProvider>);
    await user.tab();
    expect(await screen.findByText('Issue indisponível.')).toBeInTheDocument();
    await user.click(screen.getByRole('button'));
    expect(open).toHaveBeenCalledWith(3);
    expect(submit).not.toHaveBeenCalled();
  });
});
