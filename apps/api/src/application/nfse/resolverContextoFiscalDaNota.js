import { apuracaoIbsCbsDaCompetencia } from './apuracaoIbsCbsDaCompetencia.js';
import { incidenciaMunicipal } from './incidenciaMunicipal.js';
import { resolverOpSimpNac } from './dpsCodigos.js';
import { obrigacaoIbscbs, naJanelaSimples2027, VERSAO_DISPENSA_SIMPLES } from './obrigacaoIbscbs.js';
import { regimeDaCompetencia } from './regimeDaCompetencia.js';
import { CONTRATO_NACIONAL, recursoAindaNaoSuportado, conflitoComDispensa } from './contratoNacional.js';
import { CODIGOS_SERVICO_NACIONAL } from './codigosServicoNacional.data.js';
import { subitemLc116 } from '../fiscal/lc116/index.js';
import { ibscbsDaDps, nbsDaDps } from './ibscbsDaDps.js';
import { localDaPrestacao } from './localDaPrestacao.js';
import { tributacaoMunicipalDoPerfil } from './tributacaoMunicipalDoPerfil.js';

// Núcleo das correções prioritárias; recebe somente dados já autorizados/carregados.
// As demais validações de ISS, retenção, certificado e payload continuam nos módulos existentes.
const calendarioBrasilia = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
});

function diaEmissaoBrasilia(instante) {
  return instante instanceof Date && Number.isFinite(instante.getTime()) ? calendarioBrasilia.format(instante) : null;
}

export function vigenciaDaDispensaConfirmada(company, apuracao, instante, diaXml) {
  const diaEmissao = diaEmissaoBrasilia(instante);
  if (!naJanelaSimples2027(diaEmissao) || (diaXml !== undefined && diaXml !== diaEmissao)) return false;
  const atual = regimeDaCompetencia({ historico: company.regimeHistorico, competencia: diaEmissao });
  return atual.ok && atual.regime === 'SIMPLES' && atual.apuracaoIbsCbs === 'NO_DAS' &&
    atual.vigenciaInicio === apuracao.vigenciaInicio && atual.vigenciaFim === apuracao.vigenciaFim;
}

function compativelComDispensa({ company, perfil, codigoServico, servico, pedido, competencia }) {
  // A prévia pode fornecer só o serviço. Se houver pedido bruto e serviço
  // normalizado distintos, nenhum deles pode ocultar conflitos do outro.
  const pedidos = pedido?.servico && pedido.servico !== servico ? [pedido, { servico }] : [{ ...pedido, servico }];
  if (CONTRATO_NACIONAL.id !== 'nfse-nacional-dps-1.01-20260727' || CONTRATO_NACIONAL.versaoDps !== '1.01' ||
      !perfil?.id || perfil.ativo !== true || typeof codigoServico !== 'string' ||
      perfil.codigoServicoNacional !== codigoServico || perfil.categoriaObrigacaoIbscbs !== 'SERVICO_ISS' ||
      (servico?.codigoServicoNacional && servico.codigoServicoNacional !== codigoServico) ||
      perfil.tribISSQN !== '1' || perfil.regApTribSN !== '1' || perfil.tpImunidade ||
      perfil.exigSuspTipo || perfil.exigSuspProcesso || (perfil.regEspTrib && perfil.regEspTrib !== '0') ||
      (company.regimeEspecialTributacao && company.regimeEspecialTributacao !== '0') ||
      !/^[1-9]\d{6}$/.test(company.codigoMunicipioIbge) ||
      perfil.cAtvSN || pedido?.obra || pedido?.destinatario || servico?.obra || servico?.destinatario ||
      !CODIGOS_SERVICO_NACIONAL.includes(codigoServico) ||
      pedidos.some(p => recursoAindaNaoSuportado(p) || conflitoComDispensa(p, competencia, codigoServico)) ||
      [perfil.ibscbsCIndOp, perfil.ibscbsCst, perfil.ibscbsCClassTrib].some(v => v != null && v !== '')) return false;
  const subitem = subitemLc116(codigoServico.slice(0, 2) + '.' + codigoServico.slice(2, 4));
  return Boolean(subitem && !subitem.vetado && !codigoServico.endsWith('00'));
}

export function resolverContextoFiscalDaNota({ company, perfil, regime, competencia, codigoServico, servico, ibscbsLigado, instanteEmissao, pedido }) {
  const falha = (codigo, message, correcao = message) => ({ ok: false, codigo, message, correcao });
  const { opSimpNac } = resolverOpSimpNac(regime);
  const apuracao = apuracaoIbsCbsDaCompetencia({ company, competencia, regime: opSimpNac === '3' ? 'SIMPLES' : regime });
  if (!apuracao.ok) return apuracao;
  const diaEmissao = diaEmissaoBrasilia(instanteEmissao);
  const obrigacao = obrigacaoIbscbs({ competencia, opSimpNac,
    codigoServico, categoria: perfil?.categoriaObrigacaoIbscbs, apuracaoIbsCbs: apuracao.apuracao, diaEmissao });
  const pendente = () => ({ ...falha('NFSE_CONTRATO_SIMPLES_2027_PENDENTE',
    'A operação do Simples em 2027 não tem enquadramento confirmado para emissão pelo contrato 1.01.',
    'Confira a vigência, a opção de IBS/CBS e o perfil da operação com o escritório. Não altere o regime para contornar a validação.'), apuracaoIbsCbs: apuracao });
  if (apuracao.aplicavel && (obrigacao.versao !== VERSAO_DISPENSA_SIMPLES ||
      !vigenciaDaDispensaConfirmada(company, apuracao, instanteEmissao) ||
      !compativelComDispensa({ company, perfil, codigoServico, servico, pedido, competencia }))) return pendente();
  let local;
  try {
    local = localDaPrestacao({ servico, perfil, municipioEmissor: company?.codigoMunicipioIbge });
    tributacaoMunicipalDoPerfil(perfil);
  } catch (err) { return falha(err.code, err.message); }
  if (company?.beneficioMunicipalNumero) return falha('NFSE_BENEFICIO_MUNICIPAL_PENDENTE',
    'Há benefício municipal cadastrado cuja aplicação nesta operação precisa ser conferida. O emissor ainda não envia o grupo de benefício.',
    'O escritório deve conferir a concessão e a operação. Se o benefício for aplicável, utilize o Emissor Nacional até a integração estar disponível; não apague o cadastro apenas para prosseguir.');
  const incidencia = incidenciaMunicipal({ codigoServico, servico, perfil, local, company, competencia });
  if (!incidencia.ok) return incidencia;
  if (apuracao.aplicavel && (incidencia.estado !== 'REGRA_GERAL_A_CONFERIR' || !/^[1-9]\d{6}$/.test(local.codigo))) return pendente();
  const nbs = nbsDaDps(perfil);
  if (!nbs.ok) return nbs;
  const ibscbs = ibscbsDaDps({ perfil, ligado: ibscbsLigado, cNBS: nbs.cNBS, competencia, obrigacao });
  if (!ibscbs.ok) return { ...ibscbs, obrigacao };
  return { ok: true, local, incidencia, obrigacao, nbs, ibscbs };
}
