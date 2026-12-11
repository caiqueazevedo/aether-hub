import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../src/audits/text.js';

test('placeholder detection ignores the Portuguese word "todo"', () => {
  assert.equal(analyze('Atendemos o Brasil todo com entrega rápida.').placeholder, null);
  assert.equal(analyze('TODO: escrever esta seção.').placeholder, 'TODO');
  assert.equal(analyze('Lorem ipsum dolor sit amet.').placeholder.toLowerCase(), 'lorem ipsum');
});

test('readability is higher for short simple sentences', () => {
  const easy = analyze('O site é rápido. A compra é fácil. A entrega chega logo.');
  const hard = analyze('A implementação concomitante de mecanismos organizacionais interdepartamentais proporciona substancial otimização operacional, considerando-se adicionalmente as particularidades regulatórias contemporâneas aplicáveis.');
  assert.ok(easy.readability > hard.readability);
});
