import { contextoSn, prepararGruposSn, transacaoSn, persistenciaSnAtiva, gravarGrupoSn } from './persistenciaSn.js';
import { listarRevisoesSn } from './revisaoLocalSn.js';
import { portasGrupoPgdas } from './grupoEstabelecimentosPgdas.js';
import { consultarGrupo } from '../../application/grupoEstabelecimentosPgdas.js';
import { erroGrupo, montarEstabelecimentosGrupo } from '../../domain/grupoEstabelecimentosPgdas.js';
import { normalizarRevisaoLocalSn, formularioLocalEmReais } from '../../domain/revisaoLocalSn.js';

const negar = () => { throw erroGrupo('SN_CONSOLIDACAO_DESATUALIZADA', 'Confira as revisões locais e a composição vigente.'); };
// Entrada é uma capacidade interna: autorId vem exclusivamente da sessão autenticada.
async function ler(tx, entrada) {
  if (!persistenciaSnAtiva()) return null;
  await prepararGruposSn(tx, [entrada]);
  const c = await contextoSn(tx, entrada);
  const locais = await listarRevisoesSn(tx, entrada); // ACL integral antes dos dados dos membros.
  if (locais.membros.length === 1 && !locais.revisoes.length) return null;
  if (locais.membros.filter(m => m.papel === 'MATRIZ').length !== 1
    || c.papel !== 'MATRIZ' || !locais.membros.some(m => m.papel === 'MATRIZ' && m.portalClientId === entrada.portalClientId)) negar();
  if (!locais.revisoes.length) return null; // Não exige novo checklist do caminho anterior.
  if (locais.pendencias.length) throw Object.assign(erroGrupo('SN_REVISAO_LOCAL_PENDENTE', 'Há apurações locais pendentes.'), { pendencias: locais.pendencias });
  const p = portasGrupoPgdas(tx), atual = await consultarGrupo(entrada, p);

  return { locais, p, atual };
}

function compor({ locais, atual }, entrada) {
  if (atual.opcoes.length !== locais.membros.length || locais.membros.some(m => !atual.opcoes.some(o => o.portalClientId === m.portalClientId && o.cnpj === m.cnpj))) negar();
  const atividades = [], totaisEstabelecimentos = [], revisoesLocais = [];
  let interno = 0, externo = 0, regimeApuracao;
  for (const m of atuaisOrdenados(locais.membros)) {
    const r = locais.revisoes.find(r => r.portalClientId === m.portalClientId);
    if (!r || !r.id || !Number.isSafeInteger(r.revisao) || r.revisao < 1) negar();
    const f = normalizarRevisaoLocalSn(r.formulario, m.cnpj, entrada.competencia);
    if (regimeApuracao && regimeApuracao !== f.regimeApuracao) negar();
    regimeApuracao = f.regimeApuracao;
    interno += f.valorInterno; externo += f.valorExterno;
    if (!Number.isSafeInteger(interno) || !Number.isSafeInteger(externo)) negar();
    atividades.push(...formularioLocalEmReais(f).atividades);
    totaisEstabelecimentos.push({ cnpj: m.cnpj, valorInterno: f.valorInterno / 100, valorExterno: f.valorExterno / 100, semMovimento: f.semMovimento === true });
    revisoesLocais.push({ portalClientId: m.portalClientId, vinculoId: m.vinculoId, id: r.id, revisao: r.revisao });
  }
  const grupoEstabelecimentos = { versao: 1, competencia: entrada.competencia, matrizPortalClientId: entrada.portalClientId,
    estabelecimentos: atual.opcoes, manifesto: atual.manifesto, revisoesLocais };
  const resultado = { grupoEstabelecimentos, atividades, totaisEstabelecimentos,
    totaisConsolidados: { valorInterno: interno / 100, valorExterno: externo / 100 }, semMovimento: interno === 0 && externo === 0, regimeApuracao };
  montarEstabelecimentosGrupo({ ...resultado, competencia: entrada.competencia });
  return resultado;
}
const atuaisOrdenados = membros => [...membros].sort((a,b) => a.cnpj.localeCompare(b.cnpj));
const conteudo = ({ revisao, autorId, confirmadoEm, ...g }) => g;

export async function prepararConsolidacaoLocalSn(db, entrada, { persistir = true, lease, grupoEsperado } = {}) {
  if (!persistenciaSnAtiva()) return null;
  return transacaoSn(db, async tx => {
    const dados = await ler(tx, entrada);
    if (!dados) { if (grupoEsperado) negar(); return null; }
    const resultado = compor(dados, entrada), anterior = dados.atual.composicao;
    if (grupoEsperado && dados.p.hash(conteudo(grupoEsperado)) !== dados.p.hash(resultado.grupoEstabelecimentos)) negar();
    if (entrada.regimeApuracao !== undefined && entrada.regimeApuracao !== resultado.regimeApuracao) negar();
    if (entrada.grupoEstabelecimentos?.revisoesLocais
      && dados.p.hash(conteudo(entrada.grupoEstabelecimentos)) !== dados.p.hash(resultado.grupoEstabelecimentos)) negar();
    if (lease) await dados.p.conferirDisponibilidade(entrada, dados.atual.opcoes, { lease });
    if (anterior && dados.p.hash(conteudo(anterior)) === dados.p.hash(resultado.grupoEstabelecimentos)) {
      return { ...resultado, grupoEstabelecimentos: anterior };
    }
    if (!lease) await dados.p.conferirDisponibilidade(entrada, dados.atual.opcoes);
    if (!persistir) return resultado;
    resultado.grupoEstabelecimentos = { ...resultado.grupoEstabelecimentos, revisao: dados.atual.revisao + 1,
      autorId: entrada.autorId, confirmadoEm: new Date().toISOString() };
    await gravarGrupoSn(tx, { ...entrada, revisaoEsperada: dados.atual.revisao }, resultado.grupoEstabelecimentos);
    return resultado;
  });
}

export async function verificarConsolidacaoLocalSn(tx, entrada) {
  const dados = await ler(tx, entrada);
  if (!dados) return null;
  const esperado = compor(dados, entrada), prova = entrada.grupoEstabelecimentos;
  if (!prova || !dados.atual.composicao || dados.p.hash(prova) !== dados.p.hash(dados.atual.composicao)
    || dados.p.hash(conteudo(prova)) !== dados.p.hash(esperado.grupoEstabelecimentos)) negar();
  if (entrada.atividades !== undefined) {
    for (const campo of ['atividades', 'totaisEstabelecimentos', 'totaisConsolidados', 'regimeApuracao', 'semMovimento']) {
      if (entrada[campo] === undefined || dados.p.hash(entrada[campo]) !== dados.p.hash(esperado[campo])) negar();
    }
  }
  return { ...esperado, grupoEstabelecimentos: prova };
}
