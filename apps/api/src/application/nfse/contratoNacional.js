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

// Impede que um pedido de ajuste seja silenciosamente convertido em nota regular.
export function recursoAindaNaoSuportado(payload) {
  if (payload?.finNFSe != null && String(payload.finNFSe) !== '0') return 'finNFSe';
  for (const campo of ['gIBSCBSAjuste', 'gPgtoVinc', 'vAjusteBC', 'regApIBSCBSSN', 'cAtvSN', 'gTribSN', 'vReceitaBrutaSN']) {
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
// O CST do PIS/COFINS pertence a tribFed, fora destes grupos.
const camposDestaque = new Set([
  'cindop', 'cclasstrib', 'cst', 'inddest', 'gtribregular', 'gtribcompragov',
  'ibs', 'ibsuf', 'ibsmun', 'cbs', 'vibs', 'vibsuf', 'vibsmun', 'vcbs',
  'pibs', 'pibsuf', 'pibsmun', 'pcbs', 'gibs', 'gibsuf', 'gibsmun', 'gcbs',
]);

export function conflitoComDispensa(pedido, competencia, codigoServico) {
  const s = pedido.servico ?? {};
  if (pedido.conflitoDispensaSimples === true || s.obra || s.destinatario) return true;
  if ([pedido.competencia, pedido.dCompet, s.competencia, s.dCompet].some(
    v => v != null && competenciaCivil(v) !== competenciaCivil(competencia))) return true;
  if ([pedido.codigoServicoNacional, pedido.cTribNac, s.codigoServicoNacional, s.cTribNac].some(
    v => v != null && String(v).trim() && normalizarCodigoServicoNacional(v) !== codigoServico)) return true;
  for (const grupo of [pedido, s, pedido.valores, pedido.trib, pedido.totTrib, pedido.valores?.trib,
    pedido.valores?.trib?.tribMun, pedido.valores?.trib?.totTrib, pedido.trib?.tribMun, pedido.trib?.totTrib,
    pedido.regTrib, pedido.prest?.regTrib, s.trib, s.trib?.tribMun, s.trib?.totTrib, s.totTrib, s.regTrib]) {
    if (!grupo) continue;
    if ((grupo.finNFSe != null && String(grupo.finNFSe) !== '0') ||
        (grupo.regApTribSN != null && String(grupo.regApTribSN) !== '1') ||
        (grupo.tribISSQN != null && String(grupo.tribISSQN) !== '1') ||
        (grupo.opSimpNac != null && String(grupo.opSimpNac) !== '3') ||
        (grupo.regEspTrib != null && String(grupo.regEspTrib) !== '0')) return true;
    for (const [chave, valor] of Object.entries(grupo)) {
      const campo = chave.toLowerCase().replaceAll('_', '');
      if (valor != null && (campo.includes('ibscbs') || camposDestaque.has(campo))) return true;
    }
  }
  return false;
}
