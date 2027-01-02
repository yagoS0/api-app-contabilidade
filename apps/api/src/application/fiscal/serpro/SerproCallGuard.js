import {prepararTransporteComandoFs12,identidadeComandoFs12Atual,associarReservaFs12NaTx,
  registrarReservaFs12,revalidarFs12NaTx,registrarMarcadorFs12} from '../../../modules/fiscal/publicComandosFs12.js';
import { conferirModoConsultaDespacho } from './ConsultaPagamentoAutomaticaService.js';
import crypto from "node:crypto";
import { persistenciaSnAtiva } from '../../../modules/fiscal/infrastructure/prisma/persistenciaSn.js';
import { conferirContextoCicloFiscal, conferirTentativaAutomaticaDespacho, tentativaAutomaticaSemDespacho, marcarDespachoTentativaAutomatica, execucaoDasAutomaticaAtual } from '../automacaoCicloFiscalContext.js';
import { bloquearCicloFiscal, AutomacaoCicloFiscalError } from '../AutomacaoCicloFiscalService.js';
import { prisma } from "../../../infrastructure/db/prisma.js";
import { SERPRO_GUARDA_ATIVA, SERPRO_COOLDOWN_SEGUNDOS, SERPRO_TETO_DIARIO_EMPRESA,
  SERPRO_ORCAMENTO_MENSAL_POR_EMPRESA, SERPRO_TETO_MENSAL_MINIMO, SERPRO_TETO_MENSAL_ABSOLUTO, SERPRO_ALERTA_FRACAO } from "../../../config.js";
import { contextoSerproAtual } from "./serproCallContext.js";
import { chaveResposta, jsonCanonico } from "./SerproRespostaCache.js";
import { buildPgdasGuidePayload } from '../../../modules/fiscal/domain/interpretacaoDas.js';
import { impedimentoFiscalDas, referenciaDeclaratoriaDas } from '../../../modules/fiscal/domain/referenciaDeclaratoriaDas.js';
import { empresaDaChamada, conferirPoliticaSerpro, bloquearPoliticaEmpresa } from './CompanySerproPolicy.js';

// Ledger/contrato global desta instalação: modelo atual não tem firmId. Lock só durante reserva.
// Reserva órfã continua contando e bloqueia assinatura; ausência de resposta não prova ausência de consumo.
export const STATUS_ORCAMENTO_SERPRO = ["reservada", "ok", "erro", "incerta"];
export class SerproGuardError extends Error {
  constructor(code, message, detalhe = {}) {
    super(message); this.name = "SerproGuardError"; this.code = code; this.detalhe = detalhe;
    this.status = code === "SERPRO_MEDICAO_INDISPONIVEL" ? 503 : 409;
  }
}
export function identificarChamada(payload, rota) {
  const p = payload && typeof payload === "object" ? payload : {};
  let dados = p.pedidoDados?.dados; try { if (typeof dados === "string") dados = JSON.parse(dados); } catch { dados = null; }
  const pgdas=p?.pedidoDados?.idSistema==='PGDASD'&&p?.pedidoDados?.idServico==='TRANSDECLARACAO11';
  const pa = String((pgdas ? dados?.pa ?? dados?._periodoApuracao : null) || dados?.periodoApuracao || dados?.competencia || dados?.anoMesParcela || "");
  const competencia = /^\d{6}$/.test(pa) ? `${pa.slice(0,4)}-${pa.slice(4)}` : /^\d{4}-\d{2}$/.test(pa) ? pa : null;
  return { competencia, cnpj: String(p?.contribuinte?.numero || "").replace(/\D+/g, ""),
    idSistema: p?.pedidoDados?.idSistema ? String(p.pedidoDados.idSistema) : null,
    idServico: p?.pedidoDados?.idServico ? String(p.pedidoDados.idServico) : null,
    rota: String(rota || ""), assinatura: chaveResposta(payload ?? null, rota) };
}
function inicioPeriodo(agora = new Date(), mensal = false) {
  const partes = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(agora).map((p) => [p.type, p.value]));
  return new Date(`${partes.year}-${partes.month}-${mensal ? "01" : partes.day}T00:00:00-03:00`);
}
function tetoPara(empresas) {
  const teto = Math.max(empresas * SERPRO_ORCAMENTO_MENSAL_POR_EMPRESA, SERPRO_TETO_MENSAL_MINIMO);
  return SERPRO_TETO_MENSAL_ABSOLUTO > 0 ? Math.min(teto, SERPRO_TETO_MENSAL_ABSOLUTO) : teto;
}
function medicaoIndisponivel() {
  return new SerproGuardError("SERPRO_MEDICAO_INDISPONIVEL", "Não foi possível medir ou reservar o consumo SERPRO. Nenhuma nova consulta foi autorizada. Restabeleça o registro de consumo antes de tentar novamente.");
}
export async function tetoMensalGlobal(client = prisma) {
  try { return tetoPara(await client.portalClient.count({ where: { status: { not: "INATIVA" } } })); }
  catch { throw medicaoIndisponivel(); }
}
export async function consumoDoMes(client = prisma) {
  const desde = inicioPeriodo(new Date(), true);
  try {
    const [usadas, empresas, reservadas, incertas] = await Promise.all([
      client.serproChamada.count({ where: { status: { in: STATUS_ORCAMENTO_SERPRO }, createdAt: { gte: desde } } }),
      client.portalClient.count({ where: { status: { not: "INATIVA" } } }),
      client.serproChamada.count({ where: { status: "reservada", createdAt: { gte: desde } } }),
      client.serproChamada.count({ where: { status: "incerta", createdAt: { gte: desde } } }),
    ]);
    const teto = tetoPara(empresas), fracao = teto > 0 ? usadas / teto : 0;
    return { desde, usadas, teto, empresasAtivas: empresas, orcamentoPorEmpresa: SERPRO_ORCAMENTO_MENSAL_POR_EMPRESA,
      restantes: Math.max(0, teto - usadas), fracao: Math.round(fracao * 100) / 100,
      alerta: fracao >= SERPRO_ALERTA_FRACAO && fracao < 1, estourado: usadas >= teto,
      reservadas, incertas, criterio: "Tentativas e reservas internas; faturamento depende de conciliação com o provedor." };
  } catch { throw medicaoIndisponivel(); }
}
export function segundosDeCooldown(chamada) {
  if (!chamada || chamada.status === "abortada_auth") return 0;
  if (["reservada", "incerta"].includes(chamada.status)) return Infinity;
  // SITFIS pode retomar 202/304 conforme tempo indicado pelo servidor.
  if (chamada.status === "ok" && [202, 304].includes(chamada.httpStatus)) return 0;
  if (chamada.status === "erro" && (chamada.httpStatus === 429 || chamada.httpStatus >= 500)) return Math.min(30, SERPRO_COOLDOWN_SEGUNDOS);
  return SERPRO_COOLDOWN_SEGUNDOS;
}
export async function autorizarChamada({ payload, rota }, client = prisma) {
  const fs12=prepararTransporteComandoFs12({payload,rota});
  const fiscal=fs12?identidadeComandoFs12Atual():null;
  const id = identificarChamada(payload, rota), ctx = contextoSerproAtual();
  const base = { ...id, acaoId: fiscal?.comandoId || ctx.acaoId || null, origem: fiscal?.origem || ctx.origem || "nao_informada", userId: fiscal?.autorId || ctx.userId || null };
  let desfecho;
  try {
    desfecho = await client.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(73517001)`;
      await bloquearCicloFiscal(tx);
      await conferirContextoCicloFiscal(tx);
      let politicaRecusa = null;
      try {
        base.portalClientId = await empresaDaChamada(tx, payload);
        await conferirContextoCicloFiscal(tx, { requireCompany: true, portalClientId: base.portalClientId });
        if (base.portalClientId) {
          await bloquearPoliticaEmpresa(tx, base.portalClientId);
          await conferirPoliticaSerpro(tx, base.portalClientId);
        }
      } catch (error) {
        if (!error.code?.startsWith('SERPRO_')) throw error;
        politicaRecusa = new SerproGuardError(error.code, error.message, error.detalhe);
      }
      if (politicaRecusa) {
        await tx.serproChamada.create({ data: { ...base, status: 'recusada_politica', erroCodigo: politicaRecusa.code } });
        return { recusa: politicaRecusa };
      }
      // Em voo/incerta não é ignorada por forcar nem pelo desligamento dos tetos.
      const assinaturaLegada = crypto.createHash("sha256").update(`${rota}|${JSON.stringify(payload ?? null)}`).digest("hex");
      const emissaoDas = id.idSistema === 'PGDASD' && ['GERARDAS12', 'GERARDASCOBRANCA17'].includes(id.idServico);
      const identidadePendente = emissaoDas
        ? { cnpj: id.cnpj, competencia: id.competencia, idSistema: 'PGDASD', idServico: { in: ['GERARDAS12', 'GERARDASCOBRANCA17'] } }
        : { assinatura: { in: [id.assinatura, assinaturaLegada] } };
      const pendente = await tx.serproChamada.findFirst({ where: { ...identidadePendente, status: { in: ["reservada", "incerta"] } }, orderBy: { createdAt: "desc" } });
      const ultima = pendente || (SERPRO_GUARDA_ATIVA && SERPRO_COOLDOWN_SEGUNDOS > 0 && !(ctx.reconsultarAposTransmissao === true && id.idServico === "CONSDECLARACAO13")
        ? await tx.serproChamada.findFirst({ where: { assinatura: { in: [id.assinatura, assinaturaLegada] }, status: { in: ["ok", "erro"] }, createdAt: { gte: new Date(Date.now() - SERPRO_COOLDOWN_SEGUNDOS * 1000) } }, orderBy: { createdAt: "desc" } }) : null);
      const janela = segundosDeCooldown(ultima);
      const restantes = ultima ? Math.ceil((new Date(ultima.createdAt).getTime() + janela * 1000 - Date.now()) / 1000) : 0;
      let recusa = null;
      if (pendente) recusa = new SerproGuardError("SERPRO_CHAMADA_EM_ANDAMENTO", "Esta consulta está em andamento ou tem resultado desconhecido. Confira o registro anterior antes de repetir.");
      else if (restantes > 0) recusa = new SerproGuardError("SERPRO_CHAMADA_REPETIDA", `Esta consulta foi realizada há pouco. Aguarde ${restantes}s antes de repetir.`, { segundosRestantes: restantes, idServico: id.idServico });
      let forcado = false;
      if (!recusa && SERPRO_GUARDA_ATIVA) {
        const diario = id.cnpj && SERPRO_TETO_DIARIO_EMPRESA > 0 ? await tx.serproChamada.count({ where: { cnpj: id.cnpj, status: { in: STATUS_ORCAMENTO_SERPRO }, createdAt: { gte: inicioPeriodo() } } }) : 0;
        const mes = SERPRO_ORCAMENTO_MENSAL_POR_EMPRESA > 0 || SERPRO_TETO_MENSAL_ABSOLUTO > 0 ? await consumoDoMes(tx) : null;
        const diarioEstourado = SERPRO_TETO_DIARIO_EMPRESA > 0 && diario >= SERPRO_TETO_DIARIO_EMPRESA;
        if (diarioEstourado || mes?.estourado) {
          // Rotas validam ADMIN via podeForcarSerpro. Sem identidade não há escape auditável.
          forcado = ctx.forcar === true && Boolean(ctx.userId);
          if (!forcado) recusa = new SerproGuardError(diarioEstourado ? "SERPRO_TETO_DIARIO" : "SERPRO_TETO_MENSAL_ESCRITORIO",
            "O orçamento SERPRO foi atingido, incluindo consultas em andamento. Um ADMIN pode liberar explicitamente uma nova consulta.",
            { usadas: diarioEstourado ? diario : mes.usadas, teto: diarioEstourado ? SERPRO_TETO_DIARIO_EMPRESA : mes.teto });
        }
      }
      if (recusa) {
        await tx.serproChamada.create({ data: { ...base, status: recusa.code.includes("TETO") ? "recusada_teto" : "recusada_cooldown", erroCodigo: recusa.code } });
        return { recusa }; // lançar só após commit: a recusa também precisa de rastro.
      }
      const reserva = await tx.serproChamada.create({ data: { ...base, status: "reservada", forcado } });
      // Same transaction: failed association rolls back the new ledger reservation.
      if(fs12) await associarReservaFs12NaTx(tx,{reserva,payload,rota});
      return { autorizacao: { id: reserva.id, inicio: Date.now(), forcado } };
    }, { maxWait: 10000, timeout: 15000, isolationLevel: fs12 && persistenciaSnAtiva() ? 'Serializable' : 'ReadCommitted' });
  } catch (e) { if (e instanceof SerproGuardError || e instanceof AutomacaoCicloFiscalError || e.code?.startsWith('AUTOMACAO_EMPRESA_') || e.code?.startsWith('FS12_') || (fs12 && [400,403,404,409,422].includes(e.status))) throw e; throw medicaoIndisponivel(); }
  if (desfecho.recusa) throw desfecho.recusa;
  if(fs12) registrarReservaFs12(desfecho.autorizacao);
  return desfecho.autorizacao;
}
// Linearização da autorização de despacho e da pausa usam o mesmo lock de empresa.
// A transação termina antes de HTTP. Pausa posterior não cancela transporte já autorizado.
export async function autorizarDespacho(autorizacao, client = prisma) {
  if (!autorizacao?.id) throw medicaoIndisponivel();
  let desfecho, recusaSqlDas = null, isolamentoDas = false;
  try {
    // Apenas seleciona isolamento; identidade e autorização são relidas na tx.
    const tipoReserva = await client.serproChamada.findUnique({
      where: { id: autorizacao.id }, select: { idSistema: true, idServico: true },
    });
    isolamentoDas = tipoReserva?.idSistema === 'PGDASD'
      && ['GERARDAS12','GERARDASCOBRANCA17'].includes(tipoReserva.idServico);
    desfecho = await client.$transaction(async tx => {
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(73517001)`;
      const reserva = await tx.serproChamada.findUnique({ where: { id: autorizacao.id } });
      if (!reserva || reserva.status !== 'reservada') throw new SerproGuardError('SERPRO_REGISTRO_INDETERMINADO', 'A reserva SERPRO não está disponível para despacho. Confira o registro antes de repetir.');
      if (reserva.portalClientId) await bloquearPoliticaEmpresa(tx, reserva.portalClientId);
      const key = `serpro_dispatch:${reserva.id}`;
      if (await tx.appSetting.findUnique({ where: { key } })) throw new SerproGuardError('SERPRO_CHAMADA_EM_ANDAMENTO', 'Esta reserva já foi autorizada para envio. Não será enviada novamente.');
      try {
        await bloquearCicloFiscal(tx);
        await conferirContextoCicloFiscal(tx);
        await conferirContextoCicloFiscal(tx, { requireCompany: true, portalClientId: reserva.portalClientId });
        await conferirPoliticaSerpro(tx, reserva.portalClientId);
        await conferirModoConsultaDespacho(tx, { despacho: true, portalClientId: reserva.portalClientId });
        await conferirTentativaAutomaticaDespacho(tx, { portalClientId: reserva.portalClientId, despacho: { rota: reserva.rota, idServico: reserva.idServico } });
        if (reserva.idSistema === 'PGDASD' && ['GERARDAS12','GERARDASCOBRANCA17'].includes(reserva.idServico)) {
          const { exigirAusenciaDasMensal } = await import('../../guides/GuideService.js');
          // Reuse the insertion scope after authentication and before the dispatch marker.
          try { await exigirAusenciaDasMensal(tx, { portalClientId: reserva.portalClientId,
            competencia: reserva.competencia, autorId: reserva.userId }); }
          catch (error) {
            if (error.code === 'P2010' && error.meta?.code === 'P0001'
              && /\bSN_DAS_(ROTINA_NAO_AUTORIZADA|VINCULO_NAO_COMPROVADO)\b/.test(error.meta?.message || ''))
              recusaSqlDas = error;
            throw error;
          }
          const where = { portalClientId_competencia: { portalClientId: reserva.portalClientId, competencia: reserva.competencia } };
          const [snapshot, circular] = await Promise.all([
            tx.apuracaoSnapshot.findUnique({ where }), tx.companyMonthlyCircular.findUnique({ where }),
          ]);
          const impedimento = impedimentoFiscalDas(reserva, { snapshot, circular });
          if (impedimento) throw new SerproGuardError(impedimento.motivo, 'Confirme a versão fiscal antes de recuperar o DAS.');
          const esperada = contextoSerproAtual().referenciaDas;
          if (!esperada?.numeroDeclaracao || esperada.portalClientId !== reserva.portalClientId
            || esperada.competencia !== reserva.competencia || esperada.cnpj !== reserva.cnpj)
            throw new SerproGuardError('SN_DAS_CUSTODIA_PENDENTE', 'A identidade declaratória da recuperação não está comprovada.');
          if (referenciaDeclaratoriaDas({ snapshot, circular }) !== esperada.numeroDeclaracao)
            throw new SerproGuardError('PGDAS_VERSAO_DIVERGENTE', 'A declaração mudou antes do despacho do DAS.');
        }
        // Global/company-policy locks already held; FS12 coordination -> ACL/context -> revision.
        await revalidarFs12NaTx(tx,reserva);
      }
      catch (error) {
        if (!error.code?.startsWith('SERPRO_') && !error.code?.startsWith('AUTOMACAO_EMPRESA_') && !error.code?.startsWith('AUTOMACAO_DAS_') && !['DAS_VINCULO_FISCAL_NECESSARIO','GUIDE_DUPLICATE_OPERATION','SN_RETIFICACAO_PENDENTE','PGDAS_VERSAO_DIVERGENTE','GUIA_CONTEXTO_INCOMPLETO','SN_DAS_CUSTODIA_PENDENTE'].includes(error.code) && !error.code?.startsWith('FS12_') && !(identidadeComandoFs12Atual() && [400,403,404,409,422].includes(error.status)) && !(error instanceof AutomacaoCicloFiscalError)) throw error;
        const abortada = await tx.serproChamada.updateMany({ where: { id: reserva.id, status: 'reservada' }, data: { status: 'abortada_politica', erroCodigo: error.code, erroMensagem: error.message.slice(0, 300), duracaoMs: Date.now() - autorizacao.inicio } });
        if (abortada.count !== 1) throw new SerproGuardError('SERPRO_REGISTRO_INDETERMINADO', 'Não foi possível confirmar o cancelamento antes do despacho. Confira o registro; nenhuma nova operação foi enviada.');
        return { recusa: Object.assign(new SerproGuardError(error.code, error.message, error.detalhe), { recusaAntesDespacho: tentativaAutomaticaSemDespacho() }) };
      }
      const fs12Marker={reservaId:reserva.id,companyId:reserva.portalClientId,authorizedAt:new Date().toISOString()};
      const execucao = execucaoDasAutomaticaAtual();
      if (execucao && !reserva.userId && reserva.origem === 'worker:serpro_pgdasd'
        && reserva.idSistema === 'PGDASD' && ['GERARDAS12','GERARDASCOBRANCA17'].includes(reserva.idServico)
        && execucao.portalClientId === reserva.portalClientId && execucao.competencia === reserva.competencia)
        fs12Marker.execucaoSistema = { executor: 'SISTEMA', rotina: 'das', claimKey: execucao.key, owner: execucao.owner };
      await tx.appSetting.create({ data: { key, value: fs12Marker } });
      return {fs12Marker:reserva.idSistema==='PGDASD'&&reserva.idServico==='TRANSDECLARACAO11'
        && identidadeComandoFs12Atual() ? fs12Marker : null};
    }, { maxWait: 10000, timeout: 15000, isolationLevel: isolamentoDas || (identidadeComandoFs12Atual() && persistenciaSnAtiva()) ? 'Serializable' : 'ReadCommitted' });
  } catch (error) {
    if (error === recusaSqlDas) {
      // P0001 aborta a tx PostgreSQL. Só após rollback registramos a recusa,
      // sob o mesmo lock, sem sobrescrever despacho/estado concorrente.
      try {
        await client.$transaction(async tx => {
          await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(73517001)`;
          if (await tx.appSetting.findUnique({ where: { key: `serpro_dispatch:${autorizacao.id}` } })) throw new Error('despacho_concorrente');
          const result = await tx.serproChamada.updateMany({ where: { id: autorizacao.id, status: 'reservada' }, data: {
            status: 'abortada_politica', erroCodigo: 'AUTOMACAO_DAS_CONTEXTO_INVALIDO',
            erroMensagem: 'A autorização fiscal da rotina DAS foi revogada antes do despacho.', duracaoMs: Date.now() - autorizacao.inicio,
          } });
          if (result.count !== 1) throw new Error('reserva_alterada');
        }, { maxWait: 10000, timeout: 15000, isolationLevel: 'ReadCommitted' });
      } catch {
        throw new SerproGuardError('SERPRO_REGISTRO_INDETERMINADO', 'Não foi possível registrar a recusa anterior ao despacho. Confira a reserva antes de repetir.');
      }
      throw Object.assign(new SerproGuardError('AUTOMACAO_DAS_CONTEXTO_INVALIDO', 'A autorização fiscal da rotina DAS foi revogada antes do despacho.'), { recusaAntesDespacho: true });
    }
    if (error instanceof SerproGuardError || error.code?.startsWith('FS12_')) throw error;
    if (isolamentoDas && error.code === 'P2034') {
      // The losing Serializable transaction has rolled back. This read can only
      // recognize the exact winner; it never retries or authorizes another dispatch.
      let marcador;
      try { marcador = await client.appSetting.findUnique({ where: { key: `serpro_dispatch:${autorizacao.id}` } }); }
      catch { /* absence of proof keeps the existing indeterminate failure */ }
      if (marcador?.value?.reservaId === autorizacao.id)
        throw new SerproGuardError('SERPRO_CHAMADA_EM_ANDAMENTO', 'Esta reserva já foi autorizada para envio. Não será enviada novamente.');
    }
    throw medicaoIndisponivel();
  }
  if (desfecho.recusa) throw desfecho.recusa;
  if(desfecho.fs12Marker) registrarMarcadorFs12(autorizacao,desfecho.fs12Marker);
  marcarDespachoTentativaAutomatica();
}
export async function concluirChamada(autorizacao, { httpStatus = null, erroCodigo = null, erroMensagem = null, abortadaAuth = false, recuperada = false } = {}, client = prisma) {
  if (!autorizacao?.id) throw medicaoIndisponivel();
  const status = abortadaAuth ? "abortada_auth" : erroCodigo && (httpStatus == null || erroCodigo === "SERPRO_PGDAS_RESPOSTA_INCONCLUSIVA") ? "incerta" : erroCodigo || httpStatus >= 400 ? "erro" : "ok";
  try {
    const r = await client.serproChamada.updateMany({ where: { id: autorizacao.id, status: recuperada ? { in: ["reservada", "incerta"] } : "reservada" }, data: {
      status, httpStatus, erroCodigo, erroMensagem: erroMensagem ? String(erroMensagem).slice(0, 300) : null,
      duracaoMs: Date.now() - autorizacao.inicio,
    } });
    if (r.count !== 1) throw new Error("reserva_nao_atualizada");
  } catch {
    throw new SerproGuardError("SERPRO_REGISTRO_INDETERMINADO", "A tentativa SERPRO não pôde ter seu resultado registrado. Não repita a operação: confira o resultado anterior e restabeleça o registro de consumo.", { reservaId: autorizacao.id });
  }
}

// Only the exact stored request may finish its pending reservation after the
// documentary consumer has validated and custodied the saved response.
export async function reservaDocumentoDas(payload, rota, client = prisma, { reservaId = null, resposta } = {}) {
  const id = identificarChamada(payload, rota);
  if (id.idSistema !== 'PGDASD' || !['GERARDAS12','GERARDASCOBRANCA17'].includes(id.idServico)) return null;
  if (reservaId) {
    const negar = () => { throw new SerproGuardError('SERPRO_REGISTRO_INDETERMINADO', 'A origem da resposta DAS não está comprovada. Nenhuma nova guia foi preparada.'); };
    const row = await client.serproChamada.findUnique({ where: { id: reservaId } });
    if (!row || ['assinatura','cnpj','competencia','idSistema','idServico','rota'].some(k => row[k] !== id[k])
      || !['reservada','incerta','ok'].includes(row.status) || (row.status === 'ok' && row.httpStatus !== 200)) negar();
    const pendente = await client.serproChamada.findFirst({ where: { cnpj: id.cnpj, competencia: id.competencia,
      idSistema: 'PGDASD', idServico: { in: ['GERARDAS12','GERARDASCOBRANCA17'] }, status: { in: ['reservada','incerta'] } } });
    if (pendente && pendente.id !== row.id) throw new SerproGuardError('SERPRO_CHAMADA_EM_ANDAMENTO', 'Outra reserva desta obrigação permanece pendente.');
    const cache = await client.serproRespostaCache.findUnique({ where: { chave: id.assinatura } });
    const envelope = cache?.resposta;
    if (envelope?.tipo !== 'ALTAN_DAS_CACHE_V1' || envelope.reservaId !== row.id
      || JSON.stringify(jsonCanonico(envelope.resposta)) !== JSON.stringify(jsonCanonico(resposta))) negar();
    const execucao = execucaoDasAutomaticaAtual();
    let execucaoSistema;
    if (execucao && !contextoSerproAtual().userId) {
      const despacho = (await client.appSetting.findUnique({ where: { key: `serpro_dispatch:${row.id}` } }))?.value;
      const origem = despacho?.execucaoSistema;
      if (row.userId || row.origem !== 'worker:serpro_pgdasd' || row.portalClientId !== execucao.portalClientId
        || row.competencia !== execucao.competencia || despacho?.reservaId !== row.id
        || despacho.companyId !== row.portalClientId || origem?.executor !== 'SISTEMA' || origem.rotina !== 'das'
        || !origem.claimKey || !origem.owner) negar();
      let bytes;
      try { bytes = buildPgdasGuidePayload({ response: resposta }).pdfBuffer; } catch { negar(); }
      if (!Buffer.isBuffer(bytes) || !bytes.length || (Object.hasOwn(envelope, 'hashDocumento')
        && envelope.hashDocumento !== crypto.createHash('sha256').update(bytes).digest('hex'))) negar();
      // Original capture provenance is distinct from the current job's authorization.
      // Custody independently revalidates the current execution and fiscal scope.
      execucaoSistema = origem;
    }
    return { id: row.id, inicio: new Date(row.createdAt).getTime(), status: row.status,
      ...(execucaoSistema ? { execucaoSistema } : {}) };
  }
  const row = await client.serproChamada.findFirst({where:{assinatura:id.assinatura,cnpj:id.cnpj,competencia:id.competencia,idServico:id.idServico,status:{in:['reservada','incerta']}},orderBy:{createdAt:'desc'}});
  return row ? {id:row.id,inicio:new Date(row.createdAt).getTime()} : null;
}
