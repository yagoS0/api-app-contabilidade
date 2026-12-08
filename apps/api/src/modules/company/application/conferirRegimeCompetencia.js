import { projetarEvidenciasRegime } from '../domain/evidenciasRegimeCompetencia.js';

export function criarConferenciaRegimeCompetencia({ ler, classificar, conferirDocumento, revisao }) {
  return async ({ companyId, competencia }) => {
    if (typeof companyId !== 'string' || !companyId || companyId.length > 100 || !/^2026-(0[1-9]|1[0-2])$/.test(competencia || '')) {
      throw Object.assign(new Error('Empresa ou competência inválida. Conferência disponível para 2026.'), { status: 422 });
    }
    const entrada = { companyId, competencia };
    const fatos = await ler(entrada);
    if (!fatos || fatos.portal.id !== companyId) throw Object.assign(new Error('Empresa não encontrada.'), { status: 404 });
    const versao = revisao(fatos);
    const documentos = [];
    for (const fonte of fatos.documentos) {
      try { documentos.push(await conferirDocumento(fonte, fatos.portal, competencia)); }
      catch { documentos.push({ id: fonte.id, competencia: fonte.competencia, numeroDeclaracao: fonte.numeroDeclaracao,
        atual: fonte.atual, verificacao: 'INDISPONIVEL', motivo: 'Não foi possível ler a evidência interna.' }); }
    }
    // Documento recuperado fora da transação não pode descrever uma versão substituída durante a leitura.
    if (versao !== revisao(await ler(entrada))) throw Object.assign(new Error('As fontes mudaram. Confira novamente.'), { status: 409 });
    return { ...projetarEvidenciasRegime({ ...fatos, companyId, competencia, documentos,
      regime: classificar(fatos.historico, competencia, fatos.cadastro, fatos.company) }), revisao: versao };
  };
}
