import { createHash } from 'node:crypto';
import { debitosPorTributo } from './lib/apuracaoPresumido.js';
import { parseDctfwebDeclaracao } from '../serpro/parseDctfwebDeclaracao.js';
const digits = v => String(v || '').replace(/\D/g, '');
export const erroDeclaracaoLp = () => Object.assign(new Error('A declaração DCTFWeb completa e sua identidade precisam ser comprovadas.'), {code:'LP_DECLARACAO_NAO_COMPROVADA',status:409});
export function evidenciaDeclaracaoLp(bytes) {
  const pdf = Buffer.from(bytes || []);
  return {pdfBase64:pdf.toString('base64'),sha256:createHash('sha256').update(pdf).digest('hex')};
}
export async function conferirDeclaracaoLp(evidencia, {cnpj,competencia}) {
  const bytes=Buffer.from(evidencia?.pdfBase64 || '', 'base64');
  if (bytes.subarray(0,5).toString()!=='%PDF-' || !evidencia?.sha256 || createHash('sha256').update(bytes).digest('hex')!==evidencia.sha256) throw erroDeclaracaoLp();
  let texto;
  try { texto=String((await (await import('pdf-parse')).default(bytes))?.text || ''); } catch (cause) { throw Object.assign(erroDeclaracaoLp(),{cause}); }
  const parsed=parseDctfwebDeclaracao(texto), h=parsed.cabecalho;
  const periodo=String(h.competencia || '').replace(/^(\d{2})\/(\d{4})$/, '$2-$1');
  const blocos=(texto.match(/Código da Receita/g)||[]).length;
  const data=String(h.dataTransmissao || '').match(/^(\d{2})\/(\d{2})\/(\d{4})(?:\s|$)/);
  const transmitida=data && new Date(Date.UTC(Number(data[3]),Number(data[2])-1,Number(data[1])));
  if (!/Relatório da Declaração Completa/i.test(texto) || digits(h.cnpj)!==digits(cnpj) || periodo!==competencia
      || !/\d/.test(h.numeroRecibo || '') || !transmitida || transmitida.getUTCDate()!==Number(data[1])
      || transmitida.getUTCMonth()!==Number(data[2])-1
      || (!blocos && String(h.ausenciaFatosGeradores).toUpperCase()!=='SIM') || blocos!==parsed.debitos.length) throw erroDeclaracaoLp();
  return parsed;
}
export function composicaoDeclaracaoLp(debitos) {
  return debitos.filter(d=>Number(d.debitoApurado)>0).map(d=>({codigo:digits(d.codigoReceita).slice(0,4),tributo:d.tributo || null,
    total:Math.round(Number(d.debitoApurado)*100)/100,denominacao:d.descricao || d.tributo || null}));
}
// Elegibilidade contábil não reduz a prova nem a composição documental.
export const TRIBUTOS_PROVISAO_LP = Object.freeze(['PIS','COFINS','IRPJ','CSLL']);
export function composicaoProvisaoLp(debitos) {
  const linhas = composicaoDeclaracaoLp(debitos).filter(c => TRIBUTOS_PROVISAO_LP.includes(c.tributo));
  const totais = debitosPorTributo(linhas);
  return Object.entries(totais).map(([tributo, total]) => {
    const codigos = new Set(linhas.filter(c => c.tributo === tributo).map(c => c.codigo));
    return { tributo, total, codigo: codigos.size === 1 ? [...codigos][0] : null };
  });
}
