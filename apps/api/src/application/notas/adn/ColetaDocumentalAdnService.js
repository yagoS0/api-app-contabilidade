// Caso de uso documental. As únicas capacidades de efeito são a coleta ADN e
// seu contexto de autorização; não recebe portas de cálculo ou contabilização.
export function criarColetaDocumentalAdn({ listarSelecionadas, lerContexto, conferirAutomacao, comEmpresa, coletar }) {
  return async function executar({ scheduledAt, assertActive } = {}) {
    if (!scheduledAt || typeof assertActive !== 'function') throw Object.assign(new Error('Coleta exige horário reservado.'), { code: 'ADN_AGENDA_OBRIGATORIA' });
    const results = [];
    for (const portalClientId of await listarSelecionadas()) {
      let companyName = null;
      try {
        assertActive();
        await comEmpresa(portalClientId, async () => {
          const initial = await lerContexto(portalClientId);
          companyName = initial.companyName || null;
          const conferirIdentidade = async () => {
            const current = await lerContexto(portalClientId);
            if (!initial.identity || current.identity !== initial.identity) throw Object.assign(new Error('Identidade documental alterada.'), { code: 'ADN_IDENTIDADE_ALTERADA' });
            return current;
          };
          const beforeRequest = async () => {
            assertActive();
            await conferirAutomacao(portalClientId);
            const current = await conferirIdentidade();
            if (!current.eligible || current.selection !== initial.selection || current.schedule !== initial.schedule
              || !current.enabled || new Date(current.changedAt) > new Date(scheduledAt)) {
              throw Object.assign(new Error('Configuração documental indisponível ou alterada.'), { code: 'ADN_CONFIGURACAO_ALTERADA' });
            }
          };
          await beforeRequest();
          const result = await coletar({ portalClientId, env: 'prod', somenteColeta: true,
            beforeRequest, beforePersist: conferirIdentidade });
          results.push({ portalClientId, companyId: portalClientId, companyName, status: result?.ok === true && result.complete === true && !result.partial ? 'CONCLUIDA' : 'PENDENTE',
            reason: result?.reason || null, totalDocs: result?.totalDocs ?? null, newCursor: result?.newCursor ?? null });
        }, { scheduledAt });
      } catch (error) {
        results.push({ portalClientId, companyId: portalClientId, companyName, status: 'PENDENTE', reason: error.code || 'ADN_COLETA_INDISPONIVEL' });
      }
    }
    return { results, empresas: results.length, failed: results.filter(r => r.status !== 'CONCLUIDA').length };
  };
}
