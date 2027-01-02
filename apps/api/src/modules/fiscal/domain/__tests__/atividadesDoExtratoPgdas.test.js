import { parseAtividadesPgdas, atividadesDoExtratoPgdas } from '../atividadesDoExtratoPgdas.js';
const bloco = (descricao, valor) => `Valor do Débito por Tributo para a Atividade (R$):\n${descricao}\nReceita Bruta Informada: R$ ${valor}`;
const descricao = 'Locação de bens móveis para o exterior';
const catalogo = [{ idAtividade: 8, descricao, mercado: 'EXTERNO', anexoImplicito: 'III', sujeitoFatorR: false }];

test('preserva atividade histórica zerada sem mudar os agregados contábeis', () => {
  const r = parseAtividadesPgdas(bloco('Prestação de serviços', '0,00') + '\n' + bloco('Revenda de mercadorias', '125,00'));
  expect(r.atividades).toHaveLength(2);
  expect(r.receitaServicos).toBe(0); expect(r.receitaVendas).toBe(125);
});
test('descrição integral única identifica a forma, nunca valores anteriores', () => {
  const [a] = atividadesDoExtratoPgdas(bloco(descricao, '99.999,99'), catalogo);
  expect(a).toMatchObject({ idAtividade: 8, mercado: 'EXTERNO', executavel: true, valorInterno: null, valorExterno: null });
  expect(a).not.toHaveProperty('receita'); expect(JSON.stringify(a)).not.toContain('99999');
});
test('descrição genérica não presume código, anexo, retenção ou mercado', () => {
  expect(atividadesDoExtratoPgdas(bloco('Prestação de serviços', '0,00'), catalogo)[0])
    .toMatchObject({ idAtividade: null, mercado: null, anexoImplicito: null, executavel: false, motivo: 'SEGREGACAO_NAO_IDENTIFICADA' });
});
test('catálogo ambíguo não escolhe o primeiro', () => {
  expect(atividadesDoExtratoPgdas(bloco(descricao, '1,00'), [...catalogo, { ...catalogo[0], idAtividade: 30 }])[0].executavel).toBe(false);
});
test('texto incompleto não vira atividade nem ausência de movimento', () => {
  expect(atividadesDoExtratoPgdas('Prestação de serviços Receita Bruta Informada: R$ 0,00', catalogo)).toEqual([]);
});
