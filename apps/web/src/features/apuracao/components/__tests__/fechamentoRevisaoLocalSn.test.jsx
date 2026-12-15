import { formularioLocalSn, validarRevisaoLocal } from '../../lib/revisaoLocalSnFormulario';

const local = { grupo: true, papel: 'FILIAL', cnpj: '12345678000200', portalClientId: 'filial', competencia: '2026-11', revisao: 2 };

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
