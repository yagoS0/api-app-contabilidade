import PDFDocument from 'pdfkit';

// Criado do zero; não contém bytes, nomes nem identificadores de contribuintes reais.
export const fonteSintetica = { portalClientId: 'empresa-sintetica', cnpj: '12345678000190',
  competencia: '2026-09', numeroDeclaracao: '12345678000190202609001' };
export const textoPgdasSintetico = ({ periodo = '01/09/2026 a 30/09/2026', folha = '04/20260,0005/20265.000,0006/20265.000,0007/20265.000,0008/20265.000,00' } = {}) =>
  `CNPJ Matriz: 12.345.678/0001-90\nNº da Declaração: ${fonteSintetica.numeroDeclaracao}\nPeríodo de Apuração: ${periodo}\n`
  + 'Receita Bruta do PA (RPA) - Competência17.640,000,0017.640,00\n'
  + '2.2.1) Mercado Interno\n04/20260,0005/202617.640,00\n2.2.2) Mercado Externo\n04/20260,0005/20260,00\n'
  + `2.3) Folha de Salários Anteriores (R$)\n${folha}\n2.3.1) Total de Folhas 20.000,00\n2.4) Fator R\nNúmero da Declaração: ${fonteSintetica.numeroDeclaracao}`;
export function pdfPgdasSintetico(texto = textoPgdasSintetico()) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ compress: false });
    const chunks = [];
    doc.on('data', b => chunks.push(b)); doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject);
    doc.fontSize(10).text(texto); doc.end();
  });
}
