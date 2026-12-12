import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { GrupoEstabelecimentosPanel } from '../GrupoEstabelecimentosPanel';
import { conferirGrupo, conferirDistribuicao, sugerirPorEstabelecimento } from '../grupoEstabelecimentos';

const membros = [{ portalClientId: 'm', companyId: 'cm', cnpj: '12345678000200', identificacao: 'Matriz sintética' }, { portalClientId: 'f', companyId: 'cf', cnpj: '12345678000100', identificacao: 'Filial sintética' }];
const composicao = { competencia: '2026-10', matrizPortalClientId: 'm', revisao: 1, manifesto: 'a', estabelecimentos: membros };
const grupo = { opcoes: membros, composicao, revisao: 1, manifesto: 'a', exigeConfirmacao: true };
const totais = membros.map((e, i) => ({ cnpj: e.cnpj, valorInterno: i ? 20 : 10.01, valorExterno: 0 }));

test('confere identidade, manifesto, competência e matriz sem inferir sufixo', () => {
  expect(conferirGrupo(grupo, composicao, 'm', '2026-10')).toBe('');
  expect(conferirGrupo(grupo, composicao, 'f', '2026-10')).toMatch(/matriz/);
  expect(conferirGrupo({ ...grupo, manifesto: 'novo' }, composicao, 'm', '2026-10')).toMatch(/mudado/);
  expect(conferirGrupo(grupo, composicao, 'm', '2026-11')).not.toBe('');
  expect(conferirGrupo({ ...grupo, opcoes: [membros[0]] }, composicao, 'm', '2026-10')).toMatch(/não autorizada/);
});
test('sugestão distribui centavos sem copiar receita entre estabelecimentos', () => {
  const atividades = [0, 0, 1].map((i, n) => ({ idAtividade: n + 1, cnpjEstabelecimento: membros[i].cnpj, mercado: 'INTERNO' }));
  const linhas = sugerirPorEstabelecimento(atividades, totais, []);
  expect(linhas.map(a => a.valorInterno)).toEqual([5.01, 5, 20]);
  expect(conferirDistribuicao(composicao, totais, { interno: 30.01, externo: 0 }, linhas)).toBe('');
  expect(conferirDistribuicao(composicao, totais, { interno: 30.02, externo: 0 }, linhas)).toMatch(/consolidado/);
  expect(conferirDistribuicao(composicao, totais, { interno: 30.01, externo: 0 }, [{ ...linhas[0], cnpjEstabelecimento: 'outro' }])).toMatch(/Identifique/);
  expect(() => sugerirPorEstabelecimento(atividades, [{ ...totais[0], valorInterno: '' }, totais[1]], [])).toThrow();
});
test('painel simples não adiciona campos; seleção usa somente opções autorizadas', () => {
  const confirmar = jest.fn();
  const { rerender } = render(<GrupoEstabelecimentosPanel grupo={{ exigeConfirmacao: false }} totais={[]} />);
  expect(screen.queryByLabelText('Matriz')).toBeNull();
  rerender(<GrupoEstabelecimentosPanel grupo={grupo} totais={[]} onConfirmar={confirmar} />);
  expect(screen.getByLabelText('Matriz')).toHaveValue('');
  fireEvent.change(screen.getByLabelText('Matriz'), { target: { value: 'm' } });
  fireEvent.click(screen.getByLabelText(/Filial sintética/));
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar estabelecimentos' }));
  expect(confirmar).toHaveBeenCalledWith({ matrizPortalClientId: 'm', estabelecimentos: ['m', 'f'] });
  expect(screen.getAllByRole('option')).toHaveLength(3);
});
