import { revisaoConferenciaDas } from '../../../modules/fiscal/publicPgdas.js';
// Core, parser, persistência da saída e hidratação reais. Somente banco, lease, transportes e
// consulta de vínculo e storage são dublês. Não chama modelo, provedor fiscal nem WhatsApp real.
jest.mock("../../../infrastructure/db/prisma.js", () => ({ prisma: {} }));
jest.mock('../../guides/GuideStorageService.js', () => ({ GuideStorageService: class {
  async upload({ key, buffer }) { return { key, tamanho: buffer.length }; }
} }));
jest.mock("../WhatsappLeaseService.js", () => {
  const donos = new Map();
  let sequencia = 0;
  return {
    __limparLeases: () => donos.clear(),
    adquirirLease: jest.fn(async id => { if (donos.has(id)) return null; const token = `dono-${++sequencia}`; donos.set(id, token); return { id, token }; }),
    renovarLease: jest.fn(async l => donos.get(l.id) === l.token),
    liberarLease: jest.fn(async l => { if (donos.get(l.id) === l.token) donos.delete(l.id); }),
  };
});

import { Prisma } from "@prisma/client";
import { createHash } from 'node:crypto';
import { revisaoDocumentoGuia } from '../EnvioDocumentoGuiaWhatsappService.js';
import { versaoPagamentoGuia } from '../../guides/ConfirmacaoPagamentoClienteService.js';
import { responderMenuWhatsapp } from "../MenuWhatsappService.js";
import { atenderContextoResponsavel, resolverContextoDaMensagem, carregarMensagemResolvida, conferirContextoResponsavel, selecionarEmpresaDoEscritorio } from "../AtendimentoResponsavelWhatsappService.js";
import { adquirirLease, renovarLease, liberarLease, __limparLeases } from "../WhatsappLeaseService.js";

const AGORA = new Date("2026-09-10T12:00:00.000Z");
const TELEFONE = "5521999998888";
const PDF_GUIA = (() => {
  const objetos = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> >>'];
  let texto = '%PDF-1.4\n'; const offsets = [0];
  objetos.forEach((objeto, i) => { offsets.push(Buffer.byteLength(texto)); texto += `${i + 1} 0 obj\n${objeto}\nendobj\n`; });
  const xref = Buffer.byteLength(texto);
  texto += `xref\n0 4\n0000000000 65535 f \n${offsets.slice(1).map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(texto);
})();
const log = { error: jest.fn(), warn: jest.fn(), info: jest.fn() };
const copy = v => v === undefined ? undefined : structuredClone(v);
const ehData = v => Object.prototype.toString.call(v) === "[object Date]";
const sinal = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const empresa = (id, razao, cnpj) => ({ portalClientId: id, razao, cnpj, aliases: [id], pessoaAmbigua: false,
  contatos: [{ contatoId: `contato-${id}`, userId: "liz", nome: "Liz sintética", papelRbac: "CLIENT_ADMIN", statusRbac: "ACTIVE" }] });
const EMPRESAS = [empresa("klaus", "Klaus sintética", "11222333000181"), empresa("lente", "Lente sintética", "11444777000161"), empresa("alessandro", "Alessandro sintético", "19131243000197")];
const vinculo = empresas => ({ situacao: empresas.length > 1 ? "AMBIGUO" : empresas.length ? "VINCULADO" : "DESCONHECIDO", leitura: "ESTRITA", e164: TELEFONE, ambiguidades: empresas.length > 1 ? ["EMPRESA"] : [], empresas: copy(empresas) });

function casa(row, where) {
  if (where === undefined) return true;
  if (where === null || typeof where !== "object" || ehData(where)) return (row ?? null) === where || ehData(row) && ehData(where) && +row === +where;
  if (Object.hasOwn(where, "not")) return !casa(row, where.not);
  if (where.is) return row != null && casa(row, where.is);
  if (where.some) return (row || []).some(v => casa(v, where.some));
  if (where.none) return !(row || []).some(v => casa(v, where.none));
  if (where.in) return where.in.includes(row);
  if (where.notIn) return !where.notIn.includes(row);
  if (where.gt !== undefined) return row != null && row > where.gt;
  if (where.gte !== undefined) return row != null && row >= where.gte;
  if (where.lt !== undefined) return row != null && row < where.lt;
  if (where.lte !== undefined) return row != null && row <= where.lte;
  return Object.entries(where).every(([key, value]) => key === "OR" ? value.some(f => casa(row, f)) : key === "AND" ? value.every(f => casa(row, f)) : casa(row?.[key], value));
}

const conferirFixtureDas = guia => {
  if (guia.tipo !== 'SIMPLES' || guia.parcelamentoId || guia.parcelaId) return guia;
  const data = new Date('2026-07-01T10:00:00.001Z');
  Object.assign(guia, { updatedAt: data, reviewedAt: data, reviewedByUserId: 'contador-sintetico' });
  guia.extracted = { ...(guia.extracted || {}), conferenciaManualDas: { autorId: 'contador-sintetico',
    conferidaEm: data.toISOString(), revisao: revisaoConferenciaDas(guia), numeroDeclaracao: '' } };
  return guia;
};
function banco() {
  const rows = { companyMonthlyCircular: [], apuracaoSnapshot: [], conversaWhatsapp: [], mensagemWhatsapp: [], atendimentoResponsavelWhatsapp: [], resolucaoContextoWhatsapp: [], rascunhoEmissaoWhatsapp: [], acaoPendenteWhatsapp: [], turnoIaWhatsapp: [], encaminhamentoSuporte: [], solicitacaoComando: [], solicitacaoEvento: [], solicitacaoMensagem: [], eventoPushAtendimento: [], appSetting: [], guide: [], envioGuia: [], envioGuiaTentativa: [] };
  const hooks = {};
  let sequencia = 0;
  const defaults = name => name === "conversaWhatsapp" ? { portalClientId: null, atendimentoId: null, atendidaPor: null, atendidaDesde: null, excluidaEm: null, automacaoInvalidadaEm: null }
    : name === "atendimentoResponsavelWhatsapp" ? { canal: "principal", userId: null, versao: 1, portalClientId: null, conversaId: null, aguardandoSelecao: true, pedidoPendente: null, interacaoPendente: null, coletaPendenteConversaId: null, ultimaInteracaoEm: null, ultimaMensagemId: null, atendidaPor: null, atendidaDesde: null, automacaoInvalidadaEm: null, expiraEm: null }
      : name === "mensagemWhatsapp" ? { registradaEm: new Date(), respondidaPelaIaEm: null } : {};
  const atribuir = (row, data) => { for (const [key, value] of Object.entries(data)) if (value !== undefined) row[key] = value === Prisma.DbNull ? null : value?.increment != null ? (row[key] || 0) + value.increment : copy(value); return row; };
  const expandir = (name, row) => {
    if (!row) return null;
    if (name === "conversaWhatsapp") return { ...row, portalClient: EMPRESAS.find(e => e.portalClientId === row.portalClientId) ? { id: row.portalClientId, ...EMPRESAS.find(e => e.portalClientId === row.portalClientId) } : null };
    if (name === "mensagemWhatsapp" || name === "acaoPendenteWhatsapp") return { ...row, contexto: rows.resolucaoContextoWhatsapp.find(c => c.mensagemId === row.id) || null, conversa: rows.conversaWhatsapp.find(c => c.id === row.conversaId) || null };
    return row;
  };
  const client = { rows, hooks };
  // Emula somente o INSERT/UPDATE do mutex existente; guardas fiscais continuam reais.
  client.$queryRaw = jest.fn(async (sql, key) => {
    if (!sql.join('').includes('INSERT INTO "AppSetting"') || !key?.startsWith('fs12_coord_v1:')) throw Error('SQL não suportado pela fixture');
    let row=rows.appSetting.find(r=>r.key===key);
    if (!row) { row={id:`coord-${++sequencia}`,key,value:{v:1,revision:0}};rows.appSetting.push(row); }
    row.value.revision+=1;return [{value:copy(row.value)}];
  });
  for (const name of Object.keys(rows)) {
    const normalizarWhere = where => where?.canal_telefoneE164 || where?.sistemaId_chave || where?.solicitacaoId_mensagemId || where || {};
    const encontrar = where => rows[name].find(row => casa(expandir(name, row), normalizarWhere(where)));
    const criar = async data => {
      const row = atribuir({ id: `${name}-${++sequencia}`, ...defaults(name) }, data);
      if (name === "resolucaoContextoWhatsapp" && rows[name].some(v => v.mensagemId === row.mensagemId)) throw Object.assign(new Error("unique"), { code: "P2002" });
      if (rows[name].some(v => v.id === row.id)
        || name === 'appSetting' && rows[name].some(v => v.key === row.key)
        || name === 'envioGuia' && rows[name].some(v => v.guideId === row.guideId && v.canal === row.canal && v.destino === row.destino))
        throw Object.assign(new Error('unique'), { code: 'P2002' });
      rows[name].push(row);
      if (name === "mensagemWhatsapp") await hooks.afterCreateMessage?.(row);
      return copy(expandir(name, row));
    };
    client[name] = {
      findUnique: jest.fn(async ({ where }) => copy(expandir(name, encontrar(where)))),
      findFirst: jest.fn(async ({ where = {}, orderBy }) => {
        const lista = rows[name].filter(row => casa(expandir(name, row), where));
        for (const ordem of (Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : []).slice().reverse()) {
          const [campo, direcao] = Object.entries(ordem)[0];
          lista.sort((a, b) => (a[campo] < b[campo] ? -1 : a[campo] > b[campo] ? 1 : 0) * (direcao === 'desc' ? -1 : 1));
        }
        return copy(expandir(name, lista[0]));
      }),
      findMany: jest.fn(async ({ where = {} } = {}) => rows[name].filter(row => casa(expandir(name, row), where)).map(row => copy(expandir(name, row)))),
      create: jest.fn(async ({ data }) => criar(data)),
      upsert: jest.fn(async ({ where, create, update }) => { const row = encontrar(where); return row ? copy(expandir(name, atribuir(row, update))) : criar(create); }),
      update: jest.fn(async ({ where, data }) => { const row = encontrar(where); if (!row) throw new Error(`ausente:${name}`); return copy(expandir(name, atribuir(row, data))); }),
      updateMany: jest.fn(async ({ where, data }) => { const matches = rows[name].filter(row => casa(expandir(name, row), where)); matches.forEach(row => atribuir(row, data)); return { count: matches.length }; }),
    };
  }
  client.$transaction = jest.fn(async fn => {
    const antes = copy(rows);
    // Prisma fornece um cliente transacional distinto, sem abertura de transação aninhada.
    const tx = { ...client };
    delete tx.$transaction;
    try { return await fn(tx); }
    catch (err) { for (const name of Object.keys(rows)) rows[name] = antes[name]; throw err; }
  });
  return client;
}

test('dublê transacional separa cliente e preserva rollback dos registros', async () => {
  const client = banco();
  await client.guide.create({ data: { id: 'guia-fixture', status: 'PROCESSED' } });
  const antes = copy(client.rows);
  await expect(client.$transaction(async tx => {
    expect(tx).not.toBe(client);
    expect(tx.$transaction).toBeUndefined();
    await tx.guide.updateMany({ where: { id: 'guia-fixture' }, data: { status: 'ALTERADA' } });
    await tx.appSetting.create({ data: { key: 'auditoria-fixture', value: { status: 'reservado' } } });
    throw new Error('falha-transacao-fixture');
  })).rejects.toThrow('falha-transacao-fixture');
  expect(client.rows).toEqual(antes);
});

async function fixture() {
  const client = banco();
  let empresas = copy(EMPRESAS);
  let contador = 0;
  const resolverVinculo = jest.fn(async () => vinculo(empresas));
  const cloud = { enviarLista: jest.fn(async () => ({ wamid: `lista-${++contador}` })), enviarTexto: jest.fn(async () => ({ wamid: `texto-${++contador}` })) };
  const neutral = await client.conversaWhatsapp.create({ data: { id: "neutra", chaveEscopo: `sem-empresa:${TELEFONE}`, telefoneE164: TELEFONE, escopoVerificado: false } });
  const novo = async (corpo, { tipo = "text", interacao = null, agora = new Date(), id = `entrada-${++contador}`, respostaAProviderMessageId = null } = {}) => {
    const mensagem = await client.mensagemWhatsapp.create({ data: { id, conversaId: neutral.id, tipo, direcao: "in", corpo, registradaEm: agora, ocorridaEmProvedor: agora, providerMessageId: `wamid-${id}`, respostaAProviderMessageId } });
    const conversa = await client.conversaWhatsapp.findUnique({ where: { id: neutral.id } });
    return { registro: { conversa, mensagem, vinculo: vinculo(empresas), duplicada: false }, item: { tipo, corpo, interacao }, agora };
  };
  const processar = jest.fn(async (registro, item) => ({ processado: true, empresa: registro.conversa.portalClientId, texto: item.corpo }));
  const rodar = (entrada, over = {}) => atenderContextoResponsavel({ ...entrada, client, cloud, resolverVinculo, processar, flag: true, piloto: EMPRESAS.map(e => e.portalClientId), telefonesPiloto: [], conferirJanela: async () => ({ situacao: "ABERTA" }), log, ...over });
  const atendimento = () => client.rows.atendimentoResponsavelWhatsapp[0];
  const botao = companyId => cloud.enviarLista.mock.calls.at(-1)[0].linhas.find(l => l.id.endsWith(`.${companyId}`)).id;
  const selecionar = async (texto = "emitir nota", company = "klaus") => {
    await rodar(await novo(texto));
    jest.setSystemTime(new Date(Date.now() + 1000));
    const entrada = await novo(company, { tipo: "interactive", interacao: { id: botao(company) } });
    await rodar(entrada); return entrada;
  };
  return { client, resolverVinculo, cloud, novo, rodar, processar, atendimento, botao, selecionar, setEmpresas: value => { empresas = copy(value); } };
}

beforeEach(() => { jest.useFakeTimers({ now: AGORA, doNotFake: ["nextTick", "queueMicrotask", "setImmediate"] }); jest.clearAllMocks(); __limparLeases(); });

test('contador troca a empresa pelos contatos sem conceder conta do portal ou enviar mensagem', async () => {
  const f = await fixture();
  f.setEmpresas(EMPRESAS.slice(0, 2).map(e => ({ ...e, contatos: e.contatos.map(c => ({ ...c, userId: null, papelRbac: null, statusRbac: null })) })));
  const { registro } = await f.novo('oi');
  const resultado = await selecionarEmpresaDoEscritorio({ conversa: registro.conversa, portalClientId: 'lente', client: f.client, resolverVinculo: f.resolverVinculo });
  expect(resultado.conversa.portalClientId).toBe('lente');
  expect(resultado.atendimento.userId).toBeNull();
  expect(f.client.rows.conversaWhatsapp.filter(c => c.portalClientId).map(c => c.portalClientId).sort()).toEqual(['klaus', 'lente']);
  expect(f.cloud.enviarTexto).not.toHaveBeenCalled();
  expect(f.processar).not.toHaveBeenCalled();
});

test('troca do escritório continua recusando empresa que não cadastrou o número', async () => {
  const f = await fixture(); const { registro } = await f.novo('oi');
  await expect(selecionarEmpresaDoEscritorio({ conversa: registro.conversa, portalClientId: 'fora', client: f.client, resolverVinculo: f.resolverVinculo })).rejects.toMatchObject({ codigo: 'EMPRESA_NAO_E_CANDIDATA' });
  expect(f.client.rows.atendimentoResponsavelWhatsapp).toHaveLength(0);
});
afterEach(() => { jest.useRealTimers(); __limparLeases(); });

async function fixtureComMenu(permissoesAssistente = ['GUIAS'], guias = [{ guideId: 'guia-sintetica', tipo: 'DAS', competencia: '2026-08', valorFormatado: 'R$ 100,00', vencimento: '20/09/2026' }], textoLivreDisponivel = true) {
  const f = await fixture();
  f.client.contatoWhatsapp = { findMany: jest.fn(async () => [{ id: 'contato', nome: 'Responsável', userId: 'liz', permissoesAssistente }]) };
  f.client.user = { findUnique: jest.fn(async ({ where }) => ({ id: where.id, status: 'active' })) };
  f.client.companyClientUser = { findUnique: jest.fn(async () => ({ role: 'OWNER', status: 'ACTIVE' })) };
  f.client.portalClient = { findUnique: jest.fn(async ({ where }) => {
    const encontrada = EMPRESAS.find(e => e.portalClientId === where.id);
    return encontrada ? { id: encontrada.portalClientId, razao: encontrada.razao, cnpj: encontrada.cnpj } : null;
  }) };
  let mensagens = 0;
  f.cloud.enviarBotoes = jest.fn(async () => ({ wamid: `botoes-${++mensagens}` }));
  f.cloud.enviarDocumento = jest.fn(async () => ({ wamid: `documento-${++mensagens}` }));
  const executar = jest.fn(async (nome, input, ctx) => {
    if (nome === 'enviar_pdf_da_guia') {
      const conteudo = PDF_GUIA;
      let guia = await f.client.guide.findUnique({ where: { id: input.guideId } });
      if (!guia) guia = await f.client.guide.create({ data: { id: input.guideId, portalClientId: ctx.sessao.portalClientId, tipo: guias.find(g => g.guideId === input.guideId)?.tipoCodigo || 'SIMPLES',
        source: 'LOCAL', competencia: '2026-08', vencimento: '2026-09-20', valor: 100, status: 'PROCESSED', liberadaCliente: true,
        pdfBytes: conteudo, hash: createHash('sha256').update(conteudo).digest('hex') } });
      conferirFixtureDas(guia);
      await f.client.guide.update({where:{id:guia.id},data:{updatedAt:guia.updatedAt,reviewedAt:guia.reviewedAt,reviewedByUserId:guia.reviewedByUserId,extracted:guia.extracted}});
      await ctx.enviarDocumento({ conteudo, guideId: guia.id, revisaoDocumento: revisaoDocumentoGuia(guia),
        nomeArquivo: `${input.guideId}.pdf`, legenda: `Aqui está sua guia ${input.guideId}.` }); return { ok: true, enviado: true };
    }
    if (nome === 'consultar_faturamento') return { ok: true, ...input, quantidade: 25, semValor: 0, totalFormatado: 'R$ 12.500,00' };
    return { ok: true, guias, proximaPagina: null };
  });
  const coleta = jest.fn(async () => ({ tratado: false }));
  f.processar.mockImplementation((registro, item, lease) => responderMenuWhatsapp({ registro, texto: item.corpo, interacao: item.interacao,
    agora: new Date(), client: f.client, cloud: f.cloud, executar, coleta, textoLivreDisponivel, resolverVinculo: f.resolverVinculo,
    conferirJanela: async () => ({ situacao: 'ABERTA' }), logger: log, ...lease }));
  const clicar = async (opcao) => {
    jest.setSystemTime(new Date(Date.now() + 1000));
    const entrada = await f.novo(opcao.titulo, { tipo: 'interactive', interacao: { id: opcao.id } });
    return { entrada, resultado: await f.rodar(entrada) };
  };
  const guia = () => f.cloud.enviarLista.mock.calls.at(-1)[0].linhas.find(o => o.titulo === 'Guias em aberto');
  return { ...f, executar, coleta, clicar, guia };
}

test.each(['Sim', 'OK', 'Obrigada!'])('resposta %s antes da seleção abre menu sem encaminhar quando GPT não está disponível', async texto => {
  const f = await fixtureComMenu(['GUIAS'], [], false);
  await f.selecionar(texto, 'lente');
  expect(f.processar.mock.calls.at(-1)[1].corpo).toBe('menu');
  expect(f.cloud.enviarLista.mock.calls.at(-1)[0].linhas.some(o => o.titulo === 'Guias em aberto')).toBe(true);
  expect(f.atendimento().atendidaDesde).toBeNull();
  expect(f.cloud.enviarTexto.mock.calls.some(([a]) => /Encaminhei/.test(a.texto))).toBe(false);
  expect(f.executar).not.toHaveBeenCalled();
});

const GUIAS_DA_JORNADA = [
  { guideId: 'guia-simples', tipo: 'Simples Nacional', tipoCodigo: 'SIMPLES', competencia: '2026-08', valorFormatado: 'R$ 740,00', vencimento: '21/09/2026' },
  { guideId: 'guia-inss', tipo: 'INSS', tipoCodigo: 'INSS', competencia: '2026-08', valorFormatado: 'R$ 180,00', vencimento: '20/09/2026' },
];

test('Menu real recupera encaminhamento manual após rollback do aviso sem perder demanda ou mover entrada', async () => {
  const f = await fixtureComMenu();
  await f.selecionar('menu', 'lente');
  const id = 'altan.payment.recalculate.11111111-1111-4111-8111-111111111111';
  const guia = await f.client.guide.create({ data: { id: 'guia-manual', portalClientId: 'lente', tipo: 'INSS', source: 'MANUAL',
    competencia: '2026-08', vencimento: '2026-09-01', hash: 'pdf-manual', status: 'PROCESSED', liberadaCliente: true, valor: 100 } });
  await f.client.appSetting.create({ data: { key: id, value: { companyId: 'lente', guideId: guia.id, competencia: guia.competencia,
    hash: guia.hash, versaoPagamento: versaoPagamentoGuia(guia), contatoId: 'contato', telefone: TELEFONE, expiraEm: '2026-10-01' } } });
  f.client.contatoWhatsapp.findFirst = jest.fn(async () => ({ id: 'contato' }));
  f.client.feriado = { findMany: jest.fn(async () => []) };
  f.client.eventoPushAtendimento.create.mockRejectedValueOnce(Error('persistência do aviso recusada'));
  const pedir = async () => { jest.setSystemTime(new Date(Date.now() + 1000)); const entrada = await f.novo('Atualizar guia', { tipo: 'interactive', interacao: { id } }); return { entrada, resultado: await f.rodar(entrada) }; };
  expect((await pedir()).resultado).toMatchObject({ pendente: true });
  expect(f.client.rows.encaminhamentoSuporte).toHaveLength(0);
  expect(f.client.rows.eventoPushAtendimento).toHaveLength(0);
  expect(f.atendimento().atendidaDesde).toBeNull();
  expect(f.client.rows.appSetting.filter(r => r.key.startsWith('recalculo_whatsapp:'))).toHaveLength(0);
  const { entrada, resultado } = await pedir();
  expect(resultado).toMatchObject({ encaminhado: true });
  expect(f.client.rows.encaminhamentoSuporte).toHaveLength(1);
  expect(f.client.rows.eventoPushAtendimento).toHaveLength(1);
  expect(f.client.rows.appSetting.find(r => r.key.startsWith('recalculo_whatsapp:')).value).toMatchObject({ status: 'ENCAMINHADO_CONTADOR', suporteId: f.client.rows.encaminhamentoSuporte[0].id, versaoPagamento: versaoPagamentoGuia(guia) });
  expect(f.atendimento().atendidaDesde).not.toBeNull();
  expect(f.client.rows.mensagemWhatsapp.find(m => m.id === entrada.registro.mensagem.id).conversaId).toBe('neutra');
  await expect(f.rodar(entrada)).rejects.toMatchObject({ codigo: 'CONTEXTO_ALTERADO' });
  expect(f.client.rows.encaminhamentoSuporte).toHaveLength(1);
  expect(f.client.rows.eventoPushAtendimento).toHaveLength(1);
});
const dizerNaJornada = async (f, texto) => { jest.setSystemTime(new Date(Date.now() + 1000)); const e = await f.novo(texto); await f.rodar(e); return e; };

it.each(['2', 'a segunda', 'INSS'])('cliente escolhe a guia por %s e recebe o PDF sem IA nem campos técnicos', async escolha => {
  const f = await fixtureComMenu(['GUIAS'], GUIAS_DA_JORNADA);
  await f.selecionar('me manda a guia', 'lente');
  const menu = f.cloud.enviarBotoes.mock.calls.at(-1)[0];
  expect(menu.texto).toContain('R$ 740,00'); expect(menu.texto).toContain('21/09/2026');
  expect(menu.texto).not.toMatch(/competência|escreva o tipo/i);
  const entrada = await dizerNaJornada(f, escolha);
  expect(f.executar).toHaveBeenLastCalledWith('enviar_pdf_da_guia', { guideId: 'guia-inss' }, expect.objectContaining({ sessao: expect.objectContaining({ portalClientId: 'lente' }) }));
  expect(f.cloud.enviarDocumento).toHaveBeenCalledTimes(1);
  await f.rodar(entrada);
  expect(f.cloud.enviarDocumento).toHaveBeenCalledTimes(1);
  expect(f.client.rows.envioGuiaTentativa).toHaveLength(1);
  const tentativa = f.client.rows.envioGuiaTentativa[0];
  expect(tentativa.snapshot).toMatchObject({ guideId: 'guia-inss', portalClientId: 'lente', conversaId: f.atendimento().conversaId,
    revisaoDocumento: revisaoDocumentoGuia(f.client.rows.guide[0]) });
  expect(f.client.rows.mensagemWhatsapp.filter(m => m.envioGuiaTentativaId === tentativa.id)).toHaveLength(1);
  expect(f.client.rows.mensagemWhatsapp.find(m => m.id === entrada.registro.mensagem.id).conversaId).toBe('neutra');
});

it.each(['expirada', 'versao', 'acesso'])('contexto %s após preparar PDF impede transporte e preserva entrada neutra', async mudanca => {
  const f = await fixtureComMenu(['GUIAS'], GUIAS_DA_JORNADA);
  await f.selecionar('me manda a guia', 'lente');
  f.client.hooks.afterCreateMessage = async m => {
    if (!m.envioGuiaTentativaId) return;
    if (mudanca === 'expirada') f.atendimento().expiraEm = new Date(0);
    else if (mudanca === 'versao') f.atendimento().versao += 1;
    else f.setEmpresas([]);
  };
  jest.setSystemTime(new Date(Date.now() + 1000));
  const entrada = await f.novo('INSS');
  await expect(f.rodar(entrada)).rejects.toMatchObject({ codigo: mudanca === 'acesso' ? 'ACESSO_REVOGADO' : 'CONTEXTO_ALTERADO' });
  expect(f.cloud.enviarDocumento).not.toHaveBeenCalled();
  expect(f.client.rows.envioGuiaTentativa).toHaveLength(1);
  expect(f.client.rows.mensagemWhatsapp.find(m => m.id === entrada.registro.mensagem.id).conversaId).toBe('neutra');
});

it('toque na guia usa a opção oferecida e menu antigo não troca a escolha', async () => {
  const f = await fixtureComMenu(['GUIAS'], GUIAS_DA_JORNADA);
  await f.selecionar('guias do mês', 'lente');
  const antigo = f.cloud.enviarBotoes.mock.calls.at(-1)[0].botoes[1];
  await dizerNaJornada(f, 'guias do mês');
  const atual = f.cloud.enviarBotoes.mock.calls.at(-1)[0].botoes[0];
  await f.clicar(antigo);
  expect(f.cloud.enviarDocumento).not.toHaveBeenCalled();
  expect(f.cloud.enviarTexto.mock.calls.at(-1)[0].texto).toMatch(/lista.*anterior/);
  // A resposta ao menu vencido invalida a lista; o cliente pede uma lista atual.
  await dizerNaJornada(f, 'guias do mês');
  await f.clicar(f.cloud.enviarBotoes.mock.calls.at(-1)[0].botoes[0]);
  expect(f.cloud.enviarDocumento).toHaveBeenCalledTimes(1);
  expect(f.cloud.enviarDocumento.mock.calls[0][0].nomeArquivo).toBe('guia-simples.pdf');
  expect(atual.id).not.toBe(antigo.id);
});

it('todas envia os PDFs da lista uma vez, mesmo com reentrega do pedido', async () => {
  const f = await fixtureComMenu(['GUIAS'], GUIAS_DA_JORNADA);
  await f.selecionar('guias do mês', 'lente');
  const entrada = await dizerNaJornada(f, 'todas');
  expect(f.cloud.enviarDocumento).toHaveBeenCalledTimes(2);
  await f.rodar(entrada);
  expect(f.cloud.enviarDocumento).toHaveBeenCalledTimes(2);
});

it('faturamemto → mês passado → agosto → texto livre consulta o período sem repetir seletor', async () => {
  const f = await fixtureComMenu(['NOTAS_DANFSE']);
  await f.selecionar('menu', 'lente');
  await dizerNaJornada(f, 'Quero saber meu faturamemto');
  expect(f.cloud.enviarBotoes.mock.calls.at(-1)[0].texto).toContain('Qual mês');
  expect(f.executar).not.toHaveBeenCalled();
  await f.clicar(f.cloud.enviarBotoes.mock.calls.at(-1)[0].botoes[1]);
  expect(f.executar).toHaveBeenLastCalledWith('consultar_faturamento', { inicio: '2026-08', fim: '2026-08' }, expect.objectContaining({ sessao: expect.objectContaining({ portalClientId: 'lente' }) }));
  expect(f.cloud.enviarTexto.mock.calls.at(-1)[0].texto).toMatch(/agosto de 2026.*R\$ 12.500,00/);
  await dizerNaJornada(f, 'e julho?');
  expect(f.executar).toHaveBeenLastCalledWith('consultar_faturamento', { inicio: '2026-07', fim: '2026-07' }, expect.anything());
  const chamadas = f.executar.mock.calls.length;
  await dizerNaJornada(f, 'obrigado, tenho outra dúvida');
  expect(f.executar).toHaveBeenCalledTimes(chamadas);
  expect(f.cloud.enviarLista.mock.calls.filter(([menu]) => menu.tituloSecao === 'Empresas')).toHaveLength(1);
});

it('faturamento exige permissão de leitura de notas', async () => {
  const f = await fixtureComMenu(['GUIAS']);
  await f.selecionar('menu', 'lente');
  await dizerNaJornada(f, 'qual meu faturamento desse mês?');
  expect(f.executar).not.toHaveBeenCalled();
  expect(f.cloud.enviarTexto.mock.calls.at(-1)[0].texto).toMatch(/acesso ao faturamento/);
});

it('pedido explícito de faturamento da Lente deixa a Klaus e consulta a empresa indicada', async () => {
  const f = await fixtureComMenu(['NOTAS_DANFSE']);
  await f.selecionar('menu', 'klaus');
  await dizerNaJornada(f, 'faturamento da Lente em agosto');
  expect(f.executar).toHaveBeenLastCalledWith('consultar_faturamento', { inicio: '2026-08', fim: '2026-08' }, expect.objectContaining({ sessao: expect.objectContaining({ portalClientId: 'lente' }) }));
});

it('período inteiro soma os meses pedidos e uma pergunta livre sai da coleta de período', async () => {
  const f = await fixtureComMenu(['NOTAS_DANFSE']);
  await f.selecionar('faturamento de janeiro a agosto de 2026', 'lente');
  expect(f.executar).toHaveBeenLastCalledWith('consultar_faturamento', { inicio: '2026-01', fim: '2026-08' }, expect.anything());
  await dizerNaJornada(f, 'faturamento');
  const chamadas = f.executar.mock.calls.length, saidas = f.cloud.enviarBotoes.mock.calls.length;
  await dizerNaJornada(f, 'o que é faturamento?');
  expect(f.executar).toHaveBeenCalledTimes(chamadas);
  expect(f.cloud.enviarBotoes).toHaveBeenCalledTimes(saidas);
});

it.each([
  [{ quantidade: 0, semValor: 0 }, /não confirma que a empresa ficou sem faturamento/],
  [{ quantidade: 5, semValor: 1 }, /faltam valores em 1/],
])('faturamento com registros insuficientes não inventa total: %j', async (dados, mensagem) => {
  const f = await fixtureComMenu(['NOTAS_DANFSE']);
  f.executar.mockImplementation(async (_nome, input) => ({ ok: true, ...input, ...dados }));
  await f.selecionar('faturamento de agosto', 'lente');
  expect(f.cloud.enviarTexto.mock.calls.at(-1)[0].texto).toMatch(mensagem);
  expect(f.cloud.enviarTexto.mock.calls.at(-1)[0].texto).not.toMatch(/R\$|undefined/);
});

it('guia não liberada pede conferência sem afirmar que não há imposto a pagar', async () => {
  const f = await fixtureComMenu(['GUIAS'], []);
  await f.selecionar('me manda a guia', 'lente');
  expect(f.cloud.enviarDocumento).not.toHaveBeenCalled();
  expect(f.cloud.enviarTexto.mock.calls.at(-1)[0].texto).toMatch(/falta liberar algum arquivo/);
});

it('guia histórica filtrada por INSS é localizada além da primeira página', async () => {
  const f = await fixtureComMenu(['GUIAS']);
  const original = f.executar.getMockImplementation();
  f.executar.mockImplementation(async (nome, input, ctx) => nome === 'listar_guias'
    ? { ok: true, guias: [GUIAS_DA_JORNADA[input.pagina === 2 ? 1 : 0]], proximaPagina: input.pagina === 2 ? null : 2 }
    : original(nome, input, ctx));
  await f.selecionar('guia do INSS de agosto', 'lente');
  expect(f.executar).toHaveBeenCalledWith('listar_guias', { competencia: '2026-08', pagina: 2 }, expect.anything());
  expect(f.cloud.enviarDocumento.mock.calls.at(-1)[0].nomeArquivo).toBe('guia-inss.pdf');
});

it('paginação mantém o número vinculado à página mostrada', async () => {
  const guias = Array.from({ length: 12 }, (_, i) => ({ ...GUIAS_DA_JORNADA[0], guideId: `guia-${i}`, tipo: `Parcela ${i + 1}` }));
  const f = await fixtureComMenu(['GUIAS'], guias);
  await f.selecionar('guias do mês', 'lente');
  const primeira = f.cloud.enviarLista.mock.calls.at(-1)[0];
  expect(primeira.linhas).toHaveLength(10);
  expect(primeira.texto.length).toBeLessThanOrEqual(1024);
  await dizerNaJornada(f, 'mais');
  await dizerNaJornada(f, '1');
  expect(f.cloud.enviarDocumento.mock.calls.at(-1)[0].nomeArquivo).toBe('guia-8.pdf');
});

it('envio de todas informa falha parcial sem afirmar que enviou PDF indisponível', async () => {
  const f = await fixtureComMenu(['GUIAS'], GUIAS_DA_JORNADA);
  const original = f.executar.getMockImplementation();
  f.executar.mockImplementation(async (nome, input, ctx) => nome === 'enviar_pdf_da_guia' && input.guideId === 'guia-inss'
    ? { ok: false, mensagem: 'O arquivo desta guia não está disponível.' } : original(nome, input, ctx));
  await f.selecionar('guias do mês', 'lente');
  const entrada = await dizerNaJornada(f, 'todas');
  expect(f.cloud.enviarDocumento).toHaveBeenCalledTimes(1);
  expect(f.cloud.enviarTexto.mock.calls.at(-1)[0].texto).toMatch(/Consegui enviar 1 de 2/);
  await f.rodar(entrada);
  expect(f.cloud.enviarDocumento).toHaveBeenCalledTimes(1);
});

it('botão de guia da empresa anterior não envia arquivo depois da troca', async () => {
  const f = await fixtureComMenu(['GUIAS'], GUIAS_DA_JORNADA);
  await f.selecionar('guias do mês', 'lente');
  const botao = f.cloud.enviarBotoes.mock.calls.at(-1)[0].botoes[0];
  await dizerNaJornada(f, 'trocar para Klaus');
  await f.clicar(botao);
  expect(f.cloud.enviarDocumento).not.toHaveBeenCalled();
  expect(f.atendimento().portalClientId).toBe('klaus');
});

it('reações não iniciam atendimento nem invalidam a lista que já foi mostrada', async () => {
  const f = await fixtureComMenu();
  await f.rodar(await f.novo('', { tipo: 'reaction' }));
  expect(f.atendimento()).toBeUndefined();
  await f.rodar(await f.novo('oi'));
  const antes = copy(f.atendimento());
  const opcao = f.cloud.enviarLista.mock.calls[0][0].linhas.find(o => o.id.endsWith('.lente'));
  await f.rodar(await f.novo('', { tipo: 'reaction' }));
  await f.rodar(await f.novo('', { tipo: 'reaction' }));
  expect(f.atendimento()).toEqual(antes);
  await f.clicar(opcao);
  expect(f.atendimento().portalClientId).toBe('lente');
  expect(f.cloud.enviarLista.mock.calls.filter(([menu]) => menu.tituloSecao === 'Empresas')).toHaveLength(1);
  expect(f.guia().id).toContain('altan.ctx.v1:');
});

it.each(['20/09/2026', '20/08/2026', '20/10/2026'])('menu → Guias em aberto inclui vencimento %s só da empresa escolhida, sem novo seletor nem repetição', async vencimento => {
  const f = await fixtureComMenu(['GUIAS'], [{ guideId: 'guia-sintetica', tipo: 'DAS', competencia: '2026-08', valorFormatado: 'R$ 100,00', vencimento }]);
  await f.selecionar('menu', 'lente');
  const versao = f.atendimento().versao;
  const { entrada, resultado } = await f.clicar(f.guia());
  expect(resultado).toMatchObject({ tratado: true, acao: 'GUIAS_MES' });
  expect(f.executar).toHaveBeenCalledWith('quanto_devo', {}, expect.objectContaining({ sessao: expect.objectContaining({ portalClientId: 'lente' }), conversa: expect.objectContaining({ portalClientId: 'lente' }) }));
  expect(f.cloud.enviarDocumento).toHaveBeenLastCalledWith(expect.objectContaining({ legenda: expect.stringMatching(/Empresa: Lente[\s\S]*Aqui está sua guia/) }));
  expect(f.cloud.enviarLista.mock.calls.filter(([menu]) => menu.tituloSecao === 'Empresas')).toHaveLength(1);
  expect(f.atendimento()).toMatchObject({ portalClientId: 'lente', versao, aguardandoSelecao: false });
  await f.rodar(entrada);
  expect(f.executar).toHaveBeenCalledTimes(2);
});

it('texto livre Guias do mês continua na empresa e esclarecimentos não abrem outro seletor', async () => {
  const f = await fixtureComMenu();
  await f.selecionar('menu', 'lente');
  await f.rodar(await f.novo('Guias do mês'));
  expect(f.executar).toHaveBeenCalledTimes(2);
  await f.rodar(await f.novo('esse valor é referente a qual período?'));
  expect(f.processar).toHaveBeenLastCalledWith(expect.objectContaining({ conversa: expect.objectContaining({ portalClientId: 'lente' }) }), expect.objectContaining({ corpo: 'esse valor é referente a qual período?' }), expect.anything());
  expect(f.cloud.enviarLista.mock.calls.filter(([menu]) => menu.tituloSecao === 'Empresas')).toHaveLength(1);
});

it.each(['trocar', 'mudar de empresa', 'trocar de empresa', 'pode mudar a empresa?', 'outra empresa, por favor.'])(
  '%s abre a lista e continua no menu e nas guias da nova empresa', async texto => {
    const f = await fixtureComMenu();
    await f.selecionar('menu', 'lente');
    await f.rodar(await f.novo(texto));
    expect(f.atendimento()).toMatchObject({ portalClientId: null, aguardandoSelecao: true, pedidoPendente: null });
    expect(f.executar).not.toHaveBeenCalled();
    const opcao = f.cloud.enviarLista.mock.calls.at(-1)[0].linhas.find(o => o.id.endsWith('.klaus'));
    await f.clicar(opcao);
    expect(f.atendimento()).toMatchObject({ portalClientId: 'klaus', aguardandoSelecao: false });
    await f.clicar(f.guia());
    expect(f.executar).toHaveBeenCalledTimes(2);
    expect(f.executar).toHaveBeenCalledWith('quanto_devo', {}, expect.objectContaining({ sessao: expect.objectContaining({ portalClientId: 'klaus' }) }));
  });

it('pedido de troca por texto pausa o rascunho e cancela o código antes de escolher outra empresa', async () => {
  const f = await fixtureComMenu();
  await f.selecionar('menu', 'lente');
  const conversaId = f.atendimento().conversaId;
  await f.client.rascunhoEmissaoWhatsapp.create({ data: { id: 'draft', conversaId, versao: 3,
    expiraEm: new Date(+AGORA + 86400000), estado: { status: 'REVISAO', dados: { valor: 150 }, codigo: 'A7K2' } } });
  await f.client.acaoPendenteWhatsapp.create({ data: { id: 'acao', conversaId, atendimentoId: f.atendimento().id, status: 'pendente' } });
  await f.rodar(await f.novo('gostaria de mudar de empresa, por favor'));
  expect(f.client.rows.rascunhoEmissaoWhatsapp[0]).toMatchObject({ conversaId, estado: { status: 'PAUSADO', dados: { valor: 150 } } });
  expect(f.client.rows.rascunhoEmissaoWhatsapp[0].estado.codigo).toBeUndefined();
  expect(f.client.rows.acaoPendenteWhatsapp[0].status).toBe('cancelada');
  expect(f.executar).not.toHaveBeenCalled();
  expect(f.atendimento()).toMatchObject({ aguardandoSelecao: true, pedidoPendente: null });
  await f.clicar(f.cloud.enviarLista.mock.calls.at(-1)[0].linhas.find(o => o.id.endsWith('.klaus')));
  expect(f.atendimento().portalClientId).toBe('klaus');
  expect(f.client.rows.rascunhoEmissaoWhatsapp[0].conversaId).toBe(conversaId);
});

it('menu antigo após trocar empresa mostra o menu atual e não consulta a empresa errada', async () => {
  const f = await fixtureComMenu();
  await f.selecionar('menu', 'lente');
  const antigo = f.guia();
  await f.rodar(await f.novo('trocar para a Klaus'));
  const antes = copy(f.atendimento());
  await f.clicar(antigo);
  expect(f.executar).not.toHaveBeenCalled();
  expect(f.atendimento()).toMatchObject({ portalClientId: 'klaus', versao: antes.versao });
  expect(f.cloud.enviarLista.mock.calls.at(-1)[0].texto).toMatch(/seleção anterior/);
  await f.clicar(f.guia());
  expect(f.executar).toHaveBeenCalledWith('quanto_devo', {}, expect.objectContaining({ sessao: expect.objectContaining({ portalClientId: 'klaus' }) }));
});

it('menu antigo só atualiza as opções e preserva o rascunho e a ação da empresa atual', async () => {
  const f = await fixtureComMenu(['GUIAS', 'EMISSAO_NFSE']);
  await f.selecionar('menu', 'lente');
  const antigo = f.guia();
  await f.rodar(await f.novo('trocar para a Klaus'));
  const conversaId = f.atendimento().conversaId;
  await f.client.rascunhoEmissaoWhatsapp.create({ data: { id: 'draft', conversaId, versao: 3,
    expiraEm: new Date(+AGORA + 86400000), estado: { status: 'REVISAO', dados: { valor: 150 }, codigo: 'A7K2' } } });
  await f.client.acaoPendenteWhatsapp.create({ data: { id: 'acao', conversaId, atendimentoId: f.atendimento().id, status: 'pendente' } });
  const rascunhos = copy(f.client.rows.rascunhoEmissaoWhatsapp);
  const acoes = copy(f.client.rows.acaoPendenteWhatsapp);
  f.coleta.mockClear();
  await f.clicar(antigo);
  expect(f.coleta).not.toHaveBeenCalled();
  expect(f.executar).not.toHaveBeenCalled();
  expect(f.client.rows.rascunhoEmissaoWhatsapp).toEqual(rascunhos);
  expect(f.client.rows.acaoPendenteWhatsapp).toEqual(acoes);
  expect(f.cloud.enviarLista.mock.calls.at(-1)[0].texto).toMatch(/seleção anterior/);
});

it('repetir a pergunta com a mesma lista não invalida o primeiro botão', async () => {
  const f = await fixtureComMenu();
  await f.rodar(await f.novo('oi'));
  const opcao = f.cloud.enviarLista.mock.calls[0][0].linhas[0];
  const versao = f.atendimento().versao;
  await f.rodar(await f.novo('não entendi'));
  expect(f.atendimento().versao).toBe(versao);
  await f.clicar(opcao);
  expect(f.atendimento().aguardandoSelecao).toBe(false);
});

it("retoma pedido com campos após botão e preserva mensagem original interativa", async () => {
  const f = await fixture(), pedido = "emitir nota\nvalor: 150,00\nserviço: Consulta";
  const entrada = await f.selecionar(pedido);
  const [registro, item] = f.processar.mock.calls.at(-1);
  expect(registro.conversa.portalClientId).toBe("klaus"); expect(registro.mensagem).toMatchObject({ corpo: pedido, tipo: "text" });
  expect(item).toMatchObject({ corpo: pedido, tipo: "text", interacao: null });
  expect(f.client.rows.mensagemWhatsapp.find(m => m.id === entrada.registro.mensagem.id)).toMatchObject({ conversaId: "neutra", corpo: "klaus", tipo: "interactive" });
  const resolvida = await carregarMensagemResolvida({ conversa: registro.conversa, mensagemId: registro.mensagem.id, client: f.client });
  expect(resolvida.mensagem).toMatchObject({ corpo: pedido, tipo: "text", conversaId: registro.conversa.id });
});

it("restaura a função original quando primeiro clique precede seleção empresarial", async () => {
  const f = await fixture(), original = { id: "altan.client.nfse.issue.v1" };
  await f.rodar(await f.novo("Emitir NFS-e", { tipo: "interactive", interacao: original }));
  jest.setSystemTime(new Date(Date.now() + 1000));
  await f.rodar(await f.novo("Klaus", { tipo: "interactive", interacao: { id: f.botao("klaus") } }));
  expect(f.processar.mock.calls.at(-1)[1]).toMatchObject({ tipo: "interactive", interacao: original });
});

it.each(["emitir pela Klaus para a Lente", "emitir uma nota pela Klaus para a Lente"])("fixa emissora e intenção guiada em %s", async texto => {
  const f = await fixture();
  await f.rodar(await f.novo(texto));
  const [registro, item] = f.processar.mock.calls.at(-1);
  expect(registro.conversa.portalClientId).toBe("klaus");
  expect(registro.contexto.resultado.acaoOperacao).toBe("EMISSAO");
  expect(item.corpo).toContain("para a Lente");
  expect(item.corpo).not.toContain("pela Klaus");
});

it.each([false, true])("mantém o lease até processar terminar, inclusive rejeição=%s", async rejeita => {
  const f = await fixture(); await f.selecionar();
  jest.setSystemTime(new Date(Date.now() + 1000));
  const entrou = sinal(), terminar = sinal();
  const trabalho = jest.fn(async (_r, _i, lease) => { await lease.conferirLease(); entrou.resolve(); await terminar.promise; await lease.conferirLease(); if (rejeita) throw new Error("falha controlada"); return { ok: true }; });
  const entrada = await f.novo("continuar");
  const p = f.rodar(entrada, { processar: trabalho });
  const observada = p.then(value => ({ value }), error => ({ error }));
  await entrou.promise;
  const liberacoes = liberarLease.mock.calls.length;
  await expect(f.rodar(await f.novo("outra entrada"))).rejects.toMatchObject({ codigo: "FIO_OCUPADO" });
  expect(liberarLease.mock.calls.length).toBe(liberacoes);
  terminar.resolve(); const resultado = await observada;
  if (rejeita) expect(resultado.error.message).toBe("falha controlada"); else expect(resultado.value).toEqual({ ok: true });
  expect(liberarLease.mock.calls.length).toBe(liberacoes + 1);
  const lock = await adquirirLease(`responsavel:${f.atendimento().id}`, { client: f.client }); expect(lock).toBeTruthy(); await liberarLease(lock);
});

it.each(["CONFIRMAR A7K2", "CANCELAR PEDIDO"])("preserva %s somente no contexto vigente", async codigo => {
  const f = await fixture(); await f.selecionar();
  jest.setSystemTime(new Date(Date.now() + 1000));
  const e = await f.novo(codigo); await f.rodar(e);
  expect(f.processar.mock.calls.at(-1)[1].corpo).toBe(codigo);
  expect(f.client.rows.resolucaoContextoWhatsapp.find(r => r.mensagemId === e.registro.mensagem.id).texto).toBe(codigo);
});

it("confirmação depois de 30 minutos pede empresa e nunca reproduz código ao escolher", async () => {
  const f = await fixture(); await f.selecionar();
  jest.setSystemTime(new Date(Date.now() + 31 * 60000));
  const n = f.processar.mock.calls.length;
  await f.rodar(await f.novo("CONFIRMAR A7K2"));
  expect(f.processar).toHaveBeenCalledTimes(n); expect(f.atendimento().pedidoPendente).toBeNull();
  jest.setSystemTime(new Date(Date.now() + 1000));
  await f.rodar(await f.novo("1"));
  expect(f.processar.mock.calls.at(-1)[1].corpo).not.toContain("CONFIRMAR");
});

it("fora do piloto não cria atendimento, recibo, CAS, rascunho nem handoff", async () => {
  const f = await fixture(), e = await f.novo("emitir nota");
  const antes = copy(f.client.rows);
  await f.rodar(e, { piloto: [], telefonesPiloto: [] });
  expect(f.client.rows).toEqual(antes); expect(f.client.atendimentoResponsavelWhatsapp.upsert).not.toHaveBeenCalled();
  expect(f.client.atendimentoResponsavelWhatsapp.updateMany).not.toHaveBeenCalled(); expect(f.client.$transaction).not.toHaveBeenCalled();
  expect(adquirirLease).not.toHaveBeenCalled(); expect(f.cloud.enviarLista).not.toHaveBeenCalled(); expect(f.processar).toHaveBeenCalledTimes(1);
});

it("empresa oferecida fora do piloto encaminha o responsável e dá resposta explícita", async () => {
  const f = await fixture(); await f.rodar(await f.novo("manda a guia"), { piloto: ["klaus"] });
  jest.setSystemTime(new Date(Date.now() + 1000));
  const r = await f.rodar(await f.novo("Lente", { tipo: "interactive", interacao: { id: f.botao("lente") } }), { piloto: ["klaus"] });
  expect(r.motivo).toBe("EMPRESA_ATENDIMENTO_HUMANO"); expect(f.processar).not.toHaveBeenCalled();
  expect(+f.atendimento().atendidaDesde).toBe(Date.now());
  expect(f.client.rows.conversaWhatsapp.every(c => ehData(c.atendidaDesde))).toBe(true);
  expect(f.cloud.enviarTexto.mock.calls[0][0].texto).toContain("Lente sintética");
  expect(f.cloud.enviarTexto.mock.calls[0][0].texto).toContain("não está habilitado");
});

it.each([false, true])("pedido humano funciona sem seleção prévia e durante seletor=%s", async durante => {
  const f = await fixture();
  if (durante) { await f.rodar(await f.novo("emitir nota")); jest.setSystemTime(new Date(Date.now() + 1000)); }
  await f.rodar(await f.novo("quero falar com contador"));
  expect(f.processar).not.toHaveBeenCalled(); expect(+f.atendimento().atendidaDesde).toBe(Date.now());
  expect(f.cloud.enviarTexto.mock.calls.at(-1)[0].texto).toMatch(/Encaminhei.*equipe/);
  expect(f.client.rows.conversaWhatsapp.every(c => ehData(c.atendidaDesde))).toBe(true);
});

it.each(["revogado", "corte", "excluido"])("mudança %s entre recibo e saída impede envio do seletor", async mudanca => {
  const f = await fixture();
  f.client.hooks.afterCreateMessage = async m => {
    if (m.direcao !== "out") return;
    if (mudanca === "revogado") f.setEmpresas([]);
    else { const c = f.client.rows.conversaWhatsapp.find(v => v.id === m.conversaId); c[mudanca === "corte" ? "automacaoInvalidadaEm" : "excluidaEm"] = new Date(); }
  };
  await expect(f.rodar(await f.novo("emitir nota"))).rejects.toMatchObject({ codigo: mudanca === "revogado" ? "ACESSO_REVOGADO" : "AUTOMACAO_INVALIDADA" });
  expect(f.cloud.enviarLista).not.toHaveBeenCalled(); expect(f.cloud.enviarTexto).not.toHaveBeenCalled();
});

it("revogação total de responsável conhecido bloqueia com handoff, sem virar lead", async () => {
  const f = await fixture(); await f.selecionar(); f.setEmpresas([]);
  jest.setSystemTime(new Date(Date.now() + 1000)); const chamadas = f.processar.mock.calls.length;
  await f.rodar(await f.novo("preciso de uma guia"));
  expect(f.processar).toHaveBeenCalledTimes(chamadas); expect(+f.atendimento().atendidaDesde).toBe(Date.now());
  expect(f.cloud.enviarTexto.mock.calls.at(-1)[0].texto).toContain("conferência de acesso");
});

it("coleta expirada preserva campo e rascunho para retomada com nova versão", async () => {
  const f = await fixture(); await f.selecionar(); const conversaId = f.atendimento().conversaId;
  await f.client.rascunhoEmissaoWhatsapp.create({ data: { id: "draft", conversaId, versao: 3, expiraEm: new Date(+AGORA + 86400000), estado: { status: "COLETANDO", etapa: "VALOR", dados: { descricao: "Consulta", tomadorDoc: "52998224725" }, codigo: "A7K2" } } });
  await f.client.acaoPendenteWhatsapp.create({ data: { id: "acao", conversaId, atendimentoId: f.atendimento().id, status: "pendente" } });
  jest.setSystemTime(new Date(Date.now() + 31 * 60000));
  await f.rodar(await f.novo("150,00"));
  expect(f.atendimento()).toMatchObject({ aguardandoSelecao: true, pedidoPendente: "150,00", coletaPendenteConversaId: conversaId });
  expect(f.client.rows.rascunhoEmissaoWhatsapp[0]).toMatchObject({ versao: 4, estado: { status: "PAUSADO", dados: { descricao: "Consulta" } } });
  expect(f.client.rows.rascunhoEmissaoWhatsapp[0].estado.codigo).toBeUndefined(); expect(f.client.rows.acaoPendenteWhatsapp[0].status).toBe("cancelada");
  jest.setSystemTime(new Date(Date.now() + 1000)); await f.rodar(await f.novo("1"));
  const [registro, item] = f.processar.mock.calls.at(-1);
  expect(item.corpo).toBe("retomar emissão"); expect(registro.contexto.resultado).toEqual({ retomarColeta: true, textoRetomada: "150,00" });
  expect(registro.contexto.conversaId).toBe(conversaId); expect(f.atendimento().coletaPendenteConversaId).toBeNull();
});

it("escolher outra empresa após expiração não transporta o campo da coleta anterior", async () => {
  const f = await fixture(); await f.selecionar();
  await f.client.rascunhoEmissaoWhatsapp.create({ data: { id: "draft", conversaId: f.atendimento().conversaId, versao: 1, expiraEm: new Date(+AGORA + 86400000), estado: { status: "COLETANDO", dados: {} } } });
  jest.setSystemTime(new Date(Date.now() + 31 * 60000)); await f.rodar(await f.novo("52998224725"));
  jest.setSystemTime(new Date(Date.now() + 1000)); await f.rodar(await f.novo("2"));
  const [registro, item] = f.processar.mock.calls.at(-1);
  expect(registro.contexto.portalClientId).toBe("lente"); expect(item.corpo).toBe("menu"); expect(JSON.stringify(registro.contexto)).not.toContain("52998224725");
});

it("recibo sobrevive a nova execução do wrapper sem criar segunda saída de seleção", async () => {
  const f = await fixture(), entrada = await f.novo("emitir nota");
  await f.rodar(entrada); const quantidade = f.client.rows.resolucaoContextoWhatsapp.length;
  await f.rodar({ ...entrada, registro: { ...entrada.registro, duplicada: true } });
  expect(f.client.rows.resolucaoContextoWhatsapp).toHaveLength(quantidade); expect(f.cloud.enviarLista.mock.calls.filter(([menu]) => menu.tituloSecao === 'Empresas')).toHaveLength(1);
});

it("mesmo instante e processamento invertido recusam mensagem antiga antes de trocar empresa", async () => {
  const f = await fixture(); await f.selecionar();
  jest.setSystemTime(new Date(Date.now() + 1000));
  const velha = await f.novo("guia da Lente", { id: "m-a" }), nova = await f.novo("guia da Klaus", { id: "m-z" });
  await f.rodar(nova); const antes = copy(f.atendimento());
  const r = await f.rodar(velha);
  expect(r.motivo).toBe("CONTEXTO_FORA_DE_ORDEM"); expect(f.atendimento()).toEqual(antes);
});

it("uma mensagem citada comprovada escolhe a empresa do documento, sem inferir pelo texto", async () => {
  const f = await fixture(); await f.selecionar();
  const lente = f.client.rows.conversaWhatsapp.find(c => c.portalClientId === "lente");
  await f.client.mensagemWhatsapp.create({ data: { conversaId: lente.id, direcao: "out", tipo: "document", providerMessageId: "wamid-guia", envioGuiaId: "guia-lente", corpo: "Guia Lente" } });
  jest.setSystemTime(new Date(Date.now() + 1000));
  await f.rodar(await f.novo("essa guia", { respostaAProviderMessageId: "wamid-guia" }));
  expect(f.processar.mock.calls.at(-1)[0].conversa.portalClientId).toBe("lente");
});

it("guarda real recusa recibo antigo depois de voltar à mesma empresa", async () => {
  const f = await fixture(); const primeira = await f.selecionar();
  const [registro] = f.processar.mock.calls.at(-1);
  jest.setSystemTime(new Date(Date.now() + 1000)); await f.rodar(await f.novo("trocar para Lente"));
  jest.setSystemTime(new Date(Date.now() + 1000)); await f.rodar(await f.novo("trocar para Klaus"));
  await expect(conferirContextoResponsavel({ conversa: registro.conversa, mensagem: primeira.registro.mensagem, contexto: registro.contexto, client: f.client, resolverVinculo: f.resolverVinculo })).rejects.toMatchObject({ codigo: "CONTEXTO_ALTERADO" });
});

const ID_PAGAMENTO_TESTE = 'altan.payment.confirm.11111111-1111-4111-8111-111111111111';
function habilitarPagamentoTeste(f) {
  f.client.appSetting.findUnique.mockImplementation(async ({ where }) => where.key === ID_PAGAMENTO_TESTE ? { value: { telefone: TELEFONE, companyId: 'lente', expiraEm: '2026-10-01T00:00:00Z' } } : null);
}
test('primeiro clique de pagamento preserva botão e escolhe empresa fora do piloto', async () => {
  const f = await fixture(); habilitarPagamentoTeste(f);
  const entrada = await f.novo('Confirmar pagamento', { tipo: 'interactive', interacao: { id: ID_PAGAMENTO_TESTE } });
  const r = await f.rodar(entrada, { flag: false, piloto: [], telefonesPiloto: [] });
  expect(r).toMatchObject({ processado: true, empresa: 'lente' });
  expect(f.processar.mock.calls[0][1].interacao.id).toBe(ID_PAGAMENTO_TESTE);
  expect(f.cloud.enviarLista).not.toHaveBeenCalled();
});
test('token de pagamento troca a empresa vigente sem confirmar na anterior', async () => {
  const f = await fixture(); await f.selecionar('emitir nota', 'klaus'); habilitarPagamentoTeste(f);
  jest.setSystemTime(new Date(Date.now() + 1000));
  const entrada = await f.novo('Confirmar pagamento', { tipo: 'interactive', interacao: { id: ID_PAGAMENTO_TESTE } });
  expect(await f.rodar(entrada, { piloto: [], telefonesPiloto: [] })).toMatchObject({ processado: true, empresa: 'lente' });
  expect(f.processar.mock.calls.at(-1)[1].interacao.id).toBe(ID_PAGAMENTO_TESTE);
});
test('data do pagamento fora do piloto segue para o fluxo ativo da empresa', async () => {
  const f = await fixture(); habilitarPagamentoTeste(f);
  const original = f.client.appSetting.findUnique.getMockImplementation();
  f.client.appSetting.findUnique.mockImplementation(async args => args.where.key.startsWith('pagamento_fluxo:') ? { value: { etapa: 'DATA', token: ID_PAGAMENTO_TESTE, companyId: 'lente', expiraEm: '2026-10-01T00:00:00Z' } } : original(args));
  expect(await f.rodar(await f.novo('09/09/2026'), { flag: false, piloto: [], telefonesPiloto: [] })).toMatchObject({ processado: true, empresa: 'lente', texto: '09/09/2026' });
});

test('pagamento não reutiliza interação de seleção ou coleta pendente', async () => {
  const f = await fixture(); await f.rodar(await f.novo('emitir nota'));
  Object.assign(f.atendimento(), { interacaoPendente: { id: 'altan.client.guides.v1' }, coletaPendenteConversaId: 'antiga' });
  habilitarPagamentoTeste(f); jest.setSystemTime(new Date(Date.now() + 1000));
  const entrada = await f.novo('Confirmar pagamento', { tipo: 'interactive', interacao: { id: ID_PAGAMENTO_TESTE } });
  expect(await f.rodar(entrada, { piloto: [] })).toMatchObject({ processado: true, empresa: 'lente', texto: 'Confirmar pagamento' });
  expect(f.processar.mock.calls.at(-1)[1].interacao.id).toBe(ID_PAGAMENTO_TESTE);
});

test.each(['confirm', 'recalculate'])('botão real %s vai direto à empresa da guia, sem seletor', async acao => {
  const f = await fixture();
  const id = ID_PAGAMENTO_TESTE.replace('confirm', acao);
  f.client.appSetting.findUnique.mockImplementation(async ({ where }) => where.key === id ? { value: { telefone: TELEFONE, companyId: 'lente', expiraEm: '2026-10-01T00:00:00Z' } } : null);
  expect(await f.rodar(await f.novo('Ação da guia', { tipo: 'interactive', interacao: { id } }), { flag: false, piloto: [] })).toMatchObject({ processado: true, empresa: 'lente' });
  expect(f.cloud.enviarLista).not.toHaveBeenCalled();
  expect(f.processar.mock.calls[0][1].interacao.id).toBe(id);
});

test.each(['ausente', 'expirado', 'outro_numero', 'outra_empresa'])('botão inválido %s recebe recusa sem selecionar empresa', async caso => {
  const f = await fixture();
  const value = { telefone: TELEFONE, companyId: 'lente', expiraEm: '2026-10-01T00:00:00Z' };
  if (caso === 'expirado') value.expiraEm = '2026-01-01T00:00:00Z';
  if (caso === 'outro_numero') value.telefone = '5511999999999';
  if (caso === 'outra_empresa') value.companyId = 'sem-acesso';
  f.client.appSetting.findUnique.mockImplementation(async ({ where }) => where.key === ID_PAGAMENTO_TESTE && caso !== 'ausente' ? { value } : null);
  expect(await f.rodar(await f.novo('Confirmar pagamento', { tipo: 'interactive', interacao: { id: ID_PAGAMENTO_TESTE } }))).toMatchObject({ motivo: 'BOTAO_GUIA_INVALIDO' });
  expect(f.cloud.enviarLista).not.toHaveBeenCalled(); expect(f.processar).not.toHaveBeenCalled();
  expect(f.cloud.enviarTexto.mock.calls[0][0].texto).toMatch(/não está mais disponível/);
});

test('cliques nas prévias não iniciam seleção nem operação', async () => {
  const f = await fixture();
  const r = await f.rodar(await f.novo('Recalcular guia', { tipo: 'interactive', interacao: { id: 'altan.dev.preview.guia_pagamento_depois_recalculo_v1.1' } }));
  expect(r.motivo).toBe('PREVIA_SEM_ACAO'); expect(f.processar).not.toHaveBeenCalled(); expect(f.cloud.enviarLista).not.toHaveBeenCalled();
});

test('botão de data mantém a empresa da guia mesmo com várias empresas', async () => {
 const f=await fixture();habilitarPagamentoTeste(f);
 const id=ID_PAGAMENTO_TESTE.replace('confirm','answer')+'.today.22222222-2222-4222-8222-222222222222';
 expect(await f.rodar(await f.novo('Hoje',{tipo:'interactive',interacao:{id}}),{flag:false,piloto:[]})).toMatchObject({processado:true,empresa:'lente'});
 expect(f.cloud.enviarLista).not.toHaveBeenCalled();
 expect(f.processar.mock.calls[0][1].interacao.id).toBe(id);
});

test('empresa única segue automaticamente após seleção antiga pendente', async () => {
  const f = await fixture(); await f.rodar(await f.novo('Olá')); f.setEmpresas([EMPRESAS[0]]);
  jest.setSystemTime(new Date(Date.now() + 1000)); f.cloud.enviarLista.mockClear();
  expect(await f.rodar(await f.novo('mande a guia'))).toMatchObject({ processado: true, empresa: EMPRESAS[0].portalClientId, texto: 'mande a guia' });
  expect(f.cloud.enviarLista).not.toHaveBeenCalled();
});

async function fixtureDocumentos(quantidade = 2, permissoes = ['DOCUMENTOS_EMPRESA']) {
  const f = await fixtureComMenu(permissoes, [], false);
  f.client.portalClient = { findUnique: jest.fn(async ({ where }) => EMPRESAS.find(e => e.portalClientId === where.id)) };
  const documentos = Array.from({ length: quantidade }, (_, i) => ({ documentId: 'doc-' + (i + 1), nome: 'Documento ' + (i + 1) + '.pdf', tipoDescricao: 'Contrato social' }));
  f.executar.mockImplementation(async (nome, input, ctx) => {
    if (nome === 'listar_documentos') return { ok: true, documentos: documentos.slice(((input.pagina || 1) - 1) * 30, (input.pagina || 1) * 30), proximaPagina: (input.pagina || 1) * 30 < quantidade ? (input.pagina || 1) + 1 : null };
    if (nome === 'enviar_documento_da_empresa') { await ctx.enviarDocumento({ conteudo: Buffer.from('%PDF synthetic'), nomeArquivo: input.documentId + '.pdf', mimeType: 'application/pdf' }); return { ok: true, enviado: true }; }
    throw new Error('Ferramenta inesperada: ' + nome);
  });
  return f;
}

test.each(['2', 'Documento 2.pdf', 'clique'])('documentos: escolha %s envia arquivo da empresa selecionada sem GPT', async escolha => {
  const f = await fixtureDocumentos();
  await f.selecionar('documentos', 'lente');
  const op = f.cloud.enviarBotoes.mock.calls.at(-1)[0].botoes[1];
  const entrada = escolha === 'clique' ? (await f.clicar(op)).entrada : await dizerNaJornada(f, escolha);
  expect(f.executar).toHaveBeenLastCalledWith('enviar_documento_da_empresa', { documentId: 'doc-2' }, expect.objectContaining({ sessao: expect.objectContaining({ portalClientId: 'lente' }) }));
  expect(f.cloud.enviarDocumento).toHaveBeenCalledTimes(1);
  await f.rodar(entrada); expect(f.cloud.enviarDocumento).toHaveBeenCalledTimes(1);
  await f.clicar(op); expect(f.cloud.enviarDocumento).toHaveBeenCalledTimes(1);
});

test('documentos: paginação chega além dos 30 primeiros sem trocar empresa', async () => {
  const f = await fixtureDocumentos(35); await f.selecionar('documentos', 'lente');
  for (let i = 0; i < 4; i++) await f.clicar(f.cloud.enviarLista.mock.calls.at(-1)[0].linhas.find(o => o.titulo === 'Ver mais documentos'));
  expect(f.executar).toHaveBeenCalledWith('listar_documentos', { pagina: 2 }, expect.anything());
  await dizerNaJornada(f, '3'); expect(f.cloud.enviarDocumento.mock.calls.at(-1)[0].nomeArquivo).toBe('doc-35.pdf');
});

test('documentos: permissão revogada depois da lista impede baixar e enviar', async () => {
  const f = await fixtureDocumentos(); await f.selecionar('documentos', 'lente');
  const op = f.cloud.enviarBotoes.mock.calls.at(-1)[0].botoes[0];
  f.client.contatoWhatsapp.findMany.mockResolvedValue([{ id: 'contato', userId: 'liz', permissoesAssistente: [] }]);
  await f.clicar(op); expect(f.cloud.enviarDocumento).not.toHaveBeenCalled();
  expect(f.executar.mock.calls.some(([n]) => n === 'enviar_documento_da_empresa')).toBe(false);
});

test('documentos: lista expirada não envia arquivo', async () => {
  const f = await fixtureDocumentos(); await f.selecionar('documentos', 'lente');
  const op = f.cloud.enviarBotoes.mock.calls.at(-1)[0].botoes[0];
  jest.setSystemTime(new Date(Date.now() + 31 * 60 * 1000)); await f.clicar(op);
  expect(f.cloud.enviarDocumento).not.toHaveBeenCalled();
});

test('documentos: clique de outra empresa não envia arquivo', async () => {
  const f = await fixtureDocumentos(); await f.selecionar('documentos', 'lente');
  const op = f.cloud.enviarBotoes.mock.calls.at(-1)[0].botoes[0];
  await dizerNaJornada(f, 'trocar para klaus'); await f.clicar(op);
  expect(f.cloud.enviarDocumento).not.toHaveBeenCalled();
});

test.each(['cnpj', 'qual o CNPJ da minha empresa?', 'me manda só o número do CNPJ'])('CNPJ: %s entrega cadastro autorizado sem ferramenta ou GPT', async pedido => {
  const f = await fixtureDocumentos(0, []); await f.selecionar(pedido, 'lente');
  expect(f.cloud.enviarTexto.mock.calls.at(-1)[0].texto).toContain('CNPJ para copiar:\n11444777000161');
  expect(f.client.portalClient.findUnique).toHaveBeenLastCalledWith({ where: { id: 'lente' }, select: { cnpj: true } });
  expect(f.executar).not.toHaveBeenCalled();
});

test.each(['DOCUMENTO_NAO_ENCONTRADO', 'DOCUMENTO_INDISPONIVEL'])('documentos: %s gera aviso persistente e pausa para equipe', async motivo => {
  const f = await fixtureDocumentos(); await f.selecionar('documentos', 'lente');
  f.executar.mockResolvedValue({ ok: false, motivo });
  await f.clicar(f.cloud.enviarBotoes.mock.calls.at(-1)[0].botoes[0]);
  expect(f.cloud.enviarDocumento).not.toHaveBeenCalled();
  expect(f.client.rows.encaminhamentoSuporte).toHaveLength(1);
  expect(f.client.rows.eventoPushAtendimento).toHaveLength(1);
  expect(f.cloud.enviarTexto.mock.calls.at(-1)[0].texto).toContain('Avisei a equipe');
  expect(f.atendimento().atendidaDesde).not.toBeNull();
});
test('documentos: imagem cadastrada usa envio de imagem e consome escolha', async () => {
  const f = await fixtureDocumentos(); await f.selecionar('documentos', 'lente');
  f.cloud.enviarImagem = jest.fn(async () => ({ wamid: 'imagem-documento' }));
  f.executar.mockImplementation(async (n, input, ctx) => { await ctx.enviarDocumento({ conteudo: Buffer.from('synthetic'), nomeArquivo: 'cadastro.png', mimeType: 'image/png' }); return { ok: true, enviado: true }; });
  await dizerNaJornada(f, '1');
  expect(f.cloud.enviarImagem).toHaveBeenCalledTimes(1);
  expect(f.cloud.enviarDocumento).not.toHaveBeenCalled();
});
test('CNPJ: pedido com nome de outra empresa usa a empresa explicitamente escolhida', async () => {
  const f = await fixtureDocumentos(); await f.selecionar('documentos', 'lente');
  await dizerNaJornada(f, 'qual o CNPJ da Klaus');
  expect(f.cloud.enviarTexto.mock.calls.at(-1)[0].texto).toContain('CNPJ para copiar:\n11222333000181');
});
test('CNPJ: opção do menu dispensa permissão de documentos', async () => {
  const f = await fixtureDocumentos(0, []); await f.selecionar('outras', 'lente');
  const menu = f.cloud.enviarBotoes.mock.calls.at(-1)?.[0].botoes || f.cloud.enviarLista.mock.calls.at(-1)[0].linhas;
  await f.clicar(menu.find(o => o.titulo === 'CNPJ da empresa'));
  expect(f.cloud.enviarTexto.mock.calls.at(-1)[0].texto).toContain('11444777000161');
  expect(f.executar).not.toHaveBeenCalled();
});


test('documentos: usuário desativado após a lista não acessa nem envia documento', async () => {
  const f = await fixtureDocumentos(); await f.selecionar('documentos', 'lente');
  const op = f.cloud.enviarBotoes.mock.calls.at(-1)[0].botoes[0];
  f.client.user.findUnique.mockImplementation(async ({ where }) => ({ id: where.id, status: 'inactive' }));
  await f.clicar(op);
  expect(f.cloud.enviarDocumento).not.toHaveBeenCalled();
  expect(f.executar.mock.calls.some(([nome]) => nome === 'enviar_documento_da_empresa')).toBe(false);
});
