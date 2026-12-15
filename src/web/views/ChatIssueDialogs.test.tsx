import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import type { ChatIssue } from '../../shared/types';
import { IssueCreateDialog, IssueDetailDialog } from './ChatIssueDialogs';

const picker = () => screen.getByLabelText('Anexar imagens ou arquivos');
const file = new File(['example'], 'exemplo.txt');
const issue: ChatIssue = {
  id: 4, title: 'Teste', description: 'a\n\n'.repeat(11) + '<img src="inert">', type: 'bug',
  status: 'in_progress', priority: 'urgent', author: { kind: 'agent', name: 'Agente' },
  project: { id: 'p', name: 'Hub' }, assignee: 'Maria', dueAt: null, createdAt: 100, updatedAt: 200,
  attachments: ['png', 'svg+xml'].map(ext => ({
    id: ext, name: 'foto.' + ext, size: 32, contentType: 'image/' + ext, createdAt: 200,
  })),
};

it('keeps the draft after failure and submits only retained files and trimmed fields', async () => {
  const user = userEvent.setup();
  const create = vi.fn().mockRejectedValueOnce(new Error('Falha')).mockResolvedValueOnce(undefined);
  render(<IssueCreateDialog projects={[issue.project!]} assignees={[]} onCreate={create} onClose={vi.fn()} />);
  await user.type(screen.getByLabelText('Título'), ' Teste ');
  await user.type(screen.getByLabelText('Descrição'), ' Relato ');
  await user.type(screen.getByLabelText('Responsável'), 'Maria');
  await user.selectOptions(screen.getByLabelText('Projeto'), 'p');
  await user.selectOptions(screen.getByLabelText('Tipo'), 'bug');
  await user.selectOptions(screen.getByLabelText('Prioridade'), 'urgent');
  fireEvent.change(screen.getByLabelText('Prazo'), { target: { value: '2027-04-03T11:30' } });
  await user.upload(picker(), [file, new File(['ok'], 'remover.txt')]);
  await user.click(screen.getByText('Remover', { selector: '[aria-label="Remover remover.txt"]' }));
  const submit = screen.getByText('Criar issue');
  await user.click(submit);
  expect(await screen.findByRole('alert')).toHaveTextContent('Falha');
  await user.click(submit);
  expect(create).toHaveBeenLastCalledWith({
    title: 'Teste', description: 'Relato', type: 'bug', priority: 'urgent', assignee: 'Maria',
    projectId: 'p', dueAt: new Date('2027-04-03T11:30').getTime(),
  }, [file]);
  expect(submit).toBeDisabled();
});

it('shows the complete description as text, only previews allowed images and counts previous files', async () => {
  const user = userEvent.setup();
  const attach = vi.fn().mockResolvedValue(undefined);
  const { container } = render(<IssueDetailDialog issue={issue} onClose={vi.fn()} onAttach={attach}
    attachmentUrl={a => '/files/' + a.id} />);
  expect(screen.getByRole('dialog')).toHaveAccessibleName('#ISS-4');
  expect(screen.getByText(/<img src="inert">/).textContent).toBe(issue.description);
  expect(container.querySelectorAll('img')).toHaveLength(1);
  expect(container.querySelector('img')).toHaveAttribute('src', '/files/png');
  expect(screen.getByText('foto.svg+xml').closest('a')).toHaveAttribute('download', 'foto.svg+xml');
  await user.upload(picker(), Array(9).fill(file));
  expect(screen.getByRole('alert')).toHaveTextContent('10 arquivos');
  const big = new File(['x'], 'grande.zip');
  Object.defineProperty(big, 'size', { value: 25 * 1024 * 1024 + 1 });
  await user.upload(picker(), big);
  expect(screen.getByRole('alert')).toHaveTextContent('25 MiB');
  expect(attach).not.toHaveBeenCalled();
  await user.upload(picker(), file);
  expect(attach).toHaveBeenCalledWith([file]);
});
