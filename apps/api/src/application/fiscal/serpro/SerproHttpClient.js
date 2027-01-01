import { jsonPagamento } from './validacaoPagamento.js';
import { SERPRO_PAGTOWEB_SYSTEM, SERPRO_PAGTOWEB_SERVICE_COMPROVANTE } from '../../../config.js';
import axios from "axios";
import { statusHttpPgdas } from '../../../modules/fiscal/domain/resultadoPgdas.js';
import {prepararTransporteComandoFs12,custodiarRespostaComandoFs12} from '../../../modules/fiscal/publicComandosFs12.js';
import { conferirTransporteCicloFiscal as conferirContextoCicloFiscal, conferirContribuinteCicloFiscal, execucaoDasAutomaticaAtual } from '../automacaoCicloFiscalContext.js';
import { mapSerproError } from "./SerproErrorMapper.js";
import { SerproAuthService } from "./SerproAuthService.js";
import { getResolvedSerproCredentials } from "./SerproRuntimeSettings.js";
import { autorizarChamada, autorizarDespacho, concluirChamada, reservaDocumentoDas } from "./SerproCallGuard.js";
import { lerResposta, guardarResposta, descartarCacheDasConcluido } from "./SerproRespostaCache.js";

const SERVICOS_PGDAS_CONCLUSIVOS = new Set(['TRANSDECLARACAO11', 'CONSDECLARACAO13', 'CONSULTIMADECREC14', 'GERARDAS12', 'GERARDASCOBRANCA17']);

function erroRespostaPgdasInconclusiva(response, emissaoDas = false) {
  const status = statusHttpPgdas(response.status);
  const statusCorpo = response.data?.status;
  // 202 significa retorno incompleto. O corpo não pode promover o HTTP real
  // a sucesso ou recusa, inclusive quando contém uma mensagem ajustável.
  if (!(emissaoDas && status >= 500) && !(status >= 200 && status < 300 && status !== 200)
    && status !== null
    && !(response.data && Object.prototype.hasOwnProperty.call(response.data, 'status')
      && (statusHttpPgdas(statusCorpo) === null || statusHttpPgdas(statusCorpo) !== status))) return null;
  return Object.assign(new Error('O retorno PGDAS-D está incompleto ou diverge do status HTTP. Confira a tentativa antes de repetir.'), {
    code: 'SERPRO_PGDAS_RESPOSTA_INCONCLUSIVA', status, details: response.data, retryable: false,
  });
}

export class SerproHttpClient {
  constructor(options = {}) {
    this.config = options.config || null;
    this.authService = options.authService || new SerproAuthService({ config: this.config });
  }

  buildUrl(baseUrl, path) {
    const normalizedBaseUrl = String(baseUrl || "").trim().replace(/\/+$/, "");
    const normalizedPath = String(path || "").trim();
    if (!normalizedPath) return normalizedBaseUrl;
    if (/^https?:\/\//i.test(normalizedPath)) return normalizedPath;
    return `${normalizedBaseUrl}/${normalizedPath.replace(/^\/+/, "")}`;
  }

  async request({ method = "POST", path = "", data, headers = {}, params, raw = false, validateStatus, validarDocumento }) {
    const emissaoDas = data?.pedidoDados?.idSistema === 'PGDASD' && ['GERARDAS12','GERARDASCOBRANCA17'].includes(data?.pedidoDados?.idServico);
    const conferirRotinaDas = async () => {
      const execucao = execucaoDasAutomaticaAtual();
      if (!emissaoDas || !execucao) return;
      const { contextoInclusaoDasMensal } = await import('../../../composition/grupoEstabelecimentosPgdas.js');
      await contextoInclusaoDasMensal({ portalClientId: execucao.portalClientId, competencia: execucao.competencia });
    };
    const validarDas = async (resposta, reserva) => {
      if (typeof validarDocumento !== 'function') throw Object.assign(new Error('Emissão DAS sem conclusão documental comprovada.'), {code:'SERPRO_PGDAS_RESPOSTA_INCONCLUSIVA'});
      return validarDocumento(resposta,{reservaId:reserva?.id || null,payload:data,rota:path,
        ...(reserva?.execucaoSistema ? { execucaoSistema: reserva.execucaoSistema } : {})});
    };
    const fs12=prepararTransporteComandoFs12({payload:data,rota:path,method,params});
    // Raw e FS12 preservam seus contratos próprios de transporte e custódia.
    // Validar antes da conversão padrão do Axios, que descartaria chaves repetidas.
    const { idSistema, idServico } = data?.pedidoDados || {};
    const pagamento = (idSistema === 'PARCSN' && idServico === 'DETPAGTOPARC165')
      || (idSistema === 'PARCMEI' && idServico === 'DETPAGTOPARC205')
      || (idSistema === 'PGDASD' && ['CONSDECLARACAO13', 'CONSULTIMADECREC14'].includes(idServico))
      || (idSistema && idServico && idSistema === SERPRO_PAGTOWEB_SYSTEM && idServico === SERPRO_PAGTOWEB_SERVICE_COMPROVANTE);
    const conferirPgdas = (!raw || emissaoDas) && !fs12 && data?.pedidoDados?.idSistema === 'PGDASD'
      && SERVICOS_PGDAS_CONCLUSIVOS.has(data?.pedidoDados?.idServico);
    await conferirContextoCicloFiscal();
    await conferirContribuinteCicloFiscal(data?.contribuinte?.numero);
    const cache = fs12 ? null : await lerResposta(data, path, undefined, { comReserva: emissaoDas });
    const salva = emissaoDas && cache !== null ? cache.resposta : cache;
    if (salva !== null) {
      // O cache admite somente HTTP 200; corpo conflitante não autoriza nova chamada.
      const erro = conferirPgdas ? erroRespostaPgdasInconclusiva({ status: 200, data: salva }, emissaoDas) : null;
      if (erro) throw erro;
      if (emissaoDas) {
        if (!cache.reservaId)
          throw Object.assign(new Error('A origem da resposta DAS não está comprovada. Nenhuma nova guia foi preparada.'), { code: 'SERPRO_REGISTRO_INDETERMINADO', status: 409 });
        const reserva = await reservaDocumentoDas(data,path,undefined,{reservaId:cache.reservaId,resposta:salva});
        if (!reserva) throw Object.assign(new Error('Resposta DAS sem reserva comprovada.'), { code: 'SERPRO_REGISTRO_INDETERMINADO', status: 409 });
        if(reserva && reserva.id!==cache.reservaId)throw Object.assign(new Error('A reserva mudou desde a leitura da resposta DAS.'),{code:'SERPRO_CHAMADA_EM_ANDAMENTO',status:409});
        try {
          const documento = await validarDas(salva,reserva);
          if(reserva.status !== 'ok') await concluirChamada(reserva,{httpStatus:200,recuperada:true});
          return documento;
        } catch (error) {
          if (error?.cacheDasDeclaracaoIncompativel !== true || reserva.status !== 'ok') throw error;
          await descartarCacheDasConcluido(data, path, reserva.id, salva);
          // No force or recursion: the normal authorization, cost and dispatch guards run below.
        }
      }
      else return raw ? { status: 200, data: salva, headers: {} } : salva;
    }
    // GUARDA DE CUSTO — antes de qualquer coisa, inclusive antes de autenticar. Este é o único
    // ponto central dos consumidores deste client, e a identificação (CNPJ + idServiço) sai do
    // próprio envelope `pedidoDados`: nenhuma chamada nova escapa por esquecimento do chamador.
    // Recusa vem como exceção `SerproGuardError` e sobe intacta até a tela.
    await conferirRotinaDas();
    const autorizacao = await autorizarChamada({ payload: data, rota: path });

    let runtime, tokens, httpsAgent;
    try {
      [runtime, tokens, httpsAgent] = await Promise.all([
        getResolvedSerproCredentials(), this.authService.authenticate(), this.authService.buildHttpsAgent(),
      ]);
    } catch (error) {
      await concluirChamada(autorizacao, { abortadaAuth: true, erroCodigo: error?.code || "SERPRO_AUTH_ERROR", erroMensagem: "Autenticação ou certificado indisponível antes do envio da operação." });
      if (error?.code?.startsWith('CICLO_FISCAL_') || error?.code?.startsWith('AUTOMACAO_EMPRESA_')) throw error;
      throw mapSerproError(error);
    }
    // Não está no catch HTTP: bloqueio antes da rede não é resultado fiscal incerto.
    try { await conferirRotinaDas(); }
    catch (error) {
      await concluirChamada(autorizacao, { abortadaAuth: true, erroCodigo: error.code,
        erroMensagem: 'Autorização da rotina DAS alterada antes do despacho.' });
      throw error;
    }
    await autorizarDespacho(autorizacao);
    let response;
    const observe=async received=>{
      if(!Buffer.isBuffer(received.data))throw Object.assign(new Error('Resposta fiscal sem bytes recuperáveis. Confira a tentativa antes de repetir.'),{code:'FS12_RESPOSTA_BYTES_INVALIDOS'});
      const receivedAt=new Date().toISOString();
      await custodiarRespostaComandoFs12(autorizacao,{corpo:received.data,httpStatus:received.status,recebidoEm:receivedAt});
      // Parse only after stage and durable custody. Malformed JSON remains recoverable.
      try{return {...received,data:JSON.parse(received.data.toString('utf8'))};}
      catch(cause){throw Object.assign(new Error('Resposta fiscal guardada, mas conteúdo inválido. Confira a tentativa antes de repetir.',{cause}),{code:'FS12_RESPOSTA_INVALIDA'});}
    };
    try {
      response = await axios.request({
        method,
        url: this.buildUrl(runtime.baseUrl, path),
        data:fs12?fs12.bytes:data,
        ...(pagamento && !fs12 ? { transformResponse: [jsonPagamento] } : {}),
        ...(fs12?{responseType:'arraybuffer',transformResponse:[value=>value],maxContentLength:16777216}:{}),
        params,
        timeout: runtime.timeoutMs,
        httpsAgent,
        // Q41 (SITFIS): permite ao chamador aceitar 202/304 sem lançar (fluxo assíncrono).
        ...(typeof validateStatus === "function" ? { validateStatus } : {}),
        headers: {
          Authorization: `Bearer ${tokens.accessToken}`,
          jwt_token: tokens.jwtToken,
          Accept: "application/json",
          "Content-Type": "application/json",
          "Role-Type": "TERCEIROS",
          ...headers,
        },
      });
    } catch (error) {
      if(fs12 && error?.response) {
        const observed=await observe(error.response);
        await concluirChamada(autorizacao,{httpStatus:observed.status,
          erroCodigo:observed.status>=400?'HTTP_'+observed.status:null,
          erroMensagem:observed.status>=400?'Resposta HTTP de erro do provedor.':null});
        if(raw)return {status:observed.status,data:observed.data,headers:observed.headers};
        const mappedError=Object.create(error); mappedError.response=observed;
        throw mapSerproError(mappedError);
      }
      // Q43.2: no modo raw, o chamador quer inspecionar QUALQUER status (ex.: SITFIS 304 no /Apoiar,
      // que o axios teima em lançar mesmo com validateStatus). Se houver response, devolve-a em vez de lançar.
      if (raw && error?.response && !emissaoDas) {
        await concluirChamada(autorizacao, { httpStatus: error.response.status,
          erroCodigo: error.response.status >= 400 ? `HTTP_${error.response.status}` : null,
          erroMensagem: error.response.status >= 400 ? "Resposta HTTP de erro do provedor." : null });
        return { status: error.response.status, data: error.response.data, headers: error.response.headers };
      }
      const mapeado = (conferirPgdas && error?.response
        ? erroRespostaPgdasInconclusiva(error.response, emissaoDas) : null) || mapSerproError(error);
      // Erros também contam preventivamente para o teto; cobrança depende do extrato do provedor.
      await concluirChamada(autorizacao, {
        httpStatus: error?.response?.status ?? null,
        erroCodigo: mapeado?.code || "SERPRO_ERROR",
        // O código do SERPRO é genérico (`SERPRO_BUSINESS_ERROR` para tudo). É a MENSAGEM que
        // distingue "período desnecessário" de "declaração já transmitida" de "CNPJ sem procuração"
        // — o motivo ajuda a conciliar e corrigir tentativas sem resultado útil.
        erroMensagem: mapeado?.message || error?.message || null,
      });
      throw mapeado;
    }
    // Persistir antes de liberar a reserva e antes de interpretar PDF/gerar lançamentos.
    // Se falhar, a reserva permanece em aberto e impede uma repetição silenciosa.
    const erroPgdas = conferirPgdas ? erroRespostaPgdasInconclusiva(response, emissaoDas) : null;
    try { if(fs12) response=await observe(response); else if (!erroPgdas) await guardarResposta(data, path, response, undefined, { reservaId: autorizacao.id }); }
    catch (cause) {
      if(fs12)throw cause;
      const erro = new Error("A resposta SERPRO não pôde ser guardada. Confira a tentativa anterior antes de repetir.");
      erro.code = "SERPRO_REGISTRO_INDETERMINADO";
      throw erro;
    }
    if (emissaoDas && !erroPgdas && response.status === 200) {
      let documento;
      try { documento = await validarDas(response.data,autorizacao); }
      catch(error) {
        await concluirChamada(autorizacao,{httpStatus:200,erroCodigo:'SERPRO_PGDAS_RESPOSTA_INCONCLUSIVA',erroMensagem:error.message});
        throw error;
      }
      await concluirChamada(autorizacao,{httpStatus:200});
      return documento;
    }
    // Finalização fora do catch de rede: falha do ledger não vira segunda finalização nem retry fiscal.
    await concluirChamada(autorizacao, { httpStatus: response.status,
      erroCodigo: erroPgdas?.code || (response.status >= 400 ? `HTTP_${response.status}` : null),
      erroMensagem: erroPgdas?.message || (response.status >= 400 ? "Resposta HTTP de erro do provedor." : null) });
    if (erroPgdas) throw erroPgdas;
    return raw ? { status: response.status, data: response.data, headers: response.headers } : response.data;
  }

  async post(path, payload, options = {}) {
    return this.request({
      method: "POST",
      path,
      data: payload,
      headers: options.headers,
      params: options.params,
      raw: options.raw,
      validateStatus: options.validateStatus,
      validarDocumento: options.validarDocumento,
    });
  }
}
