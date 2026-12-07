import { identidadeDocumentoPgdasConfere, competenciaDoDocumentoPgdas } from '../identidadeDocumentoPgdas.js';
import { fonteSintetica, textoPgdasSintetico } from '../../../../application/fiscal/serpro/__tests__/fixtures/pgdasDocumentalSintetico.js';

test.each(['09/2026', '01/09/2026 a 30/09/2026'])('identifica PA completo %s', periodo => {
  const texto = textoPgdasSintetico({ periodo });
  expect(identidadeDocumentoPgdasConfere(texto, fonteSintetica)).toBe(true);
  expect(identidadeDocumentoPgdasConfere(texto.replace('CNPJ Matriz:', 'CNPJ da Matriz:'), fonteSintetica)).toBe(true);
});
test.each(['01/09/2026 a 29/09/2026', '02/09/2026 a 30/09/2026', '01/09/2026 a 31/09/2026',
  '01/09/2026 a 30/10/2026', '09/2026 a 10/2026', '01/09/2026'])('recusa intervalo incompleto ou ambíguo %s', periodo => {
  expect(identidadeDocumentoPgdasConfere(textoPgdasSintetico({ periodo }), fonteSintetica)).toBe(false);
});
test('fevereiro civil, número obrigatório, ambiguidade e contexto', () => {
  expect(competenciaDoDocumentoPgdas('Período de Apuração: 01/02/2024 a 29/02/2024')).toBe('2024-02');
  expect(competenciaDoDocumentoPgdas('Período de Apuração: 01/02/2026 a 29/02/2026')).toBeNull();
  const texto = textoPgdasSintetico();
  expect(identidadeDocumentoPgdasConfere(texto, { ...fonteSintetica, numeroDeclaracao: '' })).toBe(false);
  expect(identidadeDocumentoPgdasConfere(texto + '\nNúmero da Declaração: 99', fonteSintetica)).toBe(false);
  expect(identidadeDocumentoPgdasConfere(texto + '\nPeríodo de Apuração: 08/2026', fonteSintetica)).toBe(false);
  expect(identidadeDocumentoPgdasConfere(texto, { ...fonteSintetica, cnpj: '99999999000199' })).toBe(false);
});
