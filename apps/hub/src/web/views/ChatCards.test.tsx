import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ChatCardDraft, ChatCardState } from '../../shared/types';
import { ChatCardEditor, ChatCardView } from './ChatCards';

const poll = { kind: 'poll', title: 'Qual teste?', multiple: false, options: ['Desktop', 'Celular'] } satisfies ChatCardDraft;
const blank = { kind: 'poll', counts: [0, 0], selection: [] } satisfies ChatCardState;
const checklist = { kind: 'checklist', title: 'Antes de publicar', items: [{ text: 'Validar o chat', subtasks: ['Desktop', 'Celular'] }] } satisfies ChatCardDraft;
const button = (name: string) => screen.getByRole('button', { name });
const input = (name: string) => screen.getByRole('textbox', { name });

describe('ChatCardEditor', () => {
  it('validates blank and duplicate answers, caps choices at 10 and publishes the chosen type', async () => {
    const user = userEvent.setup();
    const save = vi.fn().mockResolvedValue(undefined);
    const close = vi.fn();
    render(<ChatCardEditor kind="poll" onSubmit={save} onClose={close} />);
    expect(screen.getByRole('dialog', { name: 'Nova enquete' })).toBeInTheDocument();
    await user.type(input('Pergunta'), ' Qual teste? ');
    await user.click(button('Publicar no chat'));
    expect(screen.getByRole('alert')).toHaveTextContent('Preencha todas as opções.');
    await user.type(input('Opção 1'), 'Desktop');
    await user.type(input('Opção 2'), ' desktop ');
    await user.click(button('Publicar no chat'));
    expect(screen.getByRole('alert')).toHaveTextContent('diferentes');
    expect(save).not.toHaveBeenCalled();
    await user.clear(input('Opção 2'));
    await user.type(input('Opção 2'), 'Celular');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Tipo de resposta' }), 'multiple');
    for (let i = 3; i <= 10; i++) {
      fireEvent.click(button('Opção'));
      expect(input(`Opção ${i}`)).toHaveFocus();
      fireEvent.change(input(`Opção ${i}`), { target: { value: 'Teste ' + i } });
    }
    expect(button('Opção')).toBeDisabled();
    await user.click(button('Publicar no chat'));
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(save).toHaveBeenCalledWith({ ...poll, multiple: true, options: [...poll.options, ...Array.from({ length: 8 }, (_, i) => 'Teste ' + (i + 3))] });
  });

  it('keeps nested drafts after a failed submission and retries without removed rows', async () => {
    const user = userEvent.setup();
    const save = vi.fn().mockRejectedValueOnce(new Error('Sem conexão')).mockResolvedValueOnce(undefined);
    const close = vi.fn();
    render(<ChatCardEditor kind="checklist" onSubmit={save} onClose={close} />);
    await user.type(input('Título da lista'), checklist.title);
    await user.type(input('Tarefa 1'), 'Validar o chat');
    for (const task of checklist.items[0].subtasks) {
      await user.click(button('Adicionar subtarefa à tarefa 1'));
      await user.keyboard(task);
    }
    await user.click(button('Tarefa'));
    await user.click(button('Remover tarefa 2'));
    await user.click(button('Publicar no chat'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Sem conexão');
    expect(close).not.toHaveBeenCalled();
    expect(input('Subtarefa 2 da tarefa 1')).toHaveValue('Celular');
    await user.click(button('Publicar no chat'));
    expect(save).toHaveBeenLastCalledWith(checklist);
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe('ChatCardView', () => {
  it('isolates single-choice controls between cards, then lets the voter change a vote', async () => {
    const user = userEvent.setup();
    const onVote = vi.fn().mockResolvedValue(undefined);
    const props = { onVote, onCheck: vi.fn(), card: poll, state: blank };
    render(<><ChatCardView {...props} /><ChatCardView {...props} card={{ ...poll, title: 'Qual teste agora?' }}
      state={{ kind: 'poll', counts: [1, 0], selection: [0] }} /></>);
    const second = within(screen.getByRole('region', { name: 'Qual teste agora?' }));
    await user.click(screen.getAllByRole('radio', { name: /Celular/ })[0]);
    expect(second.getByRole('radio', { name: /Desktop/ })).toBeChecked();
    await user.click(second.getByRole('radio', { name: /Celular/ }));
    expect(second.getByRole('radio', { name: /Desktop/ })).not.toBeChecked();
    await user.click(button('Atualizar voto'));
    expect(onVote).toHaveBeenCalledWith([1]);
  });

  it('preserves a multiple-choice selection across count updates and a failed request', async () => {
    const user = userEvent.setup();
    const onVote = vi.fn().mockRejectedValue(new Error('Falha ao votar'));
    const props = { card: { ...poll, multiple: true }, onVote, onCheck: vi.fn() };
    const view = render(<ChatCardView {...props} state={blank} />);
    await user.click(button('Votar'));
    expect(screen.getByRole('alert')).toHaveTextContent('Selecione');
    await user.click(screen.getByRole('checkbox', { name: /Desktop/ }));
    view.rerender(<ChatCardView {...props} state={{ ...blank, counts: [3, 1] }} />);
    await user.click(screen.getByRole('checkbox', { name: /Celular/ }));
    await user.click(button('Votar'));
    expect(onVote).toHaveBeenCalledWith([0, 1]);
    expect(await screen.findByRole('alert')).toHaveTextContent('Falha ao votar');
    expect(screen.getByRole('checkbox', { name: /Desktop/ })).toBeChecked();
  });

  it('uses separate keys for tasks and subtasks and shows server progress', async () => {
    const user = userEvent.setup();
    const props = { card: checklist, onVote: vi.fn(), onCheck: vi.fn().mockResolvedValue(undefined) };
    const view = render(<ChatCardView {...props} />);
    expect(screen.getByRole('status')).toHaveTextContent('Carregando');
    view.rerender(<ChatCardView {...props} state={{ kind: 'checklist', checked: ['0.0'] }} />);
    expect(screen.getByRole('status')).toHaveTextContent('1 de 3');
    await user.click(screen.getByRole('checkbox', { name: 'Desktop' }));
    await user.click(screen.getByRole('checkbox', { name: 'Validar o chat' }));
    expect(props.onCheck.mock.calls).toEqual([['0.0', false], ['0', true]]);
    view.rerender(<ChatCardView {...props} state={{ kind: 'checklist', checked: ['0', '0.1'] }} />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('value', '2');
    expect(screen.getByRole('checkbox', { name: 'Celular' })).toBeChecked();
  });
});
