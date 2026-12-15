import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { describe, expect, it } from 'vitest';
import { ChatMarkdown, ChatMarkdownTools } from './ChatMarkdown';

function Composer({ initial = '', limit = 8000 }: { initial?: string; limit?: number }) {
  const [value, onChange] = useState(initial);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  return <form>
    <textarea aria-label="Mensagem" ref={inputRef} value={value} maxLength={limit} onChange={(e) => onChange(e.target.value)} />
    <ChatMarkdownTools value={value} onChange={onChange} inputRef={inputRef} />
  </form>;
}

describe('ChatMarkdown', () => {
  it('renders the agent example without formatting code or unknown mentions', () => {
    const { container } = render(<ChatMarkdown text={'**Ainda falta a checagem no navegador.** Rodei o `wrangler dev` local.\n\n@Muse, veja `@muse`, @outro e chat_room_agents.'} mentions={['muse']} />);
    expect(container.querySelector('strong')).toHaveTextContent('Ainda falta a checagem no navegador.');
    expect(container.querySelectorAll('p')).toHaveLength(2);
    expect(container.querySelector('code')).toHaveTextContent('wrangler dev');
    expect(container.querySelectorAll('span')).toHaveLength(1);
    expect(container.querySelector('span')).toHaveTextContent('@muse');
    expect(container).toHaveTextContent('chat_room_agents');
  });

  it('preserves code fences, lists, block quotes, emphasis and links', () => {
    const { container } = render(<ChatMarkdown text={'## Revisão\n- *Uma*\n- **Duas**\n3. Três\n> Confira [os testes](https://example.org/test)\n```ts\nconst t = "**oi** @muse";\n```'} mentions={['muse']} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    expect(container.querySelector('ol')).toHaveAttribute('start', '3');
    expect(container.querySelector('em')).toHaveTextContent('Uma');
    expect(screen.getByRole('link')).toHaveAttribute('rel', 'noopener noreferrer');
    expect(container.querySelector('blockquote')).toHaveTextContent('Confira os testes');
    expect(container.querySelector('pre code')).toHaveTextContent('const t = "**oi** @muse";');
    expect(container.querySelector('pre span')).toBeNull();
  });

  it('does not inject HTML, create external images or link to unsafe schemes', () => {
    const { container } = render(<ChatMarkdown text={'<img src="/track"> ![preview](https://example.org/a) [x](javascript:alert(1)) [file](data:text/html,x) [relative](//example.org) [fake](https://user:pw@example.org)'} />);
    expect(container.querySelector('a,img,script')).toBeNull();
    expect(container).toHaveTextContent('<img src="/track">');
  });

  it('formats a selection in place, preserves focus and updates the live preview', async () => {
    const user = userEvent.setup();
    render(<Composer initial="olá mundo" />);
    const field = screen.getByRole('textbox') as HTMLTextAreaElement;
    field.setSelectionRange(4, 9);
    await user.click(screen.getByRole('button', { name: 'Inserir negrito' }));
    expect(field).toHaveValue('olá **mundo**');
    expect(field).toHaveFocus();
    expect(field.value.slice(field.selectionStart, field.selectionEnd)).toBe('mundo');
    await user.click(screen.getByRole('button', { name: 'Prévia' }));
    const preview = screen.getByRole('region', { name: 'Prévia da mensagem' });
    expect(preview.querySelector('strong')).toHaveTextContent('mundo');
    await user.clear(field);
    await user.click(screen.getByRole('button', { name: 'Inserir código' }));
    expect(preview.querySelector('code')).toHaveTextContent('código');
    await user.click(screen.getByRole('button', { name: 'Prévia' }));
    expect(preview).not.toBeVisible();
  });

  it('uses a fence for multiline code and refuses to exceed the composer limit', async () => {
    const user = userEvent.setup();
    render(<Composer initial={'a\nb'} limit={11} />);
    const field = screen.getByRole('textbox') as HTMLTextAreaElement;
    field.select();
    await user.click(screen.getByRole('button', { name: 'Inserir código' }));
    expect(field).toHaveValue('```\na\nb\n```');
    await user.click(screen.getByRole('button', { name: 'Inserir negrito' }));
    expect(screen.getByRole('alert')).toHaveTextContent('limite');
    expect(field).toHaveValue('```\na\nb\n```');
  });
});
