import { avisoConsultaAnterior, divergenciaPagamento } from "../../serpro/lib/consultaResultado";
import { Modal } from "../../../../components/ui/Modal";
import { Button } from "../../../../components/ui/Button";

const ESTADOS_PAGAMENTO = {
  paid: "Pagamento confirmado via SERPRO", open: "Pagamento não localizado",
  NAO_LOCALIZADO: "Pagamento não localizado", DIVERGENTE: "Pagamento divergente — conferir",
  already_paid: "Confirmação já registrada — sem nova consulta",
  sem_numero_documento: "Sem número do documento — consulta não realizada",
  sem_vencimento_confirmado: "Sem vencimento confirmado — consulta não realizada",
  ainda_nao_vencida: "Ainda não vencida — consulta não realizada",
  fora_da_janela_d2: "Fora da janela de consulta da agenda",
  acompanhamento_exclusivo: "Pagamento acompanhado em outra rotina",
  guia_recalculada: "Guia recalculada — sem consulta automática",
  calendario_indisponivel: "Calendário indisponível — consulta pendente",
  intervalo_minimo: "Intervalo mínimo entre consultas ainda não atingido",
  consulta_em_andamento: "Consulta em andamento",
  identificacao_incompleta: "Confira a identificação da parcela",
  conferencia_manual: "Aguardando conferência manual",
};
const MOTIVOS = {
  lock_active: "Outra execução já está em andamento. Nenhuma nova execução foi iniciada.",
  serpro_disabled: "Integração SERPRO desativada. A consulta não foi realizada.",
  integration_disabled: "Integração desativada. A consulta não foi realizada.",
  SERPRO_PAGTOWEB_CONSULTA_NAO_CONCLUIDA: "Consulta sem conclusão. Este registro antigo não guardou o motivo detalhado; não significa que a guia não foi paga.",
};
// Traduções de apresentação; elegibilidade e decisões permanecem no servidor.
const MOTIVOS_ADN = {
  CONCLUIDA: 'Coleta documental concluída.',
  PENDENTE: 'Coleta documental incompleta. Confira o motivo antes da próxima execução.',
  ADN_CURSOR_CONTEXTO_NAO_CONFIRMADO: 'Origem do cursor legado não confirmada. Confira em Empresa → Automação → Coleta documental ADN.',
  ADN_CURSOR_CONTEXTO_DIVERGENTE: 'O cursor pertence a outra identidade ou ambiente. Confira sua origem antes de coletar.',
  ADN_IDENTIDADE_ALTERADA: 'A identidade da empresa mudou durante a coleta. Confira o cadastro antes de continuar.',
  ADN_CONFIGURACAO_ALTERADA: 'A seleção, agenda ou elegibilidade documental mudou. Confira a configuração desta empresa.',
  ADN_SYNC_IN_PROGRESS: 'Já existe uma coleta documental em andamento nesta empresa.',
  backoff_active: 'Aguarde o intervalo de nova consulta determinado pelo ADN.',
  ADN_COLETA_INDISPONIVEL: 'Não foi possível concluir a coleta documental. Confira a execução antes de tentar novamente.',
  ADN_COLETA_INCOMPLETA: 'A coleta documental ficou incompleta. Confira as pendências antes da próxima execução.',
  ADN_RESPOSTA_INCONCLUSIVA: 'O ADN não confirmou a conclusão da consulta. Confira o resultado antes de tentar novamente.',
  ADN_REJEICAO: 'O ADN recusou a consulta documental. Confira o retorno e as condições de acesso desta empresa.',
  CERT_RESOLUTION_FAILED: 'Não foi possível obter o certificado da empresa. Confira seu cadastro e acesso ao certificado.',
  CICLO_FISCAL_PAUSADO: 'As automações estão pausadas. Confira a pausa geral antes da próxima coleta.',
  NO_COMPANY_CERT: 'Certificado A1 próprio indisponível. Confira o certificado desta empresa.',
  cert_error: 'Não foi possível utilizar o certificado. Confira o certificado desta empresa.',
  COMPANY_SUSPENDED: 'Empresa suspensa. Confira a situação cadastral antes da coleta.',
  PORTAL_CLIENT_NOT_FOUND: 'Empresa não localizada. Confira o cadastro antes da coleta.',
  AUTOMACAO_EMPRESA_PAUSADA: 'Automações desta empresa pausadas. Confira a configuração antes da próxima coleta.',
  ADN_CURSOR_SEM_AVANCO: 'Documentos recebidos sem avanço do cursor. O ponto de retomada foi preservado; confira a captura incompleta.',
  ADN_LIMITE_PAGINACAO: 'Limite de páginas atingido. Os documentos confirmados foram preservados; a coleta permanece incompleta.',
};
const texto = valor => MOTIVOS[valor] || ESTADOS_PAGAMENTO[valor] || (typeof valor === "string" ? valor : "");
const textoAdn = valor => valor ? MOTIVOS_ADN[valor] || 'Não foi possível confirmar a coleta documental. Confira os detalhes técnicos antes de tentar novamente.' : '';
function dataExecucao(run) {
  const data = new Date(run.finishedAt || run.startedAt || "");
  return Number.isNaN(data.getTime()) ? "Data não informada" : data.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
}
function ItemResultado({ item, indice, documental = false }) {
  const traduzir = documental ? textoAdn : texto;
  const motivo = avisoConsultaAnterior(item) || (item.status === "DIVERGENTE" && item.motivo ? divergenciaPagamento(item.motivo)
    : item.diagnostico?.mensagem || item.mensagem || item.message || traduzir(item.reason) || traduzir(item.error) || traduzir(item.status) || traduzir(item.skipped) || (item.ok === false ? "Não concluído" : "Retorno disponível"));
  return <section className="rotinas-resultado-item">
    <h4>{item.razao || item.companyName || item.companyId || item.guideId || item.parcelaId || `Consulta ${indice + 1}`}</h4>
    {(item.competencia || item.tipo) && <p className="text-muted">{[item.tipo, item.competencia].filter(Boolean).join(" · ")}</p>}
    <p>{motivo}</p>
    {item.diagnostico && (item.diagnostico.httpStatus || item.diagnostico.codigoSerpro) && <p className="text-muted">{[item.diagnostico.httpStatus && `HTTP ${item.diagnostico.httpStatus}`, item.diagnostico.codigoSerpro].filter(Boolean).join(" · ")}</p>}
    {item.aviso && <p>{item.aviso.status === "ENVIADO" ? "Aviso enviado ao cliente." : item.aviso.status === "JA_ENVIADO" ? "Cliente já avisado; sem novo envio." : item.aviso.status === "IGNORADO" ? "Aviso não enviado: pagamento ou confirmação precisa ser conferido." : "Aviso pendente para o contador; nenhuma nova consulta à Receita será feita automaticamente."}</p>}
    {item.aviso?.mensagem && <p>{item.aviso.mensagem}</p>}
    {(item.aviso?.resultados || []).filter(r => r.mensagem && !["ENVIADO", "JA_ENVIADO"].includes(r.status)).map((r, j) => <p key={j}>{r.mensagem}</p>)}
    {(Array.isArray(item.parcelas) ? item.parcelas : []).map((parcela, j) => <p key={j}>Parcela {parcela.anoMes || parcela.anoMesParcela || parcela.numeroParcela || "consultada"}: {texto(parcela.reason) || texto(parcela.error) || texto(parcela.status)}</p>)}
  </section>;
}
function GrupoResultado({ resultado, titulo, documental = false }) {
  if (!resultado || typeof resultado !== "object") return null;
  const dados = resultado.summary && typeof resultado.summary === "object" ? { ...resultado, ...resultado.summary } : resultado;
  const itens = [...(Array.isArray(dados.results) ? dados.results : []), ...(Array.isArray(dados.extratoResults) ? dados.extratoResults : []), ...(Array.isArray(dados.parcelaResults) ? dados.parcelaResults : [])];
  const parcelas = dados.parcelas && !Array.isArray(dados.parcelas) ? dados.parcelas : null;
  const metricas = [["totalCompanies", "Empresas"], ["captured", "Capturas"], ["failed", "Falhas"], ["total", "Total"], ["paid", "Pagamentos confirmados"], ["open", "Pagamentos não localizados"], ["errors", "Erros"]].filter(([chave]) => typeof dados[chave] === "number");
  const traduzir = documental ? textoAdn : texto;
  const mensagem = dados.mensagem || dados.message || traduzir(dados.error) || traduzir(dados.reason);
  return <section className="rotinas-resultado-grupo">
    {titulo && <h3>{titulo}</h3>}
    {dados.ok === false && <p>Execução com falha.</p>}
    {mensagem && <p>{mensagem}</p>}
    {dados.firstError && dados.firstError !== dados.error && dados.firstError !== mensagem && <p>{traduzir(dados.firstError) || dados.firstError?.message || dados.firstError?.mensagem}</p>}
    {dados.skipped && !mensagem && <p>Execução não realizada. {traduzir(dados.skipped)}</p>}
    {dados.serproSkipped && <p>{texto(dados.serproSkipped)}</p>}
    {metricas.length > 0 && <dl className="rotinas-resultados-resumo">{metricas.map(([chave, label]) => <div key={chave}><dt>{label}</dt><dd>{dados[chave]}</dd></div>)}</dl>}
    {dados.divergentes > 0 && typeof dados.paid !== "number" && <p>{dados.divergentes} empresa(s) com divergência fiscal para conferir.</p>}
    {dados.avisosEnviados > 0 && <p>{dados.avisosEnviados} aviso(s) de pagamento enviado(s).</p>}
    {dados.avisosPendentes > 0 && <p>{dados.avisosPendentes} aviso(s) aguardam ação do contador. Confira o canal e o destinatário.</p>}
    {itens.map((item, i) => <ItemResultado key={`${item.companyId || item.guideId || "item"}-${i}`} item={item} indice={i} documental={documental} />)}
    {parcelas && <GrupoResultado resultado={parcelas} titulo="Parcelas" documental={documental} />}
    {Array.isArray(dados.parcelas) && dados.parcelas.map((item, i) => <ItemResultado key={`parcela-${i}`} item={item} indice={i} documental={documental} />)}
  </section>;
}
export function ResultadoRotinaModal({ row, titulo, onClose }) {
  if (!row?.lastRun) return null;
  const documental = row.routine === "coleta_documental_adn";
  const run = row.lastRun;
  const resultado = run.result || {};
  const pagamento = resultado.summary || resultado;
  const parcial = row.routine === "pagamento" && (pagamento.partial || pagamento.truncado || pagamento.parcelas?.truncado
    || pagamento.divergentes > 0 || pagamento.pendentes > 0 || pagamento.errors > 0
    || pagamento.results?.some?.(item => ["DIVERGENTE", "error", "intervalo_minimo", "consulta_em_andamento"].includes(item?.status)));
  const captura = row.manual && (resultado.pgdasd || resultado.dctfweb);
  return <Modal titulo={`Resultado — ${titulo}`} tamanho="lg" className="rotinas-resultado-modal" aoFechar={onClose} fecharAoClicarFundo={false} rodape={<Button variant="secondary" onClick={onClose}>Fechar</Button>}>
    <p className="text-muted">{row.manual ? "Execução manual" : "Execução programada"} · {dataExecucao(run)}</p>
    <p>{row.interrupted ? "Execução interrompida" : parcial ? "Resultado parcial — confira os pagamentos" : run.status === "SUCCEEDED" ? "Concluída" : run.status === "FAILED" ? "Execução com pendências" : run.status === "RUNNING" ? "Em execução" : "Retorno recebido"}</p>
    {parcial && (pagamento.truncado || pagamento.parcelas?.truncado) && !/limite/i.test(pagamento.mensagem || "") && <p>Limite de consultas de parcelas atingido.</p>}
    {run.error && <p>{documental ? textoAdn(run.error) : texto(run.error)}</p>}
    {captura ? <><GrupoResultado resultado={resultado.pgdasd} titulo="DAS e extratos" /><GrupoResultado resultado={resultado.dctfweb} titulo="INSS" /></> : <GrupoResultado resultado={resultado} documental={documental} />}
    {!Object.keys(resultado).length && <p>Esta execução não disponibilizou detalhes do resultado.</p>}
    <p className="text-muted">{documental ? 'Coleta documental pelo ADN gratuito. Próximas execuções dependem da agenda, seleção da empresa, pausas, elegibilidade e intervalo de consulta. Confira as pendências indicadas; abrir este resultado não inicia nova coleta.' : 'Sem nova tentativa automática. Resultado incerto exige conferência antes de repetir e pode ter gerado custo.'}</p>
    <details><summary>Detalhes técnicos</summary><pre className="rotinas-dados-tecnicos">{JSON.stringify({ error: run.error, result: resultado }, null, 2)}</pre></details>
  </Modal>;
}
