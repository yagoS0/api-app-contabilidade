import { formularioLocalSn, validarRevisaoLocal } from '../../lib/revisaoLocalSnFormulario';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { FechamentoModal } from '../FechamentoModal.jsx';

const local = { grupo: true, papel: 'FILIAL', cnpj: '12345678000200', portalClientId: 'filial', competencia: '2026-11', revisao: 2 };

describe('modal real de revisão local', () => {
  test.each(['FILIAL', 'MATRIZ'])('%s confirma movimento próprio sem consulta paga quando há pendência', async papel => {
    const identidade = { ...local, papel, pendencias: [{ motivo: 'REVISAO_LOCAL_PENDENTE' }] };
    const atividade = { idAtividade: 1, valorInterno: 100, valorExterno: 0 };
    const api = {
      getRevisaoLocalSn: jest.fn(async () => ({ ok: true, local: identidade })),
      confirmarRevisaoLocalSn: jest.fn(async () => ({ ok: true, local: identidade })),
      getFechamento: jest.fn(async () => ({ ok: true, dados: { cadastroCompleto: true, regimeApuracao: 'COMPETENCIA', faturamento: { interno: 100, externo: 0 }, atividades: [atividade], entregaPgdas: {}, disparidades: [], estado: 'aberta' } })),
      calcularFechamento: jest.fn(),
    };
    render(<FechamentoModal embedded individual api={api} feedback={{}} portalClientId="filial" competencia="2026-11" onClose={() => {}} />);
    expect(await screen.findByLabelText('Faturamento interno')).toHaveValue(100);
    expect(screen.getByLabelText('Faturamento externo')).toHaveValue(0);
    fireEvent.click(screen.getByRole('button', { name: /Calcular \(simulação\)/ }));
    await waitFor(() => expect(api.confirmarRevisaoLocalSn).toHaveBeenCalled());
    expect(api.confirmarRevisaoLocalSn.mock.calls[0][2].formulario.valorInterno).toBe(100);
    expect(screen.queryByRole('button', { name: 'Confirmar cálculo' })).not.toBeInTheDocument();
    expect(api.calcularFechamento).not.toHaveBeenCalled();
    expect(screen.queryByText(/REVISAO_LOCAL_PENDENTE/)).not.toBeInTheDocument();
  });

  test('matriz reabre revisão com envelope consolidado recuperado', async () => {
    const formulario = { atividades: [{ idAtividade: 1, valorInterno: 300, valorExterno: 0 }], folhaMensal12: [], regimeApuracao: 'COMPETENCIA' };
    const api = {
      getRevisaoLocalSn: jest.fn(async () => ({ ok: true, local: { ...local, papel: 'MATRIZ' } })),
      getFechamento: jest.fn(async () => ({ ok: true, dados: { estado: 'calculada', entregaPgdas: {}, calculoRecuperavel: { calculoId: 'consolidado', formulario, dasValor: 18 } } })),
    };
    render(<FechamentoModal individual api={api} feedback={{}} portalClientId="filial" competencia="2026-11" etapaInicial="revisar" onClose={() => {}} />);
    expect(await screen.findByText('Cálculo salvo — confirmação pendente')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirmar apuração' })).toBeEnabled();
  });
});

describe('revisão individual do estabelecimento', () => {
  test('ausência de grupo é solo, falha não é solo', () => {
    expect(validarRevisaoLocal({ ok: true, local: null }, 'filial', '2026-11')).toBeNull();
    expect(() => validarRevisaoLocal({}, 'filial', '2026-11')).toThrow();
  });
  test('recusa resposta de outra identidade ou período', () => {
    expect(() => validarRevisaoLocal({ ok: true, local }, 'matriz', '2026-11')).toThrow();
    expect(() => validarRevisaoLocal({ ok: true, local }, 'filial', '2026-12')).toThrow();
  });
  test('conserva valores reais e identifica somente o estabelecimento escolhido', () => {
    const out = formularioLocalSn(local, [{ idAtividade: 1, valorInterno: 12.34, valorExterno: 0 }], { interno: '12.34', externo: '0' }, 'COMPETENCIA', false);
    expect(out.valorInterno).toBe(12.34);
    expect(out.atividades[0].cnpjEstabelecimento).toBe(local.cnpj);
    expect(out.semMovimento).toBe(false);
  });
  test('vazio não é zero e zero exige confirmação', () => {
    expect(() => formularioLocalSn(local, [], { interno: '', externo: '0' }, 'COMPETENCIA', false)).toThrow();
    expect(() => formularioLocalSn(local, [], { interno: '0', externo: '0' }, 'COMPETENCIA', false)).toThrow();
    expect(formularioLocalSn(local, [], { interno: '0', externo: '0' }, 'COMPETENCIA', true).semMovimento).toBe(true);
  });
});
