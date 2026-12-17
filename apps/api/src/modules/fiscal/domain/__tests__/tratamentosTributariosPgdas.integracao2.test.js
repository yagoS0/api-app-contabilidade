import { opcoesTratamentosPgdas, validarTratamentosPgdas } from '../tratamentosTributariosPgdas.js';
import { atividadesDoExtratoPgdas } from '../atividadesDoExtratoPgdas.js';

const receita = (extra = {}) => ({ idAtividade: 1, valorInterno: 100, valorExterno: 0, ...extra });
const isencao = { codTributo: 1007, valor: 40, identificador: 1 };
const reducao = { codTributo: 1007, valor: 60, identificador: 1, percentualReducao: 20 };
test('MSG_ISN_065 permite isenção e redução com bases distintas e identificador compatível', () => {
  expect(validarTratamentosPgdas(receita({ isencoes: [isencao], reducoes: [reducao] })))
    .toEqual({ isencoes: [isencao], reducoes: [reducao] });
});
test.each([{ ...reducao, valor: 61 }, { ...reducao, identificador: 2 }])('recusa benefício incompatível: %j', r => {
  expect(() => validarTratamentosPgdas(receita({ isencoes: [isencao], reducoes: [r] }))).toThrow();
});
test('não admite qualificação junto ao benefício nem duplicação da redução', () => {
  expect(() => validarTratamentosPgdas(receita({ isencoes: [isencao], qualificacoesTributarias: [{ codigoTributo: 1007, id: 1 }] }))).toThrow();
  expect(() => validarTratamentosPgdas(receita({ reducoes: [reducao, reducao] }))).toThrow();
});
const suspensao = { codTributo: 1001, numeroProcesso: '123456', uf: 'SP', vara: '1ª Vara Federal', existeDeposito: false, motivo: 1 };
test('vara é texto obrigatório e processo não perde precisão', () => {
  expect(validarTratamentosPgdas(receita({ exigibilidadesSuspensas: [suspensao] })).exigibilidadesSuspensas[0]).toEqual({ ...suspensao, numeroProcesso: 123456 });
  for (const extra of [{ vara: 1 }, { vara: '' }, { numeroProcesso: '9007199254740993' }]) {
    expect(() => validarTratamentosPgdas(receita({ exigibilidadesSuspensas: [{ ...suspensao, ...extra }] }))).toThrow();
  }
});
test.each([10, 13, 16, 19, 22, 25, 40])('atividade %i exige município textual pelo catálogo', idAtividade => {
  expect(opcoesTratamentosPgdas(idAtividade).destino.codigoOutroMunicipio).toBe('OBRIGATORIO');
  expect(() => validarTratamentosPgdas(receita({ idAtividade }))).toThrow();
  expect(validarTratamentosPgdas(receita({ idAtividade, codigoOutroMunicipio: '3550308' }))).toEqual({ codigoOutroMunicipio: '3550308' });
  expect(() => validarTratamentosPgdas(receita({ idAtividade, codigoOutroMunicipio: 3550308 }))).toThrow();
});
test.each([11, 14, 17, 20, 23, 26, 41])('atividade %i não admite destino municipal externo', idAtividade => {
  expect(() => validarTratamentosPgdas(receita({ idAtividade, codigoOutroMunicipio: '3550308' }))).toThrow();
  expect(() => validarTratamentosPgdas(receita({ idAtividade }))).not.toThrow();
});
test('UF opcional não é inventada; UF informada deve pertencer ao domínio', () => {
  expect(validarTratamentosPgdas(receita())).not.toHaveProperty('outraUf');
  expect(validarTratamentosPgdas(receita({ outraUf: 'SP' })).outraUf).toBe('SP');
  expect(() => validarTratamentosPgdas(receita({ outraUf: 'XX' }))).toThrow();
});
test.each([2, 5])('extrato da atividade %i sem qualificação exige edição', idAtividade => {
  const descricao = 'Revenda de mercadorias com substituição tributária';
  const texto = `Valor do Débito por Tributo para a Atividade (R$):\n${descricao}\nReceita Bruta Informada: R$ 100,00`;
  expect(atividadesDoExtratoPgdas(texto, [{ idAtividade, descricao, mercado: 'INTERNO' }])[0])
    .toMatchObject({ idAtividade, executavel: false, motivo: 'QUALIFICACAO_TRIBUTARIA_NECESSARIA' });
});
