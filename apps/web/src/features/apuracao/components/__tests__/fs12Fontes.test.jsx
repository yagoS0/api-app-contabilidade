import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Fs12FontesPanel } from '../Fs12FontesPanel';

const dados = { politica: { janela: { competencias: ['2026-10'] } }, documentosParaConferencia: [{ id: 'doc', nome: 'Documento sintético' }],
  documental: { meses: [], contabilidade: { candidatos: [] } } };
describe('conferência humana documental FS12', () => {
  it('identifica lançamentos separados e restringe suas linhas à mesma empresa e competência', () => {
    const candidato = (id, historico, competencia = '2026-10', empresaId = 'empresa') => ({ lancamentoId: id, historico, competencia, empresaId,
      linhas: [{ id: `${id}-linha`, lado: 'D', conta: '1.1', valorCentavos: 710023 }] });
    render(<Fs12FontesPanel api={{}} portalClientId="empresa" competencia="2026-11" dados={{ ...dados, documental: { ...dados.documental,
      contabilidade: { candidatos: [candidato('uuid-bruto', 'Provisão sintética'), candidato('uuid-liquido', 'Pagamento sintético'),
        candidato('uuid-anterior', 'Outro mês', '2026-09'), candidato('uuid-outra', 'Outra empresa', '2026-10', 'outra')] } } }} />);
    fireEvent.click(screen.getByText('Conferir fontes existentes sem redigitar valores'));
    expect(screen.getByText('2026-10 · Provisão sintética')).toBeInTheDocument();
    expect(screen.queryByText(/Outra empresa/)).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByLabelText('Conferir este lançamento')[0]);
    const options = Array.from(screen.getByLabelText('Linha do bruto').options);
    expect(options).toHaveLength(3);
    expect(options[1].text).toMatch(/2026-10 · Provisão sintética · Débito · conta 1.1/);
    expect(options[2].text).toMatch(/2026-10 · Pagamento sintético/);
    expect(JSON.parse(options[2].value)).toEqual({ lancamentoId: 'uuid-liquido', linhaId: 'uuid-liquido-linha' });
    expect(options.some(o => /Outro mês|Outra empresa/.test(o.text))).toBe(false);
    expect(screen.getByLabelText('Natureza').value).toBe('');
  });
  it('fonte não é anunciada disponível; cobertura e zero exigem escolha explícita e só prepara a série', async () => {
    const api = { confirmarFs12Fechamento: jest.fn(async () => ({ ok: true, preparacao: { portalClientId: 'empresa', competencia: '2026-11', completa: true,
      autorizaEfeitoFiscal: false, fontesHash: 'a'.repeat(64), serie: [{ mes: '2026-10', valorCentavos: 0 }] } })) }, onPrepared = jest.fn();
    render(<Fs12FontesPanel api={api} portalClientId="empresa" competencia="2026-11" dados={dados} onPrepared={onPrepared} />);
    fireEvent.click(screen.getByText('Conferir fontes existentes sem redigitar valores'));
    fireEvent.click(screen.getByText('Cobertura documental de 2026-10'));
    expect(screen.getByRole('button', { name: 'Preparar valores das fontes selecionadas' })).toBeDisabled();
    expect(screen.getAllByText('Documento sintético · conteúdo ainda não verificado')).toHaveLength(5);
    for (const select of screen.getAllByLabelText('Fonte da cobertura')) fireEvent.change(select, { target: { value: 'doc' } });
    for (const check of screen.getAllByLabelText('Conferi que os itens selecionados cobrem integralmente esta natureza no mês.')) fireEvent.click(check);
    for (const check of screen.getAllByLabelText('Se não há itens, a fonte comprova expressamente valor zero.')) fireEvent.click(check);
    fireEvent.change(screen.getByLabelText('Referência da conferência (páginas e identificação dos fatos)'), { target: { value: 'Página sintética 1' } });
    fireEvent.click(screen.getByLabelText(/Conferi empresa, meses, declaração/));
    fireEvent.click(screen.getByRole('button', { name: 'Preparar valores das fontes selecionadas' }));
    await waitFor(() => expect(onPrepared).toHaveBeenCalledTimes(1));
    expect(api.confirmarFs12Fechamento).toHaveBeenCalledWith('empresa', '2026-11', expect.objectContaining({ preverFontes: true,
      fontes: expect.objectContaining({ confirmado: true, itens: [], cobertura: expect.arrayContaining([expect.objectContaining({ zeroComprovado: true, documentoId: 'doc' })]) }) }));
    expect(api.confirmarFs12Fechamento.mock.calls[0][2].serie).toBeUndefined();
    expect(onPrepared.mock.calls[0][0].fontes.fontesHash).toBe('a'.repeat(64));
  });
});
