import { consultarSugestaoAtividadesPgdas } from '../consultarSugestaoAtividadesPgdas.js';
const entrada = { portalClientId: 'empresa-sintetica', competencia: '2026-11' };
const descricao = 'Locação de bens móveis para o exterior';

test.each([true, false])('mistura 11/14 recupera Fator R e anexo só do catálogo vigente; formulário=%s', async formulario => {
  const catalogo = [
    { idAtividade: 11, descricao: 'Serviço sintético sem fator R', mercado: 'INTERNO', sujeitoFatorR: false, anexoImplicito: 'III' },
    { idAtividade: 14, descricao: 'Serviço sintético com fator R', mercado: 'INTERNO', sujeitoFatorR: true, anexoImplicito: null },
  ];
  const p = portas({ catalogo, ...(formulario ? { formularioTransmitido: { atividades: catalogo.map(a => ({
    idAtividade: a.idAtividade, valorInterno: 100, valorExterno: 0,
    sujeitoFatorR: !a.sujeitoFatorR, anexoImplicito: 'IV',
  })) } } : {}) });
  p.lerDocumento.mockResolvedValue({ rawText: catalogo.map(a =>
    `Valor do Débito por Tributo para a Atividade (R$):\n${a.descricao}\nReceita Bruta Informada: R$ 100,00`).join('\n') });
  const r = await consultarSugestaoAtividadesPgdas(entrada, p);
  expect(r).toMatchObject({ situacao: 'SUGESTAO', confirmada: false,
    origem: formulario ? 'FORMULARIO_TRANSMITIDO' : 'DECLARACAO_ANTERIOR' });
  expect(r.atividades).toEqual(catalogo.map(a => expect.objectContaining({
    idAtividade: a.idAtividade, sujeitoFatorR: a.sujeitoFatorR, anexoImplicito: a.anexoImplicito,
    valorInterno: null, valorExterno: null, executavel: true,
  })));
});

test('formulário comprovado sugere referências sem receita ou valores de benefício', async () => {
  const p = portas({ catalogo: [{ idAtividade: 1, descricao: 'Revenda', mercado: 'INTERNO' }],
    formularioTransmitido: { atividades: [{ idAtividade: 1, valorInterno: 100, valorExterno: 0,
      reducoes: [{ codTributo: 1007, identificador: 1, valor: 50, percentualReducao: 20 }],
      referenciasTributarias: [{ codigoTributo: 1007, tipo: 'reducoes', referencia: 'Fundamento local' }] }] } });
  const r = await consultarSugestaoAtividadesPgdas(entrada, p);
  expect(r).toMatchObject({ origem: 'FORMULARIO_TRANSMITIDO', confirmada: false });
  expect(r.atividades[0]).toMatchObject({ valorInterno: null, valorExterno: null, requerRevisao: true,
    reducoes: [{ valor: null, percentualReducao: null }] });
  expect(p.lerDocumento).not.toHaveBeenCalled();
});
test('formulário incompatível conserva fallback por extrato', async () => {
  const p = portas({ formularioTransmitido: { atividades: [{ idAtividade: 1, valorInterno: 100 }] } });
  const r = await consultarSugestaoAtividadesPgdas(entrada, p);
  expect(r.origem).toBe('DECLARACAO_ANTERIOR');
  expect(p.lerDocumento).toHaveBeenCalledTimes(1);
});
function portas(extra = {}) {
  const leitura = { revisao: 'v1', contextoCompativel: true,
    fonte: { ...entrada, competencia: '2026-10', numeroDeclaracao: 'sintetica', id: 'versao-documental' },
    catalogo: [{ idAtividade: 8, descricao, mercado: 'EXTERNO' }], ...extra };
  return { lerFontes: jest.fn(async () => leitura), lerDocumento: jest.fn(async () => ({
    rawText: `Valor do Débito por Tributo para a Atividade (R$):\n${descricao}\nReceita Bruta Informada: R$ 50.000,00`, erro: null,
  })) };
}
test('retorna sugestão identificada sem confirmar, copiar valores ou expor documento bruto', async () => {
  const p = portas(); const r = await consultarSugestaoAtividadesPgdas(entrada, p);
  expect(r).toMatchObject({ situacao: 'SUGESTAO', confirmada: false, fonte: { competencia: '2026-10' } });
  expect(r.atividades[0]).toMatchObject({ executavel: true, valorInterno: null, valorExterno: null });
  expect(JSON.stringify(r)).not.toMatch(/rawText|storageKey|50.000/);
  expect(p.lerFontes).toHaveBeenCalledTimes(2);
});
test.each(['REVISAO_DOCUMENTAL_INCONCLUSIVA', 'DECLARACAO_ANTERIOR_AUSENTE'])('não abre documento sem prova: %s', async motivo => {
  const p = portas({ motivo }); const r = await consultarSugestaoAtividadesPgdas(entrada, p);
  expect(r.atividades).toEqual([]); expect(p.lerDocumento).not.toHaveBeenCalled();
});
test('mudança concorrente descarta a sugestão antiga', async () => {
  const p = portas(); p.lerFontes.mockResolvedValueOnce(await p.lerFontes()).mockResolvedValueOnce({ revisao: 'v2' });
  expect(await consultarSugestaoAtividadesPgdas(entrada, p)).toMatchObject({ motivo: 'FONTE_ALTERADA', atividades: [] });
});
test('contexto não comprovado mantém texto, sem código aplicável automaticamente', async () => {
  const r = await consultarSugestaoAtividadesPgdas(entrada, portas({ contextoCompativel: false }));
  expect(r.motivo).toBe('CONTEXTO_NAO_COMPROVADO'); expect(r.atividades[0].executavel).toBe(false);
});
test('identidade divergente, PDF ausente e erro não viram lista vazia bem sucedida', async () => {
  const p = portas({ fonte: { portalClientId: 'outra', competencia: '2026-10' } });
  expect((await consultarSugestaoAtividadesPgdas(entrada, p)).situacao).toBe('PENDENTE');
  expect(p.lerDocumento).not.toHaveBeenCalled();
  const q = portas(); q.lerDocumento.mockResolvedValue({ erro: 'PDF_AUSENTE' });
  expect((await consultarSugestaoAtividadesPgdas(entrada, q)).motivo).toBe('PDF_AUSENTE');
  q.lerFontes.mockRejectedValue(new Error('falha'));
  expect((await consultarSugestaoAtividadesPgdas(entrada, q)).motivo).toBe('LEITURA_INDISPONIVEL');
});
