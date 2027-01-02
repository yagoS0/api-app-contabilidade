import { useState } from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { TratamentosTributariosEditor } from '../TratamentosTributariosEditor';
const opcoes = { vigente: true, competencia: '2026-12', mercado: 'INTERNO', destino: { codigoOutroMunicipio: 'OBRIGATORIO' }, tributos: [{ codigoTributo: 1010, nome: 'ISS', qualificacoes: [1, 3], identificadoresBeneficio: [1], motivosSuspensao: [1, 2] }] };
function Editor() {
  const [atividade, setAtividade] = useState({ idAtividade: 10, valorInterno: 100, valorExterno: 0 });
  return <TratamentosTributariosEditor atividade={atividade} opcoes={opcoes} competencia="2026-12" onChange={setAtividade} />;
}
test('adicionar benefício não presume base, permite redução compatível e remove referência com tratamento', () => {
  render(<Editor />);
  fireEvent.click(screen.getByText('ISS · Sem tratamento especial'));
  fireEvent.click(screen.getByRole('button', { name: 'Adicionar isenção de iss' }));
  const secao = within(screen.getByRole('region', { name: 'Isenção de ISS' }));
  expect(secao.getByLabelText('Base do benefício (R$)')).toHaveValue(null);
  fireEvent.change(secao.getByLabelText('Fundamento local (opcional)'), { target: { value: 'Lei sintética' } });
  expect(screen.getByRole('button', { name: 'Adicionar redução de iss' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Adicionar suspensão de iss' })).toBeDisabled();
  fireEvent.click(secao.getByRole('button', { name: 'Remover isenção de iss' }));
  expect(screen.queryByDisplayValue('Lei sintética')).not.toBeInTheDocument();
});
test('catálogo de outra competência bloqueia controles sem mudar rascunho', () => {
  const alterar = jest.fn();
  render(<TratamentosTributariosEditor atividade={{ valorInterno: 100, valorExterno: 0 }} opcoes={opcoes} competencia="2027-01" onChange={alterar} />);
  expect(screen.getByText(/Catálogo de tratamentos indisponível/)).toBeVisible();
  expect(alterar).not.toHaveBeenCalled();
});
