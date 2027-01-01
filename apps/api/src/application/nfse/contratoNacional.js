// A versão do atributo XML não identifica sozinha uma revisão do pacote de esquemas.
export const CONTRATO_NACIONAL = Object.freeze({
  id: 'nfse-nacional-dps-1.01-20260727',
  versaoDps: '1.01',
  schemas: 'docs/leiaute-nfse/documentacao-tecnica/rtc-2026-10-05/xsd-20260727',
  publicacao: '2026-07-27',
  producaoPrevistaNoComunicado: '2026-08-10',
});

// Impede que um pedido de ajuste seja silenciosamente convertido em nota regular.
export function recursoAindaNaoSuportado(payload, conferirTransicao = false) {
  if (payload?.finNFSe != null && String(payload.finNFSe) !== '0') return 'finNFSe';
  // O validador extrai apenas os campos suportados. Não descarte um pedido
  // de destaque ou opção antes de o emissor consultar o perfil autorizado.
  const competencia = payload?.competencia ?? payload?.servico?.competencia ?? payload?.servico?.dCompet;
  const data = competencia instanceof Date && Number.isFinite(competencia.getTime()) ? competencia.toISOString() : competencia;
  if (conferirTransicao || (typeof data === 'string' && /^2027-0[12](?:-|$)/.test(data.trim()))) {
    if (payload?.servico?.finNFSe != null && String(payload.servico.finNFSe) !== '0') return 'finNFSe';
    for (const dados of [payload, payload?.servico, payload?.valores, payload?.trib, payload?.totTrib, payload?.valores?.trib,
      payload?.regTrib, payload?.prest?.regTrib, payload?.servico?.trib]) {
      const campo = Object.keys(dados ?? {}).find(k => dados[k] != null &&
        /ibs_?cbs|^(?:cIndOp|cClassTrib|CST|indDest|[vpg]?(?:IBS(?:UF|Mun)?|CBS))$/i.test(k));
      if (campo) return campo;
    }
  }
  for (const campo of ['gIBSCBSAjuste', 'gPgtoVinc', 'vAjusteBC', 'regApIBSCBSSN', 'cAtvSN', 'gTribSN', 'vReceitaBrutaSN']) {
    if (payload?.[campo] != null || payload?.servico?.[campo] != null) return campo;
  }
  return null;
}
