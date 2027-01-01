import { normalizarCodigoServicoNacional } from './codigoServicoDaNota.js';
import { diaFiscal } from './regimeDaCompetencia.js';

// A versão do atributo XML não identifica sozinha uma revisão do pacote de esquemas.
export const CONTRATO_NACIONAL = Object.freeze({
  id: 'nfse-nacional-dps-1.01-20260727',
  versaoDps: '1.01',
  schemas: 'docs/leiaute-nfse/documentacao-tecnica/rtc-2026-10-05/xsd-20260727',
  publicacao: '2026-07-27',
  producaoPrevistaNoComunicado: '2026-08-10',
});

const recursosNaoSuportados = [
  'gIBSCBSAjuste', 'gPgtoVinc', 'vAjusteBC', 'regApIBSCBSSN', 'cAtvSN', 'gTribSN', 'vReceitaBrutaSN',
];

// Impede que um pedido de ajuste seja silenciosamente convertido em nota regular.
export function recursoAindaNaoSuportado(payload) {
  if (payload?.finNFSe != null && String(payload.finNFSe) !== '0') return 'finNFSe';
  for (const campo of recursosNaoSuportados) {
    if (payload?.[campo] != null || payload?.servico?.[campo] != null) return campo;
  }
  return null;
}

function competenciaCivil(valor) {
  if (typeof valor === 'string' && /^\d{4}-\d{2}$/.test(valor)) return valor;
  if (typeof valor === 'string' && valor[10] === 'T' && Number.isFinite(Date.parse(valor))) {
    return diaFiscal(valor.slice(0, 10));
  }
  return diaFiscal(valor);
}

// Só a dispensa da seção 45 consome este veto. Nunca autoriza uma emissão.
// CST isolado é ambíguo fora destes grupos (por exemplo, tribFed.piscofins).
const gruposComCst = new Set(['serv', 'servico', 'cserv', 'valores', 'trib', 'tribmun', 'tottrib', 'regtrib']);
const valoresCompativeis = new Map([
  ['finnfse', '0'], ['regaptribsn', '1'], ['tribissqn', '1'], ['opsimpnac', '3'], ['regesptrib', '0'],
]);
const camposDestaque = new Set([
  ...recursosNaoSuportados.map(campo => campo.toLowerCase()),
  'cindop', 'cclasstrib', 'inddest', 'gtribregular', 'gtribcompragov',
  'ibs', 'ibsuf', 'ibsmun', 'cbs', 'vibs', 'vibsuf', 'vibsmun', 'vcbs',
  'pibs', 'pibsuf', 'pibsmun', 'pcbs', 'gibs', 'gibsuf', 'gibsmun', 'gcbs',
]);

export function conflitoComDispensa(pedido, competencia, codigoServico) {
  const s = pedido.servico ?? {};
  if (pedido.conflitoDispensaSimples === true || s.obra || s.destinatario) return true;
  const competenciaEsperada = competenciaCivil(competencia);
  const pendentes = [[pedido, true]];
  const comCst = new WeakSet();
  const semCst = new WeakSet();
  while (pendentes.length) {
    const [grupo, verificarCst] = pendentes.pop();
    const visitados = verificarCst ? comCst : semCst;
    if (visitados.has(grupo)) continue;
    visitados.add(grupo);
    for (const [chave, valor] of Object.entries(grupo)) {
      if (valor == null) continue;
      const campo = chave.toLowerCase().replaceAll('_', '');
      if (campo === 'competencia' || campo === 'dcompet') {
        if (typeof valor !== 'string' && !(valor instanceof Date)) return true;
        if (competenciaCivil(valor) !== competenciaEsperada) return true;
      }
      if (campo === 'codigoserviconacional' || campo === 'ctribnac') {
        if (typeof valor !== 'string' && typeof valor !== 'number') return true;
        if (String(valor).trim() && normalizarCodigoServicoNacional(valor) !== codigoServico) return true;
      }
      if (campo.includes('ibscbs') || camposDestaque.has(campo) || (verificarCst && campo === 'cst')) return true;
      const esperado = valoresCompativeis.get(campo);
      if (esperado != null && (typeof valor === 'object' || String(valor) !== esperado)) return true;
      if (typeof valor === 'object') {
        pendentes.push([valor, Array.isArray(grupo) ? verificarCst : gruposComCst.has(campo)]);
      }
    }
  }
  return false;
}
