import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import type { ChatAgentPlan, ChatDecision } from '../../shared/types';
import { ChatDecisionTabs } from './ChatDecisionTabs';

const maya = { slug: 'm1', name: 'Maya' };
const claude = { slug: 'claude', name: 'Claude' };
const decision: ChatDecision = {
  id: 'q1', question: 'Qual ambiente?', options: ['Teste', 'Produção'], multiple: false,
  issue: { id: 5, title: 'Ambiente de testes' }, askedBy: maya, createdAt: 1,
  selection: null, answeredAt: null, answerMessageId: null,
};
function plan(agent: typeof maya): ChatAgentPlan {
  return { id: agent.slug, title: 'Plano de ' + agent.name, agent, createdAt: 1, updatedAt: 1,
    tasks: [{ id: 't1', title: agent === claude ? 'Verificar #ISS-6' : 'Verificar #ISS-5', updatedAt: 1, status: 'in_progress' }] };
}
const props = {
  roster: [maya, claude], plans: [plan(maya), plan(claude)],
  data: { questions: [decision], blockers: [{ issueId: 5, agentSlug: 'm1', title: 'Ambiente de testes', pending: 1 }] },
  onAnswer: vi.fn(),
};

it('isolates plans, overrides progress only while blocked, and supports keyboard navigation', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<ChatDecisionTabs {...props} />);
  const panel = () => within(screen.getByRole('tabpanel'));
  expect(panel().getByText('Plano de Maya')).toBeVisible();
  expect(panel().getByText('Bloqueado')).toBeVisible();
  expect(panel().queryByText('Em progresso')).toBeNull();
  await user.tab();
  await user.keyboard('{ArrowRight}');
  expect(screen.getByRole('tab', { name: 'Claudin' })).toHaveFocus();
  expect(panel().getByText('Plano de Claude')).toBeVisible();
  expect(panel().getByText('Em progresso')).toBeVisible();
  await user.keyboard('{Home}');
  rerender(<ChatDecisionTabs {...props} data={{ questions: [], blockers: [] }} />);
  expect(panel().getByText('Plano de Maya')).toBeVisible();
  expect(panel().getByText('Em progresso')).toBeVisible();
});

it('does not guess Maya or expose plans outside the conversation roster', async () => {
  const user = userEvent.setup();
  const muse = { slug: 'muse', name: 'Muse' };
  render(<ChatDecisionTabs {...props} roster={[muse, claude]} plans={[...props.plans, plan(muse)]} />);
  expect(screen.queryByText('Plano de Muse')).toBeNull();
  expect(screen.queryByText('Plano de Maya')).toBeNull();
  await user.selectOptions(screen.getByRole('combobox'), 'muse');
  expect(screen.getByText('Plano de Muse')).toBeVisible();
});

it('preserves selection after a failed submit and prevents answering again on success', async () => {
  const user = userEvent.setup();
  const onAnswer = vi.fn().mockRejectedValueOnce(new Error('Sem conexão')).mockResolvedValue(undefined);
  const { rerender } = render(<ChatDecisionTabs {...props} onAnswer={onAnswer} />);
  await user.click(screen.getByRole('tab', { name: /Caique/ }));
  const submit = screen.getByRole('button', { name: 'Responder' });
  expect(submit).toBeDisabled();
  await user.click(screen.getByRole('radio', { name: 'Teste' }));
  await user.click(screen.getByRole('radio', { name: 'Produção' }));
  await user.click(submit);
  expect(onAnswer).toHaveBeenCalledWith('q1', [1]);
  expect(await screen.findByRole('alert')).toHaveTextContent('Sem conexão');
  expect(screen.getByRole('radio', { name: 'Produção' })).toBeChecked();
  await user.click(submit);
  expect(onAnswer).toHaveBeenCalledTimes(2);
  const another = { ...decision, id: 'q2', question: 'Ainda falta esta?' };
  rerender(<ChatDecisionTabs {...props} onAnswer={onAnswer} data={{
    questions: [{ ...decision, selection: [1], answeredAt: 2 }, another], blockers: [],
  }} />);
  expect(screen.queryByText('Qual ambiente?')).not.toBeInTheDocument();
  expect(screen.getByText('Ainda falta esta?')).toBeVisible();
  expect(within(screen.getByRole('tab', { name: /Caique/ })).getByLabelText('1 pendente')).toBeInTheDocument();
});

it('submits only selected options, including after switching away and back', async () => {
  const user = userEvent.setup();
  render(<ChatDecisionTabs {...props} data={{ questions: [{ ...decision, multiple: true }], blockers: [] }} />);
  const me = screen.getByRole('tab', { name: /Caique/ });
  await user.click(me);
  await user.click(screen.getByRole('checkbox', { name: 'Produção' }));
  await user.click(screen.getByRole('tab', { name: 'Maya' }));
  await user.click(me);
  await user.click(screen.getByRole('checkbox', { name: 'Teste' }));
  await user.click(screen.getByRole('button', { name: 'Responder' }));
  expect(props.onAnswer).toHaveBeenCalledWith('q1', [0, 1]);
});

it('blocks linked tasks even when the question was raised by a different agent', async () => {
  const user = userEvent.setup();
  render(<ChatDecisionTabs {...props} plans={[{ ...plan(maya), agent: claude }]} />);
  await user.click(screen.getByRole('tab', { name: 'Claudin' }));
  expect(screen.getByText('Bloqueado')).toBeVisible();
  expect(within(screen.getByRole('tabpanel')).queryByText(/Ambiente de testes/)).toBeNull();
});

it('shows the source chat of a decision outside the active room', async () => {
  const user = userEvent.setup();
  render(<ChatDecisionTabs {...props} roomId="private" />);
  await user.click(screen.getByRole('tab', { name: /Caique/ }));
  expect(screen.getByRole('link', { name: 'Chat geral' })).toHaveAttribute('href', '/chat');
});
