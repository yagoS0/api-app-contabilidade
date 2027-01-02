import { operationsDesignMock } from './operationsDesignMock';
import { criarSolicitacoesMock } from './solicitacoesMock';
const regrasConferenciaPorEmpresa = new Map();
import { avisosMock, revisaoMock, corrigirMock, conferirMock, retomarMock, estadoFechamentoMock, salvarFechamentoMock } from "./pagamentoClienteCorrecaoMock";
import { validarContratacaoExterna } from '../../../../../packages/shared/src/onboarding/contratacaoComercial.js';
import { criarDocumentosEmpresaMock } from './companyDocumentsMock';
import { validarDadosOnboarding } from "@contabilidade/shared/onboarding-dados";
import { combinarColetaPublica, combinarFichaInterna, preservarDadosPersistidos } from "@contabilidade/shared/onboarding";
import {withComposicaoParcelamentoMock} from './composicaoParcelamentoMock';
import { validarCronogramaParcelamento } from '../../../../../packages/shared/src/accounting/cronogramaParcelamento.js';
import { withFluxoCarteiraMock } from "./fluxoCarteiraMock";
import { normalizarDocumento } from "@contabilidade/shared/documentos-fiscais";
import { parametrosMunicipaisMock } from './parametrosMunicipaisMock';
import { criarRecorrenciasMock } from '@contabilidade/shared/nfse-recorrencias-mock';
import { criarAtendimentoMovelMock } from "./atendimentoMovelMock";
import { mockExecucoesRotinas, mockCarregarRotinas, mockSalvarRotinas } from "./rotinasMock";
import { criarMockAcompanhamentoParcelamentos } from "./acompanhamentoParcelamentosMock";
import { criarReformaFiscalMock } from './reformaFiscalMock';
import { criarApuracaoConsumoMock } from './apuracaoConsumoMock';
import { relatorioParcelasGuiasMock } from "./parcelasGuiasRelatorioMock";
import { importarNotasMock } from "./importarNotasMock";
import { checklistDosLancamentos } from '@contabilidade/shared/fechamento-contabil';
import { sinalizarPendenciaFechamento, projetarPendenciasContabeis, pagamentosDisponiveis } from '@contabilidade/shared/pendencias-contabeis';
import { createPendenciasManuaisMock } from './pendenciasManuaisMock';
import { criarMockComercial } from './comercialMock';
import { criarMockAgenda } from './agendaMock';
import { criarCompanyAutomationMock, aplicabilidadeRotinasMock } from './companyAutomationMock';
import { criarManualInssMock } from './manualInssMock';
import { criarMockTarefasCalendario } from './tarefasCalendarioMock';
import { expandirAgenda, normalizarAgenda, somarDiasAgenda, diasDaTarefa } from '../../../../../packages/shared/src/agenda.js';
import { mockRelatorios } from './mockRelatorios';
import { janelaRecorrente, cicloRecorrente } from '../../features/obrigacoes/lib/janelaRecorrente';
import { faker } from "@faker-js/faker";

faker.seed(20260127);

function defaultDelay(ms = 250) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Marcações de "sem movimento" feitas na sessão, chave `companyId|tipo|competencia`. Estado de VERDADE, não
// retorno fixo: o ciclo da guia só dá para conferir offline se marcar vazio realmente mudar o chip
// e o desfazer realmente voltar. Mock imutável passaria por esses caminhos sem testar nenhum.
const mockVazios = new Map(); // chave → { vazioEm, vazioPor, vazioMotivo }
// Guias cuja liberação já foi TENTADA nesta sessão do mock. A 1ª tentativa simula o lock global
// preso (`guides_email_lock`, TTL 5 min) e a 2ª envia — ver `liberarGuiaCliente`.
const mockLiberacoesTentadas = new Set();
const chaveVazio = (companyId, tipo, competencia) => `${companyId}|${String(tipo || "").toUpperCase()}|${competencia || ""}`;

// Chave do compliance → tipo de Guide (mesmo de-para do backend; PIS representa o grupo PIS/COFINS).
const MOCK_TRIBUTO_TIPO = {
  das: "SIMPLES", inss: "INSS", irpj: "IRPJ", csll: "CSLL", pisCofins: "PIS", iss: "ISS",
};

/**
 * Compliance do mock com o CICLO DE VIDA completo — os cinco estados que o chip desenha.
 *
 * Cada empresa cai num cenário diferente de propósito (pelo índice): sem isso a tela só mostraria
 * um estado e os outros quatro nunca seriam vistos antes de produção.
 */
function mockGuideComplianceRow({ companyId, indice = 0, hasProlabore, regimeTributario, competencia = "2026-02" }) {
  const regime = String(regimeTributario || "SIMPLES").toUpperCase();
  const presumido = regime === "LUCRO_PRESUMIDO" || regime === "LUCRO_REAL";
  const requeridos = {
    das: regime === "SIMPLES",
    inss: Boolean(hasProlabore),
    irpj: presumido, csll: presumido, pisCofins: presumido, iss: presumido,
  };

  // Cenário por empresa: 0 falta tudo · 1 gerada (falta enviar) · 2 enviada · 3 vazio · 4 conflito.
  //
  // ⚠ `falhou` NÃO entra neste rodízio, e sim na empresa MISTURADA abaixo. Um sexto cenário
  // deslocaria o cenário de todas as outras empresas — e, pior, cairia numa empresa qualquer da
  // lista, inclusive numa ZERADA, onde o card nem desenha chip (`empresaSemObrigacoes`). A empresa
  // misturada é onde ele precisa aparecer de qualquer forma: o ponto de `falhou` é justamente não
  // se confundir com `gerada`, e só lado a lado isso se confere.
  const cenario = indice % 5;
  // ⚠ UMA EMPRESA COM ESTADOS MISTURADOS, sempre.
  //
  // Sem ela, todas as guias de uma empresa compartilham o mesmo estado — e dois comportamentos
  // ficam impossíveis de ver: a regra de "individualizar os chips quando os estados divergem" (que
  // existe justamente para o Lucro Presumido) e o popover de um chip "enviada" sozinho, com canal e
  // ✓✓. Os dois só aparecem quando a empresa tem uma guia enviada ao lado de outra pendente.
  const misturada = indice === 1;
  const no = (chave) => {
    const required = requeridos[chave];
    if (!required) return { required: false, ok: true, state: "na" };

    const marcado = mockVazios.get(chaveVazio(companyId, MOCK_TRIBUTO_TIPO[chave], competencia));
    if (marcado) return { required, ok: true, state: "vazio", origem: "guia_vazia", ...marcado };

    if (misturada) {
      // PIS/COFINS já foi (por WhatsApp, lida); IRPJ ainda espera envio; o resto falta gerar.
      if (chave === "pisCofins") {
        return {
          required, ok: true, state: "enviada", guideId: `mock-guia-${companyId}-${chave}`,
          canalEnvio: "WHATSAPP", envioStatus: "lido", envioEm: new Date().toISOString(),
          envioDestino: "+55 (21) 99999-8888",
        };
      }
      if (chave === "irpj") {
        return { required, ok: true, state: "gerada", guideId: `mock-guia-${companyId}-${chave}`, emailStatus: "PENDING" };
      }
      // ⚠ CSLL com o envio FALHADO, ao lado do IRPJ apenas "gerada". Era este par que a tela não
      // sabia distinguir: os dois caíam em âmbar "gerada, falta enviar", e a guia que NÃO chegou ao
      // cliente tinha a mesma cara da que só está esperando a vez. Como nada drena
      // `emailNextRetryAt` (o laço saiu na Q55), ela ficava assim até alguém clicar por acaso.
      // `ok: true` de propósito — a guia existe; o que falhou foi o envio.
      if (chave === "csll") {
        return {
          required, ok: true, state: "falhou", guideId: `mock-guia-${companyId}-${chave}`,
          emailStatus: "ERROR", emailAttempts: 3,
          emailLastError: "550 5.1.1 The email account that you tried to reach does not exist",
        };
      }
      return { required, ok: false, state: "missing" };
    }

    if (cenario === 1) return { required, ok: true, state: "gerada", guideId: `mock-guia-${companyId}-${chave}`, emailStatus: "PENDING" };
    // ⚠ Metade das enviadas sai por WhatsApp no mock, de propósito: o popover mostra canal e as
    // confirmações ✓✓ que só o WhatsApp dá, e um mock 100% e-mail nunca exercitaria esse caminho.
    if (cenario === 2) {
      const porWhats = indice % 2 === 0;
      return {
        required, ok: true, state: "enviada", guideId: `mock-guia-${companyId}-${chave}`,
        emailStatus: porWhats ? null : "SENT",
        emailSentAt: porWhats ? null : new Date().toISOString(),
        canalEnvio: porWhats ? "WHATSAPP" : "EMAIL",
        envioStatus: porWhats ? "lido" : "enviado",
        envioEm: new Date().toISOString(),
      };
    }
    if (cenario === 3) return { required, ok: true, state: "vazio", origem: "guia_vazia", vazioEm: new Date().toISOString(), vazioPor: "Usuario Mock", vazioMotivo: null };
    if (cenario === 4) return { required, ok: false, state: "conflito", faturamento: 17640, origem: "sem_faturamento", vazioEm: new Date().toISOString(), vazioPor: "Usuario Mock" };
    return { required, ok: false, state: "missing" };
  };

  // ⚠ Uma empresa a cada três tem PARCELA no mês, e ela convive com o DAS em vez de substituí-lo.
  // O mock precisa exercitar isso: enquanto a parcela satisfazia o nó do DAS, a tela mostrava a
  // empresa em dia com um DAS que nunca existiu — e nenhum mock mostrava a diferença.
  const temParcela = requeridos.das && indice % 3 === 0;
  const parcDas = temParcela
    ? {
      required: true, ok: true, state: cenario === 2 ? "enviada" : "gerada",
      guideId: `mock-parcela-${companyId}`,
      emailStatus: cenario === 2 ? "SENT" : "PENDING",
      emailSentAt: cenario === 2 ? new Date().toISOString() : null,
      tipoParcelamento: "PARCSN", numeroParcelamento: "1234567",
      numeroParcela: 3, quantidadeParcelas: 60,
    }
    : { required: false, ok: true, state: "na" };

  const nos = {
    das: no("das"), inss: no("inss"), irpj: no("irpj"),
    csll: no("csll"), pisCofins: no("pisCofins"), iss: no("iss"), parcDas,
  };
  return {
    competencia,
    ...nos,
    expected: requeridos.inss ? "INSS" : requeridos.das ? "SIMPLES" : null,
    ok: Object.values(nos).every((n) => n.ok),
  };
}

function makeCompanies(count = 6) {
  return Array.from({ length: count }).map((_, i) => {
    const companyId = faker.string.uuid();
    const ownerEmail = faker.internet.email().toLowerCase();
    const hasProlabore = i === 0;
    // Folha e pró-labore variam em empresas DIFERENTES de propósito: é o que deixa conferir na
    // tela que os dois selos são independentes, em vez de sempre aparecerem juntos.
    const temFolha = i === 1 || i === 2;
    const regimeTributario = i === 1 ? "LUCRO_PRESUMIDO" : "SIMPLES";
    // Certificado A1: a MAIORIA em dia, uma sem e uma vencida. O selo só aparece na exceção, então
    // um mock onde nenhuma empresa tem cert faz a pílula aparecer em todas — e aí ela não distingue
    // ninguém, que é exatamente o defeito que ela existe para evitar.
    const semCert = i === 3;
    const certVencido = i === 4;
    const certExpiresAt = certVencido
      ? new Date(Date.now() - 40 * 24 * 3600 * 1000).toISOString()
      : new Date(Date.now() + 200 * 24 * 3600 * 1000).toISOString();
    // Empresa zerada (sem movimento): a coluna de guias precisa dizer isso em vez de listar chips.
    const empresaZerada = i === 5;
    // ⚠⚠ O PAPEL VARIA, e a lista semeada NÃO O TINHA — só `buildCompanyPayload` (a CRIAÇÃO) o
    // definia. Efeito medido no navegador em 26/08/2026: as seis empresas do mock chegavam sem
    // `myRole`, e o escopo GLOBAL da resolução de pendência aparecia **sempre bloqueado**. O ramo de
    // administrador era inalcançável offline — a QUINTA vez nesta rodada que o mock esconde um ramo.
    //
    // ⚠ Os dois papéis precisam existir: só FIRM_ADMIN esconderia a recusa (e a frase que nomeia a
    // quem pedir); só ACCOUNTANT esconderia a opção que a entrega inteira existe para dar.
    const myRole = i === 1 || i === 4 ? "ACCOUNTANT" : "FIRM_ADMIN";
    // ⚠ O MUNICÍPIO EMISSOR EM DUAS SITUAÇÕES, porque são duas telas diferentes.
    // Em produção (medido) 32 das 33 empresas são do Rio e uma é de Mangaratiba/RJ, e NENHUMA tem
    // o código IBGE preenchido — a coluna nasceu vazia de propósito. O mock precisa dos dois casos:
    // sem código (a empresa NÃO emite, e é isso que o cadastro e o assistente têm de dizer ANTES da
    // tentativa) e com código (o caminho normal). Só a de Mangaratiba vem configurada.
    // `municipio`/`uf` são texto do `PortalClient` e existem no payload real; aqui eles alimentam a
    // CONFERÊNCIA ao lado do seletor — nunca a escolha.
    const ehMangaratiba = i === 2;
    return {
      companyId,
      myRole,
      razao: i === 4 ? "Talbot Pereira Consultoria (demo)" : i === 5 ? "Klaus Nigro Tráfego Pago (demo)" : faker.company.name(),
      parcelamentoDemoAtrasos: i === 4 ? 3 : i === 5 ? 2 : 0,
      cnpj: faker.helpers.replaceSymbols("##.###.###/####-##"),
      municipio: ehMangaratiba ? "Mangaratiba" : "Rio de Janeiro",
      uf: "RJ",
      ownerEmail,
      guideNotificationEmail: ownerEmail,
      hasProlabore,
      temFolha,
      empresaZerada,
      email: null,
      legacyCompany: {
        regimeTributario,
        tipoTributario: regimeTributario,
        certStorageKey: semCert ? null : `mock-cert-${companyId}`,
        certExpiresAt: semCert ? null : certExpiresAt,
        // ⚠ SEM ISSO A JANELA DE NF-e NÃO EXISTE OFFLINE. `renderCompanyDetailPage` só monta o
        // toggle NFS-e⇄NF-e com `legacyCompany.inscricaoEstadual` preenchida, e NENHUMA empresa do
        // mock tinha uma — metade da aba Notas Fiscais (e a NF-e, que é o caso FEIO: sem XML, sem
        // tomador e sem nenhum item) era inalcançável sem backend. Só a 2ª empresa tem IE: a maioria
        // dos clientes é de serviço, e ter IE em todas apagaria o caminho "empresa só de NFS-e".
        inscricaoEstadual: i === 1 ? "11.222.333" : "",
        // Código do IBGE (7 dígitos) — o `cLocEmi` da DPS. Nulo = empresa que ainda não emite.
        codigoMunicipioIbge: ehMangaratiba ? "3302601" : null,
        // ⚠ A CONFIGURAÇÃO DE EMISSÃO EM DOIS ESTADOS, e pelo mesmo motivo do município: são duas
        // telas diferentes. Medido em produção, NENHUMA das 33 empresas tem estes campos — as
        // colunas existem desde sempre e não havia formulário que as escrevesse. O mock precisa do
        // caso "empresa não configurada" (a maioria, que o cadastro e o assistente têm de recusar
        // ANTES da tentativa) e do caso configurado, para o caminho normal existir offline.
        // Só a de Mangaratiba vem completa — a mesma que já tinha município.
        inscricaoMunicipal: ehMangaratiba ? "1.234.567-8" : "",
        // ⚠ NADA aqui é derivado do CNAE nem da atividade: a lista da LC 116 e a do município não
        // existem no projeto. Estes valores são os do exemplo real de `docs/nfse-preenchimento.md`.
        codigoServicoNacional: ehMangaratiba ? "171201" : null,
        // ⚠ A empresa configurada nasce com DOIS códigos, não um — o caso que o dono descreveu
        // ("a empresa pode usar mais de uma atividade") precisa existir offline, senão o seletor,
        // o marcador de "qual a nota leva" e a escolha na emissão nunca são exercidos. Os dois
        // saem da lista OFICIAL versionada (`docs/lista-servico-nacional/`): 171201 é o do exemplo
        // real de `docs/nfse-preenchimento.md`, 010101 é o primeiro da lista.
        codigosServicoNacional: ehMangaratiba ? ["171201", "010101"] : [],
        codigoServicoMunicipal: ehMangaratiba ? "001" : null,
        rpsSerie: ehMangaratiba ? "00001" : null,
        // ⚠ BENEFÍCIO MUNICIPAL: a empresa configurada nasce SEM nenhum, e é assim que tem de ser
        // — benefício é exceção, não o normal, e um número inventado num mock viraria exemplo
        // copiado. O caminho com benefício se exercita digitando (a forma é `[0-9]{14}`); o
        // caminho SEM benefício é o que 33 de 33 empresas da carteira têm hoje.
        beneficioMunicipalNumero: null,
        beneficioMunicipalTipoReducao: null,
        beneficioMunicipalPRedBC: null,
        // ⚠ AS ATIVIDADES — é delas que sai a DESCRIÇÃO SUGERIDA da nota
        // (`notas/lib/descricaoSugerida.js`). Sem elas no mock, o assistente offline mostraria
        // "esta empresa não tem atividade cadastrada" em TODAS, e o caminho normal da sugestão
        // nunca seria exercido sem backend.
        //
        // ⚠ OS FORMATOS SÃO OS MEDIDOS EM PRODUÇÃO (33 empresas), e cada um existe aqui porque
        // produz um desfecho DIFERENTE na tela — um mock com só o caso feliz não exercitaria
        // nenhuma das recusas:
        //   i === 2  UMA atividade `código - descrição`  ⇒ SUGERE (o caminho normal)
        //   i === 0  VÁRIAS com descrição, e o `cnaePrincipal` desempata ⇒ sugere a do principal
        //   i === 1  VÁRIAS com descrição e principal que não casa ⇒ NÃO sugere, oferece as opções
        //   demais   códigos NUS, sem texto ⇒ NÃO sugere (não há de-para CNAE→texto no projeto)
        //
        // ⚠ O CAMINHO NORMAL FICA NA DE MANGARATIBA (`i === 2`) DE PROPÓSITO: ela é a ÚNICA que
        // está configurada para emitir, ou seja a única em que o assistente destrava até o fim.
        // Pendurar o caso feliz em outra empresa deixaria a sugestão preenchida só em telas que
        // param no passo 1 — e o caminho completo (sugestão → conferência → Emitir) nunca seria
        // percorrido offline. Os textos são descrições reais de CNAE, não inventadas para o mock.
        atividades: i === 2
          ? ["73.19-0-03 - Marketing direto"]
          : i === 0
            ? [
              "62.01-5-01 - Desenvolvimento de programas de computador sob encomenda",
              "62.04-0-00 - Consultoria em tecnologia da informação",
            ]
            : i === 1
              ? [
                "69.20-6-01 - Atividades de contabilidade",
                "70.20-4-00 - Atividades de consultoria em gestão empresarial",
              ]
              : ["71.12-0-00", "4120400", "4399101"],
        cnaePrincipal: i === 2 ? "7319003"
          : i === 0 ? "6204000"
            : i === 1 ? "8599604" // ⚠ NÃO está entre as atividades: é o caso "não dá para desempatar"
              : "7112000",
      },
      // ⚠ O PORTÃO DA EMISSÃO PELO CLIENTE nasce FECHADO em todas — é o default da coluna
      // (`emissaoClienteLiberada Boolean @default(false)`) e o que protege as empresas existentes.
      // Só a de Mangaratiba, a única que está configurada para emitir, vem LIBERADA: sem um caso
      // ligado offline, o bloco "quem liberou e quando" nunca é exercido e o botão de revogar não
      // tem como ser conferido. Data e nome fixos — o mock não inventa "agora".
      emissaoCliente: ehMangaratiba
        ? {
            liberada: true,
            liberadaEm: "2026-08-17T13:40:00.000Z",
            liberadaPor: "mock-user-contador",
            liberadaPorNome: "Contador do escritório",
          }
        : { liberada: false, liberadaEm: null, liberadaPor: null, liberadaPorNome: null },
      // Recalculado a cada `listCompanies` (ver abaixo) — aqui é só o valor inicial da carga.
      guideCompliance: mockGuideComplianceRow({ companyId, indice: i, hasProlabore, regimeTributario }),
      // C6: paridade com o real — o card usa estes campos pro toggle guias⇄"Enviado",
      // pro aviso de pendência fiscal (SITFIS) e pro selo PARC.
      guidesEnvio: { competencia: null, total: 2, enviadas: i % 3 === 0 ? 2 : 1, todasEnviadas: i % 3 === 0 },
      fiscalSituacao: i === 0 ? "COM_PENDENCIA" : i === 1 ? "EM_PARCELAMENTO" : i === 2 ? "REGULAR" : null,
      // ⚠ Uma consulta VELHA e uma NUNCA feita são casos diferentes e precisam dos dois no mock:
      // a velha rebaixa o chip para "Consultar (Xd)", a nunca feita mostra só "Consultar".
      fiscalCheckedAt: i === 0 || i === 1 ? new Date().toISOString()
        : i === 2 ? new Date(Date.now() - 45 * 86400000).toISOString()
          : null,
      temParcelamento: i === 1,
      // ⚠ SEM ISTO O MOCK NUNCA PRODUZ "Falta fechar". O campo não existia aqui, então a coluna
      // Apuração só sabia mostrar "falta apurar" e o estado âmbar — com seu tooltip de check-list —
      // não tinha como ser exercitado em lugar nenhum antes de ir para produção.
      apuracao: { apurada: i === 2 || i === 4, estado: i === 2 || i === 4 ? "transmitida" : null },
    };
  });
}

// Competência default da aba Guias (mês anterior) — a fixture de parcelamento precisa cair nela,
// senão só aparece depois de marcar "Ver todas as competências" e ninguém a encontra.
function competenciaAnteriorMock() {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/**
 * As DUAS caras de uma parcela de parcelamento, na empresa que tem `temParcelamento`.
 *
 * ⚠ As duas são `tipo:"SIMPLES"`, iguais ao DAS do mês — é esse o ponto. A segunda vem SEM
 * modalidade (parcelamento criado pelo caminho V1, que não grava `tipo` nem `numeroParcelamento`):
 * era ela que fazia a tela imprimir "Parc. SIMPLES", e sem ela no mock a correção não é conferível
 * offline.
 */
function makeParcelaGuides(company) {
  const competencia = competenciaAnteriorMock();
  const base = {
    portalClientId: company.companyId,
    tipo: "SIMPLES",
    competencia,
    status: "PROCESSED",
    emailStatus: "PENDING",
    paymentStatus: "OPEN",
    paymentStatusSource: "SERPRO",
    paymentConfirmedAt: null,
    serproLastCheckedAt: new Date().toISOString(),
    serproLastCheckResult: "FOUND",
    serproService: "GERARDAS161",
    canConfirmPayment: true,
    // ⚠ `true` de propósito, e não é descuido: é o que o backend real devolve.
    // `canGuideRecalculate` só olha `source`/`tipo`/pago, e a parcela é SERPRO + SIMPLES + OPEN —
    // por isso ela ganhava um "Recalcular" habilitado que emite o DAS do MÊS por cima dela. Com
    // `false` aqui, o mock desabilitava o botão por outro motivo e escondia o defeito offline.
    canRecalculate: true,
    vencimento: new Date(Date.now() + 7 * 86400000).toISOString(),
  };
  return [
    {
      ...base,
      id: `mock-parcela-completa-${company.companyId}`,
      valor: "812.44",
      parcelamentoId: `mock-parc-${company.companyId}`,
      parcelamentoTipo: "PARCSN",
      parcelamentoNumero: "1234567",
      parcelamentoLabel: "RE-PARCELAMENTO SIMPLES NACIONAL DE SET/OUT/2024",
      numeroParcela: 3,
      quantidadeParcelas: 10,
    },
    {
      ...base,
      id: `mock-parcela-sem-modalidade-${company.companyId}`,
      valor: "512.10",
      parcelamentoId: `mock-parc-v1-${company.companyId}`,
      parcelamentoTipo: null,
      parcelamentoNumero: null,
      parcelamentoLabel: "PARCELAMENTO INSS 2023 (lançado à mão)",
      numeroParcela: 4,
      quantidadeParcelas: 10,
    },
  ];
}

// ⚠ LINHA DIGITÁVEL NO MOCK — as QUATRO situações, em rodízio, para que nenhuma dependa de sorte
// para ser vista offline. As três AUSÊNCIAS são o que mais importa desenhar, e são as que mais
// facilmente ficam de fora de um mock.
//
// ⚠⚠ A LINHA É UMA SÓ, REAL E FIXA — o mock NÃO GERA linha digitável. Montar uma para cada valor
// sorteado exigiria um gerador de código de barras dentro do projeto, que é exatamente o que a
// regra proíbe: quem sabe montar aqui sabe montar em produção. Esta é uma linha de DAS real, cujos
// cinco dígitos verificadores fecham, e ela codifica R$ 3.422,00 — por isso a guia que a EXIBE tem
// o valor fixado nesse número: linha e valor precisam concordar, senão o mock desenharia como
// "disponível" justamente a divergência que a tela recusa a mostrar.
const LINHA_DIGITAVEL_REAL = "858800000342220003282624010720261829070844066762";
const VALOR_DA_LINHA = "3422.00";

function linhaDigitavelDoMock(seq) {
  const lidaEm = new Date().toISOString();
  switch (seq % 4) {
    case 0:
      return {
        valor: VALOR_DA_LINHA,
        linhaDigitavel: LINHA_DIGITAVEL_REAL,
        linhaDigitavelSituacao: "DISPONIVEL",
        linhaDigitavelMotivo: null,
        linhaDigitavelValorLidoCentavos: null,
        linhaDigitavelLidaEm: lidaEm,
      };
    case 1:
      return {
        linhaDigitavel: null,
        linhaDigitavelSituacao: "DIVERGENTE",
        linhaDigitavelMotivo: "valor_divergente_do_documento",
        linhaDigitavelValorLidoCentavos: 342200,
        linhaDigitavelLidaEm: lidaEm,
      };
    case 2:
      return {
        linhaDigitavel: null,
        linhaDigitavelSituacao: "NAO_ENCONTRADA",
        linhaDigitavelMotivo: "linha_digitavel_nao_encontrada_no_texto",
        linhaDigitavelValorLidoCentavos: null,
        linhaDigitavelLidaEm: lidaEm,
      };
    default:
      return {
        linhaDigitavel: null,
        linhaDigitavelSituacao: "NAO_TENTADA",
        linhaDigitavelMotivo: null,
        linhaDigitavelValorLidoCentavos: null,
        linhaDigitavelLidaEm: null,
      };
  }
}

// ⚠⚠ OS TRÊS CAMPOS QUE O RECÁLCULO PRECISA, no mock — e sem eles o aviso nasceria inalcançável
// offline, que é a OITAVA vez que este projeto perderia um ramo por isso.
//
// A regra de verdade é `application/guides/lib/recalculoDaGuia.js` (25 testes). Isto aqui reproduz a
// FORMA do payload, não a autoridade — mas reproduz os DOIS desfechos que importam:
//
//   · guia VENCIDA .......... o aviso âmbar, dizendo que a Receita gera OUTRA guia com juros e multa;
//   · guia EM ABERTO ........ o aviso neutro, sem promessa de acréscimo;
//   · vencimento DERIVADO ... a data sai marcada como ESTIMADA (guia sem `vencimento` gravado);
//   · DARF do PRESUMIDO ..... a espécie nova, que a tela do contador passa a oferecer.
function recalculoDoMock(guia) {
  const tipo = String(guia?.tipo || "").toUpperCase();
  const pago = String(guia?.paymentStatus || "").toUpperCase() === "PAID";
  const ehDarfLp = String(guia?.sourceFileId || "").startsWith("serpro:dctfweb:lp:");
  const especie = guia?.parcelamentoId ? null
    : tipo === "SIMPLES" ? "DAS_SIMPLES"
      : ehDarfLp ? "DARF_PRESUMIDO"
        : null;

  const estimado = !guia?.vencimento;
  const venceEm = guia?.vencimento
    ? new Date(guia.vencimento)
    : (() => {
      const m = String(guia?.competencia || "").match(/^(\d{4})-(\d{2})$/);
      return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]), 20)) : null;
    })();
  const vencida = String(guia?.paymentStatus || "").toUpperCase() === "OVERDUE"
    || (venceEm ? venceEm.getTime() < Date.now() : false);

  if (!especie || pago) {
    return { especieRecalculo: especie, canRecalculate: false, vencida, vencimentoEstimado: estimado, avisoDeRecalculo: null };
  }

  const dataTexto = venceEm ? venceEm.toISOString().slice(0, 10).split("-").reverse().join("/") : null;
  const custo = "⚠ Cada recálculo é uma chamada PAGA ao SERPRO, contra o teto mensal do escritório.";
  const aviso = vencida
    ? {
      vencida: true,
      especie,
      titulo: "Esta guia está vencida",
      texto: (dataTexto
        ? estimado
          ? `O vencimento não está gravado nesta guia; pela competência, ele seria por volta de ${dataTexto} — data ESTIMADA, confira no documento. `
          : `Ela venceu em ${dataTexto}. `
        : "")
        + "Recalcular NÃO atualiza esta guia: a Receita gera uma guia NOVA, com juros e multa, e o "
        + "valor a pagar será maior. " + custo,
      tom: "atencao",
    }
    : {
      vencida: false,
      especie,
      titulo: "Gerar a guia de novo",
      texto: `Esta guia ainda não venceu${dataTexto ? ` (vence em ${dataTexto}${estimado ? ", data estimada" : ""})` : ""}. `
        + "O recálculo pede uma guia nova à Receita com os mesmos valores. " + custo,
      tom: "neutro",
    };

  return { especieRecalculo: especie, canRecalculate: true, vencida, vencimentoEstimado: estimado, avisoDeRecalculo: aviso };
}

/**
 * ⚠⚠ OS ESTADOS DE ENVIO DA COLUNA "Envio" — um por guia fixa, para TODOS serem alcançáveis offline.
 *
 * Este projeto já foi mordido cinco vezes por ramo escondido no mock, e duas delas em 05/09/2026:
 * a tela dizia "sem opt-in" para quem recebia por e-mail (o mock exigia telefone) e ninguém via o
 * ramo "sem e-mail cadastrado" (o mock sempre tinha um). A coluna nova tem NOVE situações; sem
 * plantá-las aqui, oito só apareceriam numa empresa real, com uma guia real.
 *
 * ⚠ A ORDEM importa menos que a COBERTURA: cada entrada existe para um ramo de `lerEnvioDaGuia`.
 */
const ENVIOS_DO_MOCK = [
  // não enviada: bloco presente, sem canal nenhum
  { jaEnviada: false, canais: [] },
  // e-mail enviado (o terminal possível daquele canal)
  {
    jaEnviada: true,
    canais: [{ canal: "EMAIL", status: "enviado", destino: "financeiro@empresa.com.br", em: new Date().toISOString(), podeTentarDeNovo: null, tentativas: 1 }],
  },
  // ⚠ aceita pela Meta e SEM confirmação — o estado que a tela pintava de verde
  {
    jaEnviada: true,
    canais: [{ canal: "WHATSAPP", status: "enviado", destino: "5521999998888", em: new Date().toISOString(), podeTentarDeNovo: null, tentativas: 1 }],
  },
  // entregue (✓✓)
  {
    jaEnviada: true,
    canais: [{ canal: "WHATSAPP", status: "entregue", destino: "5521999998888", em: new Date().toISOString(), entregueEm: new Date().toISOString(), podeTentarDeNovo: null, tentativas: 1 }],
  },
  // lida
  {
    jaEnviada: true,
    canais: [{ canal: "WHATSAPP", status: "lido", destino: "5521999998888", em: new Date().toISOString(), entregueEm: new Date().toISOString(), lidoEm: new Date().toISOString(), podeTentarDeNovo: null, tentativas: 1 }],
  },
  // falhou, com o motivo REAL que a Meta deu em produção (limite de marketing por pessoa)
  {
    jaEnviada: false,
    canais: [{ canal: "WHATSAPP", status: "falhou", destino: "5521999998888", erroCodigo: "META_131049", erroMensagem: "A Meta limitou quantos templates deste tipo este cliente recebe por dia.", podeTentarDeNovo: true, tentativas: 1 }],
  },
  // ⚠ PARCIAL: um entregue, um falhado. Sem este caso, a falha some atrás do sucesso.
  {
    jaEnviada: true,
    canais: [
      { canal: "WHATSAPP", status: "entregue", destino: "5521999998888", entregueEm: new Date().toISOString(), podeTentarDeNovo: null, tentativas: 1 },
      { canal: "WHATSAPP", status: "falhou", destino: "5521988887777", erroCodigo: "META_131026", erroMensagem: "Este número não tem WhatsApp ou não pode receber mensagens.", podeTentarDeNovo: false, tentativas: 1 },
    ],
  },
  // os dois canais, os dois bem
  {
    jaEnviada: true,
    canais: [
      { canal: "EMAIL", status: "enviado", destino: "financeiro@empresa.com.br", em: new Date().toISOString(), podeTentarDeNovo: null, tentativas: 1 },
      { canal: "WHATSAPP", status: "entregue", destino: "5521999998888", entregueEm: new Date().toISOString(), podeTentarDeNovo: null, tentativas: 1 },
    ],
  },
  // ⚠ a tolerância do LEGADO: guia anterior a `envios_guia` — sem linha, valendo pelo `emailStatus`
  { jaEnviada: true, canais: [] },
];

function makeGuidesByCompany(companies) {
  const guidesByCompany = new Map();
  let seqLinha = 0;
  let seqEnvio = 0;
  for (const company of companies) {
    const guides = Array.from({ length: faker.number.int({ min: 3, max: 12 }) }).map(() => {
      const status = faker.helpers.arrayElement(["PROCESSED", "PROCESSED", "PROCESSED", "ERROR"]);
      const emailStatus = status === "ERROR" ? "ERROR" : faker.helpers.arrayElement(["PENDING", "SENT"]);
      const vencimento = faker.date.soon({ days: 20 }).toISOString();
      const paymentStatus = faker.helpers.arrayElement(["OPEN", "OPEN", "PAID", "OVERDUE"]);
      const base = {
        id: faker.string.uuid(),
        portalClientId: company.companyId,
        tipo: faker.helpers.arrayElement(["DAS", "FGTS", "INSS", "IRPJ", "SIMPLES"]),
        competencia: `${faker.number.int({ min: 2024, max: 2026 })}-${String(
          faker.number.int({ min: 1, max: 12 })
        ).padStart(2, "0")}`,
        valor: faker.finance.amount({ min: 120, max: 9500, dec: 2 }),
        vencimento,
        status,
        emailStatus,
        paymentStatus,
        paymentStatusSource: paymentStatus === "PAID" ? faker.helpers.arrayElement(["MANUAL", "SERPRO"]) : "SERPRO",
        paymentConfirmedAt: paymentStatus === "PAID" ? new Date().toISOString() : null,
        serproLastCheckedAt: new Date().toISOString(),
        serproLastCheckResult: paymentStatus === "PAID" ? "NOT_FOUND" : "FOUND",
        serproService: "GERARDAS12",
        canConfirmPayment: paymentStatus !== "PAID",
        // ⚠ Rodízio pelo catálogo: cada guia do mock cai num estado diferente da coluna "Envio", e
        // as nove situações ficam visíveis sem produção. Ver `ENVIOS_DO_MOCK`.
        envio: ENVIOS_DO_MOCK[seqEnvio++ % ENVIOS_DO_MOCK.length],
        // ⚠ Depois de `valor`, de propósito: no caso DISPONIVEL este bloco o sobrescreve para o
        // valor que a linha realmente codifica.
        ...linhaDigitavelDoMock(seqLinha++),
      };
      // ⚠ DEPOIS do objeto: `recalculoDoMock` lê `tipo`, `paymentStatus`, `vencimento` e
      // `competencia` da própria guia — calculá-lo antes olharia campos que ainda não existem.
      return { ...base, ...recalculoDoMock(base) };
    });
    if (company.temParcelamento) guides.unshift(...makeParcelaGuides(company));
    /**
     * ⚠⚠ O DAS RECALCULADO — o ÚNICO caso em que o badge "↻" existe, e ele era INALCANÇÁVEL
     * OFFLINE até 30/08/2026.
     *
     * `valorRecalculado` NÃO é coluna: ele nasce no ENRIQUECIMENTO de `listGuidesByCompany`, no
     * backend, que mostra o valor do EXTRATO do PGDAS-D como principal e o de COBRANÇA no badge. O
     * mock não passa por lá — então a célula com badge nunca aparecia no modo demonstração, e foi
     * por isso que o **"R$ R$ 323,83"** (um `R$` literal somado ao que `fmtMoney` já traz) viveu
     * até o dono achá-lo num print de produção.
     *
     * ⚠⚠ ELA VAI EM **TODA** EMPRESA, e não junto das parcelas. A primeira versão a pôs dentro de
     * `makeParcelaGuides`, que só roda na empresa com `temParcelamento` — e essa some do dashboard
     * quando o filtro de competência está ligado. Ramo plantado num lugar inalcançável continua
     * sendo ramo inalcançável.
     *
     * ⚠ Ela é DAS do mês, SEM `parcelamentoId` — é a distinção que o conserto do mesmo dia fez: a
     * PARCELA saiu do enriquecimento e nunca mais traz badge; o DAS continua trazendo.
     * ⚠ O par de valores é o real da ERISANGELA em 05/2026: extrato R$ 1.438,55, cobrança
     * R$ 1.552,63 (juros de 99,69 e multa de 14,39).
     */
    guides.unshift({
      id: `mock-das-recalculado-${company.companyId}`,
      portalClientId: company.companyId,
      tipo: "SIMPLES",
      competencia: competenciaAnteriorMock(),
      status: "PROCESSED",
      emailStatus: "SENT",
      // ⚠⚠ A GUIA FIXA CARREGA O ESTADO DO DEFEITO DE 05/09/2026: a Meta aceitou e não confirmou
      // nada. É o caso que a tela pintava de VERDE dizendo "enviado", e é o primeiro que aparece
      // ao abrir a aba — quem for mexer nesta coluna esbarra nele antes de qualquer outro.
      envio: {
        jaEnviada: true,
        canais: [{
          canal: "WHATSAPP", status: "enviado", destino: "5521999998888",
          em: new Date().toISOString(), podeTentarDeNovo: null, tentativas: 1,
        }],
      },
      paymentStatus: "OPEN",
      paymentStatusSource: "SERPRO",
      paymentConfirmedAt: null,
      serproService: "GERARDAS161",
      canConfirmPayment: true,
      canRecalculate: false,
      vencimento: new Date(Date.now() + 5 * 86400000).toISOString(),
      valor: "1438.55",
      valorRecalculado: 1552.63,
      parcelamentoId: null,
      parcelamentoLabel: null,
      numeroParcela: null,
      quantidadeParcelas: null,
      ...linhaDigitavelDoMock(seqLinha++),
    });
    // ⚠⚠ A DARF CONSOLIDADA DO LUCRO PRESUMIDO — sem ela o ramo `DARF_PRESUMIDO` do Recalcular
    // seria INALCANÇÁVEL offline, e ele é justamente o que a entrega de 27/08/2026 acrescentou.
    // ⚠ O que a identifica é o `sourceFileId`, NUNCA `tipo: "OUTRA"`: a guia de INSS/DCTFWeb é
    // "OUTRA" com `source: "SERPRO"` também. É a mesma leitura do backend.
    // ⚠ E ela nasce VENCIDA (competência de dois meses atrás, sem `vencimento` gravado), porque o
    // aviso que importa — "a Receita gera OUTRA guia, com juros e multa" — só aparece nesse caso.
    if (/PRESUMIDO|REAL/i.test(String(company.legacyCompany?.regimeTributario || ""))) {
      const compLp = competenciaAnteriorMock();
      const darfLp = {
        id: `mock-darf-lp-${company.companyId}`,
        portalClientId: company.companyId,
        tipo: "OUTRA",
        competencia: compLp,
        valor: "4820.55",
        valorOriginal: "4820.55",
        vencimento: null,
        status: "PROCESSED",
        emailStatus: "PENDING",
        // ⚠ PARCIAL: um destinatário recebeu, o outro não. Sem este caso no mock, a falha
        // continuaria sumindo atrás do sucesso — que é o defeito `envioParaExibir` documentado.
        envio: {
          jaEnviada: true,
          canais: [
            { canal: "WHATSAPP", status: "entregue", destino: "5521999998888", entregueEm: new Date().toISOString(), podeTentarDeNovo: null, tentativas: 1 },
            { canal: "WHATSAPP", status: "falhou", destino: "5521988887777", erroCodigo: "META_131026", erroMensagem: "Este número não tem WhatsApp ou não pode receber mensagens.", podeTentarDeNovo: false, tentativas: 1 },
          ],
        },
        paymentStatus: "OPEN",
        paymentStatusSource: "SERPRO",
        source: "SERPRO",
        sourceFileId: `serpro:dctfweb:lp:${String(company.cnpj || "").replace(/\D+/g, "")}:${compLp}`,
        serproService: "GERARGUIA31",
        canConfirmPayment: true,
        extracted: {
          composicao: [
            { codigo: "8109", tributo: "PIS", denominacao: "PIS", total: 260 },
            { codigo: "2172", tributo: "COFINS", denominacao: "COFINS", total: 1200 },
            { codigo: "2089", tributo: "IRPJ", denominacao: "IRPJ", total: 2280 },
            { codigo: "2372", tributo: "CSLL", denominacao: "CSLL", total: 1080.55 },
          ],
        },
      };
      guides.unshift({ ...darfLp, ...recalculoDoMock(darfLp) });
    }
    guidesByCompany.set(company.companyId, guides);
  }
  return guidesByCompany;
}

const mockCompanies = makeCompanies();
const reformaMock = criarReformaFiscalMock(mockCompanies);
const mockGuidesByCompany = makeGuidesByCompany(mockCompanies);
const acompanhamentoMock = criarMockAcompanhamentoParcelamentos({ empresas: mockCompanies, guias: mockGuidesByCompany });
const mockRecalculosGuias = new Map();

function registrarRecalculoGuiaMock(guia, valorAnterior, especie) {
  const registro = {
    guiaId: guia.id, recalculadoEm: new Date().toISOString(),
    valorAnterior: Number(valorAnterior), valorAtual: Number(guia.valor),
    escopoValor: "TOTAL_GUIA", especie,
  };
  mockRecalculosGuias.set(guia.id, registro);
  return registro;
}

function comRecalculoGuiaMock(companyId, entry) {
  // O vínculo é explícito: nunca associar por valor, tributo ou competência.
  const guiaId = entry.sourceGuideId || entry.sourceGuide?.id;
  const guia = (mockGuidesByCompany.get(companyId) || []).find((g) => g.id === guiaId);
  const registro = guia && mockRecalculosGuias.get(guiaId);
  return registro ? { ...entry, sourceGuide: { ...entry.sourceGuide, ...guia }, recalculoGuia: { ...registro } } : entry;
}

// ── Obrigações ────────────────────────────────────────────────────────────────────────────────
// Gera a janela de 12 meses com as MESMAS regras do backend (clamp do dia 31, fim de semana,
// defasagem da competência). Repetir a regra aqui é chato, mas um mock que devolvesse datas
// bonitas esconderia justamente o que precisa ser visto na tela.
function conciliarAgendaMock(anteriores, previstas) {
  const porCiclo = new Map(anteriores.map(oc => [oc.cicloChave, oc]));
  const resultado = previstas.map(oc => {
    const anterior = porCiclo.get(oc.cicloChave);
    porCiclo.delete(oc.cicloChave);
    if (!anterior) return oc;
    if (anterior.status === 'CONCLUIDA' || anterior.canceladaEm || anterior.janelaPersonalizada) return anterior;
    return { ...oc, ocorrenciaId: anterior.ocorrenciaId };
  });
  for (const anterior of porCiclo.values()) resultado.push(anterior.status === 'CONCLUIDA' || anterior.canceladaEm || anterior.janelaPersonalizada ? anterior : { ...anterior, foraDaRecorrencia: true });
  return resultado.sort((a,b) => a.dataInicio.localeCompare(b.dataInicio));
}

function mockCriarObrigacao(companyId, empresa, dados) {
  if (dados.agendaConfig) {
    const config = { ...normalizarAgenda(dados.agendaConfig), ...(dados.agendaConfig.vencimentoFiscal ? { vencimentoFiscal:dados.agendaConfig.vencimentoFiscal } : {}) };
    const hoje = new Date();
    const inicio = config.recorrencia === 'AVULSA' ? config.dataInicio : hoje.toISOString().slice(0,7)+'-01';
    const fim = config.recorrencia === 'AVULSA' ? config.dataFim : new Date(Date.UTC(hoje.getUTCFullYear()+1,hoje.getUTCMonth()+1,0)).toISOString().slice(0,10);
    const ehFeriado = data => Boolean(MOCK_FERIADOS[data]);
    const previstas = expandirAgenda(config,somarDiasAgenda(inicio,-15),fim,ehFeriado)
      .filter(p => config.recorrencia === 'AVULSA' || p.dataFim >= inicio || dados.ocorrencias?.some(oc => oc.cicloChave === p.cicloChave));
    if (config.recorrencia !== 'AVULSA' && !dados.ocorrencias?.length) {
      const primeira = expandirAgenda(config,somarDiasAgenda(config.dataInicio,-15),config.dataInicio,ehFeriado)[0];
      if (primeira && !previstas.some(p => p.cicloChave === primeira.cicloChave)) previstas.unshift(primeira);
    }
    const ocorrencias = previstas.filter(p => (!dados.excluidaAteCiclo || p.cicloChave > dados.excluidaAteCiclo) && (!dados.encerradaAPartirDe || p.cicloChave < dados.encerradaAPartirDe)).map(p => {
      const nominal = p.dataInicioOriginal || p.dataInicio;
      const [a,m] = nominal.split('-').map(Number);
      const fimDoPrazo = dados.tipo === 'TAREFA' ? p.dataFim : p.dataFimOriginal || p.dataFim;
      const venc = dados.tipo !== 'TAREFA' && ['MENSAL','TRIMESTRAL','SEMESTRAL','ANUAL'].includes(config.recorrencia) ? new Date(Date.UTC(a,m-1,Math.min(Number(dados.diaVencimento),new Date(Date.UTC(a,m,0)).getUTCDate()))) : new Date(config.vencimentoFiscal && ['DIARIA','SEMANAL'].includes(config.recorrencia) ? somarDiasAgenda(nominal,Math.round((+new Date(config.vencimentoFiscal)-+new Date(config.dataInicio))/86400000)) : config.recorrencia === 'AVULSA' && config.vencimentoFiscal ? config.vencimentoFiscal : fimDoPrazo);
      if (dados.tipo !== 'TAREFA' && dados.ajusteDiaUtil !== 'MANTER' && ['MENSAL','TRIMESTRAL','SEMESTRAL','ANUAL'].includes(config.recorrencia)) while([0,6].includes(venc.getUTCDay()) || ehFeriado(venc.toISOString().slice(0,10))) venc.setUTCDate(venc.getUTCDate()+(dados.ajusteDiaUtil === 'POSTERGAR' ? 1 : -1));
      const agendaConfig = config.ajusteDiaUtil === 'ANTECIPAR' ? {
        dataInicioOriginal: p.dataInicioOriginal, dataFimOriginal: p.dataFimOriginal,
        ...(p.horaInicio ? { diasAgendados: diasDaTarefa(p,ehFeriado).map(d => ({ dataInicio:d.dataInicio, dataFim:d.dataFim, dataInicioOriginal:d.dataInicioOriginal || d.dataInicio })) } : {}),
      } : undefined;
      return { ...p, agendaConfig, ocorrenciaId:crypto.randomUUID(), dataVencimento:venc.toISOString().slice(0,10), competenciaRef:new Date(Date.UTC(a,m-1-Number(dados.defasagemMeses || 0),1)).toISOString().slice(0,7), status:'PENDENTE', concluidaEm:null };
    });
    return { ...dados, agendaConfig:config, obrigacaoId:crypto.randomUUID(), companyId, empresa, ativa:true, ocorrencias, sobrescritaLocal:false };
  }
  if (dados.janelaTrabalho) janelaRecorrente("2026-09", dados.janelaTrabalho);
  const periodicidade = String(dados.periodicidade || "MENSAL").toUpperCase();
  const tipo = String(dados.tipo || "OBRIGACAO").toUpperCase();
  const diasPreparacao = Number(dados.diasPreparacao ?? 0);
  if (!["TAREFA", "OBRIGACAO"].includes(tipo) || !["AVULSA", "MENSAL", "TRIMESTRAL", "SEMESTRAL", "ANUAL"].includes(periodicidade)) {
    throw new Error("Tipo ou periodicidade inválidos.");
  }
  if (!Number.isInteger(diasPreparacao) || diasPreparacao < 0 || diasPreparacao > 365) throw new Error("Informe de 0 a 365 dias de preparação.");
  if (dados.verificador && (tipo === "TAREFA" || periodicidade === "AVULSA")) throw new Error("Tarefas e itens avulsos são concluídos manualmente.");
  const dataCivil = (valor) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(valor || ""))) throw new Error("Informe uma data válida.");
    const d = new Date(`${valor}T00:00:00.000Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== valor) throw new Error("Informe uma data válida.");
    return valor;
  };
  const dataInicio = periodicidade === "AVULSA" ? dataCivil(dados.dataInicio) : null;
  const dataFim = periodicidade === "AVULSA" ? dataCivil(dados.dataFim) : null;
  const dataVencimento = periodicidade === "AVULSA" ? dataCivil(tipo === "TAREFA" ? dataFim : dados.dataVencimento || dataFim) : null;
  if (dataInicio && dataFim < dataInicio) throw new Error("O fim não pode ser anterior ao início.");
  const diaPedido = Number(dados.diaVencimento) || 20;
  const ajuste = String(dados.ajusteDiaUtil || "ANTECIPAR").toUpperCase();
  const defasagem = dados.defasagemMeses == null ? 1 : Number(dados.defasagemMeses);
  const mesRef = dados.mesReferencia == null ? null : Number(dados.mesReferencia);

  const hoje = dados._inicioCiclo ? new Date(dados._inicioCiclo + "-01T00:00:00Z") : new Date();
  const ocorrencias = [];
  if (periodicidade === "AVULSA") {
    ocorrencias.push({
      ocorrenciaId: `mock-oc-${companyId}-${Math.random().toString(36).slice(2, 9)}`,
      dataInicio, dataFim, dataVencimento, competenciaRef: dataVencimento.slice(0, 7),
      status: "PENDENTE", concluidaEm: null, fonteConclusao: null,
    });
  }
  for (let i = 0; periodicidade !== "AVULSA" && i < 24 && ocorrencias.length < 12; i += 1) {
    const bruto = hoje.getUTCMonth() + i;
    const ano = hoje.getUTCFullYear() + Math.floor(bruto / 12);
    const mes = (bruto % 12) + 1;
    const cicloChave = String(ano) + '-' + String(mes).padStart(2, '0');
    const versoes = (dados.agendaVersoes || []).filter(v => v.aPartirDe <= cicloChave);
    const regras = versoes.filter(v => v.regra);
    const efetiva = { ...dados, ...(regras.length ? regras[regras.length - 1].regra : {}) };
    const periodicidade = efetiva.periodicidade;
    const mesRef = Number(efetiva.mesReferencia), diaPedido = Number(efetiva.diaVencimento);
    const ajuste = efetiva.ajusteDiaUtil, defasagem = Number(efetiva.defasagemMeses ?? 1), diasPreparacao = Number(efetiva.diasPreparacao || 0);
    if (periodicidade === "ANUAL" && mes !== mesRef) continue;
    if (periodicidade === "TRIMESTRAL" && (((mes - mesRef) % 3) + 3) % 3 !== 0) continue;
    if (periodicidade === "SEMESTRAL" && (((mes - mesRef) % 6) + 6) % 6 !== 0) continue;

    const ultimoDia = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
    const d = new Date(Date.UTC(ano, mes - 1, Math.min(diaPedido, ultimoDia)));
    if (ajuste !== "MANTER") {
      const passo = ajuste === "ANTECIPAR" ? -1 : 1;
      while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() + passo);
    }
    if (dados.excluidaAteCiclo && cicloChave <= dados.excluidaAteCiclo) continue;
    if (dados.encerradaAPartirDe && cicloChave >= dados.encerradaAPartirDe) continue;
    const janela = versoes.length ? versoes[versoes.length - 1].janela : dados.janelaTrabalho;
    const periodo = janelaRecorrente(cicloChave, janela);
    const compBruta = ano * 12 + (mes - 1) - Math.max(0, defasagem);
    const inicio = new Date(d);
    inicio.setUTCDate(inicio.getUTCDate() - diasPreparacao);
    ocorrencias.push({
      ocorrenciaId: `mock-oc-${companyId}-${ano}${String(mes).padStart(2, "0")}-${Math.random().toString(36).slice(2, 7)}`,
      dataVencimento: d.toISOString().slice(0, 10),
      cicloChave,
      dataInicio: periodo?.dataInicio || inicio.toISOString().slice(0, 10),
      dataFim: periodo?.dataFim || d.toISOString().slice(0, 10),
      competenciaRef: `${Math.floor(compBruta / 12)}-${String((compBruta % 12) + 1).padStart(2, "0")}`,
      status: "PENDENTE",
      concluidaEm: null,
      fonteConclusao: null,
    });
  }

  return {
    obrigacaoId: `mock-obr-${Math.random().toString(36).slice(2, 9)}`,
    companyId,
    empresa,
    nome: String(dados.nome || "").trim() || "Obrigação sem nome",
    categoria: String(dados.categoria || "").trim() || null,
    descricao: String(dados.descricao || "").trim() || null,
    tipo, dataInicio, dataFim, dataVencimento, diasPreparacao,
    janelaTrabalho: dados.janelaTrabalho || null, agendaVersoes: dados.agendaVersoes || [], encerradaAPartirDe: dados.encerradaAPartirDe || null,
    periodicidade,
    diaVencimento: diaPedido,
    mesReferencia: periodicidade === "MENSAL" ? null : mesRef,
    defasagemMeses: defasagem,
    antecedenciaLembreteDias: dados.antecedenciaLembreteDias == null ? 5 : Number(dados.antecedenciaLembreteDias),
    ajusteDiaUtil: ajuste,
    cor: dados.cor || null,
    ativa: dados.ativa === undefined ? true : Boolean(dados.ativa),
    verificador: dados.verificador || null,
    regraId: dados.regraId || null,
    sobrescritaLocal: false,
    ocorrencias,
  };
}

// Semente escolhida para cobrir os três casos que a tela precisa distinguir: uma que se conclui
// sozinha, uma manual com vencimento já passado (para o VENCIDA derivado aparecer) e uma anual.
const mockObrigacoes = mockCompanies.length
  ? [
      mockCriarObrigacao(mockCompanies[0].companyId, mockCompanies[0].razao, {
        nome: "Transmitir apuração do Simples",
        categoria: "fiscal",
        periodicidade: "MENSAL",
        diaVencimento: 20,
        verificador: "APURACAO_TRANSMITIDA",
      }),
      mockCriarObrigacao(mockCompanies[0].companyId, mockCompanies[0].razao, {
        nome: "Enviar folha ao cliente",
        categoria: "trabalhista",
        periodicidade: "MENSAL",
        diaVencimento: 5,
        defasagemMeses: 0,
      }),
      mockCriarObrigacao(mockCompanies[1]?.companyId || mockCompanies[0].companyId, mockCompanies[1]?.razao || mockCompanies[0].razao, {
        nome: "Entregar ECD",
        categoria: "fiscal",
        periodicidade: "ANUAL",
        mesReferencia: 5,
        diaVencimento: 31,
        defasagemMeses: 5,
        // ⚠ Janela de 60 dias, não os 5 do default. Numa obrigação ANUAL o lembrete de 5 dias é
        // irreal — e, com ele, a fixture pularia de "aguardando" direto para "urgente" na véspera,
        // deixando o ciclo que esta entrega acrescenta invisível offline. O número é escolha de
        // FIXTURE, não regra fiscal: quem declara a janela de verdade é o escritório.
        antecedenciaLembreteDias: 60,
      }),
    ]
  : [];

// Feriados de 2026 — os mesmos que `scripts/semear-feriados.mjs` grava, para a tela poder ser
// conferida no mock. Carnaval e Corpus Christi entram por decisão do dono (são ponto facultativo
// federal, não feriado, mas banco não opera).
const MOCK_FERIADOS = {
  "2026-01-01": "Confraternização Universal",
  "2026-02-16": "Carnaval (segunda)",
  "2026-02-17": "Carnaval (terça)",
  "2026-04-03": "Sexta-feira Santa",
  "2026-04-21": "Tiradentes",
  "2026-05-01": "Dia do Trabalho",
  "2026-06-04": "Corpus Christi",
  "2026-07-09": "Revolução Constitucionalista (SP)",
  "2026-09-07": "Independência do Brasil",
  "2026-10-12": "Nossa Senhora Aparecida",
  "2026-11-02": "Finados",
  "2026-11-15": "Proclamação da República",
  "2026-11-20": "Consciência Negra",
  "2026-12-25": "Natal",
};

// ── Regras do escritório ──────────────────────────────────────────────────────────────────────
const mockRegras = [];

const MOCK_ROTULO_REGIME = {
  SIMPLES: "Simples Nacional", LUCRO_PRESUMIDO: "Lucro Presumido", LUCRO_REAL: "Lucro Real",
};

function mockRegimeDaEmpresa(c) {
  return c.legacyCompany?.regimeTributario || null;
}

function mockEmpresasDoEscopo(escopo, filtros, excecoesIds = []) {
  const fora = new Set(excecoesIds);
  let alvo = mockCompanies.filter((c) => !fora.has(c.companyId));
  if (escopo === "SELECAO_MANUAL") {
    const ids = new Set(filtros?.empresasIds || []);
    alvo = alvo.filter((c) => ids.has(c.companyId));
  } else if (escopo === "POR_FILTRO") {
    const regimes = filtros?.regimes || [];
    if (filtros?.temFolha === true) alvo = alvo.filter((c) => c.temFolha);
    // Empresa sem regime declarado NÃO entra num filtro por regime — mesma regra do backend.
    if (regimes.length) alvo = alvo.filter((c) => regimes.includes(mockRegimeDaEmpresa(c)));
  }
  return alvo.map((c) => ({ companyId: c.companyId, razao: c.razao, cnpj: c.cnpj, temFolha: Boolean(c.temFolha) }));
}

function mockResumoEscopo(regra, total) {
  const sufixo = `${total} empresa${total === 1 ? "" : "s"}`;
  if (regra.escopo === "TODAS") return `Todas as empresas · ${sufixo}`;
  if (regra.escopo === "SELECAO_MANUAL") return `Empresas escolhidas à mão · ${sufixo}`;
  const partes = [];
  if (regra.filtros?.regimes?.length) partes.push(regra.filtros.regimes.map((r) => MOCK_ROTULO_REGIME[r] || r).join(", "));
  if (regra.filtros?.temFolha === true) partes.push("somente com folha");
  return `${partes.join(" · ") || "Todas"} · ${sufixo}`;
}

function mockPropagarRegra(regra) {
  const excecoesIds = (regra.excecoes || []).map((e) => e.companyId);
  const alvo = regra.ativa === false ? [] : mockEmpresasDoEscopo(regra.escopo, regra.filtros, excecoesIds);
  const alvoIds = new Set(alvo.map((e) => e.companyId));
  let criadas = 0, atualizadas = 0, puladas = 0;

  for (const empresa of alvo) {
    const atual = mockObrigacoes.find((o) => o.regraId === regra.regraId && o.companyId === empresa.companyId);
    // Sobrescrita local é pulada: a regra não apaga a escolha de quem editou na empresa.
    if (atual?.sobrescritaLocal) { puladas += 1; continue; }
    const nova = mockCriarObrigacao(empresa.companyId, empresa.razao, { ...regra });
    nova.regraId = regra.regraId;
    if (atual) {
      const concluidas = atual.ocorrencias.filter((oc) => oc.status === "CONCLUIDA");
      const jaTem = new Set(concluidas.map((oc) => oc.dataVencimento));
      nova.obrigacaoId = atual.obrigacaoId;
      const mudouJanela = ["diasPreparacao", "diaVencimento", "mesReferencia", "ajusteDiaUtil", "periodicidade"].some((campo) => String(nova[campo]) !== String(atual[campo]));
      nova.ocorrencias = nova.agendaConfig ? conciliarAgendaMock(atual.ocorrencias, nova.ocorrencias) : [...concluidas, ...nova.ocorrencias.filter((oc) => !jaTem.has(oc.dataVencimento)).map((oc) => {
        const anterior = atual.ocorrencias.find((item) => item.dataVencimento === oc.dataVencimento);
        return anterior ? (mudouJanela ? { ...oc, ocorrenciaId: anterior.ocorrenciaId, janelaPersonalizada: false } : anterior) : oc;
      })]
        .sort((a, b) => a.dataVencimento.localeCompare(b.dataVencimento));
      mockObrigacoes[mockObrigacoes.indexOf(atual)] = nova;
      atualizadas += 1;
    } else {
      mockObrigacoes.push(nova);
      criadas += 1;
    }
  }

  const removidas = mockObrigacoes.filter(
    (o) => o.regraId === regra.regraId && !alvoIds.has(o.companyId) && !o.sobrescritaLocal,
  );
  for (const o of removidas) mockObrigacoes.splice(mockObrigacoes.indexOf(o), 1);

  return { criadas, atualizadas, puladas, removidas: removidas.length, empresasNoEscopo: alvo.length };
}

const MOCK_TIPOS_DOC = ["CONTRATO_SOCIAL", "CARTAO_CNPJ", "INSCRICAO_ESTADUAL", "INSCRICAO_MUNICIPAL", "ALVARA", "PROCURACAO", "OUTRO"];
const MOCK_TIPO_DOC_LABELS = {
  CONTRATO_SOCIAL: "Contrato social", CARTAO_CNPJ: "Cartão CNPJ",
  INSCRICAO_ESTADUAL: "Inscrição estadual", INSCRICAO_MUNICIPAL: "Inscrição municipal",
  ALVARA: "Alvará", PROCURACAO: "Procuração", OUTRO: "Outro",
};
const mockDocumentos = [
  { id: "mock-doc-1", tipo: "CONTRATO_SOCIAL", nome: "Contrato social.pdf", mimeType: "application/pdf", bytes: 184320, validade: null, createdAt: "2026-03-10T12:00:00.000Z" },
  { id: "mock-doc-2", tipo: "CARTAO_CNPJ", nome: "Cartão CNPJ.pdf", mimeType: "application/pdf", bytes: 51200, validade: null, createdAt: "2026-05-02T12:00:00.000Z" },
  { id: "mock-doc-3", tipo: "ALVARA", nome: "Alvará de funcionamento.pdf", mimeType: "application/pdf", bytes: 92160, validade: "2026-12-31T00:00:00.000Z", createdAt: "2026-01-15T12:00:00.000Z" },
];
// A fixada é de propósito a MENOS importante e a MAIS antiga: é o caso que revela um orderBy
// ingênuo — nas duas ordenações ela tem que continuar em primeiro.
const mockAnotacoes = [
  { id: "mock-nota-1", texto: "Cliente prefere receber as guias até o dia 5.", importancia: "BAIXA", fixada: true, createdAt: "2026-02-01T12:00:00.000Z" },
  { id: "mock-nota-2", texto: "Sócio entrou em 04/2026 — conferir pró-labore.", importancia: "ALTA", fixada: false, createdAt: "2026-07-20T12:00:00.000Z" },
  { id: "mock-nota-3", texto: "Enviar balancete trimestral ao contador do grupo.", importancia: "MEDIA", fixada: false, createdAt: "2026-06-11T12:00:00.000Z" },
];
const documentosEmpresaMock = criarDocumentosEmpresaMock({ documentos: mockDocumentos, anotacoes: mockAnotacoes, tipos: MOCK_TIPOS_DOC, tipoLabels: MOCK_TIPO_DOC_LABELS });
// ── Cofre de senhas (mock com estado em memória) ─────────────────────────────────────────────
//
// ⚠ NENHUMA SENHA AQUI PARECE REAL, E ISSO É REGRA, NÃO ESTILO. Fixture entra no histórico do git
// para sempre; uma senha plausível num mock é indistinguível de uma senha vazada, e alguém acaba
// tentando-a em algum portal. Os valores abaixo se ANUNCIAM como falsos.
//
// ⚠ O mock guarda a senha num campo SEPARADO (`_senhaFalsa`) que a listagem nunca copia — é o
// espelho da invariante do backend (`select` sem `senhaCifrada`). Um mock que devolvesse a senha
// junto da lista faria a tela funcionar sem nunca exercitar o botão "Ver senha", que é o único
// caminho auditado, e o defeito só apareceria em produção.
let mockCredenciais = [
  {
    id: "mock-cred-1", rotulo: "gov.br", login: "12.345.678/0001-90",
    observacao: "Titular: sócio administrador.",
    senhaAtualizadaEm: "2026-05-14T12:00:00.000Z", createdAt: "2026-01-10T12:00:00.000Z",
    vezesRevelada: 3, _senhaFalsa: "SENHA-FALSA-DO-MOCK-nao-use",
  },
  {
    id: "mock-cred-2", rotulo: "Prefeitura (NFS-e)", login: "usuario.exemplo",
    observacao: null,
    senhaAtualizadaEm: null, createdAt: "2026-03-02T12:00:00.000Z",
    vezesRevelada: 0, _senhaFalsa: "OUTRA-SENHA-FALSA-DO-MOCK",
  },
  // ⚠ Sem senha, de propósito: é o caso que separa "não posso ver" de "não há o que ver". Sem ele
  // o estado `SEM_SENHA` e a primeira recusa de `podeVerSenha` nunca aparecem na tela.
  {
    id: "mock-cred-3", rotulo: "Portal do banco", login: null,
    observacao: "Acesso só pelo app, com biometria do sócio — não há senha a guardar.",
    senhaAtualizadaEm: null, createdAt: "2026-04-18T12:00:00.000Z",
    vezesRevelada: 0, _senhaFalsa: null,
  },
];
let mockInformacoes = [
  { id: "mock-info-1", rotulo: "Contador anterior", valor: "Escritório Exemplo — (11) 0000-0000", createdAt: "2026-02-08T12:00:00.000Z" },
  { id: "mock-info-2", rotulo: "Protocolo alvará", valor: "2026/000123-4", createdAt: "2026-06-01T12:00:00.000Z" },
];
// ⚠ O mock devolve `kms: false` de propósito: é o cenário de MENOR proteção, e é o único em que o
// aviso âmbar da tela aparece. Um mock com `kms: true` deixaria o caminho que o dono precisa
// enxergar (a chave-mestra numa variável de ambiente) sem nenhuma exibição.
const mockCofre = {
  kms: false,
  algoritmo: "AES-256-GCM",
  rotulo: "Chave derivada de CERT_SECRET_KEY (variável de ambiente do servidor)",
};

// Usuários do PORTAL DO CLIENTE — a credencial que o contador pode redefinir.
//
// ⚠ NENHUMA SENHA AQUI, nem falsa. O cofre acima tem `_senhaFalsa` porque lá o valor é recuperável
// de propósito; esta é bcrypt e não tem volta. Um campo de senha nesta fixture convidaria a tela a
// lê-lo, e a promessa de "exibida uma vez" quebraria no mock antes de quebrar em produção.
//
// Os dois usuários existem para a tela exercitar o caso do SEGUNDO usuário — hoje raro (33 de 33
// empresas têm um só), e exatamente por isso o ramo que nunca seria testado offline.
// ── CONTATOS DE WHATSAPP (F1, 02/09/2026) ────────────────────────────────────────────────────
// ⚠ DOIS RAMOS ALCANÇÁVEIS OFFLINE, de propósito: `mock-pc-1` tem DOIS contatos — um com opt-in
// (recebe) e um SEM (não recebe, e a linha diz) — e as outras empresas NENHUM (o formulário nasce
// aberto e a empresa "só sai por e-mail"). Este projeto foi mordido sete vezes por ramo que só
// existia em produção. O segundo contato está no FORMATO ANTIGO (8 dígitos, celular) para o aviso
// "corrija o cadastro" ser visível — o envio casa dígito a dígito, nunca tolera.
// ⚠ A chave é a PRIMEIRA empresa do mock (id gerado), e não uma string fixa: `mock-pc-1` não é o id
// de nenhuma empresa da listagem, e um ramo plantado numa chave que ninguém abre é ramo que ninguém
// vê no navegador — a lição da faixa de visita.
const PRIMEIRA_EMPRESA_MOCK = mockCompanies[0]?.companyId || "mock-pc-1";
let mockContatosWhatsapp = {
  [PRIMEIRA_EMPRESA_MOCK]: [
    {
      id: "mock-ctt-1", portalClientId: PRIMEIRA_EMPRESA_MOCK, nome: "Maria do Cliente", papel: "sócia",
      telefoneE164: "5521999998888", waId: null, optInEm: "2026-08-20T13:00:00.000Z",
      optInOrigem: "contrato", ativo: true, userId: "mock-user-cli-1",
      createdAt: "2026-08-20T13:00:00.000Z", updatedAt: "2026-08-20T13:00:00.000Z",
    },
    {
      id: "mock-ctt-2", portalClientId: PRIMEIRA_EMPRESA_MOCK, nome: "Financeiro", papel: "financeiro",
      telefoneE164: "552198887777", waId: null, optInEm: null, optInOrigem: null, ativo: true, userId: null,
      createdAt: "2026-08-21T13:00:00.000Z", updatedAt: "2026-08-21T13:00:00.000Z",
    },
  ],
};
let mockCanalPadraoEnvio = { [PRIMEIRA_EMPRESA_MOCK]: "WHATSAPP" };
// A 2ª empresa tem contato SEM opt-in: é o ramo "cai para e-mail — SEM_OPT_IN" da prévia do lote.
const SEGUNDA_EMPRESA_MOCK = mockCompanies[1]?.companyId || "mock-pc-2";
mockContatosWhatsapp[SEGUNDA_EMPRESA_MOCK] = [
  {
    id: "mock-ctt-3", portalClientId: SEGUNDA_EMPRESA_MOCK, nome: "Contato sem autorização", papel: null,
    // ⚠ COM e-mail e SEM opt-in: é o estado `SO_EMAIL` (recebe por e-mail, não recebe por WhatsApp).
    // A 1ª empresa é o espelho dele — telefone com opt-in e NENHUM e-mail —, e é ela que torna
    // alcançável offline o "sem e-mail cadastrado" do liberar. Um canal basta, nos dois sentidos.
    email: "contato@empresa2.com.br",
    telefoneE164: "5521977776666", waId: null, optInEm: null, optInOrigem: null, ativo: true, userId: null,
    createdAt: "2026-08-22T13:00:00.000Z", updatedAt: "2026-08-22T13:00:00.000Z",
  },
];
// As guias que já saíram por WhatsApp neste mock — é o que torna o REENVIO alcançável offline.
const mockGuiasEnviadasWhatsapp = new Set();

// A última prévia do lote por WhatsApp — é contra ela que a conferência do `executar` é medida.
let mockUltimaPreviaWhatsapp = null;
import { relatorioVencimentoMock, enviarVencimentoMock, previaVencimentoMock, preverLiberacaoVencimentoMock, liberarVencimentoMock } from "./guiasVencimentoMock";

// ── AS CONVERSAS (F5, 02/09/2026) — três fios, três ramos ─────────────────────────────────────
const AGORA_MOCK = Date.now();
const haMs = (ms) => new Date(AGORA_MOCK - ms).toISOString();
const mockConversasWhatsapp = [
  {
    // 1) vinculado, COM A IA, pendência aberta, janela aberta
    id: "mock-cv-1", telefoneE164: "5521999998888", nomePerfilProvedor: "Maria", portalClientId: PRIMEIRA_EMPRESA_MOCK,
    empresa: { id: PRIMEIRA_EMPRESA_MOCK, razao: mockCompanies[0]?.razao || "Empresa 1", cnpj: mockCompanies[0]?.cnpj || "" },
    atendidaPor: null, atendente: null, atendidaDesde: null, lidaAteEm: null, updatedAt: haMs(5 * 60_000),
    janela: { situacao: "ABERTA", permite: "TEXTO_LIVRE", expiraEm: new Date(AGORA_MOCK + 23 * 3600_000).toISOString(), avisos: [] },
    pendencia: { id: "mock-ap-1", tipo: "RECALCULAR_GUIA", codigo: "K9M3", expiraEm: new Date(AGORA_MOCK + 8 * 60_000).toISOString() },
    mensagens: [
      { id: "mock-m-1", direcao: "in", tipo: "text", corpo: "Bom dia, quanto devo esse mês?", autor: null, providerMessageId: "wamid.1", ocorridaEmProvedor: haMs(9 * 60_000), registradaEm: haMs(9 * 60_000) },
      { id: "mock-m-2", direcao: "out", tipo: "text", corpo: "Bom dia! Há 1 guia liberada em aberto: DAS de 08/2026, R$ 1.441,25, vencida em 20/08. Quer que eu mande o PDF ou monte a guia atualizada?", autor: "IA", providerMessageId: "wamid.2", ocorridaEmProvedor: null, registradaEm: haMs(8 * 60_000) },
      { id: "mock-m-3", direcao: "in", tipo: "text", corpo: "monta a atualizada", autor: null, providerMessageId: "wamid.3", ocorridaEmProvedor: haMs(6 * 60_000), registradaEm: haMs(6 * 60_000) },
      { id: "mock-m-4", direcao: "out", tipo: "text", corpo: "Montei o pedido; ele só sai com a sua confirmação.", autor: "IA", providerMessageId: "wamid.4", ocorridaEmProvedor: null, registradaEm: haMs(5 * 60_000) },
      { id: "mock-m-5", direcao: "out", tipo: "text", corpo: "Gerar a guia ATUALIZADA (com juros e multa)?\n\n• Guia: DAS · competência 2026-08\n• Valor atual: R$ 1.441,25 · vencimento 20/08/2026\n\nGera uma nova guia com juros e multa; pode demorar alguns segundos.\n\nPara confirmar, responda CONFIRMAR K9M3. Qualquer outra resposta cancela. Este pedido vale por 10 minutos.", autor: "SISTEMA", providerMessageId: "wamid.5", ocorridaEmProvedor: null, registradaEm: haMs(5 * 60_000) },
    ],
  },
  {
    // 2) vinculado, ASSUMIDO por mim, janela EXPIRADA
    id: "mock-cv-2", telefoneE164: "5521988887777", nomePerfilProvedor: "Financeiro", portalClientId: mockCompanies[1]?.companyId || "mock-pc-2",
    empresa: { id: mockCompanies[1]?.companyId || "mock-pc-2", razao: mockCompanies[1]?.razao || "Empresa 2", cnpj: mockCompanies[1]?.cnpj || "" },
    atendidaPor: "mock-user-1", atendente: { id: "mock-user-1", nome: "Usuario Mock", email: null }, atendidaDesde: haMs(2 * 24 * 3600_000), lidaAteEm: haMs(2 * 24 * 3600_000), updatedAt: haMs(2 * 24 * 3600_000),
    janela: { situacao: "EXPIRADA", permite: "SOMENTE_TEMPLATE", expiraEm: haMs(24 * 3600_000), avisos: ["chamada de voz do cliente também reabre a janela na Meta, e este sistema não registra chamadas: a janela calculada é um piso"] },
    pendencia: null,
    mensagens: [
      { id: "mock-m-6", direcao: "out", tipo: "template", corpo: "Guia DAS · 07/2026 · R$ 980,00 · vencimento 20/07/2026", autor: null, providerMessageId: "wamid.6", ocorridaEmProvedor: null, registradaEm: haMs(3 * 24 * 3600_000) },
      { id: "mock-m-7", direcao: "in", tipo: "text", corpo: "Recebi, obrigado. Posso pagar em duas vezes?", autor: null, providerMessageId: "wamid.7", ocorridaEmProvedor: haMs(2 * 24 * 3600_000 + 3600_000), registradaEm: haMs(2 * 24 * 3600_000 + 3600_000) },
      { id: "mock-m-8", direcao: "out", tipo: "text", corpo: "Vou verificar com o contador e te respondo.", autor: "HUMANO", providerMessageId: "wamid.8", ocorridaEmProvedor: null, registradaEm: haMs(2 * 24 * 3600_000) },
    ],
  },
  {
    // 3) NÃO vinculado — a fila (número sem cadastro)
    id: "mock-cv-3", telefoneE164: "5511977776666", nomePerfilProvedor: "Carlos", portalClientId: null, empresa: null,
    atendidaPor: null, atendente: null, atendidaDesde: null, lidaAteEm: null, updatedAt: haMs(30 * 60_000),
    janela: { situacao: "ABERTA", permite: "TEXTO_LIVRE", expiraEm: new Date(AGORA_MOCK + 23 * 3600_000).toISOString(), avisos: [] },
    pendencia: null,
    vinculo: { motivo: "DESCONHECIDO", empresasCandidatas: [], divergemPeloNonoDigito: false },
    mensagens: [
      { id: "mock-m-9", direcao: "in", tipo: "text", corpo: "Oi, é da contabilidade? Preciso da guia do mês", autor: null, providerMessageId: "wamid.9", ocorridaEmProvedor: haMs(31 * 60_000), registradaEm: haMs(31 * 60_000) },
      { id: "mock-m-10", direcao: "out", tipo: "text", corpo: "Não reconheci este número em nenhuma empresa. O escritório vai conferir o cadastro e responder por aqui.", autor: "SISTEMA", providerMessageId: "wamid.10", ocorridaEmProvedor: null, registradaEm: haMs(30 * 60_000) },
    ],
  },
  {
    // 4) ⚠ SEGUNDO fio da MESMA empresa do fio 1 — sem ele, "uma empresa com dois contatos falando"
    // é inalcançavel offline, e o seletor de contato da aba (F2) nasceria sem ramo para exercer.
    // O telefone casa com `mock-ctt-2` ("Financeiro"), então aqui o nome vem do CADASTRO e o do
    // perfil ("Fin. Empresa 1") DIVERGE dele — que e exatamente o par que a tela precisa distinguir.
    id: "mock-cv-4", telefoneE164: "552198887777", nomePerfilProvedor: "Fin. Empresa 1", portalClientId: PRIMEIRA_EMPRESA_MOCK,
    empresa: { id: PRIMEIRA_EMPRESA_MOCK, razao: mockCompanies[0]?.razao || "Empresa 1", cnpj: mockCompanies[0]?.cnpj || "" },
    atendidaPor: null, atendente: null, atendidaDesde: null, lidaAteEm: null, updatedAt: haMs(45 * 60_000),
    janela: { situacao: "ABERTA", permite: "TEXTO_LIVRE", expiraEm: new Date(AGORA_MOCK + 22 * 3600_000).toISOString(), avisos: [] },
    pendencia: null,
    mensagens: [
      // ⚠ A MENSAGEM DE MÍDIA — o uso mais comum num escritorio (o cliente fotografa um documento).
      // Ela so tem o PONTEIRO (`midiaProvedorId`): este sistema ainda nao baixa arquivo, e o balao
      // dizia `[image]`. Sem esta linha o ramo de `descricaoDaMidia` nao existe offline.
      { id: "mock-m-11", direcao: "in", tipo: "image", corpo: null, autor: null, providerMessageId: "wamid.11", midiaProvedorId: "media-mock-1", ocorridaEmProvedor: haMs(50 * 60_000), registradaEm: haMs(50 * 60_000) },
      { id: "mock-m-12", direcao: "in", tipo: "text", corpo: "mandei a foto do boleto que chegou aqui", autor: null, providerMessageId: "wamid.12", ocorridaEmProvedor: haMs(45 * 60_000), registradaEm: haMs(45 * 60_000) },
    ],
  },
];

// Caso sintético: a Meta notificou a entrada, mas omitiu texto e mídia.
mockConversasWhatsapp[3].mensagens.push({ id: "mock-indisponivel", conversaId: "mock-cv-4", canal: { id: "principal" },
  direcao: "in", tipo: "unsupported", corpo: null, autor: null, providerMessageId: "wamid.mock-indisponivel",
  ocorridaEmProvedor: haMs(40 * 60_000), registradaEm: haMs(40 * 60_000) });

// Cartões reais do contrato: novo snapshot, legado sem original, histórico pendente e arquivo ausente.
mockConversasWhatsapp[0].mensagens.unshift(
  { id: "mock-guia-original", direcao: "out", autor: "SISTEMA", tipo: "template", corpo: null, statusEnvio: "entregue", registradaEm: haMs(4 * 3600_000), cartaoGuia: { origem: "ORIGINAL_REGISTRADO", empresa: "Empresa de demonstração", cnpj: "11222333000181", tipo: "DAS", competencia: "2026-08", valor: 490.12, vencimento: "2026-09-21", tentativaId: "mock-tentativa-1", statusEnvio: "entregue", template: { nome: "guia_disponivel", idioma: "pt_BR", variaveis: ["Empresa de demonstração", "08/2026", "490,12"] }, arquivo: { nomeArquivo: "das-agosto.pdf", mimeType: "application/pdf", estado: "DISPONIVEL", podeAbrir: true, origem: "ORIGINAL_REGISTRADO" } } },
  { id: "mock-guia-legada", direcao: "out", autor: "SISTEMA", tipo: "template", corpo: null, statusEnvio: "enviado", registradaEm: haMs(3 * 3600_000), cartaoGuia: { origem: "RECUPERADO_DO_VINCULO", empresa: "Empresa de demonstração", tipo: "INSS", competencia: "2026-07", valor: 230.45, vencimento: "2026-08-20", arquivo: { nomeArquivo: "inss-associado.pdf", mimeType: "application/pdf", estado: "INDISPONIVEL", podeAbrir: false, origem: "RECUPERADO_DO_VINCULO" } } },
  { id: "mock-guia-pendente", direcao: "out", autor: "SISTEMA", tipo: "template", corpo: null, statusEnvio: "enviado", registradaEm: haMs(2 * 3600_000), cartaoGuia: { origem: "ORIGINAL_REGISTRADO", empresa: "Empresa de demonstração", tipo: "DAS", competencia: "2026-09", valor: 501.23, vencimento: "2026-10-20", historicoPendente: true } }
);
mockConversasWhatsapp[3].mensagens[0].arquivo = { nomeArquivo: "documento-recebido.jpg", mimeType: "image/jpeg", estado: "INDISPONIVEL", podeAbrir: false, origem: "ORIGINAL_REGISTRADO" };

// ⚠ O NOME DO CADASTRO, casado como no servidor: `(portalClientId, telefoneE164)`, digito a digito.
// Fio sem empresa nao tem contato por construcao — e isso e `null`, nunca um nome deduzido.
function contatoDoMock(c) {
  if (!c.portalClientId) return null;
  const k = (mockContatosWhatsapp[c.portalClientId] || []).find((x) => x.telefoneE164 === c.telefoneE164);
  return k ? { id: k.id, nome: k.nome, papel: k.papel || null } : null;
}

function paginaWhatsappMock(lista, cursor, limite) {
  const n = Math.min(200, Math.max(1, Number(limite) || 50));
  const indice = cursor ? lista.findIndex(x => x.id === cursor) : -1;
  if (cursor && indice < 0) { const e = new Error("Cursor inválido para esta consulta."); e.status = 400; e.code = "cursor_invalido"; throw e; }
  const restantes = lista.slice(indice + 1);
  const itens = restantes.slice(0, n);
  const temMais = restantes.length > n;
  return { itens, temMais, proximoCursor: temMais ? itens[itens.length - 1].id : null };
}

function recusarChatExcluidoMock(c) {
  if (c.excluidaEm) {
    const message = "Esta conversa está na lixeira. Restaure antes de continuar.";
    throw Object.assign(new Error(message), { status: 409, code: "CHAT_EXCLUIDO", payload: { error: "CHAT_EXCLUIDO", message } });
  }
}

function resumoMockDaConversa(c) {
  const ultima = c.mensagens[c.mensagens.length - 1] || null;
  const naoLidas = c.mensagens.filter((m) => m.direcao === "in" && (!c.lidaAteEm || m.registradaEm > c.lidaAteEm)).length;
  const d = String(c.telefoneE164);
  return {
    interlocutorId: `interlocutor-${c.telefoneE164}`,
    identidade: { estado: c.portalClientId ? "RECONHECIDA_NO_CADASTRO" : "NAO_VERIFICADA", origemNome: contatoDoMock(c) ? "CADASTRO" : "PERFIL", versao: 1 },
    relacionamento: { tipo: c.portalClientId ? "CLIENTE" : c.solicitacaoComercial ? "LEAD" : "A_IDENTIFICAR", motivo: c.portalClientId ? "CONTATO_ATIVO_CADASTRADO" : "CADASTRO_NAO_RECONHECIDO", fonte: "DEMONSTRACAO", versao: 1 },
    solicitacaoComercial: c.solicitacaoComercial || null,
    canalId: c.canalId || "principal", canais: [{ id: c.canalId || "principal", chave: c.canalId === "comercial" ? "Comercial" : "Principal", finalidade: c.canalId === "comercial" ? "COMERCIAL" : "PRINCIPAL", conversaId: c.id, janela: c.janela, podeResponder: c.janela?.situacao === "ABERTA" }],
    capacidades: { notaInterna: true, escoposNotas: [{ id: "pessoa", escopo: "PESSOA", rotulo: "Este contato" }, ...(c.portalClientId ? [{ id: c.portalClientId, escopo: "EMPRESA", portalClientId: c.portalClientId, rotulo: c.empresa?.razao || "Empresa" }] : [])] },
    id: c.id, telefoneE164: c.telefoneE164, telefoneMascarado: `+${d.slice(0, 2)}…${d.slice(-4)}`, nomePerfilProvedor: c.nomePerfilProvedor,
    portalClientId: c.portalClientId, empresa: c.empresa, atendidaPor: c.atendidaPor, atendente: c.atendente, atendidaDesde: c.atendidaDesde,
    naFilaDoEscritorio: Boolean(c.atendidaDesde && !c.atendidaPor), lidaAteEm: c.lidaAteEm, updatedAt: c.updatedAt,
    ultimaMensagem: ultima ? { direcao: ultima.direcao, tipo: ultima.tipo, corpo: ultima.corpo, registradaEm: ultima.registradaEm, autor: ultima.autor } : null,
    naoLidas, janela: c.janela, pendencia: c.pendencia, vinculo: c.portalClientId ? null : (c.vinculo || null),
    contato: contatoDoMock(c), escopoVerificado: c.escopoVerificado !== false, legadoNaoVerificado: Boolean(c.portalClientId && c.escopoVerificado === false), excluidaEm: c.excluidaEm || null,
  };
}

let mockUsuariosPortal = [
  {
    userId: "mock-user-cli-1",
    nome: "Maria do Cliente",
    email: "maria@empresa.com.br",
    papel: "OWNER",
    situacaoUsuario: "active",
    vinculadoEm: "2026-01-10T12:00:00.000Z",
    // A última troca foi do PRÓPRIO cliente — o estado que só existe porque é uma senha só.
    ultimaTroca: {
      origem: "CLIENTE_RECUPERACAO",
      em: "2026-08-11T09:14:00.000Z",
      autorUserId: "mock-user-cli-1",
      autorNome: null,
      autorEmail: null,
    },
  },
  {
    userId: "mock-user-cli-2",
    nome: "João Sócio",
    email: "joao@empresa.com.br",
    papel: "CLIENT_ADMIN",
    situacaoUsuario: "active",
    vinculadoEm: "2026-03-02T12:00:00.000Z",
    // Sem registro nenhum: a senha pode ter sido definida no provisionamento da empresa, que é
    // anterior a esta tabela existir. A tela diz isso, em vez de inventar uma data.
    ultimaTroca: null,
  },
];

// Consultas de notas em lote já disparadas nesta sessão — dá para sair da aba e voltar achando o
// resultado, que é o comportamento que evita o contador disparar (e pagar) de novo.
let mockCapturas = [];
const mockGuideSettings = {
  pdfReaderConfigured: true,
};
const mockSerproSettings = {
  enabled: false,
  environment: "homolog",
  authUrl: "https://autenticacao.sapi.serpro.gov.br/authenticate",
  baseUrl: "https://gateway.apiserpro.serpro.gov.br/integra-contador/v1",
  consumerKey: "",
  consumerSecretConfigured: false,
  scope: "",
  timeoutMs: 30000,
  fetchCron: "0 7 5 * *",
  certificate: {
    hasCertificate: false,
    originalName: null,
    uploadedAt: null,
    expiresAt: null,
    passwordConfigured: false,
  },
  source: {
    usingEnvBaseUrl: false,
    usingEnvConsumerKey: false,
    usingEnvConsumerSecret: false,
  },
};
let mockSerproLastRun = {
  key: "serpro_pgdasd_log:mock",
  updatedAt: new Date().toISOString(),
  value: {
    worker: "serpro_pgdasd",
    createdAt: new Date().toISOString(),
    competencia: "2026-04",
    summary: {
      totalCompanies: 4,
      captured: 2,
      failed: 1,
      skippedByProcuration: 1,
      durationMs: 1842,
    },
  },
};
const mockSerproProcurationByCompany = new Map();

// Plano de contas mock (por empresa)
const mockChartOfAccounts = new Map();
// Sequencial das notas emitidas no mock — número e chave precisam ser distintos a cada emissão,
// senão duas notas seguidas pareceriam a mesma na tela de resultado.
let mockNfseSeq = 0;

// ── Notas fiscais (listagem + íntegra) ────────────────────────────────────────
//
// ⚠ ESTE MOCK É GRANDE DE PROPÓSITO. O anterior tinha DUAS notas, e por isso o caminho que quebrou
// em produção era **inalcançável offline**: a tabela pagina de 100 em 100, e com 2 notas ninguém
// nunca via a paginação, o rodapé "mostrando 1–100 de 247" nem o que acontece quando o mês tem
// mais nota do que a página. Medido na base real (10/08/2026): **2.717 notas** numa única
// competência (empresa × 2026-07 × EMIT × NFS-e), e **8 células empresa×competência acima de 500**
// — o teto duro da rota. 247 aqui é o menor número que exercita 3 páginas.
//
// Os casos FEIOS são os da base real, com as contagens que os motivaram:
//   • 62 notas sem `numero`, sem `emitenteNome` e sem `total`
//   • 1 nota sem `chaveAcesso`, sem `papel` e sem `statusEfetivo`
//   • 556 canceladas
//   • 29 NF-e — TODAS sem `xmlRaw`, sem `tomadorNome`/`tomadorDoc` e sem nenhum item
//   • 16.128 de 16.128 NFS-e COM `xmlRaw` gravado (4,4–11,4 KB)
// ⚠ Os CNPJs e as razões sociais são FABRICADOS (mesmo formato, dígitos inventados).

// ⚠ Acompanha o default da aba (mês ANTERIOR ao atual, igual `prevMonthCompetencia` do hook), em
// vez de um mês fixo: fixo, o mock envelhece e a aba abre vazia no default — e uma tela vazia por
// data velha se parece com uma tela vazia por defeito, que é exatamente o que não se pode confundir.
const MOCK_NOTAS_COMPETENCIA = (() => {
  const n = new Date();
  const d = new Date(n.getFullYear(), n.getMonth() - 1, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
})();
const MOCK_XML_NFSE = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.00">',
  "  <infNFSe>",
  "    <nNFSe>__NUMERO__</nNFSe>",
  "    <dhProc>__DATA__T09:14:22-03:00</dhProc>",
  "    <emit><CNPJ>00000000000191</CNPJ><xNome>EMPRESA EXEMPLO MOCK LTDA</xNome></emit>",
  "    <valores><vServ>__VALOR__</vServ></valores>",
  "    <serv><cTribNac>080201</cTribNac><xDescServ>__DESCRICAO__</xDescServ></serv>",
  "  </infNFSe>",
  "</NFSe>",
].join("\n");

function mockXmlDaNota(n) {
  return MOCK_XML_NFSE
    .replace("__NUMERO__", n.numero || "")
    .replace("__DATA__", String(n.issueDate).slice(0, 10))
    .replace("__VALOR__", n.total || "0.00")
    .replace("__DESCRICAO__", (n.__descricao || "").slice(0, 60));
}

function mockNota(over) {
  return {
    id: null, type: "NFSE", papel: "EMIT", statusEfetivo: "autorizada", status: "EMITIDA",
    chaveAcesso: null, numero: null, serie: null,
    competencia: `${MOCK_NOTAS_COMPETENCIA}-01T00:00:00.000Z`,
    issueDate: `${MOCK_NOTAS_COMPETENCIA}-10T00:00:00.000Z`,
    total: null, emitenteNome: null, emitenteDoc: null, tomadorNome: null, tomadorDoc: null,
    competenciaPosFechamento: false,
    // O VÍNCULO e a HISTÓRIA. `chaveSubstituida` é coluna ("eu substituo aquela"); `ciclo` é a
    // leitura derivada que a rota compõe (cancelada × substituída × substituta × "não temos o
    // evento"). Nulo/ausente na esmagadora maioria — como em produção.
    chaveSubstituida: null, motivoSubstituicao: null,
    // ⚠ `eventoRegistrado: false` numa nota CANCELADA quer dizer "não sabemos", nunca "não houve".
    // O default aqui é o estado real da base: nenhum evento guardado.
    ciclo: {
      situacao: "autorizada", ehSubstituta: false, substitui: null, motivoSubstituicao: null,
      substituidaPor: null, evento: null, eventoRegistrado: false, avisos: [],
    },
    // Campos só da íntegra (a listagem não os devolve).
    idNfse: null, idDps: null, pdfUrl: null, xmlHash: null, lastSyncAt: null,
    createdAt: `${MOCK_NOTAS_COMPETENCIA}-10T12:00:00.000Z`,
    updatedAt: `${MOCK_NOTAS_COMPETENCIA}-10T12:00:00.000Z`,
    // ⚠ `eventos` é da ÍNTEGRA e é o que dá data e motivo ao cancelamento/substituição. Vazio é o
    // estado da esmagadora maioria (0 linhas em `PortalInvoiceEvent` para as 556 canceladas): a
    // lista de eventos vazia significa "não guardamos", nunca "não houve".
    __eventos: [],
    __temXml: true, __descricao: null, __codigoServico: null, __cfop: null, __ncm: null,
    ...over,
  };
}

const mockNotas = (() => {
  const out = [];
  const dia = (i) => String((i % 28) + 1).padStart(2, "0");
  const chave = (i) => `330455722553875800001030000000${String(13000 + i).padStart(5, "0")}26088969924${String(100 + (i % 900))}`;
  const servicos = [
    ["080201", "CURSO EAD - POS-GRADUACAO - PROCESSO CIVIL"],
    ["170101", "ASSINATURA MENSAL - PLATAFORMA DE ENSINO"],
    ["010701", "SUPORTE TECNICO E MANUTENCAO DE SISTEMA"],
    ["140201", "CONSULTORIA EM GESTAO EMPRESARIAL"],
  ];

  // 240 NFS-e emitidas "normais" — o volume que faz a paginação existir.
  for (let i = 0; i < 240; i++) {
    const [cod, desc] = servicos[i % servicos.length];
    out.push(mockNota({
      id: `mock-nfse-${i + 1}`,
      numero: String(13000 + i),
      chaveAcesso: chave(i),
      issueDate: `${MOCK_NOTAS_COMPETENCIA}-${dia(i)}T00:00:00.000Z`,
      total: (89.9 + i * 7.35).toFixed(2),
      emitenteNome: "EMPRESA EXEMPLO MOCK LTDA", emitenteDoc: "00000000000191",
      tomadorNome: `TOMADOR MOCK ${String(i + 1).padStart(3, "0")} LTDA`,
      tomadorDoc: `1122233300${String(i % 90).padStart(2, "0")}91`,
      __descricao: desc, __codigoServico: cod,
    }));
  }

  // FEIO 1 — a nota mutilada: sem número, sem emitente, sem valor (62 assim na base real).
  out.push(mockNota({
    id: "mock-nfse-mutilada",
    chaveAcesso: chave(900),
    issueDate: `${MOCK_NOTAS_COMPETENCIA}-05T00:00:00.000Z`,
    tomadorNome: "TOMADOR MOCK 900 LTDA",
    __descricao: "SERVICO SEM DESCRICAO NO DOCUMENTO", __codigoServico: null,
  }));

  // FEIO 2 — sem chave, sem papel, sem statusEfetivo: só o `idNfse` identifica (1 assim na base).
  out.push(mockNota({
    id: "mock-nfse-sem-chave",
    numero: "13990", papel: null, statusEfetivo: null,
    idNfse: "3304557202606000000013990",
    issueDate: `${MOCK_NOTAS_COMPETENCIA}-06T00:00:00.000Z`,
    total: "1250.00",
    emitenteNome: "EMPRESA EXEMPLO MOCK LTDA", emitenteDoc: "00000000000191",
    tomadorNome: "TOMADOR MOCK 901 LTDA",
    __descricao: "CONSULTORIA AVULSA", __codigoServico: "140201",
  }));

  // FEIO 3 — cancelada (556 na base). Fica FORA do faturamento e só aparece com o toggle ligado.
  out.push(mockNota({
    id: "mock-nfse-cancelada",
    numero: "13991", statusEfetivo: "cancelada", status: "CANCELADA",
    chaveAcesso: chave(901),
    issueDate: `${MOCK_NOTAS_COMPETENCIA}-12T00:00:00.000Z`,
    total: "800.00",
    emitenteNome: "EMPRESA EXEMPLO MOCK LTDA", emitenteDoc: "00000000000191",
    tomadorNome: "TOMADOR MOCK 902 LTDA",
    // ⚠ ESTE É O ESTADO DE 556 NOTAS EM PRODUÇÃO: cancelada, e sem o evento guardado. A captura só
    // passou a gravar o evento em 10/08/2026 — do que veio antes não temos data nem motivo, e a
    // tela precisa dizer isso em vez de se calar (calar-se é afirmar "não houve evento").
    ciclo: {
      situacao: "cancelada", ehSubstituta: false, substitui: null, motivoSubstituicao: null,
      substituidaPor: null, evento: null, eventoRegistrado: false,
      avisos: [{
        codigo: "evento_nao_registrado",
        texto: "Esta nota está marcada como cancelada, mas nós não guardamos o evento de "
          + "cancelamento — não temos a data, o motivo, nem se foi cancelamento simples ou "
          + "substituição. Isso NÃO quer dizer que o evento não existiu.",
      }],
    },
    __descricao: "CURSO CANCELADO A PEDIDO DO ALUNO", __codigoServico: "080201",
  }));

  // FEIO 7 — O CICLO INTEIRO: cancelada → substituída → substituta.
  //
  // É o caso que o dono descreveu ("cancelamos essa nota, emitimos outra e depois a substituímos")
  // e o que a aba não sabia contar: 22 pares reais na base. As três notas abaixo cobrem as três
  // leituras que precisam ser DIFERENTES na tela — e a quarta, que é a pior:
  //   · 13993 — cancelada por substituição, COM o evento gravado (sabemos data e motivo)
  //   · 13994 — a substituta, que declara quem substituiu
  //   · 13991 (acima) — cancelada SEM evento: 556 assim em produção. "Não temos o evento" tem de
  //     aparecer diferente de "não houve evento".
  out.push(mockNota({
    id: "mock-nfse-substituida",
    numero: "13993", statusEfetivo: "cancelada", status: "CANCELADA",
    chaveAcesso: chave(903),
    issueDate: `${MOCK_NOTAS_COMPETENCIA}-15T00:00:00.000Z`,
    total: "2300.00",
    emitenteNome: "EMPRESA EXEMPLO MOCK LTDA", emitenteDoc: "00000000000191",
    tomadorNome: "TOMADOR MOCK 904 LTDA",
    ciclo: {
      situacao: "substituida", ehSubstituta: false, substitui: null, motivoSubstituicao: null,
      substituidaPor: { notaId: "mock-nfse-substituta", numero: "13994", chaveAcesso: chave(904), naBase: true },
      evento: {
        tipo: "canc_por_substituicao", tpEvento: "105102", nSeqEvento: 1,
        dataEvento: `${MOCK_NOTAS_COMPETENCIA}-16T10:30:00.000Z`, motivo: "valor da nota esta incorreto",
      },
      eventoRegistrado: true, avisos: [],
    },
    // O evento é o FATO: com ele a tela tem data, motivo e a chave da substituta. Sem ele (o caso
    // da 13991) sobra só "está cancelada", que é bem menos do que o contador precisa saber.
    __eventos: [{
      id: "mock-ev-1", tipo: "canc_por_substituicao", tpEvento: "105102", nSeqEvento: 1,
      dataEvento: `${MOCK_NOTAS_COMPETENCIA}-16T10:30:00.000Z`,
      motivo: "valor da nota esta incorreto", chaveSubstituta: chave(904),
      capturadoEm: `${MOCK_NOTAS_COMPETENCIA}-16T11:02:00.000Z`,
    }],
    __descricao: "CONSULTORIA COM VALOR CORRIGIDO DEPOIS", __codigoServico: "140201",
  }));
  out.push(mockNota({
    id: "mock-nfse-substituta",
    numero: "13994", chaveAcesso: chave(904),
    chaveSubstituida: chave(903), motivoSubstituicao: "valor da nota esta incorreto",
    issueDate: `${MOCK_NOTAS_COMPETENCIA}-16T00:00:00.000Z`,
    total: "2100.00",
    emitenteNome: "EMPRESA EXEMPLO MOCK LTDA", emitenteDoc: "00000000000191",
    tomadorNome: "TOMADOR MOCK 904 LTDA",
    ciclo: {
      situacao: "autorizada", ehSubstituta: true,
      substitui: { notaId: "mock-nfse-substituida", numero: "13993", chaveAcesso: chave(903), naBase: true },
      motivoSubstituicao: "valor da nota esta incorreto",
      substituidaPor: null, evento: null, eventoRegistrado: false, avisos: [],
    },
    __descricao: "CONSULTORIA COM VALOR CORRIGIDO DEPOIS", __codigoServico: "140201",
  }));

  // FEIO 8 — EMITIDA, com XML, e SEM CHAVE DE ACESSO: é a nota em que o **DANFSe é recusado**.
  //
  // ⚠ ELA EXISTE PARA QUE A RECUSA SEJA ALCANÇÁVEL PELA TELA. O backend responde 503
  // `danfse_sem_qrcode` quando não há chave (sem chave não há QR Code, e um DANFSe sem QR Code não é
  // um DANFSe) — e essa é a única resposta da rota que a interface precisa EXPLICAR. A outra nota
  // sem chave do mock (`mock-nfse-sem-chave`, FEIO 2) tem `papel: null` de propósito e por isso não
  // aparece em nenhuma das duas caixas (Emitidas/Recebidas): a recusa ficava inalcançável offline,
  // que é como ela passaria despercebida até aparecer em produção.
  out.push(mockNota({
    id: "mock-nfse-sem-chave-emit",
    numero: "13995", papel: "EMIT",
    idNfse: "3304557202606000000013995",
    issueDate: `${MOCK_NOTAS_COMPETENCIA}-18T00:00:00.000Z`,
    total: "640.00",
    emitenteNome: "EMPRESA EXEMPLO MOCK LTDA", emitenteDoc: "00000000000191",
    tomadorNome: "TOMADOR MOCK 905 LTDA", tomadorDoc: "11222333090591",
    __descricao: "SUPORTE TECNICO AVULSO", __codigoServico: "010701",
  }));

  // FEIO 4 — chegou em competência já FECHADA.
  out.push(mockNota({
    id: "mock-nfse-pos-fechamento",
    numero: "13992", chaveAcesso: chave(902),
    issueDate: `${MOCK_NOTAS_COMPETENCIA}-28T00:00:00.000Z`,
    total: "3400.00", competenciaPosFechamento: true,
    emitenteNome: "EMPRESA EXEMPLO MOCK LTDA", emitenteDoc: "00000000000191",
    tomadorNome: "TOMADOR MOCK 903 LTDA",
    __descricao: "SERVICO LANCADO APOS O FECHAMENTO", __codigoServico: "010701",
  }));

  // FEIO 5 — NFS-e RECEBIDA (papel DEST): a empresa é a tomadora, não a emitente.
  for (let i = 0; i < 12; i++) {
    out.push(mockNota({
      id: `mock-nfse-dest-${i + 1}`,
      papel: "DEST", numero: String(4400 + i), chaveAcesso: chave(700 + i),
      issueDate: `${MOCK_NOTAS_COMPETENCIA}-${dia(i + 3)}T00:00:00.000Z`,
      total: (310.5 + i * 44).toFixed(2),
      emitenteNome: `PRESTADOR MOCK ${i + 1} LTDA`, emitenteDoc: `4455566600${String(i).padStart(2, "0")}31`,
      tomadorNome: "EMPRESA EXEMPLO MOCK LTDA", tomadorDoc: "00000000000191",
      __descricao: "SERVICOS DE APOIO ADMINISTRATIVO", __codigoServico: "170101",
    }));
  }

  // FEIO 6 — NF-e: 29 na base real, TODAS `papel: DEST`, TODAS sem XML, sem tomador e SEM ITEM.
  // É o caso em que a íntegra tem de dizer "não temos" três vezes seguidas sem parecer defeito.
  for (let i = 0; i < 9; i++) {
    out.push(mockNota({
      id: `mock-nfe-${i + 1}`,
      type: "NFE", papel: "DEST",
      numero: String(14520 + i).padStart(9, "0"), serie: "001",
      chaveAcesso: `332608058760120026565500100001452${String(i).padStart(2, "0")}1580128212`,
      issueDate: `${MOCK_NOTAS_COMPETENCIA}-${dia(i + 2)}T00:00:00.000Z`,
      total: (5890.66 + i * 120).toFixed(2),
      emitenteNome: `FORNECEDOR MOCK ${i + 1} LTDA`, emitenteDoc: `7788899900${String(i).padStart(2, "0")}12`,
      tomadorNome: null, tomadorDoc: null,
      __temXml: false, __descricao: null, __codigoServico: null,
    }));
  }

  out.push(...[
    { id: 'mock-auditoria-sem-comp-1', numero: '13007', competencia: null, issueDate: MOCK_NOTAS_COMPETENCIA + '-19T00:00:00.000Z', total: '890.00' },
    { id: 'mock-auditoria-sem-comp-2', numero: '13008', competencia: null, issueDate: MOCK_NOTAS_COMPETENCIA + '-22T00:00:00.000Z', total: '1500.00' },
    { id: 'mock-auditoria-pos', numero: '13006', competencia: '2026-05-01T00:00:00.000Z', total: '500.00', competenciaPosFechamento: true },
  ].map(n => mockNota({ emitenteNome: 'EMPRESA EXEMPLO MOCK LTDA', emitenteDoc: '00000000000191', ...n })));
  return out;
})();

// Aplica os MESMOS filtros da rota real — sem isso o mock "pagina" sobre um universo diferente do
// que o resumo conta, e as duas caixas discordariam offline como já discordaram em produção.
function mockFiltrarNotas(filters = {}, companyId) {
  const { papel, type, search, incluirCanceladas, competencia } = filters;
  const s = String(search || "").trim().toLowerCase();
  const invalid = message => { throw Object.assign(new Error(message), { status: 400, code: 'filtro_invalido' }); };
  for (const key of ['dataInicio', 'dataFim']) {
    if (!filters[key]) continue;
    const value = String(filters[key]);
    const date = new Date(value + 'T00:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) invalid('Data de emissão inválida.');
  }
  if (filters.dataInicio && filters.dataFim && filters.dataInicio > filters.dataFim) invalid('A data inicial deve ser anterior à final.');
  if (filters.situacao && !['autorizada', 'cancelada', 'rejeitada'].includes(filters.situacao)) invalid('Situação inválida.');
  return notasMockDaEmpresa(companyId).filter((n) => {
    // ⚠ A competência FILTRA de verdade. Ignorá-la faria a mesma lista aparecer em todo mês, e o
    // seletor do header pareceria funcionar sem funcionar — o mock tem de errar onde o real erra.
    if (competencia && /^\d{4}-\d{2}$/.test(competencia) && !String(n.competencia).startsWith(competencia)) return false;
    if (papel && n.papel !== String(papel).toUpperCase()) return false;
    if (type && n.type !== String(type).toUpperCase()) return false;
    if ((filters.dataInicio || filters.dataFim) && !mockDataEmissao(n).civil) return false;
    if (filters.dataInicio && mockDataEmissao(n).civil < filters.dataInicio) return false;
    if (filters.dataFim && mockDataEmissao(n).civil > filters.dataFim) return false;
    if (filters.situacao && n.statusEfetivo !== filters.situacao) return false;
    if (!filters.situacao && String(incluirCanceladas || "") !== "1" && n.statusEfetivo === "cancelada") return false;
    if (s) {
      const alvo = [n.chaveAcesso, n.numero, n.emitenteNome, n.tomadorNome]
        .filter(Boolean).join(" ").toLowerCase();
      const digits = s.replace(/\D/g, '');
      if (!alvo.includes(s) && !(digits && [n.emitenteDoc, n.tomadorDoc].some(doc => String(doc || '').replace(/\D/g, '').includes(digits)))) return false;
    }
    if (filters.cfop && !String(n.__cfop || '').includes(String(filters.cfop))) return false;
    if (filters.servico && ![n.__codigoServico, n.__descricao].some(value => String(value || '').toLowerCase().includes(String(filters.servico).trim().toLowerCase()))) return false;
    return true;
  });
}

// Synthetic fixtures have independent identities per company. An ID obtained in A
// can never open/download a note in B, even though both use the same demo scenarios.
const mockNotasPorEmpresa = new Map();
function notasMockDaEmpresa(companyId) {
  if (!companyId) return [];
  if (!mockNotasPorEmpresa.has(companyId)) {
    const prefix = encodeURIComponent(companyId) + '::';
    mockNotasPorEmpresa.set(companyId, mockNotas.map(n => ({ ...n, id: prefix + n.id,
      ciclo: { ...n.ciclo,
        substitui: n.ciclo?.substitui ? { ...n.ciclo.substitui, notaId: n.ciclo.substitui.notaId ? prefix + n.ciclo.substitui.notaId : null } : null,
        substituidaPor: n.ciclo?.substituidaPor ? { ...n.ciclo.substituidaPor, notaId: n.ciclo.substituidaPor.notaId ? prefix + n.ciclo.substituidaPor.notaId : null } : null,
      } })));
  }
  return mockNotasPorEmpresa.get(companyId);
}
function notaMockDaEmpresa(companyId, id) {
  // Old synthetic audit references predate scoped IDs; resolve them within this
  // company's own fixture. Scoped IDs from another company are always refused.
  return notasMockDaEmpresa(companyId).find(n => n.id === id || (!String(id).includes('::') && n.id === encodeURIComponent(companyId) + '::' + id));
}

// A listagem devolve só as colunas da rota real — os campos `__*` e os da íntegra ficam de fora.
function mockDataEmissao(n) {
  if (!n.__temXml || n.type !== 'NFSE') return { civil: null, instante: null, evidencia: null, motivo: 'LEGADO_SEM_ORIGEM' };
  // Exact path from the synthetic national XML. No fallback from legacy DateTime.
  const original = mockXmlDaNota(n).match(/<dhProc>([^<]+)<\/dhProc>/)?.[1];
  return { civil: original?.slice(0, 10) || null, instante: original ? new Date(original).toISOString() : null, motivo: original ? null : 'DATA_AUSENTE',
    evidencia: { origem: 'NFSE_NACIONAL', caminho: 'NFSe/infNFSe/dhProc', original, precisao: 'INSTANTE', offset: '-03:00', versaoDocumento: '1.00', versaoExtrator: 1, sintetica: true } };
}
function mockNotaDeLista(n) {
  return {
    id: n.id, type: n.type, papel: n.papel, statusEfetivo: n.statusEfetivo, status: n.status,
    chaveAcesso: n.chaveAcesso, numero: n.numero, serie: n.serie,
    competencia: n.competencia, issueDate: n.issueDate, dataEmissao: mockDataEmissao(n), total: n.total,
    emitenteNome: n.emitenteNome, emitenteDoc: n.emitenteDoc,
    tomadorNome: n.tomadorNome, tomadorDoc: n.tomadorDoc,
    competenciaPosFechamento: n.competenciaPosFechamento,
    // A rota real devolve os três na LISTA (não só na íntegra): sem eles a tabela não consegue
    // distinguir cancelada de substituída, e voltaria a pintar tudo com a mesma palavra.
    chaveSubstituida: n.chaveSubstituida, motivoSubstituicao: n.motivoSubstituicao, ciclo: n.ciclo,
  };
}

// ── Onboarding (funil pré-cadastro) ───────────────────────────────────────────
// `Map` no topo do módulo, com a chave espelhando a PK do Prisma — assim o rascunho sobrevive à
// navegação e ao F5 dentro da mesma sessão do app.
const mockOnboardings = new Map();
const mockLinksComerciais = new Map();
const mockOnboardingEtapas = new Map(); // onboardingId -> etapa[]
// Compartilhado pelas instâncias da API; restauração não fabrica marcos comerciais.
const mockContratacao = Object.fromEntries(['propostas', 'contratos', 'links', 'docs', 'fichasAvulsas'].map(chave => [chave, new Map()]));
let mockOnboardingSeq = 0;

// O fluxo WhatsApp abre a ficha por href. A demonstração precisa sobreviver à
// navegação/reload, como o banco real; armazena somente dados do modo mock na aba.
const CHAVE_ONBOARDING_MOCK = "mock:onboardings:v1";
try {
  const salvo = typeof sessionStorage !== "undefined" ? JSON.parse(sessionStorage.getItem(CHAVE_ONBOARDING_MOCK) || "null") : null;
  if (salvo && Array.isArray(salvo.fichas) && Array.isArray(salvo.etapas)) {
    // Apenas o legado sintético sem campo recebe a revisão inicial. Revisões presentes não são reescritas.
    for (const [id, ficha] of salvo.fichas) mockOnboardings.set(id,
      ficha && !Object.prototype.hasOwnProperty.call(ficha, 'versao') ? { ...ficha, versao: 0 } : ficha);
    for (const [id, etapas] of salvo.etapas) mockOnboardingEtapas.set(id, etapas);
    mockOnboardingSeq = Number.isSafeInteger(salvo.seq) ? salvo.seq : 0;
    for (const [chave, mapa] of Object.entries(mockContratacao)) {
      for (const [id, registro] of salvo.contratacao?.[chave] || []) mapa.set(id, registro);
    }
  }
} catch { /* Navegador sem storage mantém a demonstração em memória. */ }
function persistirOnboardingsMock() {
  try {
    // File não é serializável em sessionStorage. Conservar metadados/vínculos,
    // sem prometer que o binário demonstrativo continua disponível após F5.
    const contratacao = Object.fromEntries(Object.entries(mockContratacao).map(([chave, mapa]) => [chave, [...mapa].map(([id, registro]) => {
      if (chave !== 'docs') return [id, registro];
      const metadados = { ...registro }; delete metadados.file; return [id, metadados];
    })]));
    if (typeof sessionStorage !== "undefined") sessionStorage.setItem(CHAVE_ONBOARDING_MOCK, JSON.stringify({ fichas: [...mockOnboardings], etapas: [...mockOnboardingEtapas], seq: mockOnboardingSeq, contratacao }));
  } catch { /* A indisponibilidade do storage não interfere na API real. */ }
}

// ⚠ STAND-IN do catálogo do servidor (`application/onboarding/etapasTemplate.js`), que é a
// AUTORIDADE — a trilha real mora só lá, para que quem preenche o formulário não escolha o que o
// escritório tem de conferir. O que precisa ser fiel aqui é o COMPORTAMENTO (materializar no
// finalizar, sem duplicar ao repetir), não o texto: sem isso, o único caminho que exercita essa
// regra ficaria offline.
const MOCK_ETAPAS_POR_ORIGEM = {
  ABERTURA: [
    { chave: "contato_inicial", titulo: "Contato inicial registrado", acao: null },
    { chave: "definicao_societaria", titulo: "Definição societária e de atividade", acao: null },
    { chave: "viabilidade_registro", titulo: "Viabilidade e registro na Junta", acao: null },
    { chave: "cnpj_definitivo", titulo: "CNPJ definitivo em mãos", acao: null },
    { chave: "conversao", titulo: "Empresa criada no portal", acao: "CONVERSAO" },
    { chave: "certificado_a1", titulo: "Certificado A1 da empresa instalado", acao: "CERTIFICADO_A1" },
    { chave: "documentos", titulo: "Documentos societários arquivados", acao: "DOCUMENTOS" },
  ],
  TRANSFERENCIA: [
    { chave: "contato_inicial", titulo: "Contato inicial registrado", acao: null },
    { chave: "procuracao_ecac", titulo: "Procuração eletrônica no e-CAC", acao: null },
    { chave: "certificado_a1", titulo: "Certificado A1 da empresa instalado", acao: "CERTIFICADO_A1" },
    { chave: "documentos", titulo: "Documentos recebidos do contador anterior", acao: "DOCUMENTOS" },
    { chave: "sitfis", titulo: "Situação fiscal consultada (SITFIS)", acao: "SITFIS" },
    { chave: "conferencia_debitos", titulo: "Débitos declarados conferidos contra o SITFIS", acao: null },
    { chave: "conversao", titulo: "Empresa criada no portal", acao: "CONVERSAO" },
  ],
  INATIVA: [
    { chave: "contato_inicial", titulo: "Contato inicial registrado", acao: null },
    { chave: "procuracao_ecac", titulo: "Procuração eletrônica no e-CAC", acao: null },
    { chave: "sitfis", titulo: "Situação fiscal consultada (SITFIS)", acao: "SITFIS" },
    { chave: "levantamento_obrigacoes", titulo: "Obrigações em atraso levantadas", acao: null },
    { chave: "decisao_reativar_ou_baixar", titulo: "Decisão: reativar ou dar baixa", acao: null },
    { chave: "conversao", titulo: "Empresa criada no portal", acao: "CONVERSAO" },
    { chave: "certificado_a1", titulo: "Certificado A1 da empresa instalado", acao: "CERTIFICADO_A1" },
  ],
};

// As mesmas cinco colunas de `extrairColunas` no servidor. Aqui a razão é a mesma: a busca da lista
// e o card leem a coluna, não o JSON.
function mockColunasDoOnboarding(dados) {
  const d = dados || {};
  const texto = (v) => (String(v ?? "").trim() || null);
  const digitos = String(d.cnpj ?? "").replace(/\D+/g, "");
  return {
    cnpj: digitos.length === 14 ? digitos : null,
    razaoSocial: texto(d.razaoSocial),
    responsavelNome: texto(d.responsavelNome),
    responsavelEmail: texto(d.responsavelEmail)?.toLowerCase() || null,
    responsavelTelefone: texto(d.responsavelTelefone),
  };
}

function mockEtapasDe(id) {
  return (mockOnboardingEtapas.get(id) || []).slice().sort((a, b) => a.ordem - b.ordem);
}

function mockOnboardingComEtapas(id) {
  const registro = mockOnboardings.get(id);
  if (!registro) return null;
  return { ...registro, etapas: mockEtapasDe(id) };
}

function mockMaterializarEtapas(id, origem) {
  const atuais = mockOnboardingEtapas.get(id) || [];
  const jaTem = new Set(atuais.map((e) => e.chave));
  const template = MOCK_ETAPAS_POR_ORIGEM[origem] || [];
  // ⚠ `skipDuplicates` do servidor, implementado: repetir o "finalizar" NÃO pode duplicar a
  // checklist — a segunda cópia viria com tudo desmarcado, desfazendo visualmente o trabalho feito.
  template.forEach((etapa, indice) => {
    if (jaTem.has(etapa.chave)) return;
    atuais.push({
      id: `mock-et-${++mockOnboardingSeq}`,
      onboardingId: id,
      chave: etapa.chave,
      titulo: etapa.titulo,
      descricao: null,
      ordem: indice + 1,
      acao: etapa.acao,
      obrigatoria: true,
      concluidaEm: null,
      concluidaPorId: null,
      observacao: null,
    });
  });
  mockOnboardingEtapas.set(id, atuais);
}
// Entregas por arquivo (EFD-Contribuições, ECD, ECF) por `empresa|tipo|competência`.
const mockEntregasObrigacao = new Map();
// A declaração do PGDAS-D entregue FORA do portal (gov.br), por `empresa|competência`. É a
// AFIRMAÇÃO do contador — no backend mora no mesmo `EntregaObrigacaoArquivo`, tipo `PGDAS_D`.
// ⚠ Separada da prova (`pgdasNumeroDeclaracao`, que vem do extrato da RFB) aqui também: um mock
// que colapsasse as duas esconderia exatamente a distinção que a tela existe para mostrar.
const mockEntregaPgdasExterna = new Map();
const mockEntriesByCompany = new Map();
const mockInssPagamentoInicializado = new Set();
function prepararInssPagoMock(companyId) {
  if (companyId !== "04bf356c-cfe9-43fa-bee4-a0180cf8f114" || mockInssPagamentoInicializado.has(companyId)) return;
  mockInssPagamentoInicializado.add(companyId);
  const ano = new Date().getFullYear();
  const competencia = `${ano}-08`;
  const guideId = `mock-inss-pago-${companyId}`;
  const guia = { id: guideId, tipo: "INSS", source: "SERPRO", status: "PROCESSED", competencia,
    valor: 1100, valorOriginal: 1100, updatedAt: new Date().toISOString(), paymentStatus: "PAID", paymentStatusSource: "MANUAL",
    vencimento: `${ano}-09-20`, paymentConfirmedAt: `${ano}-09-18T12:00:00Z`,
    emailStatus: "SENT", envios: [], extracted: { comprovante: { valorTotal: 1000, valorPrincipal: 1000, valorJuros: 0, valorMulta: 0 } } };
  mockGuidesByCompany.set(companyId, [...(mockGuidesByCompany.get(companyId) || []), guia]);
  const id = `mock-baixa-inss-corrigida-${companyId}`;
  const baixa = { id, portalClientId: companyId, competencia: `${ano}-09`, data: `${ano}-09-18T12:00:00Z`,
    tipo: "BAIXA", subtipo: "INSS", tipoLinha: "PRINCIPAL", origem: "MANUAL", status: "CONFIRMADO",
    historico: "PAGO INSS - 08/" + ano, sourceGuideId: guideId, valor: 1000, totalD: 1000, totalC: 1000,
    lines: [{ conta: "240", tipo: "D", valor: 1000, ordem: 0 }, { conta: "5", tipo: "C", valor: 1000, ordem: 1 }] };
  mockEntriesByCompany.set(companyId, [...(mockEntriesByCompany.get(companyId) || []), baixa]);
}
const mockMonthlyCirculars = new Map();

// Históricos mockados globais (não atrelados a empresa específica)
const mockHistoricos = [
  { id: "h1", createdByUserId: "mock-user", companyPortalClientId: null, text: "PAGO AIRBNB", contaDebito: "426", contaCredito: "5", usageCount: 8, scope: "GLOBAL" },
  { id: "h2", createdByUserId: "mock-user", companyPortalClientId: null, text: "PAGO ALUGUEL", contaDebito: "426", contaCredito: "1", usageCount: 5, scope: "GLOBAL" },
  { id: "h3", createdByUserId: "mock-user", companyPortalClientId: null, text: "RECEBIMENTO DE CLIENTES", contaDebito: "1", contaCredito: "3", usageCount: 12, scope: "GLOBAL" },
  { id: "h4", createdByUserId: "mock-user", companyPortalClientId: null, text: "PAGO CONTA DE ENERGIA", contaDebito: "464", contaCredito: "5", usageCount: 3, scope: "GLOBAL" },
  { id: "h5", createdByUserId: "mock-user", companyPortalClientId: null, text: "PAGO INTERNET", contaDebito: "465", contaCredito: "5", usageCount: 4, scope: "GLOBAL" },
];
// Históricos específicos por empresa são adicionados dinamicamente em mockHistoricosByCompany
const mockHistoricosByCompany = new Map();

/**
 * Casamento de descrição × histórico do import de Excel — a MESMA leitura de
 * `findHistoricoMatches` (`apps/api/src/application/accounting/excelImport.js`): normaliza,
 * tenta o EXATO e só então o substring, ficando com o de maior `usageCount`.
 *
 * ⚠ Duas leituras diferentes fariam o mock casar descrição que o servidor não casa (e vice-versa),
 * e a revisão do modal chegaria à produção preenchendo outras contas — que é o defeito mais caro
 * possível numa tela cujo produto é justamente qual conta vai em cada linha.
 */
function normalizarTextoMatch(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\s\-_/.,;:!?()[\]{}]+/g, " ")
    .trim();
}

function acharMatchDeHistorico(companyId, descricao) {
  const alvo = normalizarTextoMatch(descricao);
  if (!alvo) return null;
  // `orderBy: usageCount desc` do backend — é ele que decide entre dois históricos que casam.
  const disponiveis = [...mockHistoricos, ...(mockHistoricosByCompany.get(companyId) || [])]
    .map((h) => ({ ...h, _norm: normalizarTextoMatch(h.text) }))
    .filter((h) => h._norm)
    .sort((a, b) => (b.usageCount || 0) - (a.usageCount || 0));

  const montar = (h, matchType) => ({
    historicoId: h.id,
    text: h.text,
    historicoSugerido: h.historicoSugerido || null,
    contaDebito: h.contaDebito,
    contaCredito: h.contaCredito,
    usageCount: h.usageCount,
    scope: h.companyPortalClientId ? "COMPANY" : "GLOBAL",
    matchType,
  });

  const exato = disponiveis.find((h) => h._norm === alvo);
  if (exato) return montar(exato, "exact");
  let melhor = null;
  for (const h of disponiveis) {
    if (alvo.includes(h._norm) || h._norm.includes(alvo)) {
      if (!melhor || (h.usageCount || 0) > (melhor.usageCount || 0)) melhor = h;
    }
  }
  return melhor ? montar(melhor, "substring") : null;
}

// Histórico de execuções fiscais por empresa
const mockFiscalExecutions = new Map();

// Seed de plano de contas para a primeira empresa mock
const _seedAccounts = [
  { codigo: "1", nome: "Ativo", tipo: "ATIVO", natureza: "DEVEDORA", status: "CONFIRMADA" },
  // ⚠ `codigoCompleto` é a CONTA MÃE (o código completo do ERP) e `analitica` é DERIVADO dele:
  // sintética = existe outro código completo, mais longo, começando com o dela.
  // Aqui `400` (completo `41102`) é SINTÉTICA de propósito — ela tem `401`, `402` e `464` abaixo.
  // Um mock só com folhas nunca exerceria o que esta fase existe para mostrar: a conta de agregação
  // sumindo da sugestão do dropdown e o aviso aparecendo quando alguém a digita mesmo assim.
  // E `464` fica SEM conta mãe, de propósito também: é o terceiro estado (`analitica: null`) —
  // conta que ainda não foi reimportada, que não é sintética nem analítica.
  { codigo: "5", nome: "Caixa", tipo: "ATIVO", natureza: "DEVEDORA", status: "CONFIRMADA", codigoCompleto: "111010001" },
  { codigo: "6", nome: "Banco Conta Corrente", tipo: "ATIVO", natureza: "DEVEDORA", status: "CONFIRMADA", codigoCompleto: "111020001" },
  { codigo: "266", nome: "Impostos a Recolher", tipo: "PASSIVO", natureza: "CREDORA", status: "CONFIRMADA", codigoCompleto: "211030001" },
  { codigo: "400", nome: "Despesas Gerais", tipo: "DESPESA", natureza: "DEVEDORA", status: "CONFIRMADA", codigoCompleto: "41102" },
  { codigo: "401", nome: "Aluguel", tipo: "DESPESA", natureza: "DEVEDORA", status: "CONFIRMADA", codigoCompleto: "411020001" },
  { codigo: "402", nome: "Energia Elétrica", tipo: "DESPESA", natureza: "DEVEDORA", status: "CONFIRMADA", codigoCompleto: "411020002" },
  { codigo: "464", nome: "Serviços Prestados Pessoa Jurídica", tipo: "DESPESA", natureza: "DEVEDORA", status: "CONFIRMADA", codigoCompleto: null },
  // ⚠⚠ ESTA CONTA EXISTE PORQUE A FILA DA CONFERÊNCIA SUGERE `411020008` — e sem ela o seletor de
  // conta nascia com o campo VAZIO em toda linha, offline. Achado NO NAVEGADOR em 26/08/2026: o
  // `datalist` montava certo, a sugestão chegava, e a tradução `codigoCompleto → reduzido` não
  // achava a conta, porque ela não estava no plano do próprio mock.
  // ⚠ Ela NÃO substitui o `464`: aquele continua com `codigoCompleto` NULO de propósito, que é o
  // terceiro estado (`analitica: null`) — a conta que ainda não foi reimportada.
  // ⚠ E ela é filha de `41102`, então `400` continua sendo derivada como SINTÉTICA.
  { codigo: "403", nome: "Serviços Prestados por PJ", tipo: "DESPESA", natureza: "DEVEDORA", status: "CONFIRMADA", codigoCompleto: "411020008" },
  { codigo: "700", nome: "Receitas de Serviços", tipo: "RECEITA", natureza: "CREDORA", status: "CONFIRMADA", codigoCompleto: "311020001" },
];

/**
 * ⚠ CÓPIA DECLARADA da regra de `apps/api/src/application/accounting/lib/derivacaoAnalitica.js`.
 *
 * Ela não é importável daqui: o `Dockerfile` não copia `packages/` e cruzar apps quebra o boot — o
 * mesmo motivo pelo qual `apps/web/src/lib/vocabulario.js` já é uma cópia declarada de
 * `parcelamento/contracts.js`. A fonte da verdade continua sendo o backend; isto existe só para o
 * mock responder como ele responde. Quem mudar a regra muda nos dois.
 *
 * ⚠ Ausência nunca é resposta: sem `codigoCompleto`, `analitica` é `null`, nunca `false`.
 */
function _derivarAnaliticaMock(lista) {
  const completos = lista.map((a) => (a.codigoCompleto ? String(a.codigoCompleto) : null)).filter(Boolean);
  return lista.map((a) => {
    const meu = a.codigoCompleto ? String(a.codigoCompleto) : null;
    if (!meu) return { ...a, codigoCompleto: null, analitica: null };
    const temFilha = completos.some((o) => o.length > meu.length && o.startsWith(meu));
    return { ...a, codigoCompleto: meu, analitica: !temFilha };
  });
}
/**
 * ⚠ CÓPIA DECLARADA da trava de `api/src/application/accounting/lib/gateContaSintetica.js` — mesmo
 * motivo de `_derivarAnaliticaMock` (o backend não é importável daqui).
 *
 * Existe porque **mock que não conhece a recusa é como um 400 chega à produção sem ninguém ver**: a
 * rota real responde `CONTA_SINTETICA` e o mock salvaria feliz.
 *
 * ⚠ Recusa a ENTRADA, nunca a permanência: `codigosAtuais` são os códigos já gravados no
 * lançamento, e a sintética que já estava lá não bloqueia a edição (é o que mantém possível a
 * correção dos lançamentos que já existem em conta de agregação).
 */
function _recusaContaSinteticaMock(companyId, lines, codigosAtuais = []) {
  const plano = mockChartOfAccounts.get(companyId) || [];
  if (!plano.length) return null;
  const porCodigo = new Map(plano.map((c) => [String(c.codigo), c]));
  const jaEstavam = new Set(codigosAtuais.map((c) => String(c ?? "").trim()).filter(Boolean));
  const achadas = [];
  for (const l of Array.isArray(lines) ? lines : []) {
    const codigo = String(l?.conta || "").trim();
    if (!codigo || jaEstavam.has(codigo) || achadas.some((a) => a.codigo === codigo)) continue;
    // ⚠ `=== false`, nunca `!analitica`: `null` é "não se sabe" e nunca recusa.
    if (porCodigo.get(codigo)?.analitica === false) achadas.push({ codigo, nome: porCodigo.get(codigo).nome || "" });
  }
  if (!achadas.length) return null;
  const err = new Error("CONTA_SINTETICA");
  err.code = "CONTA_SINTETICA";
  err.contas = achadas.map((a) => a.codigo);
  return err;
}

/**
 * ⚠ CÓPIA DECLARADA de `apps/api/src/application/accounting/payrollTemplate.js` — templates, dicas
 * de conta, as TRÊS passadas de match e a resolução do histórico. Mesmo motivo de
 * `_derivarAnaliticaMock`: o backend não é importável daqui.
 *
 * Existe porque `getPayrollTemplate` tinha implementação **só no `realApi`**: em "Funções →
 * + Folha / Pró-labore" o modo mock mostrava `api.getPayrollTemplate is not a function` no lugar da
 * tabela, e a folha — primeiro item do check-list de fechamento — era o único fluxo grande da aba
 * impossível de conferir offline. É o mesmo defeito que `getBaixaTemplate` teve, e o
 * `apps/web/CLAUDE.md` já dizia: *"toda feature nova deve ter implementação em AMBOS"*.
 *
 * ⚠ Nada aqui é invenção: os `accountHints`, os `role`, os `historicoTemplate` e a forma da
 * resposta foram copiados da rota. Mock que responde diferente do real esconde defeito.
 */
const PAYROLL_TEMPLATES_MOCK = Object.freeze({
  PROLABORE: {
    label: "Pró-labore",
    historicoTemplate: "PRÓ-LABORE - {{competencia}}",
    lines: [
      { side: "D", role: "salary", label: "Despesa de Pró-labore",
        accountHints: ["pro labore", "prolabore", "pro-labore", "pró labore", "despesa pro labore", "despesa prolabore", "remuneracao socios", "remuneração sócios", "honorarios diretoria"],
        historicoTemplate: "VR REF PRO LAB FP {{competencia}}" },
      { side: "C", role: "inss", label: "INSS a Recolher",
        accountHints: ["inss a recolher", "inss a pagar", "inss obrigacoes", "obrigacoes inss", "obrigações inss", "inss"],
        historicoTemplate: "VR REF INSS S/PRO LAB FP {{competencia}}" },
      { side: "C", role: "irrf", label: "IRRF a Recolher",
        accountHints: ["irrf a recolher", "irrf a pagar", "irrf obrigacoes", "obrigacoes irrf", "irf retido", "irrf"],
        historicoTemplate: "VR REF IRRF S/PRO LAB FP {{competencia}}" },
      { side: "C", role: "liquid", label: "Pró-labore a Pagar",
        accountHints: ["pro labore a pagar", "prolabore a pagar", "pro-labore a pagar", "pró labore a pagar", "honorarios a pagar"],
        historicoTemplate: "VR PRO LAB LIQ FP {{competencia}}" },
    ],
    baixa: {
      debitFromRole: "liquid",
      creditAccountHints: ["caixa matriz", "caixa geral", "caixa", "banco conta movimento", "banco conta corrente", "banco itau", "banco bradesco", "banco do brasil", "banco santander", "banco caixa", "bancos contas com movimentos", "banco"],
      historicoTemplate: "PAGO PRO-LAB {{competencia}}",
    },
  },
  FOLHA: {
    label: "Folha de Pagamento",
    historicoTemplate: "FOLHA DE PAGAMENTO - {{competencia}}",
    lines: [
      { side: "D", role: "salary", label: "Despesa de Salários",
        accountHints: ["salarios", "salários", "despesa salarios", "despesa de salarios", "salarios e ordenados", "remuneracao funcionarios", "ordenados"],
        historicoTemplate: "VR REF SALARIO FP {{competencia}}" },
      { side: "C", role: "inss", label: "INSS a Recolher",
        accountHints: ["inss a recolher", "inss a pagar", "obrigacoes inss", "obrigações inss", "inss"],
        historicoTemplate: "VR REF INSS S/SALARIO FP {{competencia}}" },
      { side: "C", role: "fgts", label: "FGTS a Recolher",
        accountHints: ["fgts a recolher", "fgts a pagar", "obrigacoes fgts", "obrigações fgts", "fgts"],
        historicoTemplate: "VR REF FGTS S/SALARIO FP {{competencia}}" },
      { side: "C", role: "irrf", label: "IRRF a Recolher",
        accountHints: ["irrf a recolher", "irrf a pagar", "obrigacoes irrf", "obrigações irrf", "irf retido", "irrf"],
        historicoTemplate: "VR REF IRRF S/SALARIO FP {{competencia}}" },
      { side: "C", role: "liquid", label: "Salários a Pagar",
        accountHints: ["salarios a pagar", "salários a pagar", "ordenados a pagar", "salario a pagar"],
        historicoTemplate: "VR SALARIO LIQ FP {{competencia}}" },
    ],
    baixa: {
      debitFromRole: "liquid",
      creditAccountHints: ["caixa matriz", "caixa geral", "caixa", "banco conta movimento", "banco conta corrente", "banco itau", "banco bradesco", "banco do brasil", "banco santander", "banco caixa", "bancos contas com movimentos", "banco"],
      historicoTemplate: "PAGO SALARIOS FP {{competencia}}",
    },
  },
});

// "2026-07" → "07/2026" (o histórico pede MM/AAAA).
function _payrollHistoricoMock(template, competencia) {
  const m = String(competencia || "").match(/^(\d{4})-(\d{2})$/);
  const label = m ? `${m[2]}/${m[1]}` : String(competencia || "");
  return String(template || "").replace(/\{\{\s*competencia\s*\}\}/gi, label);
}

function _normalizarNomeContaMock(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[\s\-_/]+/g, " ")
    .trim();
}

// As TRÊS passadas do backend, nesta ordem: exato → começa com → contém. A ordem é o que faz
// "inss a recolher" vencer o genérico "inss"; invertê-la muda a conta sugerida.
function _acharContaPorDicasMock(accounts, hints) {
  const normalizadas = accounts.map((a) => ({ ...a, _norm: _normalizarNomeContaMock(a.nome) }));
  const dicas = (hints || []).map((h) => _normalizarNomeContaMock(h)).filter(Boolean);
  if (!dicas.length) return null;
  for (const dica of dicas) {
    const achada = normalizadas.find((a) => a._norm === dica);
    if (achada) return achada;
  }
  for (const dica of dicas) {
    const achada = normalizadas.find((a) => a._norm.startsWith(dica));
    if (achada) return achada;
  }
  for (const dica of dicas) {
    const achada = normalizadas.find((a) => a._norm.includes(dica));
    if (achada) return achada;
  }
  return null;
}

for (const company of mockCompanies) {
  mockChartOfAccounts.set(
    company.companyId,
    _derivarAnaliticaMock(_seedAccounts).map((a) => ({
      id: faker.string.uuid(),
      portalClientId: company.companyId,
      ...a,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }))
  );
  mockEntriesByCompany.set(company.companyId, []);
}

// ── Plano de Contas GLOBAL (mock) ────────────────────────────────────────────
//
// ⚠ CÓPIA DECLARADA de `REQUIRED_GLOBAL_TIPOS` (`apps/api/src/application/accounting/
// globalChartStatus.js`) — mesmo motivo de `_derivarAnaliticaMock`: o backend não é importável
// daqui. Lançamento automático (DAS, faturamento) depende dos 5 tipos, e é por isso que o plano
// global é PRÉ-REQUISITO para criar empresa: com um tipo faltando, `isConfigured` é falso e a home
// bloqueia o botão "Nova empresa" com o aviso.
const REQUIRED_GLOBAL_TIPOS_MOCK = ["ATIVO", "PASSIVO", "RECEITA", "DESPESA", "PATRIMONIO"];

// O escopo global é UMA lista, não um Map: no banco ele é `portalClientId: null` — não há chave.
// Seed = o mesmo plano das empresas MAIS uma conta de PATRIMÔNIO. Sem ela o mock nasceria com
// `isConfigured: false` e o botão "Nova empresa" abriria bloqueado, que é o oposto do estado que
// o mock existe para representar (escritório configurado).
const _seedGlobalAccounts = [
  ..._seedAccounts,
  { codigo: "800", nome: "Capital Social", tipo: "PATRIMONIO", natureza: "CREDORA", status: "CONFIRMADA", codigoCompleto: "241010001" },
];
// ⚠ A derivação é do ESCOPO — global com global, nunca cruzando com o plano de uma empresa.
let mockGlobalChartOfAccounts = _derivarAnaliticaMock(_seedGlobalAccounts).map((a) => ({
  id: faker.string.uuid(),
  // A conta global É a que não tem dono: é este `null` que a rota real traduz em `scope: "GLOBAL"`.
  portalClientId: null,
  ...a,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
}));

// Seed provisões para a primeira empresa
const _firstCompanyId = mockCompanies[0]?.companyId;
if (_firstCompanyId) {
  mockEntriesByCompany.set(_firstCompanyId, [
    {
      id: faker.string.uuid(), portalClientId: _firstCompanyId,
      data: new Date("2026-04-05").toISOString(), competencia: "2026-04",
      historico: "Provisão DAS Simples Nacional Abril/2026",
      tipo: "PROVISAO", subtipo: "SIMPLES", origem: "MANUAL",
      loteImportacao: null,
      status: "CONFIRMADO", statusPagamento: "ABERTO", openEntryId: null,
      lines: [
        { id: faker.string.uuid(), conta: "266", tipo: "D", valor: 1200, ordem: 0 },
        { id: faker.string.uuid(), conta: "266", tipo: "C", valor: 1200, ordem: 1 },
      ],
      totalD: 1200, totalC: 1200, valor: 1200,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    },
    {
      id: faker.string.uuid(), portalClientId: _firstCompanyId,
      data: new Date("2026-03-05").toISOString(), competencia: "2026-03",
      historico: "Provisão DAS Simples Nacional Março/2026",
      tipo: "PROVISAO", subtipo: "SIMPLES", origem: "MANUAL",
      loteImportacao: null,
      status: "CONFIRMADO", statusPagamento: "PAGO", openEntryId: null,
      lines: [
        { id: faker.string.uuid(), conta: "266", tipo: "D", valor: 980, ordem: 0 },
        { id: faker.string.uuid(), conta: "266", tipo: "C", valor: 980, ordem: 1 },
      ],
      totalD: 980, totalC: 980, valor: 980,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    },
  ]);
}

// Duas provisões com vínculo documentado ao débito do relatório fiscal do mock.
// O recálculo altera somente a guia; os valores destas partidas permanecem originais.
if (_firstCompanyId) {
  const entries = mockEntriesByCompany.get(_firstCompanyId);
  const guides = mockGuidesByCompany.get(_firstCompanyId);
  for (const fixture of [
    { tipo: "SIMPLES", competencia: "2025-12", valor: 2382.5, vencimento: "2026-01-21", eventType: "DAS_SIMPLES" },
    { tipo: "INSS", competencia: "2026-02", valor: 178.31, vencimento: "2026-03-20", eventType: "INSS" },
  ]) {
    const guideId = `mock-recalculo-${_firstCompanyId}-${fixture.tipo}`;
    const guide = {
      ...fixture, id: guideId, portalClientId: _firstCompanyId,
      vencimento: `${fixture.vencimento}T12:00:00.000Z`,
      status: "PROCESSED", source: "SERPRO", paymentStatus: "OPEN", emailStatus: "PENDING",
      canConfirmPayment: true,
    };
    guides.push({ ...guide, ...recalculoDoMock(guide) });
    entries.push({
      id: `${guideId}-provisao`, portalClientId: _firstCompanyId,
      sourceGuideId: guideId, sourceGuide: guide,
      data: `${fixture.competencia}-28T12:00:00.000Z`, competencia: fixture.competencia,
      historico: `Provisão ${fixture.tipo} ${fixture.competencia} — guia vinculada`,
      tipo: "PROVISAO", subtipo: fixture.tipo === "SIMPLES" ? "DAS" : fixture.tipo, eventType: fixture.eventType, origem: "SERPRO",
      status: "CONFIRMADO", statusPagamento: "ABERTO", openEntryId: null,
      valor: fixture.valor, totalD: fixture.valor, totalC: fixture.valor, baixas: [],
      lines: [
        { id: `${guideId}-d`, conta: "265", tipo: "D", valor: fixture.valor, ordem: 0 },
        { id: `${guideId}-c`, conta: "553", tipo: "C", valor: fixture.valor, ordem: 1 },
      ],
    });
  }
}

/**
 * O código IBGE do município emissor, com a MESMA regra do backend
 * (`validateAndNormalizeCompanyProfile` → `company_codigo_municipio_ibge_invalid`) e do CHECK do
 * banco (`^[0-9]{7}$`).
 *
 * Três respostas, e as três importam: ausente = não mexer · vazio = limpar a escolha · 7 dígitos =
 * gravar. Qualquer outra coisa é RECUSA — um mock que aceitasse "3304" faria a tela passar offline
 * e estourar no banco em produção.
 */
function normalizarCodigoMunicipioIbgeMock(valor, atual) {
  if (valor === undefined) return atual ?? null;
  const texto = String(valor ?? "").trim();
  if (!texto) return null;
  const digitos = texto.replace(/\D+/g, "");
  if (digitos.length !== 7) throw new Error("company_codigo_municipio_ibge_invalid");
  return digitos;
}

/**
 * Os TRÊS campos da emissão de NFS-e, com a MESMA regra do backend
 * (`validateAndNormalizeCompanyProfile`) e os MESMOS códigos de erro. Um mock permissivo aqui
 * deixaria passar offline exatamente o valor que o servidor recusa.
 *
 * Três respostas em cada um, como no município: ausente = não mexer · vazio = limpar · válido =
 * gravar (já normalizado, para que a recarga mostre o que ficou gravado de verdade).
 *
 * ⚠ Nada é inventado nem sugerido: a forma de cada campo sai de fonte já versionada no repositório
 * (`docs/nfse-preenchimento.md` §5 para os dois códigos; RN E0010 / `nfseNumeracao.js` para a
 * série). O CONTEÚDO — qual serviço é qual código — não é conferido em lugar nenhum, porque as
 * listas não estão no projeto.
 */
function normalizarCamposEmissaoNfseMock(entrada, atuais) {
  const so = (v) => String(v ?? "").trim().replace(/\D+/g, "");
  const resultado = {};

  if (entrada.codigoServicoNacional === undefined) {
    resultado.codigoServicoNacional = atuais.codigoServicoNacional ?? null;
  } else if (!String(entrada.codigoServicoNacional ?? "").trim()) {
    resultado.codigoServicoNacional = null;
  } else {
    const d = so(entrada.codigoServicoNacional);
    if (d.length !== 6) throw new Error("company_codigo_servico_nacional_invalid");
    resultado.codigoServicoNacional = d;
  }

  // ── A LISTA de códigos de serviço (decisão do dono, 16/08/2026) ────────────────────────────
  // Mesmas três respostas: ausente = não mexer · `[]` = apagar · itens = gravar normalizados.
  if (entrada.codigosServicoNacional !== undefined) {
    const lista = [];
    for (const item of Array.isArray(entrada.codigosServicoNacional) ? entrada.codigosServicoNacional : []) {
      const d = so(item);
      if (!d) continue;
      if (d.length !== 6) throw new Error("company_codigo_servico_nacional_invalid");
      if (!lista.includes(d)) lista.push(d);
    }
    resultado.codigosServicoNacional = lista;
  } else {
    resultado.codigosServicoNacional = Array.isArray(atuais.codigosServicoNacional)
      ? atuais.codigosServicoNacional
      : [];
  }

  // ⚠ A MESMA COERÊNCIA DO BACKEND (`normalizeCamposEmissaoNfse`), com o MESMO código de erro —
  // e com a MESMA inversão de 20/08/2026 (dono: *"pode colocar o primeiro valor, pois é o contador
  // que está configurando"*). Com um código só, ele é o que a nota leva; com vários **e nenhum
  // marcado**, vale o PRIMEIRO — quem digitou a lista nessa ordem foi o contador. Com vários e o
  // marcado FORA da lista continua sendo recusa: ali são dois campos preenchidos que se
  // contradizem, e trocar o marcado em silêncio é o defeito que a regra de 16/08 descrevia.
  if (resultado.codigosServicoNacional.length === 1) {
    resultado.codigoServicoNacional = resultado.codigosServicoNacional[0];
  } else if (resultado.codigosServicoNacional.length > 1) {
    const marcado = String(resultado.codigoServicoNacional ?? "").trim();
    if (!marcado) {
      resultado.codigoServicoNacional = resultado.codigosServicoNacional[0];
    } else if (!resultado.codigosServicoNacional.includes(marcado)) {
      throw new Error("company_codigo_servico_nacional_fora_da_lista");
    }
  }

  if (entrada.codigoServicoMunicipal === undefined) {
    resultado.codigoServicoMunicipal = atuais.codigoServicoMunicipal ?? null;
  } else if (!String(entrada.codigoServicoMunicipal ?? "").trim()) {
    resultado.codigoServicoMunicipal = null;
  } else {
    const d = so(entrada.codigoServicoMunicipal);
    // Sem comprimento fixo: a fonte prova que o XML leva os ÚLTIMOS 3 dígitos, não que o código
    // publicado pelo município tenha 3.
    if (!d) throw new Error("company_codigo_servico_municipal_invalid");
    resultado.codigoServicoMunicipal = d;
  }

  if (entrada.rpsSerie === undefined) {
    resultado.rpsSerie = atuais.rpsSerie ?? null;
  } else if (!String(entrada.rpsSerie ?? "").trim()) {
    resultado.rpsSerie = null;
  } else {
    const bruta = String(entrada.rpsSerie).trim();
    const n = Number(bruta);
    // ⚠ "UNICA" é RECUSA, nunca conversão — a tradução "letra vira número" foi abandonada no
    // backend de propósito (série é identificação fiscal).
    if (!/^\d+$/.test(bruta) || !Number.isInteger(n) || n < 1 || n > 49999) {
      throw new Error("company_rps_serie_invalid");
    }
    resultado.rpsSerie = String(n).padStart(5, "0");
  }

  // ── CARGA TRIBUTÁRIA APROXIMADA do não optante (Lei 12.741/2012), dono 18/08/2026 ──────────
  // ⚠ AS MESMAS TRÊS RESPOSTAS do backend (`validateAndNormalizeCompanyProfile`), com os MESMOS
  // códigos de erro: ausente = não mexer · vazio = apagar · número = gravar.
  // ⚠ E a mesma leitura de separador: vírgula OU ponto são o DECIMAL. Percentual de 0 a 100 não
  // tem milhar — reusar o normalizador de moeda transformaria "11.33" em 1133.
  for (const campo of ["pTotTribFed", "pTotTribEst", "pTotTribMun"]) {
    const erro = `company_${campo.replace(/([A-Z])/g, "_$1").toLowerCase()}_invalid`;
    if (entrada[campo] === undefined) {
      resultado[campo] = atuais[campo] ?? null;
      continue;
    }
    const bruto = String(entrada[campo] ?? "").trim();
    if (!bruto) {
      resultado[campo] = null; // apagado de propósito — NULL é o que a emissão recusa com motivo
      continue;
    }
    const texto = bruto.replace(",", ".");
    if (!/^\d{1,3}(\.\d{1,2})?$/.test(texto)) throw new Error(erro);
    const valor = Number(texto);
    if (!Number.isFinite(valor) || valor < 0 || valor > 100) throw new Error(erro);
    resultado[campo] = valor;
  }

  // ── BENEFÍCIO MUNICIPAL DO ISSQN (grupo `BM` da DPS), dono 20/08/2026 ──────────────────────
  // ⚠ AS MESMAS RECUSAS DO BACKEND (`normalizeCamposEmissaoNfse`), com os MESMOS códigos de erro.
  // Um mock mais permissivo aqui ensinaria offline um cadastro que o real recusa — e o campo em
  // questão REDUZ IMPOSTO.
  if (entrada.beneficioMunicipalNumero === undefined) {
    resultado.beneficioMunicipalNumero = atuais.beneficioMunicipalNumero ?? null;
  } else {
    const bruto = String(entrada.beneficioMunicipalNumero ?? "").trim();
    if (!bruto) {
      resultado.beneficioMunicipalNumero = null;
    } else {
      const digitos = so(bruto);
      if (digitos.length !== 14) throw new Error("company_beneficio_municipal_numero_invalid");
      resultado.beneficioMunicipalNumero = digitos;
    }
  }

  if (entrada.beneficioMunicipalTipoReducao === undefined) {
    resultado.beneficioMunicipalTipoReducao = atuais.beneficioMunicipalTipoReducao ?? null;
  } else {
    const bruto = String(entrada.beneficioMunicipalTipoReducao ?? "").trim().toUpperCase();
    if (!bruto) {
      resultado.beneficioMunicipalTipoReducao = null;
    } else if (!["SEM_REDUCAO", "VALOR", "PERCENTUAL"].includes(bruto)) {
      throw new Error("company_beneficio_municipal_tipo_invalid");
    } else {
      resultado.beneficioMunicipalTipoReducao = bruto;
    }
  }

  if (entrada.beneficioMunicipalPRedBC === undefined) {
    resultado.beneficioMunicipalPRedBC = atuais.beneficioMunicipalPRedBC ?? null;
  } else {
    const bruto = String(entrada.beneficioMunicipalPRedBC ?? "").trim();
    if (!bruto) {
      resultado.beneficioMunicipalPRedBC = null;
    } else {
      const texto = bruto.replace(",", ".");
      if (!/^\d{1,3}(\.\d{1,2})?$/.test(texto)) {
        throw new Error("company_beneficio_municipal_p_red_bc_invalid");
      }
      const valor = Number(texto);
      if (!Number.isFinite(valor) || valor < 0 || valor > 100) {
        throw new Error("company_beneficio_municipal_p_red_bc_invalid");
      }
      resultado.beneficioMunicipalPRedBC = valor;
    }
  }

  // ⚠ A COERÊNCIA DO GRUPO, na MESMA ordem do backend. Aqui ela é conferida contra o resultado
  // FINAL (o mock tem os valores atuais em mãos, o validador do servidor não) — o desfecho para o
  // que a tela manda é o mesmo, porque a tela manda os três campos sempre.
  if ((resultado.beneficioMunicipalTipoReducao || resultado.beneficioMunicipalPRedBC != null)
    && !resultado.beneficioMunicipalNumero) {
    throw new Error("company_beneficio_municipal_sem_numero");
  }
  if (resultado.beneficioMunicipalPRedBC != null
    && resultado.beneficioMunicipalTipoReducao !== "PERCENTUAL") {
    throw new Error("company_beneficio_municipal_percentual_fora_do_tipo");
  }
  if (resultado.beneficioMunicipalTipoReducao === "PERCENTUAL"
    && resultado.beneficioMunicipalPRedBC == null) {
    throw new Error("company_beneficio_municipal_percentual_ausente");
  }
  // Apagar o número apaga o grupo inteiro — nada de tipo órfão.
  if (!resultado.beneficioMunicipalNumero) {
    resultado.beneficioMunicipalTipoReducao = null;
    resultado.beneficioMunicipalPRedBC = null;
  }

  return resultado;
}

function buildCompanyPayload(input) {
  const ownerEmail = String(input.ownerEmail || "").trim().toLowerCase();
  const guideEmail =
    String(input.guideNotificationEmail || "").trim().toLowerCase() || ownerEmail || null;
  const hasProlabore = Boolean(input.hasProlabore);
  const temFolha = Boolean(input.temFolha);
  const regimeTributario = String(input.regimeTributario || "SIMPLES");
  return {
    companyId: faker.string.uuid(),
    portalId: faker.string.uuid(),
    myRole: "FIRM_ADMIN",
    scopes: ["*"],
    razao: String(input.razaoSocial || "").trim(),
    cnpj: normalizarDocumento(input.cnpj),
    inscricaoMunicipal: null,
    uf: String(input.enderecoUf || "").trim().toUpperCase() || null,
    municipio: String(input.enderecoCidade || "").trim() || null,
    ownerEmail: ownerEmail || null,
    guideNotificationEmail: guideEmail,
    hasProlabore,
    temFolha,
    email: null,
    telefone: String(input.telefone || "").trim() || null,
    portalCreatedAt: new Date().toISOString(),
    portalUpdatedAt: new Date().toISOString(),
    // ⚠ `codigoMunicipioIbge` nasce do que foi ESCOLHIDO no formulário, e nada mais. Derivá-lo de
    // `enderecoCidade` aqui faria o mock aceitar o que o real recusa — e ensinaria o de-para por
    // nome, que é justamente o erro (homônimo) que o seletor existe para impedir.
    legacyCompany: {
      regimeTributario,
      tipoTributario: regimeTributario,
      codigoMunicipioIbge: normalizarCodigoMunicipioIbgeMock(input.codigoMunicipioIbge, null),
      // Mesma regra dos três campos de emissão: só o que foi DIGITADO no formulário. Empresa nova
      // nasce sem eles e não emite — que é a verdade sobre uma empresa que ninguém configurou.
      ...normalizarCamposEmissaoNfseMock(input, {}),
    },
    guideCompliance: mockGuideComplianceRow({ hasProlabore, regimeTributario, inssOk: true, dasOk: true }),
  };
}

function makeCircularKey(companyId, competencia) {
  return `${companyId}::${competencia}`;
}

function synthesizeCircularEntries(companyId, circular) {
  const list = mockEntriesByCompany.get(companyId) || [];
  const rules = [
    { eventType: "RECEITA_SIMPLES", amountSource: "receitaBruta", debit: "5", credit: "301", tipo: "RECEITA", subtipo: null, statusPagamento: "NA", label: "VR REF RECEITA BRUTA DO SIMPLES NACIONAL - " },
    { eventType: "DAS_SIMPLES", amountSource: "dasTotal", debit: "401", credit: "5", tipo: "PROVISAO", subtipo: "DAS", statusPagamento: "ABERTO", label: "VR REF DAS SIMPLES NACIONAL - " },
    // INSS_DCTFWEB removido: INSS é lançado via folha/pró-labore manualmente.
  ];

  for (const rule of rules) {
    const amount = Number(circular?.[rule.amountSource] || 0);
    const entryId = `mock-circular-${companyId}-${circular.competencia}-${rule.eventType}`;
    const idx = list.findIndex((item) => item.id === entryId);
    if (!(amount > 0)) {
      if (idx >= 0) list.splice(idx, 1);
      continue;
    }
    const entry = {
      id: entryId,
      portalClientId: companyId,
      circularId: circular.id,
      ruleId: `rule-${rule.eventType}`,
      eventType: rule.eventType,
      data: new Date(`${circular.competencia}-28T00:00:00.000Z`).toISOString(),
      competencia: circular.competencia,
      historico: `${rule.label}${circular.competencia.slice(5)}/${circular.competencia.slice(0, 4)}`,
      tipo: rule.tipo,
      subtipo: rule.subtipo,
      origem: "SERPRO",
      loteImportacao: `SERPRO-${circular.competencia}`,
      status: circular.status || "RASCUNHO",
      statusPagamento: rule.statusPagamento,
      openEntryId: null,
      lines: [
        { id: `${entryId}-d`, entryId, conta: rule.debit, tipo: "D", valor: amount, ordem: 0 },
        { id: `${entryId}-c`, entryId, conta: rule.credit, tipo: "C", valor: amount, ordem: 1 },
      ],
      totalD: amount,
      totalC: amount,
      valor: amount,
      createdAt: circular.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);
  }
  mockEntriesByCompany.set(companyId, list);
}

function getCircularRecord(companyId, competencia) {
  return mockMonthlyCirculars.get(makeCircularKey(companyId, competencia)) || null;
}

/**
 * O DETECTOR no mock — cópia DECLARADA de `api: application/accounting/divergenciaDeFonte.js`.
 *
 * Mesma razão de `_derivarAnaliticaMock`: o `Dockerfile` não copia `packages/` e cruzar apps quebra
 * o boot, então a regra vive duas vezes. Quem mudar uma muda a outra.
 *
 * ⚠ E ELE PRECISA CONSEGUIR ACUSAR. `synthesizeCircularEntries` gera as linhas A PARTIR da própria
 * circular, então offline nada jamais divergiria e o aviso seria inalcançável — o caminho feliz
 * escondendo exatamente o que esta tela existe para mostrar. Por isso o detector compara contra o
 * lançamento REAL da lista: editar o valor do lançamento de DAS pela aba Lançamentos (sem tocar na
 * circular) é o que reproduz, offline, o congelamento medido em produção.
 */
const CAMPO_DA_CIRCULAR_POR_EVENTO = Object.freeze({
  DAS_SIMPLES: { campo: "dasTotal", rotulo: "DAS (Simples Nacional)" },
  RECEITA_SIMPLES: { campo: "receitaBruta", rotulo: "Receita bruta" },
});

function mockDivergenciasFonte(companyId, competencia) {
  const circular = getCircularRecord(companyId, competencia);
  if (!circular) return [];
  const list = mockEntriesByCompany.get(companyId) || [];
  const out = [];
  for (const [eventType, def] of Object.entries(CAMPO_DA_CIRCULAR_POR_EVENTO)) {
    const bruto = circular[def.campo];
    // Ausência nunca é resposta: circular sem o número não afirma nada sobre o lançamento.
    if (bruto == null || bruto === "") continue;
    const esperado = Math.round(Number(bruto) * 100) / 100;
    const entry = list.find((e) => e.competencia === competencia && e.eventType === eventType && e.origem === "SERPRO");
    if (!entry) continue;
    const lancado = Math.round((entry.lines || [])
      .filter((l) => String(l.tipo).toUpperCase() === "D")
      .reduce((s, l) => s + Number(l.valor || 0), 0) * 100) / 100;
    if (Math.abs(esperado - lancado) <= 0.01) continue;
    out.push({
      eventType,
      rotulo: def.rotulo,
      campo: def.campo,
      esperado,
      lancado,
      diferenca: Math.round((esperado - lancado) * 100) / 100,
      entryId: entry.id,
      historico: entry.historico || null,
    });
  }
  return out;
}

/**
 * Faturamento da competência no mock — a mesma pergunta que `faturamentoEmitDaCompetencia` faz
 * contra as notas EMIT autorizadas. Aqui sai da circular sincronizada, que é a única receita que
 * o mock conhece. Competência ímpar devolve 0 para haver mês marcável e mês recusável na tela.
 */
/**
 * Conferência do ADN no mock. Os TRÊS estados precisam existir na tela, porque cada um leva a um
 * comportamento diferente do "mês sem faturamento": `ok` marca limpo, `nao_conferivel` marca com
 * aviso, `divergente` não marca. Um mock com um estado só deixaria dois caminhos sem prova.
 * Distribuição por empresa (não por competência): a conferência é da empresa+mês, mas variar por
 * empresa dá os três estados visíveis no mesmo mês.
 */
function mockConferenciaAdn(companyId, competencia) {
  const idx = mockCompanies.findIndex((c) => c.companyId === companyId);
  const status = idx < 0 ? null : ["ok", "nao_conferivel", "divergente", null][idx % 4];
  return { status, em: status ? `${competencia}-28T10:00:00.000Z` : null };
}

function mockFaturamentoDaCompetencia(companyId, competencia) {
  const circular = getCircularRecord(companyId, competencia);
  if (circular?.receitaBruta != null) return Number(circular.receitaBruta);
  const mes = Number(String(competencia || "").slice(5, 7));
  return mes % 2 === 0 ? 18500.75 : 0;
}

// ══════════════════════════════════════════════════════════════════════════════════════════════
// RELATÓRIO "Faturamento no Período — Consolidado"
// ══════════════════════════════════════════════════════════════════════════════════════════════
//
// ⚠ O MOCK EXISTE PARA OS ESTADOS RUINS SEREM CAMINHÁVEIS OFFLINE. Um mock que só conhece o
// caminho feliz esconde exatamente o que esta tela existe para mostrar — foi o que aconteceu com a
// caixa "Declarar SEM MOVIMENTO", inalcançável no mock justamente na empresa em que ela importa.
// Por isso a variação é por ÍNDICE DE EMPRESA (mesmo padrão de `mockConferenciaAdn`): pedir "abra
// outro mês" esconderia um caminho atrás de uma navegação.
//
//   forma 0 → NADA classificado + motor bloqueado (é o estado de 100% das empresas em produção)
//   forma 1 → classificado + DAS TRANSMITIDO à Receita (nosso × oficial, com a diferença)
//   forma 2 → classificado + conferência que NÃO fecha, em duas metades:
//               · `idx % 6 === 2` → DAS SIMULADO pela Receita (nada transmitido) — o normal hoje
//               · `idx % 6 === 5` → só a coluna de PROCEDÊNCIA AMBÍGUA — o snapshot LEGADO,
//                 gravado antes de a simulação ganhar coluna própria. Continua existindo em
//                 produção, e por isso continua caminhável aqui.
//
// ⚠ Os `rotuloOficial` abaixo são transcrição do Manual do PGDAS-D e DEFIS (itens 6.5 e 6.6.1),
// copiados de `RelatorioFaturamentoService.js`. Não reescrever para caber na tela.
const mockRelatoriosFaturamento = new Map(); // "companyId|competencia" -> registro salvo

const MOCK_SEGREGACAO_INDETERMINADA = {
  codigo: "INDETERMINADA",
  rotuloOficial: null,
  rotuloCurto: "Segregação não apurada",
  motivo: "O portal não extrai ST nem tributação monofásica do XML (`flagST`/`flagMonofasico` não "
    + "têm escritor, e não há CST/CSOSN em `NotaItem`). Escolher \"Sem\" por ausência de dado seria "
    + "responder ao PGDAS-D por default, em nome do contribuinte.",
  fonte: "sem_dado",
};

const MOCK_QUALIFICACOES_NAO_APURADAS = {
  estado: "NAO_APURADO",
  codigos: [],
  rotulos: [],
  motivo: "O portal não extrai qualificação de receita do XML. Ausência aqui é falta de leitura, "
    + "não ausência de qualificação.",
};

const MOCK_VOCABULARIO = {
  fonte: "Manual do PGDAS-D e DEFIS (RFB) — item 6.5 (pp. 23-26) e item 6.6.1 (p. 27)",
  avisoCodigos: "Os campos `codigo` são identificadores NOSSOS. A numeração oficial destas opções "
    + "não foi conferida — só os `rotuloOficial` vêm do manual, transcritos.",
  segregacaoRevenda: [
    { codigo: "SEM", rotuloOficial: "Sem substituição tributária/tributação monofásica/antecipação com encerramento de tributação", rotuloCurto: "Sem ST/monofásica/antecipação" },
    { codigo: "COM", rotuloOficial: "Com substituição tributária/tributação monofásica/antecipação com encerramento de tributação", rotuloCurto: "Com ST/monofásica/antecipação" },
    MOCK_SEGREGACAO_INDETERMINADA,
  ],
  qualificacoes: [
    { codigo: "ANTECIPACAO_COM_ENCERRAMENTO", rotuloOficial: "antecipação com encerramento de tributação" },
    { codigo: "SUBSTITUICAO_TRIBUTARIA", rotuloOficial: "substituição tributária" },
    { codigo: "TRIBUTACAO_MONOFASICA", rotuloOficial: "tributação monofásica" },
    { codigo: "EXIGIBILIDADE_SUSPENSA", rotuloOficial: "exigibilidade suspensa" },
    { codigo: "IMUNIDADE", rotuloOficial: "imunidade" },
    { codigo: "ISENCAO_REDUCAO", rotuloOficial: "isenção/redução" },
    { codigo: "ISENCAO_REDUCAO_CESTA_BASICA", rotuloOficial: "isenção/redução cesta básica" },
    { codigo: "LANCAMENTO_DE_OFICIO", rotuloOficial: "lançamento de ofício" },
  ],
  linhasAtividadeRfb: {
    fonte: "docs/segregacao-receitas-simples.md, seção (A) — transcrito do Manual do PGDAS-D e "
      + "DEFIS (RFB, 17/06/2025), item 6.5, pp. 23-25",
    baseLegal: "Resolução CGSN 140/2018, art. 25, §1º, incisos I a IX (§3º para exportação)",
    quantidade: 14,
    dimensoesFaltantes: {
      mercado: "Interno × exterior. `NotaItem.flagExportacao` é `false` em 16.153/16.153 itens.",
      segregacao: "As opções Com/Sem do item 6.5 (linhas 1 e 3) — hoje `INDETERMINADA` para todo item.",
    },
  },
};

const MOCK_LIMITACOES = [
  {
    codigo: "VALOR_CONTABIL_SEM_DESCONTOS",
    titulo: "O valor contábil não tem os descontos de IPI, ST e ICMS-ST",
    efeito: "Não extraímos `vIPI`, `vST` nem `vICMSST` do XML hoje. O valor de cada linha é o valor "
      + "contábil do documento rateado pelos itens; imprimir 0,00 nessas parcelas seria afirmar uma "
      + "conferência que não houve.",
  },
  {
    codigo: "SEGREGACAO_65_NAO_APURADA",
    titulo: "A segregação do item 6.5 (com/sem ST, monofásica, antecipação) não é apurada",
    efeito: "As linhas de revenda saem como \"Segregação não apurada\" em vez de serem lançadas na "
      + "opção \"Sem substituição tributária/…\" por default.",
  },
  {
    codigo: "QUALIFICACOES_NAO_APURADAS",
    titulo: "As 8 qualificações do item 6.6.1 não são apuradas",
    efeito: "A dimensão aparece com `estado: \"NAO_APURADO\"` e o vocabulário completo, em vez de "
      + "ser omitida — omitir faria o relatório parecer completo.",
  },
];

const MOCK_MESES_PT = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];

function mockLinhaAtividade(tipoReceita, segregacaoIndeterminada = false) {
  if (!tipoReceita) return { origem: "TIPO_RECEITA_LOCAL", codigo: null, rotulo: null, rfb: null };
  const dp = {
    REVENDA_MERCADORIA: { linha: 1, descricao: "Revenda de mercadorias, exceto para o exterior", faltam: ["mercado"], linhasAlternativas: [2] },
    SERVICO_ANEXO_III: { linha: 7, descricao: "Prestação de serviços, exceto para o exterior", faltam: ["mercado", "estado_iss", "subitem_lc116"], linhasAlternativas: [8, 9, 10] },
  }[tipoReceita] || null;
  const rotulos = {
    REVENDA_MERCADORIA: "Revenda de mercadoria (Anexo I)",
    SERVICO_ANEXO_III: "Serviço — Anexo III",
  };
  const base = { origem: "TIPO_RECEITA_LOCAL", codigo: tipoReceita, rotulo: rotulos[tipoReceita] || tipoReceita };
  if (!dp) return { ...base, rfb: null };
  const faltam = [...dp.faltam];
  if (segregacaoIndeterminada) faltam.push("segregacao");
  return {
    ...base,
    rfb: {
      linha: dp.linha, descricao: dp.descricao,
      // ⚠ Nunca `true`: o de-para do nosso enum (7 valores, para decidir ANEXO) para as 14 linhas
      // da RFB é PARCIAL por construção, e é isso que impede ler "linha 7" como "é a 7".
      completo: false, faltam, linhasAlternativas: dp.linhasAlternativas,
      fonte: MOCK_VOCABULARIO.linhasAtividadeRfb.fonte,
    },
  };
}

function mockLinhaNota({ i, competencia, valor, tipo = "NFSE", ...over }) {
  const nfe = tipo === "NFE";
  return {
    notaId: `mock-nota-${i}`,
    tipoDocumento: tipo,
    numero: String(1000 + i),
    serie: nfe ? "1" : null,
    chaveAcesso: nfe ? `3526${String(i).padStart(40, "0")}` : null,
    data: `${competencia}-1${(i % 9)}T12:00:00.000Z`,
    modelo: nfe ? "55" : null,
    modeloRotulo: nfe ? "55" : "NFS-e",
    modeloFonte: nfe ? "chaveAcesso" : "tipo_documento",
    tomadorNome: `TOMADOR MOCK ${i}`,
    tomadorDoc: `1234567800019${i % 10}`,
    itemId: `mock-item-${i}`,
    descricao: nfe ? `Mercadoria mock ${i}` : `Serviço mock ${i}`,
    cfop: nfe ? "5102" : null,
    codigoServico: nfe ? null : "17.19",
    codigoOperacao: nfe ? "5102" : "17.19",
    codigoOperacaoFonte: nfe ? "cfop" : "codigoServico",
    valorContabil: Math.round(valor * 100) / 100,
    ...over,
  };
}

/**
 * ⚠ O RATEIO TEM DE FECHAR NO CENTAVO. O backend rateia o total da nota pelos itens justamente
 * para o rodapé do relatório não discordar do faturamento da competência — um mock que arredonda
 * cada parte por conta própria produz a divergência de 1 centavo que a conferência existe para
 * acusar, e ensinaria offline um defeito que produção não tem.
 */
function mockRatearPesos(total, pesos) {
  const soma = pesos.reduce((s, p) => s + p, 0) || 1;
  const partes = pesos.map((p) => Math.round((total * p / soma) * 100) / 100);
  const resto = Math.round((total - partes.reduce((s, v) => s + v, 0)) * 100) / 100;
  if (partes.length) partes[partes.length - 1] = Math.round((partes[partes.length - 1] + resto) * 100) / 100;
  return partes;
}

function mockTotal(linhas) {
  return {
    itens: linhas.length,
    valorContabil: Math.round(linhas.reduce((s, l) => s + Number(l.valorContabil || 0), 0) * 100) / 100,
  };
}

/**
 * A FOTO. Espelha a forma de `montarRelatorioFaturamento` — mesmo formato, mesmos nomes, mesmos
 * três estados que a tela precisa distinguir.
 */
/**
 * ⚠⚠ O RBT12 DO MOCK VARIA POR EMPRESA, E ISSO NÃO É ENFEITE.
 *
 * Ele era **480.000 fixo** para as seis empresas — sempre a 3ª faixa. Consequência medida em
 * 26/08/2026: os dois ramos mais caros da tabela do anexo eram **inalcançáveis offline**, e um
 * ramo que ninguém alcança é um ramo que ninguém confere:
 *
 *  · a virada para a **6ª faixa**, onde o ICMS/ISS SAI do DAS (LC 123/2006, art. 13-A) — a
 *    consequência mais cara de subir de faixa, e a que a tela precisa anunciar;
 *  · a **própria 6ª faixa**, onde não existe "próxima faixa": o que existe acima é a SAÍDA do
 *    Simples, e a frase é outra.
 *
 * É a mesma armadilha que este projeto já pagou duas vezes nesta rodada (o mock com valores
 * redondos escondendo o parser ×100; o mock com faturamento zero em 6 de 6 empresas).
 *
 * ⚠ Os valores são escolhidos PELA FAIXA que exercitam, não por realismo — e ficam nomeados, para
 * ninguém "arredondar" um deles de volta para dentro da mesma faixa.
 */
const RBT12_DO_MOCK = Object.freeze([
  480_000,    // 3ª faixa — a virada comum: faltam 240.000 para a 4ª
  3_000_000,  // 5ª faixa — a PRÓXIMA é a 6ª: acende o aviso do sublimite
  4_000_000,  // 6ª faixa — não há próxima faixa; faltam 800.000 para sair do Simples
]);
const rbt12DoMock = (idxEmpresa) => RBT12_DO_MOCK[idxEmpresa < 0 ? 0 : idxEmpresa % RBT12_DO_MOCK.length];

function mockRelatorioFaturamentoDados(companyId, competencia) {
  const empresa = mockCompanies.find((c) => c.companyId === companyId) || null;
  const idx = mockCompanies.findIndex((c) => c.companyId === companyId);
  const forma = idx < 0 ? 0 : idx % 3;
  const fat = mockFaturamentoDaCompetencia(companyId, competencia);
  const [ano, mes] = String(competencia).split("-").map(Number);

  const grupos = [];
  // Pesos das 6 linhas da forma "classificada" (2 revenda · 2 serviço · 1 sem detalhe · 1 não
  // classificado) e das 3 da forma "nada classificado" — sempre fechando no centavo.
  const p6 = mockRatearPesos(fat, [30, 30, 15, 15, 10, 10]);
  const p3 = mockRatearPesos(fat, [1, 1, 1]);
  if (fat > 0) {
    if (forma === 0) {
      // ⚠ O ESTADO REAL DA PRODUÇÃO: `tipoReceita` nulo em 16.153/16.153 itens. Tudo cai no grupo
      // não classificado, e o motor recusa calcular. Não é erro — é o relatório dizendo o que falta.
      const linhas = [0, 1, 2].map((i) => mockLinhaNota({
        i, competencia, valor: p3[i],
        linhaAtividade: mockLinhaAtividade(null),
        segregacao: null,
        qualificacoes: { estado: "NAO_APURADO", codigos: [], rotulos: [], motivo: "Item ainda não classificado por tipo de operação." },
        motivoNaoClassificado: "item_sem_tipo_receita",
      }));
      grupos.push({
        chave: "NAO_CLASSIFICADO",
        rotulo: "NÃO CLASSIFICADO — a competência não foi classificada",
        tipoReceita: null, classificado: false, temDetalhe: true,
        linhaAtividade: mockLinhaAtividade(null), segregacao: null,
        qualificacoes: { estado: "NAO_APURADO", codigos: [], rotulos: [], motivo: "Item ainda não classificado por tipo de operação." },
        linhas, total: mockTotal(linhas),
      });
    } else {
      // Revenda: a segregação do 6.5 fica INDETERMINADA — a tela NÃO pode escrever "Sem ST".
      const revenda = [0, 1].map((i) => mockLinhaNota({
        i, competencia, valor: p6[i], tipo: "NFE",
        linhaAtividade: mockLinhaAtividade("REVENDA_MERCADORIA", true),
        segregacao: MOCK_SEGREGACAO_INDETERMINADA,
        qualificacoes: MOCK_QUALIFICACOES_NAO_APURADAS,
      }));
      grupos.push({
        chave: "REVENDA_MERCADORIA|INDETERMINADA",
        rotulo: "Revenda de mercadoria (Anexo I) · Segregação não apurada",
        tipoReceita: "REVENDA_MERCADORIA", classificado: true, temDetalhe: true,
        linhaAtividade: mockLinhaAtividade("REVENDA_MERCADORIA", true),
        segregacao: MOCK_SEGREGACAO_INDETERMINADA,
        qualificacoes: MOCK_QUALIFICACOES_NAO_APURADAS,
        linhas: revenda, total: mockTotal(revenda),
      });

      const servico = [2, 3].map((i) => mockLinhaNota({
        i, competencia, valor: p6[i],
        linhaAtividade: mockLinhaAtividade("SERVICO_ANEXO_III"),
        segregacao: null, // o manual não faz a pergunta com/sem ST para serviço
        qualificacoes: MOCK_QUALIFICACOES_NAO_APURADAS,
      }));
      grupos.push({
        chave: "SERVICO_ANEXO_III",
        rotulo: "Serviço — Anexo III",
        tipoReceita: "SERVICO_ANEXO_III", classificado: true, temDetalhe: true,
        linhaAtividade: mockLinhaAtividade("SERVICO_ANEXO_III"), segregacao: null,
        qualificacoes: MOCK_QUALIFICACOES_NAO_APURADAS,
        linhas: servico, total: mockTotal(servico),
      });

      // ⚠ BLOCO PRÓPRIO: "nunca recebemos o detalhe" (resumo do DFe, `items: []`) não é "ninguém
      // classificou". Ações diferentes, responsáveis diferentes.
      const semDetalhe = [4].map((i) => mockLinhaNota({
        i, competencia, valor: p6[i], tipo: "NFE",
        itemId: null, descricao: null, cfop: null, codigoServico: null,
        codigoOperacao: null, codigoOperacaoFonte: null,
        linhaAtividade: mockLinhaAtividade(null), segregacao: null,
        qualificacoes: { estado: "NAO_APURADO", codigos: [], rotulos: [], motivo: "Nota sem itens capturados — não há o que qualificar." },
        motivoNaoClassificado: "nota_sem_item",
      }));
      grupos.push({
        chave: "SEM_DETALHE_CAPTURADO",
        rotulo: "SEM DETALHE CAPTURADO — o resumo do DFe não traz os itens da nota",
        tipoReceita: null, classificado: false, temDetalhe: false,
        linhaAtividade: mockLinhaAtividade(null), segregacao: null,
        qualificacoes: { estado: "NAO_APURADO", codigos: [], rotulos: [], motivo: "Nota sem itens capturados — não há o que qualificar." },
        linhas: semDetalhe, total: mockTotal(semDetalhe),
      });

      const naoClass = [5].map((i) => mockLinhaNota({
        i, competencia, valor: p6[i],
        linhaAtividade: mockLinhaAtividade(null), segregacao: null,
        qualificacoes: { estado: "NAO_APURADO", codigos: [], rotulos: [], motivo: "Item ainda não classificado por tipo de operação." },
        motivoNaoClassificado: "item_sem_tipo_receita",
      }));
      grupos.push({
        chave: "NAO_CLASSIFICADO",
        rotulo: "NÃO CLASSIFICADO — a competência não foi classificada",
        tipoReceita: null, classificado: false, temDetalhe: true,
        linhaAtividade: mockLinhaAtividade(null), segregacao: null,
        qualificacoes: { estado: "NAO_APURADO", codigos: [], rotulos: [], motivo: "Item ainda não classificado por tipo de operação." },
        linhas: naoClass, total: mockTotal(naoClass),
      });
    }
  }

  const todasAsLinhas = grupos.flatMap((g) => g.linhas);
  const totalMes = mockTotal(todasAsLinhas);
  const gNaoClass = grupos.find((g) => g.chave === "NAO_CLASSIFICADO") || null;
  const gSemDet = grupos.find((g) => g.chave === "SEM_DETALHE_CAPTURADO") || null;

  const naoClassificado = {
    valorContabil: gNaoClass ? gNaoClass.total.valorContabil : 0,
    itens: gNaoClass ? gNaoClass.total.itens : 0,
    notasComItensSemValor: 0,
    fracaoDoTotal: totalMes.valorContabil > 0 && gNaoClass
      ? Math.round((gNaoClass.total.valorContabil / totalMes.valorContabil) * 10000) / 10000
      : 0,
    // ⚠ Espelho do texto do backend (`RelatorioFaturamentoService`). Nome de coluna e caminho de
    // rota saíram dos dois no mesmo commit: quem lê esta frase é o contador, na tela.
    // ⚠⚠ ESTA FRASE APONTAVA PARA UMA SUB-ABA QUE DEIXOU DE EXISTIR em 24/08/2026 (a seção
    // Sugestão virou modal, aberto pelo botão de classificação da própria aba Apuração). E a
    // frase do SERVIDOR **vence** o texto local da tela — é o mesmo defeito que o
    // `ONDE_CONFIGURA_EMISSAO` já registra: o caminho muda na tela e a `correcao` do backend
    // continua mandando o contador para um lugar onde o botão não está mais.
    // ⚠ O espelho no mock (`apps/web/src/api/mock/mockApi.js`) tem de mudar JUNTO.
    comoResolver: "Na aba Apuração, abra Revisar classificação e clique em Classificar competência. "
      + "A classificação organiza as notas por tipo de operação para a conferência local; não altera a declaração já transmitida.",
  };

  const semDetalheCapturado = {
    valorContabil: gSemDet ? gSemDet.total.valorContabil : 0,
    notas: gSemDet ? gSemDet.total.itens : 0,
    fracaoDoTotal: totalMes.valorContabil > 0 && gSemDet
      ? Math.round((gSemDet.total.valorContabil / totalMes.valorContabil) * 10000) / 10000
      : 0,
    somaNoTotal: true,
    motivo: "A NF-e foi capturada pelo RESUMO do documento, que por definição não traz os itens "
      + "da nota. Não é falta de classificação: é falta do documento completo.",
    comoResolver: "Manifestar ou baixar a NF-e completa na aba Notas Fiscais. Com a nota inteira "
      + "os itens são gravados e ela passa a poder ser classificada.",
  };

  // ⚠ Conferência que NÃO fecha na forma 2 — é o relatório acusando a si mesmo, e sem um caso no
  // mock esse aviso nunca é visto antes de produção.
  const faturamentoEmit = forma === 2 && totalMes.valorContabil > 0
    ? Math.round((totalMes.valorContabil - 250.4) * 100) / 100
    : totalMes.valorContabil;
  const conferencia = {
    totalRelatorio: totalMes.valorContabil,
    faturamentoEmit,
    diferenca: Math.round((totalMes.valorContabil - faturamentoEmit) * 100) / 100,
    confere: Math.abs(totalMes.valorContabil - faturamentoEmit) < 0.01,
  };

  const circular = mockMonthlyCirculars.get(makeCircularKey(companyId, competencia)) || {};
  const conferenciaAdn = mockConferenciaAdn(companyId, competencia);
  const podeAfirmarAusencia = circular.semFaturamento === true || conferenciaAdn.status === "ok";
  const ausenciaDeNotas = {
    aplicavel: totalMes.valorContabil === 0,
    total: totalMes.valorContabil,
    semFaturamentoAfirmado: {
      valor: circular.semFaturamento ?? null, // ⚠ tri-estado: `null` viaja como `null`
      em: circular.semFaturamentoEm || null,
      por: circular.semFaturamentoPor || null,
      conferenciaNoMomento: circular.semFaturamentoConferencia || null,
    },
    conferenciaAdn: { status: conferenciaAdn.status, em: conferenciaAdn.em },
    podeAfirmarAusencia,
    mensagem: totalMes.valorContabil !== 0
      ? null
      : (podeAfirmarAusencia
        ? "Nenhuma nota na competência, e há confirmação: "
          + (circular.semFaturamento === true
            ? "o contador afirmou que o mês não teve faturamento."
            : "a conferência com o ADN fechou (`ok`).")
        : "Nenhuma nota encontrada — isto NÃO é o mesmo que ausência de receita. Zero também é o "
          + "que aparece quando o município está fora do ADN, quando o certificado A1 venceu ou "
          + "quando o cursor NSU travou. Para afirmar ausência: marque \"mês sem faturamento\" na "
          + "aba Lançamentos, ou rode a conferência com o ADN."),
  };

  // ── O pré-apurado, com as três procedências ────────────────────────────────────────────────
  const oficialBase = { fonte: "ApuracaoSnapshot", estado: null, numeroDeclaracao: null, reciboNumero: null, transmitidoEm: null };
  let preApurado;
  if (forma === 0 || totalMes.valorContabil === 0) {
    // ⚠ COMPETÊNCIA SEM RECEITA NÃO É COMPETÊNCIA POR CLASSIFICAR. Sem nota nenhuma não há o que
    // classificar, e devolver `RECEITA_NAO_CLASSIFICADA` aqui mandaria o contador classificar o
    // vazio. `motivo: null` com `blockers: []` é forma que o serviço real produz (o motivo sai do
    // primeiro blocker, e sem blocker ele é `null`).
    const semReceita = totalMes.valorContabil === 0;
    preApurado = {
      origem: "MOTOR_LOCAL",
      ok: false,
      das: null, // ⚠ `null`, nunca 0 — zero afirmaria "o DAS deste mês é zero"
      estado: (idx === 3 || !semReceita) ? "bloqueada_pendencias" : null,
      // ⚠ No serviço real o `motivo` sai do PRIMEIRO blocker (`blockers[0]`). Espelhar isso é o
      // que faz esta empresa mostrar na tela exatamente a frase que o dono viu na LENTE.
      motivo: idx === 3 ? {
        code: "CADASTRO_FALTANDO",
        mensagem: "A empresa não tem Cadastro Fiscal preenchido (regime + CNAE).",
        detalhe: "Cadastro fiscal não preenchido.",
      } : (semReceita ? null : {
        code: "RECEITA_NAO_CLASSIFICADA",
        mensagem: "A receita da competência não está classificada — as notas ainda não foram "
          + "classificadas por tipo de operação, e sem isso não há anexo, não há alíquota e não "
          + "há DAS.",
        detalhe: null,
      }),
      blockers: [
        ...(idx === 3 ? [{ tipo: "CADASTRO_FALTANDO", mensagem: "Cadastro fiscal não preenchido." }] : []),
        ...(semReceita ? [] : [{ tipo: "RECEITA_NAO_CLASSIFICADA", mensagem: "Receita não classificada" }]),
      ],
      semClassificacao: {
        valorContabil: naoClassificado.valorContabil, itens: naoClassificado.itens,
        fracaoDoTotal: naoClassificado.fracaoDoTotal, totalDaCompetencia: totalMes.valorContabil,
      },
      comoResolver: semReceita ? null : naoClassificado.comoResolver,
      receitaPorTipo: null,
      oficial: { ...oficialBase, dasRetornadoSerpro: null, dasSimuladoSerpro: null, dasCalculadoLocalNoSnapshot: null },
      diferenca: null,
    };
  } else {
    const nosso = Math.round(totalMes.valorContabil * 0.0812 * 100) / 100;
    // ⚠ A FORMA 2 TEM DUAS METADES, e é de propósito: depois da separação das colunas convivem em
    // produção o snapshot NOVO (simulação na coluna dela) e o snapshot VELHO (procedência que
    // ninguém consegue provar). Se o mock só tivesse o novo, o estado "ambíguo" — que continua
    // valendo e continua na tela — deixaria de ser caminhável offline no dia seguinte ao conserto.
    const legado = idx >= 0 && idx % 6 === 5;
    const oficial = forma === 1
      // Forma 1: a declaração foi TRANSMITIDA. Nosso × oficial, com a diferença. A simulação que a
      // precedeu fica gravada ao lado — o KPI prefere o transmitido, e é isso que se exercita.
      ? {
        ...oficialBase, estado: "transmitida", numeroDeclaracao: "MOCK-DECL-1", reciboNumero: "MOCK-REC-1",
        transmitidoEm: `${competencia}-20T14:00:00.000Z`,
        dasRetornadoSerpro: Math.round((nosso + 37.45) * 100) / 100,
        dasSimuladoSerpro: Math.round((nosso + 30.2) * 100) / 100,
        dasCalculadoLocalNoSnapshot: null,
      }
      : legado
        // ⚠ Forma 2 (legado): SÓ a coluna ambígua, como os snapshots gravados ANTES da separação.
        // A tela não pode afirmar de quem é aquele número, e não deve tentar.
        ? {
          ...oficialBase, estado: "calculada",
          dasRetornadoSerpro: null,
          dasSimuladoSerpro: null,
          dasCalculadoLocalNoSnapshot: {
            valor: Math.round((nosso + 12.1) * 100) / 100, procedenciaAmbigua: true,
            aviso: "Snapshot anterior à separação das colunas: a coluna `dasCalculadoLocal` era "
              + "gravada tanto pelo motor local quanto pela simulação oficial do PGDAS-D, e nada "
              + "na linha diz qual dos dois é este número. Não use como \"nosso cálculo\" sem conferir.",
          },
        }
        // Forma 2 (novo): a RFB calculou e NADA foi transmitido. Número oficial com dono, e a
        // diferença contra o nosso volta a ser calculável.
        : {
          ...oficialBase, estado: "calculada",
          dasRetornadoSerpro: null,
          dasSimuladoSerpro: Math.round((nosso + 12.1) * 100) / 100,
          dasCalculadoLocalNoSnapshot: null,
        };
    preApurado = {
      origem: "MOTOR_LOCAL",
      ok: true,
      das: nosso,
      persistido: false,
      rbt12: 480000,
      fatorR: null,
      receitaPorTipo: { REVENDA_MERCADORIA: Math.round(fat * 0.6 * 100) / 100, SERVICO_ANEXO_III: Math.round(fat * 0.3 * 100) / 100 },
      receitaPorAnexo: { I: Math.round(fat * 0.6 * 100) / 100, III: Math.round(fat * 0.3 * 100) / 100 },
      aliquotaEfetivaPorAnexo: { I: 0.0754, III: 0.0902 },
      divergencias: [],
      blockers: [],
      motivo: null,
      semClassificacao: {
        valorContabil: naoClassificado.valorContabil, itens: naoClassificado.itens,
        fracaoDoTotal: naoClassificado.fracaoDoTotal, totalDaCompetencia: totalMes.valorContabil,
      },
      oficial,
      diferenca: oficial.dasRetornadoSerpro != null
        ? Math.round((nosso - oficial.dasRetornadoSerpro) * 100) / 100
        : null,
    };
  }

  return {
    versao: 2,
    competencia,
    competenciaExtenso: `${MOCK_MESES_PT[(mes || 1) - 1]}/${ano}`,
    titulo: "Faturamento no Período - Consolidado",
    subtitulo: "Documentos Emitidos",
    empresa: {
      portalClientId: companyId,
      razaoSocial: empresa?.razao || "EMPRESA MOCK LTDA",
      cnpj: empresa?.cnpj || "00.000.000/0001-00",
      municipio: empresa?.municipio || "São Paulo",
      uf: empresa?.uf || "SP",
    },
    vocabulario: MOCK_VOCABULARIO,
    naoClassificado,
    semDetalheCapturado,
    ausenciaDeNotas,
    gruposPorTipoOperacao: grupos,
    totalMes,
    totalConsolidado: totalMes,
    resumoPorTipoOperacao: grupos.map((g) => ({
      chave: g.chave, rotulo: g.rotulo, classificado: g.classificado,
      segregacao: g.segregacao, qualificacoes: g.qualificacoes, ...g.total,
    })),
    conferencia,
    preApurado,
    limitacoes: MOCK_LIMITACOES,
  };
}

// Marca das buscas do Presumido já feitas — o equivalente, no mock, à guia com `sourceFileId`
// determinístico que o backend usa como chave de idempotência. É o que faz a confirmação
// "já buscado em <data>" ser exercitável offline; sem ela, o mock nunca chega ao segundo clique.
const mockBuscasLp = new Map(); // "companyId|competencia" -> ISO

// ══════════════════════════════════════════════════════════════════════════════════════════════
// ESTORNO DA BAIXA — a fixture que faltava
// ══════════════════════════════════════════════════════════════════════════════════════════════
//
// ⚠ TODA fixture da Circular era ABERTA, com `baixas: []`. Sem uma baixa PAGA no mock, o botão
// "↩ Desfazer baixa" nunca aparecia offline — o único fluxo da aba que não dava para conferir sem
// backend era justamente o que mais precisa ser conferido antes de subir.
//
// São TRÊS lançamentos (principal, juros, multa em contas diferentes), porque o lote é o caso real:
// uma fixture de um lançamento só produziria uma prévia e um `totalConferido` que o servidor de
// verdade nunca devolveria, e o mock passaria a esconder exatamente o que a tela existe para
// mostrar. É uma PARCELA de parcelamento de propósito — é ela que "volta para a fila".
const MOCK_ESTORNO_PROVISAO_ID = "mock-provisao-parcela-paga";
const MOCK_ESTORNO_GUIA_ID = "mock-guia-parcela-paga";
const MOCK_ESTORNO_LOTE = [
  {
    id: "mock-baixa-principal",
    historico: "PAGO PARCELA 03/12 - PARCELAMENTO SIMPLES NACIONAL",
    tipoLinha: "PRINCIPAL", codigoTributo: "DAS", valor: 392.58,
    linhas: [{ conta: "553", tipo: "D", valor: 392.58 }, { conta: "111", tipo: "C", valor: 392.58 }],
  },
  {
    id: "mock-baixa-juros",
    historico: "PAGO PARCELA 03/12 - PARCELAMENTO SIMPLES NACIONAL (juros)",
    tipoLinha: "JUROS", codigoTributo: "DAS", valor: 57.52,
    linhas: [{ conta: "501", tipo: "D", valor: 57.52 }, { conta: "111", tipo: "C", valor: 57.52 }],
  },
  {
    id: "mock-baixa-multa",
    historico: "PAGO PARCELA 03/12 - PARCELAMENTO SIMPLES NACIONAL (multa)",
    tipoLinha: "MULTA", codigoTributo: "DAS", valor: 78.48,
    linhas: [{ conta: "506", tipo: "D", valor: 78.48 }, { conta: "111", tipo: "C", valor: 78.48 }],
  },
];
// Só os DÉBITOS somam — igual ao `totalEstornado` do serviço. A perna de CAIXA em crédito, somada,
// contaria o mesmo dinheiro duas vezes na tela de confirmação.
const MOCK_ESTORNO_TOTAL = Math.round(
  MOCK_ESTORNO_LOTE.reduce(
    (s, l) => s + l.linhas.filter((x) => x.tipo === "D").reduce((a, x) => a + x.valor, 0), 0,
  ) * 100,
) / 100;

// ─── Busca de pagamento da PARCELA (PAGTOWEB) ────────────────────────────────────────────────
// ⚠ MOCK QUE SÓ CONHECE O CAMINHO FELIZ ESCONDE EXATAMENTE O QUE ESTA TELA PRECISA MOSTRAR.
// A busca do comprovante é uma chamada PAGA ao SERPRO, e ela recusa de seis maneiras diferentes,
// cada uma exigindo uma saída diferente do contador: esperar o cooldown, pedir liberação a um
// ADMIN, ligar uma flag de ambiente, recapturar a guia, ou simplesmente esperar mais alguns dias.
// Um mock que devolvesse sempre `encontrado: true` deixaria os cinco caminhos de recusa sem NENHUM
// exercício offline — que é a única forma de conferi-los sem gastar dinheiro no SERPRO real.
//
// O desfecho é escolhido pelo PREFIXO do guideId, para que cada caminho tenha uma linha clicável
// própria na aba Parcelamento.
const DESFECHO_BUSCA_MOCK = [
  ["mock-guia-ok", { encontrado: true }],
  ["mock-guia-naolocalizado", { encontrado: false, motivo: "Pagamento ainda não localizado no SERPRO." }],
  ["mock-guia-semdoc", { encontrado: false, motivo: "Guia sem número de documento — o comprovante é localizado por ele." }],
  ["mock-guia-cooldown", { falha: { code: "SERPRO_CHAMADA_REPETIDA", status: 502, message: "Esta mesma consulta ao SERPRO (COMPARRECADACAO72) foi feita há pouco e é paga. Aguarde 247s ou mude algo antes de repetir." } }],
  ["mock-guia-tetodia", { falha: { code: "SERPRO_TETO_DIARIO", status: 502, message: "Esta empresa já consumiu 60 consultas pagas ao SERPRO hoje (teto 60). Um ADMIN pode liberar, ou tente amanhã." } }],
  ["mock-guia-tetomes", { falha: { code: "SERPRO_TETO_MENSAL_ESCRITORIO", status: 502, message: "O escritório já consumiu 1240 consultas pagas ao SERPRO neste mês (teto 1240, = 31 empresas × 40). Um ADMIN pode liberar; se o consumo normal cresceu, aumente SERPRO_ORCAMENTO_MENSAL_POR_EMPRESA." } }],
  ["mock-guia-desligado", { falha: { code: "SERPRO_PAGTOWEB_DISABLED", status: 502, message: "serpro_pagtoweb_disabled" } }],
  ["mock-guia-falhou", { falha: { code: "PAGTOWEB_FALHOU", status: 502, message: "socket hang up" } }],
];

// Pagamentos já localizados nesta sessão do mock — é o que faz a parcela MUDAR na tela depois da
// busca (vira "paga · falta lançar" e entra na fila de baixa pendente). Sem isto o clique
// terminaria com um texto na tela e a lista idêntica, e o fluxo nunca seria conferido de verdade.
const mockPagamentosLocalizados = new Map(); // guideId → comprovante
// Uma parcela já nasce paga-e-sem-lançamento, para que o painel "Parcelas pagas aguardando
// lançamento" (e o motivo pelo qual o botão de busca dela fica desabilitado) apareçam sem depender
// de alguém clicar antes.
mockPagamentosLocalizados.set("mock-guia-pendente-baixa", {
  dataArrecadacao: "05/07/2026", principal: 1180.22, juros: 12.94, multa: 6.84,
  total: 1200, meioPagamento: "PIX", confiavel: true,
  competencia: "2026-05", parcelamentoId: "parc-ok",
});

// ⚠ A PARCELA COM GUIA E **SEM COMPOSIÇÃO** — o caso do dono, e ele não existia offline.
//
// Medido em produção (20/08/2026): PARCSN nº 2, competência 2026-07, R$ 332,65, guia `PAID` vinda
// de UPLOAD (`ExibirDAS-18082026_134133_07_2026.pdf`). `TributoParcela` = ZERO, e o `extracted` só
// tem `{tipo, valor, uploadHash, vencimento, competencia, sourceFileName}` — nenhum `principal`,
// `multa`, `juros` ou `composicao`. Não é caso isolado: a de 2026-08 da mesma empresa e a de outra
// empresa estão iguais.
//
// ⚠ ELA NÃO ENTRA EM `mockPagamentosLocalizados`, e a distinção é o ponto: aquele mapa é dos
// pagamentos cujo COMPROVANTE foi localizado no SERPRO (e comprovante traz composição). Aqui não há
// comprovante nenhum — a guia foi marcada como paga à mão —, e é justamente essa ausência que
// produz `sem_composicao`. Enfiá-la naquele mapa daria à fixture uma composição que produção não
// tem, e o mock deixaria de exercer o caso.
const MOCK_PARCELA_SEM_COMPOSICAO = Object.freeze({
  parcelaId: "mock-parcela-upload-semcomposicao",
  guideId: "mock-guia-upload-semcomposicao-2",
  numeroParcela: 5,
  competencia: "2026-07",
  valor: 332.65,
  vencimento: null,
  parcelamentoId: "parc-ok",
  confirmadoEm: "2026-08-18T13:41:33.000Z",
  // ⚠ SEM COMPROVANTE — e é por isso que a tela não tem data de pagamento para pré-preencher nem
  // valores para repetir. É a ausência que o `null` diz.
  comprovante: null,
});

// As guias cuja composição o contador DECLAROU nesta sessão do mock. Sem isto a linha continuaria
// na fila depois da declaração e o fluxo terminaria sem consequência visível — que é o tipo de mock
// que passa no teste e esconde o defeito.

// ⚠ OS PARCELAMENTOS CRIADOS NESTA SESSÃO DO MOCK (F2.3 — parcelamento-first).
// O wizard "+ Novo parcelamento" cria o CONTRATO sem guia nenhuma; sem guardar o resultado aqui, a
// lista voltaria sempre a mesma e a criação pareceria não fazer nada — e o aceite da fase
// ("registrar um migrado, 23ª de 60, sem PDF, e o card mostrar 22 pagas / 38 restantes") não teria
// como ser exercido offline.

// ⚠ OS ATOS DO CONTRATO, no mock — e eles precisam ter CONSEQUÊNCIA VISÍVEL, senão o aceite não é
// exercível offline. Excluir tem de fazer o card SUMIR (das duas filas junto); desfazer a rescisão
// tem de fazer o contrato VOLTAR e suas prestações reaparecerem na fila "vencidas sem guia" — que é,
// literalmente, o problema que o dono relatou ("não consigo dar baixa em parcelamento sem guia").
// As fixturas são reconstruídas a cada chamada, então o estado da sessão mora nestes dois conjuntos.

// Estornos já feitos no mock — é o que faz a parcela VOLTAR PARA A FILA depois do estorno, em vez
// de a tela recarregar idêntica e o fluxo terminar sem nenhuma consequência visível.
const mockEstornosFeitos = new Map(); // companyId -> Set(entryId de baixa)

function mockLoteJaEstornado(companyId) {
  return (mockEstornosFeitos.get(companyId) || new Set()).size > 0;
}

// A competência da baixa fica numa função só porque DUAS coisas a leem: a fixture da Circular e a
// prévia do estorno (que decide DELECAO × CONTRA_LANCAMENTO olhando se o mês está fechado). Duas
// cópias fariam o mock oferecer o botão num mês e conferir o fechamento de outro.
function mockEstornoCompetencia() {
  return `${new Date().getFullYear()}-08`;
}

/**
 * O LOTE que será desfeito, com valores — a mesma resposta que `previewEstorno` devolve.
 *
 * É função de módulo (e não um método do objeto) porque o `estornarBaixa` a chama para conferir o
 * total e os bloqueios: uma segunda cópia da regra faria o mock aprovar na prévia o que ele mesmo
 * recusaria na execução.
 */
function buildMockEstornoPreview(companyId, entryId) {
  if (!MOCK_ESTORNO_LOTE.some((l) => l.id === entryId) || mockLoteJaEstornado(companyId)) {
    throw mockRecusa("lancamento_nao_encontrado", "Lançamento não encontrado.");
  }
  const competenciaOriginal = mockEstornoCompetencia();
  // ⚠ MÊS FECHADO NÃO APAGA: o lançamento fica onde está e nasce um espelho invertido na
  // competência de HOJE. O mock lê o mesmo `mockMonthlyCirculars` que o cadeado da aba Lançamentos
  // escreve — fechar o mês pela tela é o que faz este caminho aparecer, como em produção.
  const mesFechado = Boolean(getCircularRecord(companyId, competenciaOriginal)?.fechadoContabilEm);
  const hoje = new Date();
  const competenciaHoje = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, "0")}`;
  const modo = mesFechado ? "CONTRA_LANCAMENTO" : "DELECAO";
  const bloqueios = [];
  if (modo === "CONTRA_LANCAMENTO"
    && Boolean(getCircularRecord(companyId, competenciaHoje)?.fechadoContabilEm)) {
    // Recusa explícita, COM O CAMINHO DE SAÍDA na mensagem: não existe terceiro lugar honesto para
    // pôr este lançamento, e escolher sozinho outra competência aberta seria inventar a data de um
    // fato contábil para não ter de dizer não.
    bloqueios.push({
      code: "MES_CORRENTE_FECHADO",
      competencia: competenciaHoje,
      message: `A baixa está em ${competenciaOriginal}, que já foi fechada, então o estorno tem de sair como contra-lançamento em ${competenciaHoje} — que também está fechada. Reabra ${competenciaHoje} para estornar.`,
    });
  }
  const dataDaBaixa = new Date(`${competenciaOriginal}-20T00:00:00.000Z`).toISOString();
  return {
    ok: true,
    modo,
    mesFechado,
    competenciaOriginal,
    competenciaContraLancamento: modo === "CONTRA_LANCAMENTO" ? competenciaHoje : null,
    lancamentos: MOCK_ESTORNO_LOTE.map((l) => ({
      id: l.id,
      historico: l.historico,
      competencia: competenciaOriginal,
      data: dataDaBaixa,
      tipoLinha: l.tipoLinha,
      codigoTributo: l.codigoTributo,
      valor: l.valor,
      linhas: l.linhas,
    })),
    totalEstornado: MOCK_ESTORNO_TOTAL,
    guia: {
      id: MOCK_ESTORNO_GUIA_ID, tipo: "DAS", competencia: competenciaOriginal,
      numeroParcela: 3, vencimento: dataDaBaixa, valor: MOCK_ESTORNO_TOTAL,
      parcelaEstado: "CONFIRMADA", parcelaEstadoAposEstorno: "ESTORNADA",
      paymentStatusSource: "MANUAL", pagamentoSeraDesfeito: true, reabre: true,
    },
    provisao: {
      id: "mock-abertura-parc", historico: "ABERTURA PARCELAMENTO SIMPLES NACIONAL",
      competencia: `${hoje.getFullYear()}-01`, statusPagamento: "PARCIAL",
    },
    parcelamentoId: "mock-parc-1",
    recalculoAtual: { risco: { nivel: "BAIXO", emAtraso: 0 } },
    motivoObrigatorio: true,
    bloqueios,
  };
}

/** Erro de recusa do mock — com o MESMO código do backend, senão o mock só conhece o caminho feliz. */
// ── FIXTURE DOS PARCELAMENTOS — no MÓDULO, e não dentro de um endpoint ───────────────────────
//
// ⚠ ELA SUBIU PARA CÁ porque agora DUAS filas leem os mesmos contratos: `parcelas-pendentes-baixa`
// (a prestação COM guia, cujo pagamento o SERPRO confirmou) e `parcelas-sem-guia-pendentes` (a
// prestação SEM documento nenhum, que só o contador pode declarar). Reconstruir os contratos
// dentro de cada endpoint faria as duas discordarem sobre quantas prestações existem e quais têm
// documento — a divergência que a fila nova existe justamente para NÃO criar.
/** "2026-07" a partir de um ISO — a competência que `calendarioDaParcela` grava em produção. */
function competenciaDoVencimentoMock(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

const mockParcelamentosPorEmpresa = new Map();
function estadoParcelamentoMock(companyId) {
  const key = String(companyId || 'demo');
  if (!mockParcelamentosPorEmpresa.has(key)) {
    mockParcelamentosPorEmpresa.set(key, {
      mockPagamentosLocalizados: new Map(mockPagamentosLocalizados),
      mockComposicoesDeclaradas: new Map(), mockParcelamentosCriados: new Map(),
      mockParcelamentosExcluidos: new Set(), mockRescisoesDesfeitas: new Set(),
      mockBaixasManuais: new Map(), mockValoresPrevistosCorrigidos: new Map(),
      baixasComGuia: new Map(), rescindidos: new Set(), configs: new Map(),
    });
  }
  return mockParcelamentosPorEmpresa.get(key);
}

function atualizarContratoParcelamentoMock(companyId, contrato) {
  const estado = estadoParcelamentoMock(companyId);
  const p = JSON.parse(JSON.stringify(contrato));
  if (estado.rescindidos.has(p.id)) p.status = "RESCINDIDO";
  if (estado.mockRescisoesDesfeitas.has(p.id)) p.status = "ATIVO";
  let principalBaixado = 0;
  p.parcelasContratadas = (p.parcelasContratadas || []).map((c) => {
    if (estado.mockValoresPrevistosCorrigidos.has(c.id)) c.valorPrevisto = estado.mockValoresPrevistosCorrigidos.get(c.id);
    const manual = estado.mockBaixasManuais.get(c.id);
    if (manual) { c.origemBaixa = "MANUAL"; principalBaixado += manual.principal; }
    if (c.guia) {
      const baixa = estado.baixasComGuia.get(c.guia.id);
      const pagamento = estado.mockPagamentosLocalizados.get(c.guia.id);
      if (baixa || pagamento) c.guia.paymentStatus = "PAID";
      if (baixa) { c.guia.baixada = true; principalBaixado += baixa.principal; }
    }
    return c;
  });
  p.guides = (p.guides || []).map((g) => {
    const baixa = estado.baixasComGuia.get(g.id);
    const comprovante = estado.mockPagamentosLocalizados.get(g.id);
    return { ...g, ...(comprovante ? { comprovante, paymentStatus: "PAID" } : {}),
      ...(baixa ? { baixada: true, paymentStatus: "PAID", parcelaEstado: baixa.estado } : {}) };
  });
  p.parcelasPagas = p.parcelasContratadas.filter(c => c.origemBaixa || c.guia?.paymentStatus === "PAID").length;
  p.parcelasSemEvidencia = p.parcelasContratadas.filter(c => !c.origemBaixa && !c.guia).length;
  if (p.risco?.parcelasEmAtraso?.length) {
    const quitadas = new Set(p.parcelasContratadas.filter(c => c.origemBaixa || c.guia?.paymentStatus === "PAID").map(c => c.numeroParcela));
    const pendentes = p.risco.parcelasEmAtraso.filter(c => !quitadas.has(c.numeroParcela));
    if (pendentes.length !== p.risco.parcelasEmAtraso.length) {
      p.risco = { ...p.risco, parcelasEmAtraso: pendentes, emAtraso: pendentes.length,
        faltamParaRescindir: Math.max(0, 3 - pendentes.length),
        nivel: pendentes.length >= 3 ? "rescindivel" : pendentes.length ? "atencao" : "ok",
        caso: pendentes.length >= 3 ? p.risco.caso : null };
    }
  }
  if (p.saldoPassivo != null) p.saldoPassivo = Math.max(0, Math.round((p.saldoPassivo - principalBaixado) * 100) / 100);
  if (p.status === "RESCINDIDO") p.risco = null;
  return p;
}

function contratosParcelamentoMock(companyId) {
  const estado = estadoParcelamentoMock(companyId);
  return [...estado.mockParcelamentosCriados.values(), ...(mockCompanies.find(c => c.companyId === companyId)?.parcelamentoDemoAtrasos ? [] : construirParcelamentosFixos(companyId))]
    .filter((p, index, todos) => todos.findIndex(t => t.id === p.id) === index)
    .filter(p => !estado.mockParcelamentosExcluidos.has(p.id))
    .map(p => atualizarContratoParcelamentoMock(companyId, p));
}

function registrarBaixaDocumentalMock(companyId, guideId, valores) {
  const contrato = contratosParcelamentoMock(companyId).find(p => p.guides.some(g => g.id === guideId))
    || contratosParcelamentoMock(companyId).find(p => p.id === MOCK_PARCELA_SEM_COMPOSICAO.parcelamentoId);
  const guia = contrato?.guides.find(g => g.id === guideId) || MOCK_PARCELA_SEM_COMPOSICAO;
  estadoParcelamentoMock(companyId).baixasComGuia.set(guideId, {
    guideId, parcelaId: `mock-parcela-${guideId}`, parcelamentoId: contrato?.id,
    parcelamentoLabel: contrato?.label, numeroParcela: guia.numeroParcela,
    competencia: guia.competencia, valor: valores.total, principal: valores.principal,
    estado: "PAGA_A_CONFERIR", dataBaixa: valores.dataPagamento || new Date().toISOString(),
  });
}

function construirParcelamentosFixos(companyId) {
  const { mockParcelamentosExcluidos, mockRescisoesDesfeitas } = estadoParcelamentoMock(companyId);
  const dia = 24 * 60 * 60 * 1000;
  const em = (n) => new Date(Date.now() + n * dia).toISOString();
      // ⚠ `linhas` descreve as PRESTAÇÕES, e é o que faz a busca de pagamento ser conferível
      // offline. Cada entrada vira uma `parcelaContratada` (o contrato: qual prestação existe e
      // quando vence) mais, quando há, uma `guide` (o fato: valor, pagamento, número do documento).
      // `guia: null` é o caso REAL do débito automático — prestação contratada sem documento
      // nenhum para consultar; ela existe aqui de propósito, senão o botão desabilitado por "sem
      // guia" nunca apareceria no mock.
      const parc = (over) => {
        const linhas = over.linhas || [];
        const guides = linhas.filter((l) => l.guia).map((l, i) => ({
          id: l.guia,
          numeroParcela: l.n,
          valor: l.valor ?? 1200 + i,
          paymentStatus: l.pago ? "PAID" : "OPEN",
          baixada: Boolean(l.baixada),
          competencia: l.competencia,
          anoMesParcela: l.competencia,
          vencimento: l.vencimento,
          // ⚠ `null` aqui é o caso que o dono precisa ver desabilitado COM MOTIVO: sem número de
          // documento o PAGTOWEB não tem o que consultar (é a entrada de tudo lá).
          numeroDocumento: l.semDocumento ? null : `0720260000${1000 + l.n}`,
          comprovante: l.pago && !l.semComposicao
            ? { dataArrecadacao: "05/07/2026", principal: 1180.22, juros: 12.94, multa: 6.84, total: 1200, meioPagamento: "PIX", confiavel: true }
            : null,
          paymentConfirmedAt: l.pago ? em(-3) : null,
          serproLastCheckedAt: l.jaConsultada ? em(-1) : null,
          serproLastCheckResult: l.jaConsultada ? "NAO_LOCALIZADO" : null,
        }));
        // ⚠ `principalTotal` PODE SER NULO, e é esse caso que produz `principalPago: null` em vez de
        // zero. Contrato do wizard cujo papel PRINCIPAL não foi declarado nasce assim; afirmar
        // "R$ 0,00 de principal pago" seria inventar. `?? 12000` mantém as fixtures antigas iguais.
        const principalTotalFix = over.principalTotal === null ? null : (over.principalTotal ?? 12000);
        const principalPorParcelaFix = principalTotalFix != null && linhas.length >= 1
          ? Math.round((principalTotalFix / linhas.length) * 100) / 100
          : null;
        const principalPagoFix = principalPorParcelaFix != null
          ? Math.round(over.parcelasPagas * principalPorParcelaFix * 100) / 100
          : null;
        return {
          id: over.id, label: over.label, tipo: over.tipo, status: over.status || "ATIVO",
          numeroParcelamento: over.numeroParcelamento, principalTotal: principalTotalFix, jurosTotal: 1800,
          // ⚠ `numParcelas` ACOMPANHA as linhas. Fixo em 12 com 3 ou 4 linhas, o mock ensinava uma
          // contradição: o card dizia "0 de 3" (prestações materializadas) e o modal de anexo dizia
          // "parcela 3 de 12" (cabeçalho do contrato) — dois denominadores para a mesma pergunta.
          // Em produção `sincronizarParcelas` materializa exatamente `numParcelas` linhas.
          valorMulta: 600, totalValue: 14400, principalPerParcela: 1200, numParcelas: linhas.length,
          valorParcelaReferencia: 1200,
          // F2.3: os três campos novos do contrato. `formaPagamento: null` no primeiro é o
          // NÃO DECLARADO — o terceiro estado, que não é nenhum dos outros dois.
          formaPagamento: over.formaPagamento ?? null,
          diaPagamento: over.diaPagamento ?? 1,
          saldoConsolidado: over.saldoConsolidado ?? null,
          parcelasPagas: over.parcelasPagas, parcelasTotal: linhas.length,
          // ⚠ O PRINCIPAL SAI DE `principalTotal / numParcelas`, NUNCA DE `principalPerParcela`.
          // Aqui `principalTotal = 12.000` e o contrato tem `linhas.length` prestações — 1.200 é o
          // valor CHEIO (`valorParcelaReferencia`), que é justamente o que a coluna legada guarda no
          // V2. Multiplicar por ela era amortizar o passivo pelo valor cheio.
          principalPorParcela: principalPorParcelaFix,
          principalPago: principalPagoFix,
          saldoContratual: principalTotalFix != null && principalPagoFix != null
            ? Math.max(0, Math.round((principalTotalFix - principalPagoFix) * 100) / 100)
            : null,
          // O passivo do razão. `null` aqui seria o contrato V1 (sem linha de papel `PARC`).
          saldoPassivo: Math.max(0, 14400 - over.parcelasPagas * 1200),
          observacoes: null, parcelas: [], guides, risco: over.risco,
          // ⚠ ESPELHA `SELECT_PARCELA_PARA_QUADRO` — inclusive nos campos que ele passou a trazer.
          // `competencia` e `valorPrevisto` ENTRARAM no select compartilhado do backend nesta fase
          // (a fila da prestação sem guia precisa dos dois para renderizar a linha inteira). Mock
          // que não os traga esconderia no offline exatamente a coluna que a tela nova mostra — foi
          // assim que o campo do modal de anexo nasceu vazio da última vez, só que ao contrário.
          //
          // ⚠ A competência é DERIVADA do vencimento quando a linha não a declara, porque é isso
          // que o backend faz: `calendarioDaParcela` a calcula de `competenciaInicial + n` e grava
          // em `parcelas.competencia`. Deixá-la nula aqui inventaria uma ausência que produção não
          // tem.
          parcelasContratadas: linhas.map((l) => ({
            id: `${over.id}-p${l.n}`,
            numeroParcela: l.n,
            competencia: l.competencia || competenciaDoVencimentoMock(l.vencimento),
            vencimento: l.vencimento,
            // ⚠ `over.valorPrevistoParcela: 0` NÃO é enfeite de fixture — é o estado em que TODO
            // contrato criado pelo wizard nasce hoje. `buildDTOsFromManual` deriva o valor da
            // parcela da SOMA DOS TRIBUTOS; sem guia e sem composição essa soma é 0, então
            // `valorParcelaReferencia` é 0 e `sincronizarParcelas` materializa as N prestações com
            // `valorPrevisto = 0`. A fila devolve `sem_valor_previsto` em todas. Um mock que só
            // conhecesse 1200 esconderia exatamente o caso que o dono está vivendo.
            valorPrevisto: over.valorPrevistoParcela ?? 1200,
            origemBaixa: l.historica ? "HISTORICO" : null,
            guia: l.guia
              ? { id: l.guia, vencimento: l.vencimento, paymentStatus: l.pago ? "PAID" : "OPEN", baixada: Boolean(l.baixada) }
              : null,
          })),
        };
      };
      const regra = {
        id: "IN_RFB_2063_2022_ART_18",
        descricao: "3 prestações, consecutivas ou não; ou 2 se as demais estiverem pagas ou a última vencida",
        limiteAbsoluto: 3, limiteComDemaisPagas: 2,
        // ⚠ false de propósito: é assim que o back devolve enquanto a redação vigente não for
        // conferida na fonte oficial, e a tela precisa saber esconder o número do artigo.
        citacaoConferida: false,
      };
      const fixos = [
        parc({
          id: "parc-ok", label: "PARCSN 2026 — em dia", tipo: "PARCSN", numeroParcelamento: "1010",
          parcelasPagas: 2, formaPagamento: "GUIA_MENSAL", diaPagamento: 20, saldoConsolidado: 12000,
          // As quatro situações da coluna Situação, em ordem: baixada · paga aguardando lançamento ·
          // em aberto com documento (é a que se clica) · em aberto SEM documento (desabilitada).
          linhas: [
            { n: 1, guia: "mock-guia-baixada-1", competencia: "2026-04", vencimento: em(-100), pago: true, baixada: true },
            { n: 2, guia: "mock-guia-pendente-baixa", competencia: "2026-05", vencimento: em(-70), pago: true },
            { n: 3, guia: "mock-guia-ok-3", competencia: "2026-06", vencimento: em(-40) },
            { n: 4, guia: "mock-guia-semdoc-4", competencia: "2026-07", vencimento: em(-10), semDocumento: true },
            { n: 5, guia: MOCK_PARCELA_SEM_COMPOSICAO.guideId, competencia: "2026-07", vencimento: em(-5), pago: true, semComposicao: true, valor: 332.65 },
          ],
          risco: { nivel: "ok", caso: null, emAtraso: 0, vencidas: 4, faltamParaRescindir: 3, parcelasEmAtraso: [], regra, avaliavel: true },
        }),
        parc({
          id: "parc-atencao", label: "PARCMEI 2025 — uma em atraso", tipo: "PARCMEI", numeroParcelamento: "2020",
          parcelasPagas: 1, diaPagamento: 10,
          // As RECUSAS pagas do SERPRO, uma por linha — é o único jeito de exercê-las sem gastar
          // chamada real. `jaConsultada` faz a confirmação avisar que a guia já foi consultada.
          linhas: [
            // ⚠ `pago: true` aqui NÃO é enfeite: `parcelasPagas: 1` sem nenhuma linha quitada fazia
            // o card se contradizer — "1 de 4" no progresso e "próxima prestação: 1" logo abaixo.
            { n: 1, guia: "mock-guia-naolocalizado-1", competencia: "2026-04", vencimento: em(-95), pago: true, baixada: true, jaConsultada: true },
            { n: 2, guia: "mock-guia-cooldown-2", competencia: "2026-05", vencimento: em(-65) },
            { n: 3, guia: "mock-guia-tetodia-3", competencia: "2026-06", vencimento: em(-35) },
            { n: 4, guia: "mock-guia-tetomes-4", competencia: "2026-07", vencimento: em(-20) },
          ],
          risco: { nivel: "atencao", caso: null, emAtraso: 1, vencidas: 4, faltamParaRescindir: 2, parcelasEmAtraso: [{ numeroParcela: 4, vencimento: em(-20) }], regra, avaliavel: true },
        }),
        parc({
          id: "parc-risco", label: "PARCSN 2024 — risco de rescisão", tipo: "PARCSN", numeroParcelamento: "3030",
          parcelasPagas: 0, formaPagamento: "DEBITO_AUTOMATICO", diaPagamento: 5,
          // Integração desligada, falha de rede, e a prestação SEM GUIA (débito automático).
          linhas: [
            { n: 1, guia: "mock-guia-desligado-1", competencia: "2026-03", vencimento: em(-80) },
            { n: 2, guia: "mock-guia-falhou-2", competencia: "2026-04", vencimento: em(-50) },
            { n: 3, guia: null, competencia: "2026-05", vencimento: em(-20) },
          ],
          risco: {
            nivel: "rescindivel", caso: "I", emAtraso: 3, vencidas: 5, faltamParaRescindir: 0,
            parcelasEmAtraso: [{ numeroParcela: 3, vencimento: em(-80) }, { numeroParcela: 4, vencimento: em(-50) }, { numeroParcela: 5, vencimento: em(-20) }],
            regra, avaliavel: true,
          },
        }),
        // ⚠ O CASO REAL DO DONO (incidente de produção): um contrato MIGRADO de 60 prestações,
        // NENHUMA com guia capturada (a flag `INTEGRACAO_SERPRO_PARCELAMENTO` está OFF), e com
        // atraso. É a fixture que expõe o que 3 ou 4 linhas escondiam: 60 linhas idênticas, cada
        // uma repetindo o mesmo parágrafo de "sem guia", dentro de um card de ~360px.
        // Sem ela o mock só conhece contratos curtos, e o caminho feliz esconde o defeito.
        parc({
          id: "parc-migrado-60", label: "OUTRO 2026 — migrado, 60 prestações sem guia", tipo: "OUTRO",
          // ⚠ `formaPagamento` AUSENTE de propósito: é o default do backend e o valor de TODO
          // contrato criado antes de `139c4efe` — inclusive o do dono. É o caso em que a tela não
          // pode afirmar se a guia vai chegar ou se não existe.
          numeroParcelamento: "3", parcelasPagas: 0, diaPagamento: 20,
          saldoConsolidado: 38037.74,
          linhas: Array.from({ length: 60 }, (_, i) => ({
            n: i + 1, guia: null, competencia: null, vencimento: em(-35 + i * 30),
          })),
          risco: {
            nivel: "atencao", caso: null, emAtraso: 1, vencidas: 1, faltamParaRescindir: 2,
            parcelasEmAtraso: [{ numeroParcela: 1, vencimento: em(-35) }], regra, avaliavel: true,
          },
        }),
        // ⚠ O CONTRATO QUE NASCEU SEM VALOR — o que o wizard produz hoje, e o motivo de o "valor
        // original da parcela" ter virado pedido do dono. As três prestações vêm com
        // `valorPrevisto: 0`, então a fila as devolve com `motivoBloqueio: "sem_valor_previsto"` e a
        // mensagem manda "corrigir o valor da parcela no contrato" — que até agora era um caminho
        // nomeado e inexistente. É nesta fixture que a correção do valor contratado se exercita.
        parc({
          id: "parc-wizard-sem-valor", label: "PARCSN 2026 — criado pelo wizard, sem valor",
          tipo: "PARCSN", numeroParcelamento: "4040", parcelasPagas: 0,
          formaPagamento: "DEBITO_AUTOMATICO", diaPagamento: 15, saldoConsolidado: 3600,
          valorPrevistoParcela: 0,
          // ⚠ E SEM `principalTotal` CONFIÁVEL — é o outro lado do mesmo contrato torto: o wizard
          // não declarou quanto do acordo é principal, então `principalPago`, `principalPorParcela`
          // e `saldoContratual` saem **`null`**, não zero. É esta fixture que exerce a RECUSA do
          // modal de rescisão em vez do pré-preenchimento com R$ 0,00.
          principalTotal: null,
          linhas: [
            { n: 1, guia: null, competencia: "2026-05", vencimento: em(-45) },
            { n: 2, guia: null, competencia: "2026-06", vencimento: em(-15) },
            { n: 3, guia: null, competencia: "2026-07", vencimento: em(15) },
          ],
          risco: { nivel: "ok", caso: null, emAtraso: 0, vencidas: 0, faltamParaRescindir: 3, parcelasEmAtraso: [], regra, avaliavel: false },
        }),
        // ⚠ O CONTRATO RESCINDIDO — a CASCA VAZIA medida em produção (10/08/2026), e a fixture sem a
        // qual metade desta fase é invisível offline.
        //
        // O que ela reproduz, ponto por ponto: `status: "RESCINDIDO"`, ZERO lançamento contábil,
        // `aberturaEntryId` nulo (por isso `parcelasPagas: 0` e nenhuma provisão), prestações
        // VENCIDAS e SEM GUIA. É esse contrato que tira 12 prestações da fila de baixa sem uma
        // palavra — o silêncio que fez o dono concluir que a baixa sem guia não funcionava.
        //
        // ⚠ Ele tem de continuar aparecendo em `listParcelamentos` (o backend devolve rescindidos;
        // quem escondia era a tela). Se ele sumir daqui, a seção "Contratos rescindidos" e o botão
        // de desfazer a rescisão deixam de ser exercíveis, e volta o estado em que o contrato errado
        // era invisível e, portanto, incorrigível.
        parc({
          id: "parc-rescindido", label: "OUTRO 2026 — rescindido por engano", tipo: "OUTRO",
          numeroParcelamento: "3", parcelasPagas: 0, diaPagamento: 20,
          status: mockRescisoesDesfeitas.has("parc-rescindido") ? "ATIVO" : "RESCINDIDO",
          formaPagamento: "DEBITO_AUTOMATICO", saldoConsolidado: 38037.74,
          valorPrevistoParcela: 633.96,
          linhas: Array.from({ length: 12 }, (_, i) => ({
            n: i + 1, guia: null, competencia: null, vencimento: em(-330 + i * 30),
          })),
          // Rescindido, o risco é `null` no backend ("não há mais o que prevenir"). Depois de
          // desfeita a rescisão ele volta a ser avaliado — e é isso que o preview antecipa.
          risco: mockRescisoesDesfeitas.has("parc-rescindido")
            ? { nivel: "rescindivel", caso: "I", emAtraso: 12, vencidas: 12, faltamParaRescindir: 0, parcelasEmAtraso: [], regra, avaliavel: true }
            : null,
        }),
      ];
  return fixos.filter((p) => !mockParcelamentosExcluidos.has(p.id));
}

// ── A FILA DA PRESTAÇÃO SEM GUIA, no mock ────────────────────────────────────────────────────
//
// ⚠ ELA É DERIVADA DOS MESMOS CONTRATOS, e não de uma segunda lista escrita à mão: é assim que o
// mock consegue mostrar a prestação SAINDO da fila depois da declaração (que é o aceite da fase) em
// vez de fingir um sucesso sobre uma fixture congelada.
//
// O que ela reproduz do backend, condição por condição: sem guia · `origemBaixa` nulo · vencimento
// até o FIM DE HOJE (quem vence hoje entra, e entra como `VENCE_HOJE`, não como vencida) ·
// parcelamento não rescindido.

/** parcelaId → a declaração feita nesta sessão. É o `origemBaixa: "MANUAL"` do mock. */

/**
 * parcelaId → o valor CONTRATADO corrigido nesta sessão (`parcelas.valorPrevisto` do backend).
 *
 * ⚠ É UM MAPA SEPARADO DE `mockBaixasManuais` porque são dois fatos diferentes, e o mock existe
 * para não deixar essa diferença sumir: aqui mora quanto o ACORDO diz que a prestação vale; lá,
 * quanto foi PAGO (principal + juros + multa). Guardar os dois no mesmo lugar seria, no offline, o
 * mesmo colapso que a tela evita.
 */

/**
 * As recusas por prestação — cada uma existe para exercer uma guarda da rota real.
 *
 * ⚠ Mock que só sabe o caminho feliz esconde exatamente o que esta tela existe para mostrar. As
 * outras quatro recusas (`parcela_ja_baixada`, `CONFERENCIA_OBRIGATORIA`, `CONFERENCIA_DIVERGENTE`
 * e `MES_FECHADO`) não precisam de fixture: elas caem sozinhas do estado — declarar duas vezes,
 * mandar total ausente/errado, ou escolher uma data em competência que o cadeado da aba Lançamentos
 * fechou.
 */
const RECUSAS_BAIXA_MANUAL_MOCK = Object.freeze({
  // A corrida real: a captura do SERPRO vinculou uma guia entre a listagem e o clique. A rota
  // recusa e APONTA o outro caminho, porque as duas guardas de idempotência não se enxergam.
  "parc-migrado-60-p2": "parcela_tem_guia",
  // Contrato migrado cuja adesão nunca foi lançada: sem provisão de abertura não há passivo a
  // amortizar. Esta chega DESABILITADA na tela, com o motivo à vista — nunca só desabilitada.
  "parc-risco-p3": "provisao_inexistente",
});

function construirFilaSemGuiaMock(companyId) {
  const { mockBaixasManuais, mockValoresPrevistosCorrigidos } = estadoParcelamentoMock(companyId);
  const agora = Date.now();
  const fimDeHoje = new Date();
  fimDeHoje.setHours(23, 59, 59, 999);

  const linhas = [];
  for (const p of contratosParcelamentoMock(companyId)) {
    if (p.status === "RESCINDIDO") continue;
    for (const c of p.parcelasContratadas || []) {
      if (c.guia || c.origemBaixa || mockBaixasManuais.has(c.id)) continue;
      if (!c.vencimento) continue; // sem data não se afirma que venceu
      if (new Date(c.vencimento).getTime() > fimDeHoje.getTime()) continue; // futura ≠ não paga
      const semProvisao = RECUSAS_BAIXA_MANUAL_MOCK[c.id] === "provisao_inexistente";
      // ⚠ A CORREÇÃO DO VALOR CONTRATADO VENCE A FIXTURE — é assim que o mock mostra a edição
      // PERSISTINDO (a prestação sai de "sem valor previsto" e passa a ser baixável). Sem isso o
      // contador corrigiria e veria o número antigo voltar, que é o defeito que a fase evita.
      const valorPrevisto = mockValoresPrevistosCorrigidos.has(c.id)
        ? mockValoresPrevistosCorrigidos.get(c.id)
        : (c.valorPrevisto ?? null);
      const bloqueio = semProvisao ? "provisao_inexistente" : (valorPrevisto ? null : "sem_valor_previsto");
      linhas.push({
        parcelaId: c.id,
        numeroParcela: c.numeroParcela ?? null,
        competencia: c.competencia ?? null,
        vencimento: c.vencimento,
        valorPrevisto,
        situacao: c.pagamentoConfirmado ? "PAGAMENTO_CONFIRMADO" : new Date(c.vencimento).getTime() < agora ? "VENCIDA" : "VENCE_HOJE",
        pagamentoConfirmado: Boolean(c.pagamentoConfirmado), pagamentoEm: c.pagamentoEm, valorPago: c.valorPago, comprovante: c.comprovante,
        parcelamentoId: p.id,
        parcelamento: {
          id: p.id, label: p.label, tipo: p.tipo, numParcelas: p.numParcelas,
          numeroParcelamento: p.numeroParcelamento, formaPagamento: p.formaPagamento ?? null,
          temProvisaoDeAbertura: !semProvisao,
        },
        podeBaixar: !bloqueio,
        motivoBloqueio: bloqueio,
      });
    }
  }
  // A mais antiga primeiro — é a que está mais perto de contar para a regra de rescisão.
  linhas.sort((a, b) => new Date(a.vencimento).getTime() - new Date(b.vencimento).getTime());
  return linhas;
}

/**
 * ⚠ O QUE A FILA ESCONDEU — e é a razão de esta função existir separada, e não de um `if` dentro da
 * de cima.
 *
 * `construirFilaSemGuiaMock` pula o parcelamento RESCINDIDO (o backend também: fila de trabalho
 * sobre acordo morto é trabalho inventado). O problema nunca foi o filtro — foi ele ser MUDO: a fila
 * vazia é o mesmo pixel de "não há nada pendente", e foi assim que 69 prestações de dois contratos
 * sumiram sem uma palavra em produção.
 *
 * ⚠ AS CONDIÇÕES SÃO AS MESMAS DA FILA, com o status invertido — igualzinho ao backend
 * (`whereParcelaForaDaFilaPorRescisao` é derivado de `whereParcelaSemGuiaPendente`). Se as duas
 * divergirem, o aviso passa a contar linhas que não voltariam para a fila, e a tela mente.
 */
function construirForaDaFilaMock(companyId) {
  const { mockBaixasManuais } = estadoParcelamentoMock(companyId);
  const fimDeHoje = new Date();
  fimDeHoje.setHours(23, 59, 59, 999);

  const porContrato = new Map();
  for (const p of contratosParcelamentoMock(companyId)) {
    if (p.status !== "RESCINDIDO") continue; // ← a única condição diferente da fila
    for (const c of p.parcelasContratadas || []) {
      if (c.guia || c.origemBaixa || mockBaixasManuais.has(c.id)) continue;
      if (!c.vencimento) continue;
      if (new Date(c.vencimento).getTime() > fimDeHoje.getTime()) continue;
      if (!porContrato.has(p.id)) {
        porContrato.set(p.id, {
          parcelamentoId: p.id, label: p.label, tipo: p.tipo,
          numeroParcelamento: p.numeroParcelamento, status: p.status, prestacoes: 0,
        });
      }
      porContrato.get(p.id).prestacoes += 1;
    }
  }
  const contratos = [...porContrato.values()].sort((a, b) => b.prestacoes - a.prestacoes);
  return {
    prestacoes: contratos.reduce((s, c) => s + c.prestacoes, 0),
    contratos,
    motivo: "PARCELAMENTO_RESCINDIDO",
  };
}

/**
 * A PRÉVIA DA EXCLUSÃO, montada a partir do contrato de verdade.
 *
 * ⚠ ELA NÃO É FIXTURE CONGELADA de propósito: é esta prévia que a tela mostra ANTES do clique, e é
 * ela que separa "tem certeza?" de uma confirmação que repete os DADOS. Números redondos escritos à
 * mão esconderiam exatamente o que esta fase existe para provar.
 *
 * ⚠ E o MÊS FECHADO sai do mesmo `mockMonthlyCirculars` que o cadeado da aba Lançamentos escreve —
 * fechar 01/2026 pela tela é o que faz o caminho do contra-lançamento aparecer aqui, como em
 * produção. Uma flag própria do mock deixaria as duas telas discordando.
 */
function construirPreviewExclusaoMock(companyId, parcId) {

  const parc = contratosParcelamentoMock(companyId)
    .find((p) => p.id === parcId);
  if (!parc) throw mockRecusa("parcelamento_nao_encontrado", "Parcelamento não encontrado.");

  const prestacoes = parc.parcelasContratadas || [];
  const quitadas = prestacoes.filter((c) => c.origemBaixa || c.guia?.baixada || c.guia?.paymentStatus === "PAID").length;
  const guias = (parc.guides || []).map((g) => ({
    id: g.id, tipo: parc.tipo === "INSS" ? "INSS" : "SIMPLES", competencia: g.competencia,
    numeroParcela: g.numeroParcela, valor: g.valor, baixada: Boolean(g.baixada),
    paymentStatus: g.paymentStatus,
    // O mesmo de-para do backend: sem `parcelamentoId` a guia sai da coluna PARC_DAS e volta a
    // valer como a guia do tributo dela naquele mês.
    deColuna: "PARC_DAS", paraColuna: parc.tipo === "INSS" ? "INSS" : "DAS",
  }));

  // A provisão da adesão, quando o contrato tem uma. `parc-risco` é o migrado sem provisão e
  // `parc-rescindido` é a casca vazia medida em produção (zero lançamento).
  const temProvisao = parc.id !== "parc-risco" && parc.id !== "parc-rescindido";
  const compProvisao = "2026-01";
  const fechada = Boolean(getCircularRecord(companyId, compProvisao)?.fechadoContabilEm);
  const lista = temProvisao
    ? [{
      id: `${parc.id}-prov`, tipo: "PROVISAO", competencia: compProvisao,
      historico: `PROVISÃO ${parc.tipo} — principal`, tipoLinha: "PRINCIPAL", status: "RASCUNHO",
      valor: Number(parc.principalTotal) || 0, mesFechado: fechada,
    }]
    : [];
  const hoje = new Date();
  const competenciaHoje = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, "0")}`;
  const contra = fechada && temProvisao;

  return {
    parcelamento: {
      id: parc.id, label: parc.label, tipo: parc.tipo,
      numeroParcelamento: parc.numeroParcelamento, status: parc.status,
      competenciaInicial: compProvisao, numParcelas: parc.numParcelas,
      totalValue: Number(parc.totalValue) || 0, temProvisaoDeAbertura: temProvisao,
    },
    modo: contra ? "CONTRA_LANCAMENTO" : "DELECAO",
    competenciaContraLancamento: contra ? competenciaHoje : null,
    competenciasFechadas: contra ? [compProvisao] : [],
    // ⚠ Sobrando lançamento em mês fechado, o cabeçalho NÃO é removido — é ele que segura o grupo
    // do fechamento. A tela diz isso; "excluí e ele ainda existe" sem explicação é pior.
    cabecalhoRemovido: !contra,
    prestacoes: { total: prestacoes.length, quitadas, semEvidencia: parc.parcelasSemEvidencia ?? 0 },
    guias: {
      total: guias.length,
      baixadas: guias.filter((g) => g.baixada).length,
      voltamAContarComo: [...new Set(guias.map((g) => g.paraColuna))],
      lista: guias,
    },
    lancamentos: {
      total: lista.length,
      apagados: contra ? 0 : lista.length,
      preservados: contra ? lista.length : 0,
      linhasDeRastreio: 0,
      lista,
    },
    totalDesfeito: lista.reduce((s, l) => s + l.valor, 0),
    motivoObrigatorio: true,
    avisos: [
      ...(quitadas > 0 ? [{ code: "PRESTACOES_COM_BAIXA", quantidade: quitadas }] : []),
      ...(guias.length ? [{ code: "GUIAS_DESVINCULADAS", quantidade: guias.length }] : []),
    ],
    bloqueios: [],
  };
}

function mockRecusa(code, message, extra = {}) {
  const err = new Error(message);
  err.code = code;
  Object.assign(err, extra);
  return err;
}

/**
 * Provisões do Lucro Presumido: uma por tributo, como `generateProvisionsFromGuide` faz de verdade.
 * O mock antigo devolvia sucesso com `debitos: []` e não escrevia nada — o botão diria "deu certo"
 * e nenhum lançamento apareceria, que é o pior tipo de mock: passa no teste e esconde o defeito.
 */
function synthesizeLpEntries(companyId, competencia, debitos) {
  const list = mockEntriesByCompany.get(companyId) || [];
  const CONTA_POR_TRIBUTO = { PIS: "403", COFINS: "404", IRPJ: "405", CSLL: "406" };
  for (const d of debitos) {
    const entryId = `mock-lp-${companyId}-${competencia}-${d.tributo}`;
    const idx = list.findIndex((item) => item.id === entryId);
    const valor = Number(d.debitoApurado || 0);
    if (!(valor > 0)) { if (idx >= 0) list.splice(idx, 1); continue; }
    const entry = {
      id: entryId,
      portalClientId: companyId,
      circularId: `mock-circular-${companyId}-${competencia}`,
      ruleId: `rule-LP-${d.tributo}`,
      eventType: `PROVISAO_${d.tributo}`,
      data: new Date(`${competencia}-28T00:00:00.000Z`).toISOString(),
      competencia,
      historico: `VR REF ${d.tributo} - ${competencia.slice(5)}/${competencia.slice(0, 4)}`,
      tipo: "PROVISAO",
      subtipo: d.tributo,
      origem: "SERPRO",
      loteImportacao: `SERPRO-LP-${competencia}`,
      status: "RASCUNHO",
      statusPagamento: "ABERTO",
      openEntryId: null,
      lines: [
        { id: `${entryId}-d`, entryId, conta: CONTA_POR_TRIBUTO[d.tributo] || "", tipo: "D", valor, ordem: 0 },
        { id: `${entryId}-c`, entryId, conta: "5", tipo: "C", valor, ordem: 1 },
      ],
      totalD: valor,
      totalC: valor,
      valor,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);
  }
  mockEntriesByCompany.set(companyId, list);
}

/**
 * ⚠⚠ O QUE O CLIENTE MEXEU — os DOIS casos, porque eles se desenham diferente (31/08/2026).
 *
 * `sm-1` mudou o DIA: tem antes (4, estimado pelas emissões) e depois (10, dito por ele).
 * `sm-2` TIROU do fluxo: não tem "depois" nenhum — e uma tela que tentasse mostrar um mostraria
 * um traço onde deveria estar a explicação.
 *
 * ⚠ Os dias observados de `sm-1` são os da SPO TECNOLOGIA em produção: 20, 2 e 4. Mediana 4.
 */
const MEXIDAS_DO_MOCK = Object.freeze([
  {
    id: "sm-1", rotulo: "SPO TECNOLOGIA LTDA.", contraparteDoc: "28070056000131",
    estadoDaSerie: "ATIVA", origem: "DETECTADA",
    diaEstimado: 4, diaDoCliente: 10,
    diaDefinidoPor: "u-cliente", diaDefinidoEm: "2026-08-31T14:02:00.000Z",
    excluidaPeloClienteEm: null, excluidaPeloClientePor: null,
  },
  {
    id: "sm-2", rotulo: "CLOUDFACIL COMPUTACAO EM NUVEM LTDA ME", contraparteDoc: "17772370000167",
    estadoDaSerie: "ATIVA", origem: "DETECTADA",
    diaEstimado: 2, diaDoCliente: null,
    diaDefinidoPor: null, diaDefinidoEm: null,
    excluidaPeloClienteEm: "2026-08-31T15:20:00.000Z", excluidaPeloClientePor: "u-cliente",
  },
]);

const mexidasDesfeitas = new Set();

/** ⚠ Estado em memória das fotos de simulação, por empresa. Ver o par acima. */
const mockSimulacoesPlanejamento = {};

/**
 * ⚠⚠ A VARREDURA AUTOMÁTICA DA CONFERÊNCIA, offline — estado de MÓDULO porque ligar e desligar
 * precisam mudar a resposta seguinte. Um mock que respondesse sempre a mesma coisa esconderia o ato.
 * ⚠ Nasce LIGADA: o estado interessante é o que tem data-piso e as duas marcas para desenhar.
 */
let varreduraAutomaticaDoMock = {
  ligada: true,
  desde: "2026-07-01",
  ligadaEm: "2026-08-01T10:00:00.000Z",
  // ⚠⚠ «OLHEI» É DEPOIS DE «TROUXE», e é o caso normal: varri hoje e não veio nada; a última que
  // veio foi anteontem. É o único arranjo em que a distinção aparece na tela.
  ultimaTentativaEm: "2026-09-02T08:00:00.000Z",
  ultimoResultadoEm: "2026-08-31T08:00:00.000Z",
  ultimoCriados: 12,
  ultimoErro: null,
};

const prepararConversaComercialMock = (o, body, { neutro = body.vinculoNeutro === true } = {}) => {
      const telefone = String(body.telefone).replace(/\D/g, '');
      const anterior = mockConversasWhatsapp.find(c => c.telefoneE164 === telefone && c.canalId === 'comercial');
      if (anterior?.excluidaEm || anterior?.escopoVerificado === false && anterior.portalClientId) throw new Error('Confira o histórico e o escopo deste contato.');
      if (anterior?.solicitacaoComercial && anterior.solicitacaoComercial.onboardingId !== o.id) throw new Error('Este contato já tem uma oportunidade ativa.');
      if (anterior) {
        anterior.solicitacaoComercial ||= { id: `caso-${o.id}`, onboardingId: o.id };
        return anterior.id;
      }
      const id = `comercial-${o.id}`;
      mockConversasWhatsapp.push({ id, canalId: 'comercial', telefoneE164: telefone, nomePerfilProvedor: body.nome, portalClientId: null, empresa: null,
        atendidaPor: neutro ? null : 'mock-user-1', atendidaDesde: neutro ? null : new Date().toISOString(), updatedAt: new Date().toISOString(), mensagens: [],
        solicitacaoComercial: { id: `caso-${o.id}`, onboardingId: o.id }, janela: { situacao: 'NUNCA_ABERTA', instante: null }, escopoVerificado: false });
      return id;
    };

// A latência é apresentação da demonstração, independente da persistência e das regras.
// Testes de contrato podem injetar uma espera determinística sem substituir os métodos reais.
import { criarGuruConferenciaMock } from './guruConferenciaMock';

export function createMockApi({ delay = defaultDelay } = {}) {
  const estadoTarefasSolicitacoes = { tarefas: [], vinculos: new Map() };
  const calendarioSolicitacoes = criarMockTarefasCalendario(mockCompanies, estadoTarefasSolicitacoes);
  for (const o of mockOnboardings.values()) {
    if (o.contatoComercialMock) prepararConversaComercialMock(o, o.contatoComercialMock);
  }
  const perfisSalvos = new Map();
  const pendenciasConferidas = new Set();
  const fechamentosSalvos = new Map();
  const rbt12Manuais = new Map(), pedidosRbt12 = new Map();
  let sequenciaCalculo = 0;
  const copiar = v => JSON.parse(JSON.stringify(v));
  const chaveFechamento = (empresa, mes) => `${empresa}|${mes}`;
  const formularioCalculo = p => ({ atividades: p.atividades || [], folhaMensal12: p.folhaMensal12 || [], regimeApuracao: p.regimeApuracao || "COMPETENCIA" });
  const obsoleto = () => ({ ok: false, error: "CALCULO_DESATUALIZADO", message: "Calcule novamente e confira o resultado antes de fechar ou transmitir." });

  const comercialMock = criarMockComercial({ onboardings: mockOnboardings, estadoContratacao: mockContratacao, persistir: persistirOnboardingsMock, prepararConversa: prepararConversaComercialMock });
  // Lista, detalhe e respostas de escrita consultam a mesma jornada da conversa.
  // A projeção é calculada na leitura, sem persistir outra fonte de etapa.
  const comProjecaoComercial = async registro => {
    const estado = await comercialMock.comercial(`/onboardings/${registro.id}`);
    const p = estado.jornada.projecao;
    return { ...registro, conversao: { contratoConferido: p.contratacao.carteiraPermitida, excecaoAplicavel: p.contratacao.excecaoAplicavel, motivo: p.contratacao.carteiraPermitida ? null : 'Confira a contratação e o pagamento aplicável antes de adicionar à carteira.' }, comercial: {
      contratacao: p.contratacao,
      atual: p.atual,
      titulo: ({ CONVERTIDO: 'Na carteira · implantação em acompanhamento', CONCLUIDO_AVULSO: 'Serviço avulso concluído', DESISTIU: 'Atendimento encerrado por desistência' })[registro.status]
        || (p.contratacao.ganha ? 'Ganha · ' + (p.contratacao.carteiraPermitida ? 'entrada na carteira disponível' : p.contrato?.dados?.opcao?.recorrente === false ? 'execução do serviço' : 'carteira pendente de pagamento') : p.passos.find(passo => passo.id === p.atual)?.titulo) || 'Execução e conclusão',
    } };
  };
  let accessToken = "";
  const atendimentoMovel = criarAtendimentoMovelMock({ conversas: mockConversasWhatsapp, usuario: () => accessToken });
  const operationPreviews = new Map(), operationBatches = new Map(), operationReceipts = new Map(), operations = new Map();

  return withComposicaoParcelamentoMock(withFluxoCarteiraMock({
    async getCompanyDasPendencias() {
      throw new Error('Consulta de evidências DAS/SERPRO indisponível na demonstração.');
    },
    async getCompanyOperation(companyId, competencia) {
      const k = `${companyId}:${competencia}`;
      if (!operations.has(k)) operations.set(k, { companyId, competencia, status: 'PENDING', revision: crypto.randomUUID(), pending: [], blocked: null, calculation: null, execution: null });
      return { ok: true, ...structuredClone(operations.get(k)) };
    },
    async saveCompanyOperation(companyId, competencia, input) {
      const current = await this.getCompanyOperation(companyId, competencia);
      if (input.expectedRevision !== current.revision) throw Error('Os dados mudaram. Atualize a conferência.');
      if (['confirm', 'release'].includes(input.action) && !current.calculation) throw Error('Cálculo salvo indisponível nesta demonstração.');
      const value = { ...current, revision: crypto.randomUUID(), status: ({ confirm: 'CONFIRMED', review: 'IN_REVIEW', release: 'RELEASED' })[input.action] || current.status };
      operations.set(`${companyId}:${competencia}`, value);
      return structuredClone(value);
    },
    async previewOperationsBatch(competencia, batchId = null) {
      const old = batchId ? operationBatches.get(batchId) : null;
      if (batchId && (!old || old.competencia !== competencia)) throw Error('Liberação não encontrada.');
      const companies = old ? old.items.filter(i => i.state === 'WAITING').map(i => ({ companyId: i.companyId, razao: i.name })) : mockCompanies;
      const items = [], blocked = [];
      for (const c of companies) {
        const op = await this.getCompanyOperation(c.companyId, competencia);
        const row = { companyId: c.companyId, name: c.razao || c.razaoSocial || c.companyId };
        if (op.status === 'CONFIRMED' && !op.blocked && op.calculation) items.push(row);
        else blocked.push({ ...row, reason: 'Apuração não confirmada nesta demonstração.' });
      }
      const preview = { id: crypto.randomUUID(), competencia, batchId, items, blocked };
      operationPreviews.set(preview.id, preview);
      return { ok: true, preview: structuredClone(preview) };
    },
    async acceptOperationsBatch(input) {
      const prior = operationReceipts.get(input.requestId), payload = JSON.stringify(input);
      if (prior) { if (prior.payload !== payload) throw Error('Solicitação utilizada para outra liberação.'); return { ok: true, batch: structuredClone(prior.batch) }; }
      const p = operationPreviews.get(input.previewId);
      if (!p || p.competencia !== input.confirmCompetencia || !p.items.length) throw Error('Atualize a prévia.');
      const batch = { id: crypto.randomUUID(), competencia: p.competencia, taskId: null, canResume: false,
        items: p.items.map(i => ({ ...i, state: 'ATTENTION', message: 'Demonstração: transmissão fiscal não executada.' })) };
      operationBatches.set(batch.id, batch); operationReceipts.set(input.requestId, { payload, batch });
      return { ok: true, batch: structuredClone(batch) };
    },
    async getOperationsBatch(id) {
      if (!operationBatches.has(id)) throw Error('Liberação não encontrada.');
      return { ok: true, batch: structuredClone(operationBatches.get(id)) };
    },
    async listOperationsBatches(competencia) { return { ok: true, items: structuredClone([...operationBatches.values()].filter(b => b.competencia === competencia)) }; },
    ...criarGuruConferenciaMock(),
    ...criarCompanyAutomationMock(mockCompanies),
    ...criarManualInssMock(mockCompanies, mockGuidesByCompany),
    ...atendimentoMovel,
    ...criarRecorrenciasMock(),
    ...acompanhamentoMock,
    ...reformaMock,
    ...criarApuracaoConsumoMock(),
    ...createPendenciasManuaisMock(),
    ...comercialMock,
    ...criarSolicitacoesMock(mockCompanies, estadoTarefasSolicitacoes, calendarioSolicitacoes),
    ...criarMockAgenda(mockObrigacoes, mockRegras, data => Boolean(MOCK_FERIADOS[data])),
    ...calendarioSolicitacoes,
    setUnauthorizedHandler() {},
    setAccessToken(token) {
      accessToken = String(token || "").trim();
    },
    getAccessToken() {
      return accessToken;
    },
    clearSession() {
      accessToken = "";
    },
    async login({ identifier, password }) {
      await delay();
      if (!identifier || !password) {
        throw new Error("invalid_credentials");
      }
      accessToken = `mock-token-${faker.string.alphanumeric(12)}`;
      return {
        accessToken,
        refreshToken: `mock-refresh-${faker.string.alphanumeric(12)}`,
        user: {
          id: "mock-user-id",
          role: "contador",
          accountType: "FIRM",
          defaultClientId: null,
          name: "Usuario Mock",
        },
      };
    },
    async me() {
      await delay();
      if (!accessToken) throw new Error("invalid_token");
      return {
        id: "mock-user-id",
        role: "contador",
        accountType: "FIRM",
        defaultClientId: null,
        name: "Usuario Mock",
      };
    },
    async listCompanies(competencia) {
      await delay();
      // A competência da tela manda: sem isso o compliance ficava preso num mês fixo e o caminho
      // de SUCESSO de "marcar sem movimento" era intestável offline (o mês fixo tinha faturamento,
      // então a recusa disparava sempre).
      const comp = competencia || "2026-07";
      // Recalcula o compliance a cada chamada: é assim que marcar/desfazer "sem movimento" na tela
      // muda o chip de verdade. Devolvendo o objeto congelado da carga, o botão pareceria funcionar
      // e nada mudaria — o mesmo mock inerte que já escondeu bug duas vezes neste projeto.
      return mockCompanies.map((c, i) => ({
        ...c,
        guideCompliance: acompanhamentoMock.complianceAcompanhamentoParcelamentos(c.companyId, mockGuideComplianceRow({
          companyId: c.companyId,
          indice: i,
          hasProlabore: c.hasProlabore,
          regimeTributario: c.legacyCompany?.regimeTributario,
          competencia: comp,
          faturamento: mockFaturamentoDaCompetencia(c.companyId, comp),
        })),
      }));
    },
    async createCompany(input) {
      await delay();
      const company = buildCompanyPayload(input || {});
      mockCompanies.unshift(company);
      mockGuidesByCompany.set(company.companyId, []);
      return { ok: true, companyId: company.companyId, portalId: company.companyId };
    },
    // Quais empresas este e-mail de responsável já atende — par do `empresasDoResponsavel` real.
    // ⚠ O MOCK PRECISA TER O CASO COMPARTILHADO, senão o aviso e a confirmação são ramos
    // inalcançáveis offline: este projeto já foi mordido três vezes na mesma semana por ramo que
    // ninguém conseguia exercer sem banco.
    async empresasDoResponsavel(email) {
      await delay();
      const alvo = String(email || "").trim().toLowerCase();
      if (!alvo) return [];
      return mockCompanies
        .filter((c) => String(c.ownerEmail || "").trim().toLowerCase() === alvo)
        .map((c) => ({ id: c.companyId, razao: c.razao, cnpj: c.cnpj }));
    },
    async updateCompany(companyId, input, { confirmarNovoAcesso = false } = {}) {
      await delay();
      const index = mockCompanies.findIndex((item) => item.companyId === companyId);
      if (index < 0) throw new Error("not_found");
      const body = input || {};

      // ⚠ A RECUSA DA CONTA COMPARTILHADA, offline. O mock reproduz a REGRA do servidor (trocar o
      // e-mail de um responsável cuja conta atende várias empresas exige confirmação), não o
      // texto: quem escreve a frase da tela é `lib/portal/responsavelCompartilhado.js`.
      const emailNovoMock = String(body.ownerEmail || "").trim().toLowerCase();
      const atualMock = mockCompanies[index];
      const emailAtualMock = String(atualMock.ownerEmail || "").trim().toLowerCase();
      if (emailNovoMock && emailAtualMock && emailNovoMock !== emailAtualMock) {
        const daConta = mockCompanies.filter(
          (c) => String(c.ownerEmail || "").trim().toLowerCase() === emailAtualMock
        );
        // ⚠ Colisão com OUTRO responsável continua recusada, inclusive com confirmação — a
        // confirmação autoriza CRIAR conta, nunca ASSUMIR a de outro.
        const deOutro = mockCompanies.some(
          (c) =>
            c.companyId !== companyId
            && String(c.ownerEmail || "").trim().toLowerCase() === emailNovoMock
        );
        // ⚠⚠ ESTE RAMO RECUSAVA COM `owner_email_already_in_use` — a recusa FINAL que o dono
        //   REVOGOU em 30/08/2026 (*"podemos usar o mesmo email para mais de uma empresa"*). O
        //   servidor ja pedia confirmacao (`owner_email_conta_existente`) e o mock continuava
        //   recusando: offline a tela mostrava um beco sem saida que producao nao tem mais.
        //   Quinta vez que o mock esconde um ramo neste projeto.
        if (deOutro && confirmarNovoAcesso !== true) {
          const donoDestino = mockCompanies.find(
            (c) =>
              c.companyId !== companyId
              && String(c.ownerEmail || "").trim().toLowerCase() === emailNovoMock
          );
          const doDestino = mockCompanies.filter(
            (c) =>
              c.companyId !== companyId
              && String(c.ownerEmail || "").trim().toLowerCase() === emailNovoMock
          );
          const err = new Error("owner_email_conta_existente");
          err.code = "owner_email_conta_existente";
          err.status = 409;
          err.payload = {
            error: "owner_email_conta_existente",
            emailAtual: emailAtualMock,
            nomeAtual: atualMock.ownerName || null,
            emailNovo: emailNovoMock,
            nomeDaContaDestino: donoDestino?.ownerName || null,
            empresasDoDestino: doDestino.length,
            outras: doDestino.map((c) => ({ id: c.companyId, razao: c.razao, cnpj: c.cnpj })),
            contaDestinoJaTemSenha: true,
            acessoAntigoPerdeEstaEmpresa: true,
          };
          throw err;
        }
        if (daConta.length > 1 && confirmarNovoAcesso !== true) {
          const outrasMock = daConta.filter((c) => c.companyId !== companyId);
          const err = new Error("owner_email_conta_compartilhada");
          err.code = "owner_email_conta_compartilhada";
          err.status = 409;
          err.payload = {
            error: "owner_email_conta_compartilhada",
            emailAtual: emailAtualMock,
            nomeAtual: atualMock.ownerName || null,
            emailNovo: emailNovoMock,
            empresasDaConta: daConta.length,
            outrasEmpresas: outrasMock.length,
            outras: outrasMock.map((c) => ({ id: c.companyId, razao: c.razao, cnpj: c.cnpj })),
            contaNovaSemSenha: true,
          };
          throw err;
        }
      }
      // ⚠ ACEITA AS DUAS FORMAS, como a rota real (`companyInput = body.company ?? body`).
      // Faltava o segundo caso, e ele é justamente o que chega aqui: `updateCompany` é chamada com
      // o FORMULÁRIO CRU (`editCompanyForm.form`, achatado) — quem aninha em `{ company: … }` é o
      // `buildCompanyPayload` do realApi, que o mock não usa. Sem o fallback, `nested` era `{}` e
      // toda edição virava no-op offline: salvar, recarregar e ver o valor VELHO parecia campo
      // descartado pelo backend, quando era o mock que nunca lia o payload.
      const nested = body.company && typeof body.company === "object" ? body.company : body;
      const companyInput = { ...nested, ownerEmail: body.ownerEmail, ownerName: body.ownerName };
      const current = mockCompanies[index];
      const legacyCurrent = current.legacyCompany && typeof current.legacyCompany === "object"
        ? current.legacyCompany
        : {};
      // O form achatado manda `enderecoRua`/`enderecoCidade`/…; o payload aninhado manda `endereco`.
      const endereco = companyInput.endereco && typeof companyInput.endereco === "object"
        ? companyInput.endereco
        : {
          rua: companyInput.enderecoRua,
          numero: companyInput.enderecoNumero,
          bairro: companyInput.enderecoBairro,
          cidade: companyInput.enderecoCidade,
          uf: companyInput.enderecoUf,
          cep: companyInput.enderecoCep,
          complemento: companyInput.enderecoComplemento,
          ...(companyInput.inscricaoImobiliaria !== undefined ? { inscricaoImobiliaria: companyInput.inscricaoImobiliaria } : {}),
          ...(companyInput.iptuDesconhecido !== undefined ? { iptuDesconhecido: companyInput.iptuDesconhecido } : {}),
          ...(companyInput.semNumero !== undefined ? { semNumero: companyInput.semNumero } : {}),
          ...(companyInput.enderecoLegado ? { legado: companyInput.enderecoLegado } : {}),
        };
      const next = {
        ...current,
        razao: String(companyInput.razaoSocial || current.razao || "").trim(),
        cnpj: String(companyInput.cnpj || current.cnpj || "").trim(),
        hasProlabore:
          body.hasProlabore !== undefined ? Boolean(body.hasProlabore) : Boolean(current.hasProlabore),
        temFolha:
          body.temFolha !== undefined ? Boolean(body.temFolha) : Boolean(current.temFolha),
        ownerEmail: String(companyInput.ownerEmail || current.ownerEmail || "").trim().toLowerCase() || null,
        guideNotificationEmail:
          companyInput.guideNotificationEmail !== undefined && companyInput.guideNotificationEmail !== null
            ? String(companyInput.guideNotificationEmail || "").trim().toLowerCase() || null
            : current.guideNotificationEmail ?? null,
        email: String(companyInput.email || current.email || "").trim().toLowerCase() || null,
        telefone: String(companyInput.telefone || current.telefone || "").trim() || null,
        uf: String(endereco.uf || current.uf || "").trim().toUpperCase() || null,
        municipio: String(endereco.cidade || current.municipio || "").trim() || null,
        inscricaoMunicipal:
          String(companyInput.inscricaoMunicipal || current.inscricaoMunicipal || "").trim() || null,
        portalUpdatedAt: new Date().toISOString(),
      };
      next.legacyCompany = {
        ...legacyCurrent,
        razaoSocial: String(companyInput.razaoSocial || legacyCurrent.razaoSocial || next.razao || "").trim(),
        nomeFantasia: String(companyInput.nomeFantasia || legacyCurrent.nomeFantasia || "").trim() || null,
        cnpj: next.cnpj,
        email: next.email,
        telefone: next.telefone,
        regimeTributario: String(
          companyInput.regimeTributario || legacyCurrent.regimeTributario || "SIMPLES"
        ),
        cnaePrincipal: String(companyInput.cnaePrincipal || legacyCurrent.cnaePrincipal || "").trim() || null,
        // ⚠ MESMA REGRA DO REAL: só dígitos, e 7 ou nada. O mock precisa RECUSAR o que o servidor
        // recusaria (o banco tem CHECK `^[0-9]{7}$`) — um mock permissivo aqui deixaria passar
        // offline exatamente o valor que estoura em produção. Vazio grava `null` (limpar a escolha
        // é uma operação legítima); qualquer outra coisa fora de 7 dígitos é erro.
        codigoMunicipioIbge: normalizarCodigoMunicipioIbgeMock(
          companyInput.codigoMunicipioIbge,
          legacyCurrent.codigoMunicipioIbge ?? null,
        ),
        // ⚠ A rota real grava a IM nos DOIS lados (`PortalClient` e `Company`), e quem
        // `buildMissingFields` lê é o da `Company` — ou seja, o `legacyCompany` daqui. Sem esta
        // linha o assistente diria "falta inscrição municipal" offline mesmo depois de salvá-la.
        inscricaoMunicipal: next.inscricaoMunicipal,
        // ⚠ MESMA REGRA DO REAL nos três, com os MESMOS códigos de erro. Sem isto, a edição virava
        // no-op offline: salvar, recarregar e ver o valor velho parece campo descartado pelo
        // backend — que é exatamente o defeito que este trabalho consertou no real.
        ...normalizarCamposEmissaoNfseMock(companyInput, legacyCurrent),
        ...(companyInput.titular ? { titular: companyInput.titular } : {}),
        enderecoJson: {
          ...Object.fromEntries(['inscricaoImobiliaria', 'iptuDesconhecido', 'semNumero', 'legado'].filter(k => endereco[k] !== undefined || legacyCurrent.enderecoJson?.[k] !== undefined).map(k => [k, endereco[k] ?? legacyCurrent.enderecoJson[k]])),
          rua: String(endereco.rua || legacyCurrent.enderecoJson?.rua || "").trim() || null,
          numero: String(endereco.numero || legacyCurrent.enderecoJson?.numero || "").trim() || null,
          bairro: String(endereco.bairro || legacyCurrent.enderecoJson?.bairro || "").trim() || null,
          cidade: String(endereco.cidade || legacyCurrent.enderecoJson?.cidade || next.municipio || "").trim() || null,
          uf: String(endereco.uf || legacyCurrent.enderecoJson?.uf || next.uf || "").trim().toUpperCase() || null,
          cep: String(endereco.cep || legacyCurrent.enderecoJson?.cep || "").trim() || null,
          complemento:
            String(endereco.complemento || legacyCurrent.enderecoJson?.complemento || "").trim() || null,
        },
      };
      next.guideCompliance = mockGuideComplianceRow({
        hasProlabore: next.hasProlabore,
        regimeTributario: next.legacyCompany.regimeTributario,
        inssOk: next.guideCompliance?.inss?.ok ?? true,
        dasOk: next.guideCompliance?.das?.ok ?? true,
      });
      mockCompanies[index] = next;
      // ⚠ Só quando o acesso PRÓPRIO foi mesmo criado. As outras empresas do e-mail antigo não são
      // tocadas aqui — que é literalmente a garantia do conserto, e offline ela se vê olhando
      // `mockCompanies` depois do salvar.
      const trocouDeConta =
        confirmarNovoAcesso === true
        && emailNovoMock
        && emailAtualMock
        && emailNovoMock !== emailAtualMock;
      // ⚠ OS DOIS DESFECHOS DIZEM COISAS DIFERENTES, e o mock precisa exercer os dois: conta
      //   CRIADA nasce sem senha; conta que JA EXISTIA nao tem nada a definir. Com um so, a tela
      //   do vinculo nunca era vista offline.
      const vinculouContaExistente = trocouDeConta
        && mockCompanies.some(
          (c) =>
            c.companyId !== companyId
            && String(c.ownerEmail || "").trim().toLowerCase() === emailNovoMock
        );
      return {
        ok: true,
        company: next,
        ...(vinculouContaExistente
          ? {
              acessoVinculado: {
                userId: `mock-user-${emailNovoMock}`,
                email: emailNovoMock,
                nome: null,
                semSenha: false,
              },
            }
          : trocouDeConta
            ? { acessoNovo: { userId: `mock-user-${companyId}`, email: emailNovoMock, semSenha: true } }
            : {}),
      };
    },
    async getCompanyGuides(companyId) {
      await delay();
      return (mockGuidesByCompany.get(companyId) || []).slice().sort((a, b) => {
        if (a.competencia < b.competencia) return 1;
        if (a.competencia > b.competencia) return -1;
        return 0;
      });
    },
    async uploadCompanyGuide(companyId, file, metadata) {
      await delay(600);
      if (!metadata?.tipo || !metadata?.competencia) {
        return {
          ok: false,
          needsMetadata: true,
          parsed: {
            tipo: metadata?.tipo || "",
            competencia: metadata?.competencia || "",
            valor: metadata?.valor ?? null,
            vencimento: metadata?.vencimento || null,
          },
        };
      }
      const id = `mock-guide-upload-${Date.now()}`;
      const isParcelamento = metadata.isParcelamento === true || metadata.isParcelamento === "true";
      if (isParcelamento && !metadata.parcelamentoTipo) throw new Error("Informe a modalidade do parcelamento.");
      const guide = {
        id,
        guideId: id,
        portalClientId: companyId,
        tipo: String(metadata.tipo).toUpperCase(),
        competencia: metadata.competencia,
        valor: metadata.valor != null ? Number(metadata.valor) : null,
        vencimento: metadata.vencimento || null,
        status: "PROCESSED",
        paymentStatus: "OPEN",
        emailStatus: isParcelamento ? "PENDING" : "SENT",
        ...(isParcelamento ? { envio: { jaEnviada: false, canais: [] } } : {}),
        source: "UPLOAD",
        fileName: file?.name || "guia.pdf",
        hasPdf: true,
        canConfirmPayment: true,
        canRecalculate: false,
      };
      if (isParcelamento) acompanhamentoMock.registrarGuiaAvulsaParcelamento(companyId, guide, metadata);
      const list = mockGuidesByCompany.get(companyId) || [];
      list.unshift(guide);
      mockGuidesByCompany.set(companyId, list);
      return { ok: true, guide, emailStatus: guide.emailStatus, emailMessage: isParcelamento ? "Parcela salva. Você pode enviá-la pela aba Guias." : "Guia processada e e-mail enviado com sucesso." };
    },
    async vincularGuiaParcelamento(companyId, guideId, { parcelamentoId, numeroParcela } = {}) {
      const guia = (mockGuidesByCompany.get(companyId) || []).find(g => g.id === guideId);
      const estado = estadoParcelamentoMock(companyId);
      const contrato = estado.mockParcelamentosCriados.get(parcelamentoId)
        || (!mockCompanies.find(c => c.companyId === companyId)?.parcelamentoDemoAtrasos && construirParcelamentosFixos(companyId).find(p => p.id === parcelamentoId))
        || acompanhamentoMock.snapshotAcompanhamentoParcelamentos(companyId).contratos.find(p => p.id === parcelamentoId);
      if (!guia?.parcelamentoId || !contrato) throw new Error("Guia ou parcelamento não encontrado nesta empresa.");
      if (contrato.status === "EXCLUIDO" || estado.mockParcelamentosExcluidos.has(contrato.id)) throw new Error("Parcelamento não encontrado nesta empresa.");
      const numero = numeroParcela === undefined ? guia.numeroParcela : numeroParcela == null || numeroParcela === "" ? null : Number(numeroParcela);
      if (numero != null && (!Number.isInteger(numero) || numero < 1)) throw new Error("Informe um número de parcela válido.");
      if (guia.parcelamentoId === contrato.id && (guia.numeroParcela ?? null) === (numero ?? null)) return { ok: true, guide: { ...guia }, parcelamentoId: contrato.id };
      if (guia.parcelamentoTipo && guia.parcelamentoTipo !== contrato.tipo) throw new Error("A modalidade da guia não corresponde ao parcelamento.");
      if (!guia.parcelamentoAvulso && guia.parcelamentoId !== contrato.id) throw new Error("A guia já está vinculada a outro contrato.");
      if (guia.baixada || guia.lancamentoId || estado.baixasComGuia.has(guia.id)) throw new Error("A guia já possui baixa. Confira os lançamentos antes de alterar o vínculo.");
      let destino = numero == null ? null : (contrato.parcelasContratadas || []).find(p => p.numeroParcela === numero);
      if (destino && (destino.guia?.id || destino.origemBaixa || destino.baixadaEm || destino.pagamentoStatus)) throw new Error("Esta prestação já possui guia ou evidência de pagamento.");
      if (!destino) {
        destino = { id: `parcela-${guia.id}`, numeroParcela: numero, competencia: guia.competencia, vencimento: guia.vencimento, valorPrevisto: guia.valor };
        contrato.parcelasContratadas = [...(contrato.parcelasContratadas || []), destino];
      }
      acompanhamentoMock.vincularGuiaAvulsaParcelamento(companyId, guia, contrato, numero);
      destino.guia = { ...guia };
      contrato.guides = [...(contrato.guides || []).filter(g => g.id !== guideId), { ...guia }];
      estado.mockParcelamentosCriados.set(contrato.id, contrato);
      return { ok: true, guide: { ...guia }, parcelamentoId: contrato.id };
    },
    async fetchGuidePdfBlob() {
      await delay(120);
      // PDF de 1x1 vazio só pra abrir o iframe no mock sem erro
      const tinyPdf = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF";
      return new Blob([tinyPdf], { type: "application/pdf" });
    },
    async conferirDas() { throw new Error("Conferência do DAS requer o servidor autenticado."); },
    async cancelarRetificacao() { throw new Error("Cancelamento de retificação requer o servidor autenticado."); },
    async identifyGuide(companyId, guideId, metadata) {
      await delay(300);
      const list = mockGuidesByCompany.get(companyId) || [];
      const idx = list.findIndex((g) => g.id === guideId || g.guideId === guideId);
      if (idx < 0) return { ok: false, error: "guide_not_found" };
      const updated = {
        ...list[idx],
        tipo: String(metadata.tipo || "").toUpperCase(),
        competencia: metadata.competencia,
        valor: metadata.valor != null ? Number(metadata.valor) : list[idx].valor,
        vencimento: metadata.vencimento || list[idx].vencimento,
        status: "PROCESSED",
      };
      list[idx] = updated;
      mockGuidesByCompany.set(companyId, list);
      return { ok: true, guide: updated };
    },
    async sendLatestGuidesEmail(companyId) {
      await delay(500);
      const list = mockGuidesByCompany.get(companyId) || [];
      const pending = list.filter((item) => item.status === "PROCESSED" && item.emailStatus !== "SENT");
      pending.forEach(g => acompanhamentoMock.conferirEnvioGuiaAcompanhamento(companyId, g.id));
      const toSendNow = pending.slice(0, faker.number.int({ min: 1, max: 4 }));
      for (const guide of toSendNow) {
        guide.emailStatus = "SENT";
      }
      return {
        status: "sent",
        companyId,
        totalFound: list.length,
        sentNow: toSendNow.length,
        alreadySent: list.filter((item) => item.emailStatus === "SENT").length,
      };
    },
    async resendGuideEmail(guideId) {
      await delay();
      for (const [companyId, guides] of mockGuidesByCompany.entries()) {
        const target = guides.find((item) => item.id === guideId);
        if (target) {
          acompanhamentoMock.conferirEnvioGuiaAcompanhamento(companyId, guideId);
          const temEmail = (mockContatosWhatsapp[String(companyId)] || [])
            .some((c) => c.ativo !== false && String(c.email || "").trim());
          if (!temEmail) {
            return {
              ok: true, guideId, emailStatus: target.emailStatus || null, sent: false,
              envio: { feito: false, naoSeAplica: true, motivo: "sem_email_cadastrado", podeTentarNovamente: false },
              message: "Sem e-mail cadastrado nesta empresa — a guia não foi enviada por e-mail.",
            };
          }
          target.emailStatus = "SENT";
          if (target.parcelamentoId) target.envio = { jaEnviada: true, canais: [{ canal: "EMAIL", status: "enviado", em: new Date().toISOString() }] };
          return { ok: true, guideId, emailStatus: "SENT", sent: true, envio: { feito: true } };
        }
      }
      throw new Error("not_found");
    },
    // Libera SÓ esta guia ao cliente e "envia" só ela (página da empresa).
    async liberarGuiaCliente(guideId) {
      await delay();
      for (const [companyId, guides] of mockGuidesByCompany.entries()) {
        const target = guides.find((item) => item.id === guideId);
        if (target) {
          acompanhamentoMock.conferirEnvioGuiaAcompanhamento(companyId, guideId);
          target.liberadaCliente = true;
          target.liberadaEm = new Date().toISOString();
          // ⚠ O CAMINHO DO LOCK PRESO PRECISA EXISTIR NO MOCK. É ele que produzia a mensagem
          // "ficará em fila" — a promessa de um mecanismo que não existe (o laço automático saiu na
          // Q55). Sem um jeito de exercê-lo, a única forma de ver o texto era em produção, com uma
          // guia real não chegando ao cliente.
          //
          // Regra: a PRIMEIRA tentativa de cada guia cai no lock; a segunda envia. É o roteiro real
          // (o lock vence em até 5 min e o clique volta a funcionar) e é o único jeito de conferir
          // que a mensagem honesta aparece E que "tentar de novo" resolve — que é exatamente o que
          // ela promete. Um mock que sempre envia deixaria o ramo do lock sem nenhuma prova.
          if (!mockLiberacoesTentadas.has(guideId)) {
            mockLiberacoesTentadas.add(guideId);
            return {
              // ⚠ O `emailStatus` NÃO muda: o worker nem chegou a rodar. Devolver "PENDING" aqui
              // era a segunda mentira da mesma resposta (idem backend).
              ok: true, guideId, liberadas: 1, emailStatus: target.emailStatus || null, sent: false,
              envio: { feito: false, motivo: "envio_ocupado", podeTentarNovamente: true },
              message: "Guia liberada ao cliente, mas o e-mail NÃO foi enviado: há outro envio em "
                + "andamento (ou um envio anterior que travou). Não há reenvio automático: se você "
                + "não clicar de novo, esta guia não sai. Tente novamente em até 5 minutos.",
            };
          }
          // ⚠⚠ EMPRESA SEM E-MAIL CADASTRADO — o ramo que nasceu em 05/09/2026 e que o mock precisa
          // ter para alguém vê-lo sem produção. Sem ele, "sem e-mail cadastrado" só apareceria numa
          // empresa real, e foi exatamente assim que a tela chegou a dizer "sem opt-in" para quem
          // recebia por e-mail. O `emailStatus` NÃO muda: nada foi tentado.
          const temEmail = (mockContatosWhatsapp[String(companyId)] || [])
            .some((c) => c.ativo !== false && String(c.email || "").trim());
          if (!temEmail) {
            return {
              ok: true, guideId, liberadas: 1, emailStatus: target.emailStatus || null, sent: false,
              envio: { feito: false, naoSeAplica: true, motivo: "sem_email_cadastrado", podeTentarNovamente: false },
              message: "Sem e-mail cadastrado nesta empresa — a guia não foi enviada por e-mail. "
                + "Para enviar também por e-mail, cadastre o endereço em Configuração de envio (aba Guias).",
            };
          }
          target.emailStatus = "SENT";
          if (target.parcelamentoId) target.envio = { jaEnviada: true, canais: [{ canal: "EMAIL", status: "enviado", em: new Date().toISOString() }] };
          return { ok: true, guideId, liberadas: 1, emailStatus: "SENT", sent: true, envio: { feito: true } };
        }
      }
      throw new Error("not_found");
    },
    async confirmGuidePayment(guideId) {
      await delay();
      for (const guides of mockGuidesByCompany.values()) {
        const target = guides.find((item) => item.id === guideId);
        if (target) {
          target.paymentStatus = "PAID";
          target.paymentStatusSource = "MANUAL";
          target.paymentConfirmedAt = new Date().toISOString();
          target.serproLastCheckResult = "MANUAL_CONFIRMED";
          target.canConfirmPayment = false;
          target.canRecalculate = false;
          return { ok: true, guide: { ...target, guideId: target.id, companyId: target.portalClientId } };
        }
      }
      throw new Error("not_found");
    },
    async recalculateGuide(guideId) {
      await delay(500);
      for (const guides of mockGuidesByCompany.values()) {
        const target = guides.find((item) => item.id === guideId);
        if (target) {
          const valorAnterior = Number(target.valorRecalculado ?? target.valor);
          target.valor = Math.round(valorAnterior * 1.05 * 100) / 100;
          target.valorRecalculado = target.valor;
          registrarRecalculoGuiaMock(target, valorAnterior, target.tipo === "OUTRA" ? "DARF_PRESUMIDO" : "DAS");
          target.vencimento = faker.date.soon({ days: 10 }).toISOString();
          target.paymentStatus = "OPEN";
          target.paymentStatusSource = "SERPRO";
          target.paymentConfirmedAt = null;
          target.serproLastCheckedAt = new Date().toISOString();
          target.serproLastCheckResult = "FOUND";
          target.emailStatus = "PENDING";
          target.canConfirmPayment = true;
          Object.assign(target, recalculoDoMock(target));
          return {
            ok: true,
            result: {
              company: { id: target.portalClientId },
              guide: { ...target, guideId: target.id, companyId: target.portalClientId },
              integration: {
                sistema: "PGDASD",
                servico: "GERARDASCOBRANCA17",
                contratanteCnpj: "12345678000199",
                numeroDocumento: faker.string.numeric(14),
              },
            },
            emailDispatch: {
              skipped: false,
              total: 1,
              sent: 1,
              errors: 0,
              results: [{ guideId: target.id, status: "SENT" }],
            },
          };
        }
      }
      throw new Error("not_found");
    },
    async getExpectedGuides(companyId, competencia) {
      await delay();
      return {
        ok: true,
        competencia: competencia || null,
        compliance: acompanhamentoMock.complianceAcompanhamentoParcelamentos(companyId, {
          competencia: competencia || null,
          das: { required: true, ok: false, state: "missing" },
          inss: { required: false, ok: true, state: "na" },
          irpj: { required: false, ok: true, state: "na" },
          csll: { required: false, ok: true, state: "na" },
          pisCofins: { required: false, ok: true, state: "na" },
          iss: { required: false, ok: true, state: "na" },
          ok: false,
        }),
      };
    },
    // Mesmo contrato da API: ausência da guia independe do faturamento.
    async markGuideVazio(portalClientId, tipo, competencia, motivo) {
      await delay();
      const motivoInformado = String(motivo || "").trim();
      mockVazios.set(chaveVazio(portalClientId, tipo, competencia), {
        vazioEm: new Date().toISOString(),
        vazioPor: "Usuario Mock",
        vazioMotivo: motivoInformado || null,
      });
      return { ok: true, status: "VAZIO", guideId: `mock-vazio-${portalClientId}-${tipo}` };
    },
    async undoGuideVazio(portalClientId, tipo, competencia) {
      await delay();
      const existia = mockVazios.delete(chaveVazio(portalClientId, tipo, competencia));
      return { ok: true, removed: existia ? 1 : 0 };
    },
    // A PRE-VERIFICACAO dos lancamentos.
    //
    // ⚠⚠ O MOCK PRECISA ACUSAR, senao o painel e INALCANCAVEL offline -- e este projeto ja foi
    // mordido QUATRO vezes por ramo que so existia contra o servidor real. Os achados abaixo sao
    // os REAIS medidos em producao em 24/08/2026, com os pares que o dono ditou e o balancete do
    // sistema de destino provou.
    //
    // ⚠ A REGRA NAO E COPIADA. Isto e uma RESPOSTA fixa, nao uma reimplementacao do motor:
    // reimplementa-la aqui daria duas regras que divergem, que e o defeito que o motor existe para
    // pegar. Quando o front mudar de pergunta, esta resposta fica velha -- e e assim que se descobre.
    async getVerificacaoLancamentos(companyId, competencia) {
      await delay();
      return {
        ok: true,
        competencia: competencia || null,
        resumo: { total: 12, ok: 4, viola: 6, conferir: 1, indeterminado: 1, suprimidos: 0 },
        porRegra: [
          {
            regraId: "F3.01", severidade: "ALERTA", n: 3,
            exemplos: [
              "IRPJ/CSLL incide sobre o lucro, não sobre a receita: debitando 5.1.1.01.0002 (-) CSLL — esperado despesa tributária (4.1.1.03.*).",
              "IRPJ/CSLL incide sobre o lucro, não sobre a receita: debitando 5.1.1.01.0001 (-) IRPJ — esperado despesa tributária (4.1.1.03.*).",
            ],
            lancamentos: ["ae-1", "ae-2", "ae-3"],
          },
          {
            regraId: "F3.02", severidade: "ALERTA", n: 2,
            exemplos: ["Provisão creditando 1.2.1.06.0003 CSLL — esperado a obrigação a recolher (2.1.1.05.*)."],
            lancamentos: ["ae-1", "ae-2"],
          },
          {
            regraId: "F9.02", severidade: "ALERTA", n: 1,
            exemplos: ["Está marcado como provisão, mas tem a forma de um pagamento (debita 2.1.1.05.0016 DAS - SIMPLES NACIONAL A RECOLHER e credita 1.1.1.01.0001 CAIXA - MATRIZ)."],
            lancamentos: ["ae-4"],
          },
          {
            // ⚠ SUGESTAO, nao ALERTA -- mover divida entre passivos e ato legitimo.
            regraId: "F9.03", severidade: "SUGESTAO", n: 1,
            exemplos: ["Move dívida entre passivos (2.1.1.05.0027 PARCELAMENTO SIMPLES A RECOLHER → 2.1.1.05.0016 DAS - SIMPLES NACIONAL A RECOLHER). Costuma ser inclusão em parcelamento — confira se é isso."],
            lancamentos: ["ae-5"],
          },
        ],
        porLancamento: [],
      };
    },
    async getGuiasPendentesContabilizacao() { return { itens: [] }; },
    async contabilizarGuiaPendente() { throw new Error("Nenhuma guia pendente de contabilização nesta demonstração."); },
    async getAvisosContabeis(companyId, opcoes) { return avisosMock(companyId, opcoes); },
    async retomarBaixaCliente(companyId, id) { return retomarMock(companyId, id); },
    async getConfirmacaoPagamentoCliente(companyId, id) { const r = avisosMock(companyId); const confirmacao = [...r.pagamentos, ...r.historico].find(p => p.id === id); if (!confirmacao) throw Error("Confirmação não encontrada."); return { ok: true, confirmacao }; },
    async getFechamentoContabil(companyId, competencia) {
      await delay();
      // O estado das buscas vem do MESMO estado que os mocks de busca escrevem — é isso que
      // permite exercitar offline a confirmação "já buscado em <data>" no segundo clique.
      const circular = estadoFechamentoMock(companyId, competencia) || getCircularRecord(companyId, competencia);
      if (circular) mockMonthlyCirculars.set(makeCircularKey(companyId, competencia), circular);
      const status = String(circular?.serproSyncStatus || "").toUpperCase();
      const lpEm = mockBuscasLp.get(`${companyId}|${competencia}`) || null;
      // ⚠ `fechado` sai do REGISTRO, não de um literal. Era `false` fixo: `fecharFechamentoContabil`
      // gravava em `mockMonthlyCirculars` e este GET seguia dizendo "aberto", então o selo de mês
      // fechado e o botão Reabrir eram inalcançáveis offline — exatamente os estados que o mock
      // existe para deixar conferir.
      const fechadoEm = circular?.fechadoContabilEm || null;
      // ⚠ O CHECK-LIST SAI DO REGISTRO, pelo mesmo motivo que o `fechado` saiu — e era o mesmo
      // defeito, um degrau adiante. Ele era um literal com dois itens pendentes ("de propósito, pra
      // dar pra ver o estado bloqueado"), e `setChecklistFechamento` não gravava nada: marcar as
      // caixas não mudava o retorno, `podeFechar` era `false` fixo, e **nenhum mês podia ser
      // fechado offline**. Tudo o que depende de competência FECHADA ficava inalcançável no mock —
      // inclusive o estorno em mês fechado (contra-lançamento) e a recusa `MES_CORRENTE_FECHADO`.
      // O estado bloqueado continua sendo o inicial: as duas caixas nascem desmarcadas.
      const checklist = {
        folhaProlabore: true, despesas: true, receitas: true, provisoes: false, pagamentos: false,
        ...(circular?.checklist || {}),
      };
      const correcao = avisosMock(companyId, { competencia }).correcoes[0] || null;
      const checklistAutomatico = correcao ? {} : checklistDosLancamentos((mockEntriesByCompany.get(companyId) || []).filter(e => e.competencia === competencia));
      for (const [chave, valor] of Object.entries(checklistAutomatico)) if (valor) checklist[chave] = true;
      const ROTULOS_CHECKLIST = {
        folhaProlabore: "Folha/Pró-labore lançados", despesas: "Despesas lançadas",
        receitas: "Receitas lançadas", provisoes: "Provisões lançadas", pagamentos: "Pagamentos lançados",
      };
      const checklistPendentes = Object.entries(checklist)
        .filter(([, ok]) => !ok)
        .map(([chave]) => ({ chave, label: ROTULOS_CHECKLIST[chave] || chave }));
      return {
        ok: true, competencia, versao: revisaoMock(companyId, competencia), correcao,
        fechado: Boolean(fechadoEm),
        fechadoEm,
        fechadoPor: circular?.fechadoContabilPor || null,
        fechadoPorNome: fechadoEm ? "Usuário Mock" : null,
        folhaProlaboreOk: true,
        checklist,
        checklistAutomatico,
        checklistPendentes,
        // Empresa já fechada não "pode fechar" — ela ESTÁ fechada (mesma regra do agregado real).
        podeFechar: !fechadoEm && checklistPendentes.length === 0,
        blockers: [],
        semFaturamento: circular?.semFaturamento === true,
        semFaturamentoEm: circular?.semFaturamentoEm || null,
        semFaturamentoConferencia: circular?.semFaturamentoConferencia || null,
        conferenciaAdn: mockConferenciaAdn(companyId, competencia),
        faturamentoEmit: mockFaturamentoDaCompetencia(companyId, competencia),
        // O detector: o razão ainda bate com a circular? Derivado, nunca coluna.
        divergenciasFonte: mockDivergenciasFonte(companyId, competencia),
        serpro: {
          // NOT_FOUND conta como buscado: a chamada saiu e foi cobrada do mesmo jeito.
          extrato: {
            buscado: status === "SUCCESS" || status === "NOT_FOUND",
            em: circular?.serproLastSyncAt || null,
            status: circular?.serproSyncStatus || null,
          },
          // No mock a integração é sempre "disponível": não há flag de servidor para consultar, e
          // desligar aqui esconderia a tela que se quer conferir offline.
          presumido: { buscado: Boolean(lpEm), em: lpEm, disponivel: true },
        },
      };
    },
    async setFolhaProlabore(_companyId, competencia, ok) {
      await delay();
      return { ok: true, competencia, folhaProlaboreOk: Boolean(ok) };
    },
    // A recusa é a regra que importa aqui, então o mock a aplica de verdade: com faturamento na
    // competência, devolve o mesmo 409 do backend. Um mock que aceitasse sempre esconderia
    // exatamente o caso que o campo existe para impedir.
    async setSemFaturamento(companyId, competencia, ok) {
      await delay();
      const fat = mockFaturamentoDaCompetencia(companyId, competencia);
      if (ok && fat > 0) {
        return {
          ok: false,
          error: "SEM_FATURAMENTO_COM_RECEITA",
          faturamento: fat,
          message: `A competência tem R$ ${fat.toLocaleString("pt-BR", { minimumFractionDigits: 2 })} em notas emitidas autorizadas. Não dá para marcar como sem faturamento.`,
        };
      }
      // A segunda recusa: divergência é PROVA de nota faltando, não falta de informação.
      const conf = mockConferenciaAdn(companyId, competencia).status;
      if (ok && conf === "divergente") {
        return {
          ok: false,
          error: "SEM_FATURAMENTO_CONFERENCIA_DIVERGENTE",
          faltantes: 1,
          message: "A conferência contra o ADN encontrou 1 nota(s) que o ADN tem e nós não. Resolva a divergência antes de afirmar que o mês não teve faturamento.",
        };
      }
      const conferencia = conf === "ok" ? "ok" : (conf ? "nao_conferivel" : "sem_conferencia");
      const chave = makeCircularKey(companyId, competencia);
      const atual = mockMonthlyCirculars.get(chave) || {
        id: `mock-circular-${companyId}-${competencia}`, portalClientId: companyId, competencia,
      };
      mockMonthlyCirculars.set(chave, {
        ...atual,
        semFaturamento: Boolean(ok),
        semFaturamentoEm: ok ? new Date().toISOString() : null,
        semFaturamentoConferencia: ok ? conferencia : null,
      });
      return { ok: true, competencia, semFaturamento: Boolean(ok), conferencia: ok ? conferencia : null };
    },
    async listParcelasPendentesBaixa(companyId) {
      const { mockPagamentosLocalizados, mockComposicoesDeclaradas } = estadoParcelamentoMock(companyId);
      await delay();
      // A fila é alimentada pelo que a busca localizou nesta sessão — mais a parcela que já nasce
      // paga na fixture (`mock-guia-pendente-baixa`), pra a fila não depender de ninguém clicar.
      const contratos = contratosParcelamentoMock(companyId);
      const parcelas = [...mockPagamentosLocalizados.entries()].map(([guideId, c], i) => ({
        parcelaId: `mock-parcela-${guideId}`,
        guideId,
        numeroParcela: contratos.flatMap(p => p.guides).find(g => g.id === guideId)?.numeroParcela ?? i + 1,
        competencia: c.competencia || "2026-07",
        valor: c.total ?? 1200,
        vencimento: null,
        parcelamentoId: c.parcelamentoId || "parc-ok",
        confirmadoEm: c.confirmadoEm || new Date().toISOString(),
        comprovante: c,
      }));
      // ⚠ A PARCELA COM GUIA E SEM COMPOSIÇÃO ENTRA NA FILA COMO QUALQUER OUTRA — e tem de entrar:
      // o que a distingue não é a fila, é o que acontece quando se clica em "Dar baixa". Ela sai da
      // fila quando a composição é declarada, que é a consequência visível do fluxo.
      if (!mockComposicoesDeclaradas.has(MOCK_PARCELA_SEM_COMPOSICAO.guideId)) {
        parcelas.push({ ...MOCK_PARCELA_SEM_COMPOSICAO });
      }
      return { ok: true, parcelas: parcelas.filter(p => contratos.some(c => c.id === p.parcelamentoId))
        .map(p => ({ ...p, parcelamentoLabel: contratos.find(c => c.id === p.parcelamentoId)?.label })) };
    },
    // ⚠ A RECUSA TAMBÉM É UM DESFECHO, e ela vem do servidor como `skipped` com um MOTIVO — não
    // como erro. Enquanto o mock só sabia responder `ok:true`, o painel de baixa só podia ser
    // conferido offline no caminho feliz, e é justamente a recusa que a tela precisa mostrar na
    // linha (antes ela saía num `window.alert` que some ao clicar OK). Os prefixos espelham o
    // `DESFECHO_BUSCA_MOCK`: cada guia da fixture exerce um caminho.
    // ⚠ `body` OPCIONAL — é a MESMA rota, com o dado que faltava. Sem ele, a baixa de sempre (a
    // composição vem do documento); com `composicaoDeclarada`, a decomposição que o contador leu no
    // DAS. Duas rotas seriam duas guardas de idempotência que não se enxergam.
    async lancarBaixaParcela(companyId, guideId, body = null) {
      const { mockPagamentosLocalizados, mockComposicoesDeclaradas, baixasComGuia } = estadoParcelamentoMock(companyId);
      await delay();
      const id = String(guideId || "");
      if (baixasComGuia.has(id)) return { ok: false, skipped: true, motivo: "ja_baixada" };
      const declarada = body?.composicaoDeclarada || null;
      const semComposicao = id === MOCK_PARCELA_SEM_COMPOSICAO.guideId || id.startsWith("mock-guia-semdoc");

      // ⚠ TODAS AS GUARDAS DA ROTA REAL PASSAM POR AQUI — inclusive as duas conferências, que são o
      // ato de consequência desta via. Um mock que aceitasse qualquer total deixaria a divergência
      // aparecer só em produção, no lançamento — e é justamente a soma que ninguém pode derivar por
      // subtração.
      if (declarada) {
        // A ordem PROVA → DECLARAÇÃO: onde o documento já responde, a declaração é recusada.
        if (!semComposicao) return { ok: false, skipped: true, motivo: "composicao_ja_existe" };
        if (mockComposicoesDeclaradas.has(id)) return { ok: false, skipped: true, motivo: "ja_baixada" };
        const principal = Number(declarada.principal);
        if (!Number.isFinite(principal) || principal <= 0) {
          return { ok: false, skipped: true, motivo: "principal_invalido" };
        }
        const juros = Number(declarada.juros ?? 0);
        const multa = Number(declarada.multa ?? 0);
        if (!Number.isFinite(juros) || !Number.isFinite(multa)) {
          return { ok: false, skipped: true, motivo: "acrescimo_invalido" };
        }
        if (juros < 0 || multa < 0) return { ok: false, skipped: true, motivo: "acrescimo_negativo" };
        const total = Math.round((principal + juros + multa) * 100) / 100;
        if (declarada.totalConferido == null || !Number.isFinite(Number(declarada.totalConferido))) {
          throw mockRecusa("CONFERENCIA_OBRIGATORIA", "Confirme o total da baixa (principal + juros + multa).");
        }
        if (Math.abs(Math.round(Number(declarada.totalConferido) * 100) / 100 - total) > 0.01) {
          throw mockRecusa(
            "CONFERENCIA_DIVERGENTE",
            `O total que o servidor calcula (R$ ${total.toFixed(2)}) não é o que foi conferido. `
            + "O servidor não deduz juros nem multa por subtração.",
          );
        }
        // ⚠ MÊS FECHADO BLOQUEIA A BAIXA, e a trava fica. Exercida offline por uma data em 2026-01,
        // que a fixture do fechamento contábil trata como competência fechada.
        if (String(body?.dataPagamento || "").startsWith("2026-01")) {
          throw mockRecusa("MES_FECHADO", "Mês 2026-01 fechado — reabra antes de baixar a parcela.");
        }
        mockComposicoesDeclaradas.set(id, { principal, juros, multa, total, dataPagamento: body?.dataPagamento || null });
        registrarBaixaDocumentalMock(companyId, id, { principal, total, dataPagamento: body?.dataPagamento });
        mockPagamentosLocalizados.delete(guideId);
        return {
          ok: true,
          resultado: {
            pagamentoId: "mock-baixa-parcela-declarada",
            lancamentos: 1 + (juros > 0 ? 1 : 0) + (multa > 0 ? 1 : 0) + 1,
            composicaoDeclarada: { principal, juros, multa, total },
          },
        };
      }

      const RECUSAS = [
        ["mock-guia-naolocalizado", "comprovante_nao_e_parcela"],
        ["mock-guia-cooldown", "provisao_inexistente"],
        ["mock-guia-baixada", "ja_baixada"],
        ["mock-guia-semdoc", "sem_composicao"],
        // ⚠ O CASO DO DONO: guia PAGA, por upload, sem composição nenhuma. Sem esta linha o mock
        // nunca chegava ao `sem_composicao` a partir de uma parcela que está NA FILA — e é essa
        // combinação (fila + recusa + saída) que a tela nova precisa exercer offline.
        [MOCK_PARCELA_SEM_COMPOSICAO.guideId, "sem_composicao"],
      ];
      const motivo = (RECUSAS.find(([prefixo]) => id.startsWith(prefixo)) || [])[1];
      if (motivo) return { ok: false, skipped: true, motivo };
      const comprovante = mockPagamentosLocalizados.get(guideId);
      if (!comprovante) return { ok: false, skipped: true, motivo: "comprovante_nao_e_parcela" };
      registrarBaixaDocumentalMock(companyId, id, comprovante);
      mockPagamentosLocalizados.delete(guideId);
      return { ok: true, resultado: { pagamentoId: "mock-baixa-parcela" } };
    },

    // ── A OUTRA FILA: prestação SEM GUIA, vencida e sem baixa ────────────────────────────────────
    // ⚠ Ela responde OUTRA pergunta. Acima, o SERPRO já disse que a guia foi paga e falta lançar;
    // aqui não há documento nenhum (débito automático), e quem afirma que o dinheiro saiu é o
    // contador. Por isso a resposta traz o CONTRATO junto de cada linha: sem isso o front faria uma
    // chamada por prestação, e são até 60 por acordo.
    // ⚠ `foraDaFila` VIAJA SEMPRE, inclusive vazio — é ele que faz a fila vazia parar de ser muda.
    async listParcelasSemGuiaPendentes(companyId) {

      await delay();
      return { ok: true, parcelas: construirFilaSemGuiaMock(companyId), foraDaFila: construirForaDaFilaMock(companyId) };
    },

    // ⚠ TODAS AS GUARDAS DA ROTA REAL PASSAM POR AQUI — inclusive a conferência do total, que é o
    // ato de consequência desta via: o servidor recalcula `principal + juros + multa` e RECUSA se
    // não bater com o que a tela conferiu. Ele não deriva o acréscimo por subtração, e o mock
    // também não: um mock que aceitasse qualquer total deixaria a divergência aparecer só em
    // produção, no lançamento.
    async lancarBaixaManualParcela(companyId, parcelaId, body = {}) {
      const { mockBaixasManuais } = estadoParcelamentoMock(companyId);
      await delay();
      const id = String(parcelaId || "");

      if (mockBaixasManuais.has(id)) {
        throw mockRecusa("parcela_ja_baixada", "Esta prestação já foi baixada.", {
          payload: { ok: false, skipped: true, motivo: "parcela_ja_baixada" },
        });
      }
      const linha = construirFilaSemGuiaMock(companyId).find((l) => l.parcelaId === id);
      if (!linha) {
        throw mockRecusa("parcela_not_found", "Prestação não encontrada.", {
          payload: { ok: false, skipped: true, motivo: "parcela_not_found" },
        });
      }
      const recusa = RECUSAS_BAIXA_MANUAL_MOCK[id];
      if (recusa) {
        throw mockRecusa(recusa, `O servidor recusou: ${recusa}.`, {
          payload: { ok: false, skipped: true, motivo: recusa },
        });
      }

      const principal = Number(linha.valorPrevisto);
      if (!Number.isFinite(principal) || principal <= 0) {
        throw mockRecusa("sem_valor_previsto", "A prestação não tem valor previsto no contrato.", {
          payload: { ok: false, skipped: true, motivo: "sem_valor_previsto" },
        });
      }
      const juros = Number(body.valorJuros || 0);
      const multa = Number(body.valorMulta || 0);
      if (juros < 0 || multa < 0) {
        throw mockRecusa("acrescimo_negativo", "Juros e multa não podem ser negativos.", {
          payload: { ok: false, skipped: true, motivo: "acrescimo_negativo" },
        });
      }
      const total = Math.round((principal + juros + multa + Number.EPSILON) * 100) / 100;
      if (body.totalConferido == null || !Number.isFinite(Number(body.totalConferido))) {
        throw mockRecusa("CONFERENCIA_OBRIGATORIA", "Confirme o total da baixa (principal + juros + multa).");
      }
      if (Math.abs(Number(body.totalConferido) - total) > 0.01) {
        throw mockRecusa(
          "CONFERENCIA_DIVERGENTE",
          `O total que o servidor calcula (R$ ${total.toFixed(2)}) não é o que foi conferido `
          + `(R$ ${Number(body.totalConferido).toFixed(2)}). Confira de novo.`,
        );
      }

      // ⚠ MÊS FECHADO pela competência da DATA DO PAGAMENTO — e o mock lê o MESMO
      // `mockMonthlyCirculars` que o cadeado da aba Lançamentos escreve. Fechar o mês pela tela é o
      // que faz este caminho aparecer, exatamente como em produção.
      const data = body.dataPagamento ? new Date(`${body.dataPagamento}T12:00:00`) : new Date();
      const competencia = competenciaDoVencimentoMock(data.toISOString());
      if (getCircularRecord(companyId, competencia)?.fechadoContabilEm) {
        throw mockRecusa("MES_FECHADO", `Mês ${competencia} fechado — reabra antes de baixar a parcela.`);
      }

      acompanhamentoMock.registrarBaixaAcompanhamento(companyId, id);
      mockBaixasManuais.set(id, { declaradaEm: new Date().toISOString(), dataPagamento: body.dataPagamento, competencia, principal, juros, multa, total });
      return {
        ok: true,
        resultado: {
          pagamentoId: `mock-baixa-manual-${id}`,
          origemBaixa: "MANUAL", competencia, principal, juros, multa, total,
        },
      };
    },
    /**
     * O valor CONTRATADO da prestação — e ele NÃO é o valor pago.
     *
     * ⚠ TODAS AS GUARDAS DA ROTA REAL ESTÃO AQUI, inclusive a conferência do "era". Alterar o
     * contrato é ato de consequência: o servidor confere o valor anterior que a tela mostrou e
     * recusa (409 `CONFERENCIA_DIVERGENTE`) se ele tiver mudado no meio. Um mock que aceitasse
     * qualquer coisa deixaria a recusa aparecer só em produção — e ela é a que protege o contador
     * de reescrever um contrato a partir de um "antes" que ele nunca viu.
     */
    async corrigirValorPrevistoParcela(companyId, parcelaId, body = {}) {
      const { mockBaixasManuais, mockValoresPrevistosCorrigidos } = estadoParcelamentoMock(companyId);
      await delay();
      const id = String(parcelaId || "");

      if (mockBaixasManuais.has(id)) {
        throw mockRecusa(
          "parcela_ja_baixada",
          "Esta prestação já foi baixada, e o lançamento foi gravado com o valor antigo. Estorne a baixa antes.",
          { payload: { ok: false, skipped: true, motivo: "parcela_ja_baixada" } },
        );
      }
      const linha = construirFilaSemGuiaMock(companyId).find((l) => l.parcelaId === id);
      if (!linha) {
        throw mockRecusa("parcela_not_found", "Prestação não encontrada.", {
          payload: { ok: false, skipped: true, motivo: "parcela_not_found" },
        });
      }
      const novo = Math.round((Number(body.valorPrevisto) + Number.EPSILON) * 100) / 100;
      if (!Number.isFinite(novo) || novo <= 0) {
        throw mockRecusa("valor_invalido", "O valor contratado da prestação tem de ser maior que zero.", {
          payload: { ok: false, skipped: true, motivo: "valor_invalido" },
        });
      }
      const anterior = linha.valorPrevisto ?? null;
      const conferido = body.valorAnteriorConferido == null ? null : Number(body.valorAnteriorConferido);
      const bate = anterior == null ? conferido == null : (conferido != null && Math.abs(conferido - anterior) <= 0.01);
      if (!bate) {
        throw mockRecusa(
          "CONFERENCIA_DIVERGENTE",
          `O valor atual desta prestação no contrato é ${anterior == null ? "ausente" : `R$ ${anterior.toFixed(2)}`}, `
          + `e a tela conferiu ${conferido == null ? "ausente" : `R$ ${conferido.toFixed(2)}`}. Recarregue a fila.`,
        );
      }

      mockValoresPrevistosCorrigidos.set(id, novo);

      // A CONFERÊNCIA DO PASSIVO, calculada de verdade — a soma das prestações que ainda vão
      // amortizar × o principal que a adesão provisionou. ⚠ INFORMATIVA, nunca bloqueio: o número
      // certo sai do contrato, não deste código. Prestação `HISTORICO` fica de fora (não gera
      // lançamento nenhum), igual ao backend.
      const contrato = contratosParcelamentoMock(companyId)
        .find((p) => p.id === linha.parcelamentoId) || null;
      const amortizaveis = (contrato?.parcelasContratadas || []).filter((c) => c.origemBaixa !== "HISTORICO");
      const somaPrestacoes = Math.round(amortizaveis.reduce((s, c) => {
        const v = mockValoresPrevistosCorrigidos.has(c.id)
          ? mockValoresPrevistosCorrigidos.get(c.id)
          : Number(c.valorPrevisto || 0);
        return s + (Number.isFinite(v) ? v : 0);
      }, 0) * 100) / 100;
      const principalProvisionado = contrato?.principalTotal != null ? Number(contrato.principalTotal) : null;

      return {
        ok: true,
        resultado: {
          parcelaId: id,
          numeroParcela: linha.numeroParcela,
          competencia: linha.competencia,
          valorAnterior: anterior,
          valorPrevisto: novo,
          semMudanca: anterior != null && Math.abs(anterior - novo) <= 0.01,
          conferencia: {
            prestacoesAmortizaveis: amortizaveis.length,
            prestacoesHistoricas: (contrato?.parcelasContratadas || []).length - amortizaveis.length,
            somaPrestacoes,
            principalProvisionado,
            diferenca: principalProvisionado != null
              ? Math.round((somaPrestacoes - principalProvisionado) * 100) / 100
              : null,
          },
        },
      };
    },
    // ⚠ Mesmo shape do real (`POST /firm/guides/:id/buscar-pagamento`), INCLUSIVE nas recusas —
    // ver `DESFECHO_BUSCA_MOCK` acima para o porquê de cada caminho existir aqui.
    async buscarPagamentoGuia(guideId, { companyId } = {}) {
      const { mockPagamentosLocalizados } = estadoParcelamentoMock(companyId);
      await delay();
      const id = String(guideId || "");
      const caso = (DESFECHO_BUSCA_MOCK.find(([prefixo]) => id.startsWith(prefixo)) || [])[1]
        || { encontrado: true };

      if (caso.falha) {
        // O `realApi` sobe `code`/`status` junto da mensagem; o mock faz igual, senão a tela
        // distinguiria as recusas em produção e não no mock — o oposto do que serve.
        const err = new Error(caso.falha.message);
        err.code = caso.falha.code;
        err.status = caso.falha.status;
        err.payload = { ok: false, error: caso.falha.code, reason: caso.falha.message };
        throw err;
      }
      if (!caso.encontrado) {
        return { ok: true, encontrado: false, motivo: caso.motivo };
      }
      const comprovante = {
        dataArrecadacao: "13/07/2026", principal: 178.31, juros: 12.94, multa: 1.78,
        total: 193.03, meioPagamento: "PIX", confiavel: true,
      };
      mockPagamentosLocalizados.set(id, { ...comprovante, competencia: "2026-07" });
      return { ok: true, encontrado: true, comprovante };
    },
    async setChecklistFechamento(companyId, competencia, item, ok, versao) {
      await delay();
      if (avisosMock(companyId, { competencia }).correcoes.length && versao !== revisaoMock(companyId, competencia)) throw Error("A revisão mudou. Atualize a conferência.");
      // ⚠ GRAVA. Era um retorno de sucesso que não escrevia nada: a caixa marcava na tela, o
      // próximo GET devolvia o literal de novo, e o cadeado nunca destravava.
      const chave = makeCircularKey(companyId, competencia);
      const atual = mockMonthlyCirculars.get(chave)
        || { id: `mock-circular-${companyId}-${competencia}`, portalClientId: companyId, competencia };
      mockMonthlyCirculars.set(chave, {
        ...atual,
        checklist: { ...(atual.checklist || {}), [item]: Boolean(ok) },
      });
      salvarFechamentoMock(companyId, competencia, mockMonthlyCirculars.get(chave));
      return { ok: true, competencia, item, valor: Boolean(ok), versao: revisaoMock(companyId, competencia) };
    },
    // Fechar/reabrir GRAVAM na circular do mock. Sem isso o fechamento em lote "dava certo" e a
    // barra "Prontas para fechar" continuava com o mesmo número — ou seja, o único efeito
    // observável da funcionalidade era invisível offline.
    async fecharFechamentoContabil(companyId, competencia, { versao } = {}) {
      await delay();
      const chave = makeCircularKey(companyId, competencia);
      const atual = mockMonthlyCirculars.get(chave) || { id: `mock-circular-${companyId}-${competencia}`, portalClientId: companyId, competencia };
      conferirMock(companyId, competencia, versao, { circular: atual, entries: (mockEntriesByCompany.get(companyId) || []).filter(e => e.competencia === competencia) });
      mockMonthlyCirculars.set(chave, { ...atual, fechadoContabilEm: new Date().toISOString(), fechadoContabilPor: "Usuario Mock" });
      salvarFechamentoMock(companyId, competencia, mockMonthlyCirculars.get(chave));
      return { ok: true, competencia, fechado: true };
    },
    async reabrirFechamentoContabil(companyId, competencia, dados = {}) {
      await delay();
      const chave = makeCircularKey(companyId, competencia);
      const atual = mockMonthlyCirculars.get(chave);
      if (!atual?.fechadoContabilEm) throw Error("O mês não está fechado.");
      const correcao = corrigirMock(companyId, competencia, dados, { circular: atual, entries: (mockEntriesByCompany.get(companyId) || []).filter(e => e.competencia === competencia) });
      mockMonthlyCirculars.set(chave, { ...atual, fechadoContabilEm: null, fechadoContabilPor: null, checklist: { folhaProlabore: false, despesas: false, receitas: false, provisoes: false, pagamentos: false } });
      salvarFechamentoMock(companyId, competencia, mockMonthlyCirculars.get(chave));
      return { ok: true, competencia, fechado: false, correcao, versao: revisaoMock(companyId, competencia) };
    },
    async getGuideSettings() {
      await delay();
      return { ...mockGuideSettings };
    },
    async updateGuideSettings() {
      await delay();
      return { ok: true, settings: { ...mockGuideSettings } };
    },
    async getSerproSettings() {
      await delay();
      return {
        ...mockSerproSettings,
        certificate: { ...mockSerproSettings.certificate },
        source: { ...mockSerproSettings.source },
      };
    },
    async getSerproStatus() {
      await delay();
      return {
        ok: true,
        workerEnabled: true,
        lastRun: mockSerproLastRun,
        routines: mockExecucoesRotinas(),
      };
    },
    async updateSerproSettings(input) {
      await delay();
      mockSerproSettings.enabled = Boolean(input?.enabled);
      mockSerproSettings.environment = String(input?.environment || mockSerproSettings.environment);
      mockSerproSettings.authUrl = String(input?.authUrl || "");
      mockSerproSettings.baseUrl = String(input?.baseUrl || "");
      mockSerproSettings.consumerKey = String(input?.consumerKey || "");
      mockSerproSettings.scope = String(input?.scope || "");
      mockSerproSettings.timeoutMs = Number(input?.timeoutMs || 30000);
      mockSerproSettings.fetchCron = String(input?.fetchCron || mockSerproSettings.fetchCron);
      if (String(input?.consumerSecret || "").trim()) {
        mockSerproSettings.consumerSecretConfigured = true;
      }
      return { ok: true, settings: await this.getSerproSettings() };
    },
    async uploadSerproCertificate({ file, password }) {
      await delay();
      if (!file || !password) throw new Error("pfx_required");
      mockSerproSettings.certificate = {
        hasCertificate: true,
        originalName: String(file.name || "certificado.pfx"),
        uploadedAt: new Date().toISOString(),
        expiresAt: null,
        passwordConfigured: true,
      };
      return { ok: true, settings: { certificate: { ...mockSerproSettings.certificate } } };
    },
    async deleteSerproCertificate() {
      await delay();
      mockSerproSettings.certificate = {
        hasCertificate: false,
        originalName: null,
        uploadedAt: null,
        expiresAt: null,
        passwordConfigured: false,
      };
      return { ok: true, deletedFile: true, settings: { certificate: { ...mockSerproSettings.certificate } } };
    },
    async getSerproCompanyProcuration(companyId) {
      await delay();
      return {
        ok: true,
        result:
          mockSerproProcurationByCompany.get(String(companyId)) || {
            companyId: String(companyId),
            status: "DESCONHECIDA",
            validUntil: null,
            systems: [],
            checkedAt: null,
            payload: null,
          },
      };
    },
    async checkSerproCompanyProcuration(companyId) {
      await delay();
      const result = {
        company: mockCompanies.find((item) => item.companyId === companyId) || null,
        procuradorCnpj: "12345678000199",
        status: faker.helpers.arrayElement(["ATIVA", "ATIVA", "AUSENTE"]),
        validUntil: faker.date.soon({ days: 180 }).toISOString(),
        systems: ["PGDASD", "PROCURACOES", "DCTFWEB"],
        checkedAt: new Date().toISOString(),
      };
      mockSerproProcurationByCompany.set(String(companyId), { ...result, companyId: String(companyId) });
      return { ok: true, result };
    },
    async captureSerproPgdasd(companyId, input = {}) {
      await delay();
      const company = mockCompanies.find((item) => item.companyId === companyId);
      if (!company) throw new Error("PORTAL_COMPANY_NOT_FOUND");
      const serviceId = String(input?.serviceId || "GERARDAS12").trim() || "GERARDAS12";
      const guide = {
        guideId: faker.string.uuid(),
        companyId,
        competencia: String(input.competencia || "2026-04"),
        tipo: "SIMPLES",
        valor: Number(faker.finance.amount({ min: 300, max: 5000, dec: 2 })),
        vencimento: faker.date.soon({ days: 20 }).toISOString(),
        status: "PROCESSED",
        emailStatus: "PENDING",
        paymentStatus: "OPEN",
        paymentStatusSource: "SERPRO",
        paymentConfirmedAt: null,
        serproLastCheckedAt: new Date().toISOString(),
        serproLastCheckResult: "FOUND",
        serproService: serviceId,
        canConfirmPayment: true,
        canRecalculate: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const current = mockGuidesByCompany.get(companyId) || [];
      current.unshift({
        id: guide.guideId,
        portalClientId: companyId,
        tipo: guide.tipo,
        competencia: guide.competencia,
        valor: guide.valor,
        vencimento: guide.vencimento,
        status: guide.status,
        emailStatus: guide.emailStatus,
        paymentStatus: guide.paymentStatus,
        paymentStatusSource: guide.paymentStatusSource,
        paymentConfirmedAt: guide.paymentConfirmedAt,
        serproLastCheckedAt: guide.serproLastCheckedAt,
        serproLastCheckResult: guide.serproLastCheckResult,
        serproService: guide.serproService,
        canConfirmPayment: guide.canConfirmPayment,
        canRecalculate: guide.canRecalculate,
      });
      mockGuidesByCompany.set(companyId, current);
      mockSerproLastRun = {
        key: `serpro_pgdasd_log:${Date.now()}`,
        updatedAt: new Date().toISOString(),
        value: {
          worker: "serpro_pgdasd",
          createdAt: new Date().toISOString(),
          competencia: guide.competencia,
          summary: {
            totalCompanies: 1,
            captured: 1,
            failed: 0,
            skippedByProcuration: 0,
            durationMs: 850,
          },
        },
      };
      return {
        ok: true,
        result: {
          company: { id: companyId, razao: company.razao, cnpj: company.cnpj },
          guide,
          integration: {
            sistema: "PGDASD",
            servico: serviceId,
            contratanteCnpj: "12345678000199",
            numeroDocumento: faker.string.numeric(14),
          },
        },
      };
    },
    async captureSerproLp(companyId, input = {}) {
      await delay(500);
      const company = mockCompanies.find((item) => item.companyId === companyId);
      if (!company) throw new Error("PORTAL_COMPANY_NOT_FOUND");
      const competencia = String(input.competencia || "2026-06");

      // A composição varia por mês DE PROPÓSITO: no Lucro Presumido o IRPJ e a CSLL são
      // trimestrais, então há competência com DARF só de PIS/COFINS. Um mock que devolvesse
      // sempre os quatro esconderia justamente esse caso — e é ele que prova que o rótulo da
      // guia lista os impostos REAIS dela, em vez de um texto fixo.
      //
      // ⚠ Isto é forma de mock, não regra fiscal: no caminho real quem decide o que entra na guia
      // é a declaração que o SERPRO devolve, nunca este `if`.
      const mesFechaTrimestre = [3, 6, 9, 12].includes(Number(competencia.slice(5, 7)));
      const debitos = [
        { codigoReceita: "8109", tributo: "PIS", descricao: "PIS/PASEP" },
        { codigoReceita: "2172", tributo: "COFINS", descricao: "COFINS" },
        ...(mesFechaTrimestre ? [
          { codigoReceita: "2089", tributo: "IRPJ", descricao: "IRPJ" },
          { codigoReceita: "2372", tributo: "CSLL", descricao: "CSLL" },
        ] : []),
      ].map((t) => {
        const v = Number(faker.finance.amount({ min: 120, max: 9000, dec: 2 }));
        return { ...t, debitoApurado: v, saldoAPagar: v };
      });
      const principal = Number(debitos.reduce((s, d) => s + d.debitoApurado, 0).toFixed(2));

      const chave = makeCircularKey(companyId, competencia);
      const circular = {
        ...(mockMonthlyCirculars.get(chave) || {
          id: `mock-circular-${companyId}-${competencia}`,
          portalClientId: companyId,
          competencia,
          createdAt: new Date().toISOString(),
        }),
        acrescimos: Object.fromEntries(
          debitos.map((d) => [d.tributo, { principal: d.debitoApurado, juros: 0, multa: 0 }]),
        ),
        updatedAt: new Date().toISOString(),
      };
      mockMonthlyCirculars.set(chave, circular);
      synthesizeLpEntries(companyId, competencia, debitos);
      mockBuscasLp.set(`${companyId}|${competencia}`, new Date().toISOString());

      // UMA guia consolidada `tipo:"OUTRA"` — o DARF do LP não se divide. Quem separa os tributos
      // é a `composicao`, e é dela que a tabela tira o rótulo ("PIS · COFINS") em vez de "OUTRA".
      // Sem criar a guia aqui, esse rótulo não era verificável no mock.
      const guias = mockGuidesByCompany.get(companyId) || [];
      const sourceFileId = `serpro:dctfweb:lp:${String(company.cnpj).replace(/\D/g, "")}:${competencia}`;
      const guiaLp = {
        id: `mock-guia-lp-${companyId}-${competencia}`,
        portalClientId: companyId,
        sourceFileId,
        tipo: "OUTRA",
        competencia,
        valor: principal,
        valorOriginal: principal,
        vencimento: new Date(Date.UTC(Number(competencia.slice(0, 4)), Number(competencia.slice(5, 7)), 20)).toISOString(),
        status: "PROCESSED",
        emailStatus: "PENDING",
        paymentStatus: "OPEN",
        paymentStatusSource: "SERPRO",
        paymentConfirmedAt: null,
        serproService: "CONSDECCOMPLETA33",
        canConfirmPayment: true,
        canRecalculate: false,
        extracted: {
          composicao: debitos.map((d) => ({
            codigo: d.codigoReceita,
            tributo: d.tributo,
            total: d.debitoApurado,
            denominacao: d.descricao,
          })),
        },
      };
      const iGuia = guias.findIndex((g) => g.sourceFileId === sourceFileId);
      if (iGuia >= 0) guias[iGuia] = guiaLp; else guias.push(guiaLp);
      mockGuidesByCompany.set(companyId, guias);

      return {
        ok: true,
        result: {
          cabecalho: { cnpj: company.cnpj, competencia, numeroRecibo: faker.string.numeric(17) },
          debitos,
          totais: { debitoApurado: principal, saldoAPagar: principal, porTributo: circular.acrescimos },
          provisao: { ok: true, guideId: `mock-guia-lp-${companyId}-${competencia}` },
        },
      };
    },
    async syncSerproInss(companyId, input = {}) {
      await delay();
      const company = mockCompanies.find((item) => item.companyId === companyId);
      if (!company) throw new Error("PORTAL_COMPANY_NOT_FOUND");
      const competencia = String(input.competencia || "2026-04");
      if (input.atualizar === true) {
        const guias = (mockGuidesByCompany.get(companyId) || []).filter((g) =>
          g.competencia === competencia && g.tipo === "INSS" && !g.parcelamentoId);
        if (guias.length !== 1) throw new Error(guias.length ? "INSS_GUIA_AMBIGUA" : "INSS_GUIA_NAO_ENCONTRADA");
        const guia = guias[0];
        const valorAnterior = Number(guia.valorRecalculado ?? guia.valor);
        guia.valor = Math.round(valorAnterior * 1.05 * 100) / 100;
        guia.valorRecalculado = guia.valor;
        guia.vencimento = new Date(Date.now() + 10 * 86400000).toISOString();
        registrarRecalculoGuiaMock(guia, valorAnterior, "INSS");
        Object.assign(guia, { paymentStatus: "OPEN", paymentConfirmedAt: null, emailStatus: "PENDING", canRecalculate: false });
        Object.assign(guia, recalculoDoMock(guia));
        return { ok: true, result: {
          company: { id: companyId, razao: company.razao, cnpj: company.cnpj },
          circular: getCircularRecord(companyId, competencia),
          accounting: { ok: true, generatedEntries: [] },
          guide: { ...guia, guideId: guia.id, companyId },
          inss: { status: "EMITTED", competencia, inssTotal: guia.valor, inssVencimento: guia.vencimento },
        } };
      }
      const inssTotal = Number(faker.finance.amount({ min: 180, max: 12000, dec: 2 }));
      const inssVencimento = faker.date.soon({ days: 20 }).toISOString();
      const circular = {
        id: `mock-circular-${companyId}-${competencia}`,
        portalClientId: companyId,
        competencia,
        receitaBruta: 0,
        receitaServicos: 0,
        receitaVendas: 0,
        dasTotal: 0,
        inssTotal,
        inssVencimento,
        inssPdfFileId: `mock-inss-${companyId}-${competencia}.pdf`,
        inssPdfUrl: `file:///mock/${companyId}/${competencia}.pdf`,
        inssStatus: "EMITTED",
        metadata: {
          integrationSource: "SERPRO_DCTFWEB",
          sistema: "DCTFWEB",
          servico: "GERARGUIA31",
          rawPayload: { inssTotal, inssVencimento },
        },
        hasAccountingDivergence: false,
        accountingDivergenceMessage: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      mockMonthlyCirculars.set(makeCircularKey(companyId, competencia), circular);
      synthesizeCircularEntries(companyId, circular);
      return {
        ok: true,
        result: {
          company: { id: companyId, razao: company.razao, cnpj: company.cnpj },
          circular,
          accounting: { ok: true, generatedEntries: [] },
          inss: { status: "EMITTED", competencia, inssTotal, inssVencimento, pdfFileId: circular.inssPdfFileId, pdfUrl: circular.inssPdfUrl },
        },
      };
    },
    async captureSerproParcelamento(companyId) {
      await delay();
      const company = mockCompanies.find((item) => item.companyId === companyId);
      if (!company) throw new Error("PORTAL_COMPANY_NOT_FOUND");
      return { ok: true, parcelamentos: [], skipped: "sem_parcelamento_ativo" };
    },
    // Q40 stubs
    async confirmarPagamentoSerpro(companyId) {
      await delay();
      const company = mockCompanies.find((item) => item.companyId === companyId);
      if (!company) throw new Error("PORTAL_COMPANY_NOT_FOUND");
      return { ok: true, result: { total: 0, paid: 0, open: 0, errors: 0, results: [] } };
    },
    async getSitfis(companyId) {
      await delay();
      const company = mockCompanies.find((item) => item.companyId === companyId);
      if (!company) throw new Error("PORTAL_COMPANY_NOT_FOUND");
      return { ok: true, processando: false, situacao: "REGULAR", protocolo: null, relatorioPdfFileId: null, relatorioTexto: null, verificadoTrial: false };
    },
    async getStoredSitfis(companyId) {
      await delay();
      const company = mockCompanies.find((item) => item.companyId === companyId);
      if (!company) throw new Error("PORTAL_COMPANY_NOT_FOUND");
      return {
        ok: true,
        status: {
          situacao: "COM_PENDENCIA",
          checkedAt: new Date().toISOString(),
          // Relatório interpretado — o mesmo formato que o backend devolve (parseSitfisRelatorio).
          // Com um órgão COM pendência, um SEM, e um TERCEIRO que o parser não conseguiu ler:
          // esse último é o caso que a tabela precisa continuar mostrando em vez de esconder.
          // Espelha o formato REAL do parser (conferido contra a ATIM em produção): um bloco por
          // assunto, cada um com suas próprias colunas. Inclui de propósito um bloco ILEGÍVEL —
          // é o caso que precisa continuar visível em vez de sumir.
          relatorio: {
            emitidoEm: "29/07/2026 14:54:45",
            contribuinte: { cnpj: "52.682.158", nome: "EMPRESA MOCK" },
            diagnosticos: [
              {
                orgao: "Receita Federal", chave: "RFB", semPendencia: false,
                blocos: [
                  {
                    titulo: "Pendência - Parcelamento (PARCSN/PARCMEI)",
                    descricao: ["SIMPLES NACIONAL - EM PARCELAMENTO"],
                    colunas: ["Parcelas em atraso"],
                    registros: [{ "Parcelas em atraso": "4" }],
                    anotacoes: [], naoInterpretado: [],
                  },
                  {
                    titulo: "Pendência - Débito (SIEF)",
                    descricao: [],
                    colunas: ["Receita", "PA/Exerc.", "Dt. Vcto", "Vl. Original", "Sdo. Devedor", "Multa", "Juros", "Sdo. Dev. Cons.", "Situação"],
                    registros: [
                      { "Receita": "4406-01 - MAED - PGDAS-D", "PA/Exerc.": "23/02/2026", "Dt. Vcto": "25/03/2026", "Vl. Original": "50,00", "Sdo. Devedor": "50,00", "Multa": "0,00", "Juros": "2,14", "Sdo. Dev. Cons.": "52,14", "Situação": "DEVEDOR" },
                      { "Receita": "1099-01 - CP-SEGUR.", "PA/Exerc.": "02/2026", "Dt. Vcto": "20/03/2026", "Vl. Original": "178,31", "Sdo. Devedor": "178,31", "Multa": "35,66", "Juros": "7,63", "Sdo. Dev. Cons.": "221,60", "Situação": "DEVEDOR" },
                      { "Receita": "SIMPLES NAC.", "PA/Exerc.": "12/2025", "Dt. Vcto": "21/01/2026", "Vl. Original": "2.382,50", "Sdo. Devedor": "2.382,50", "Multa": "476,50", "Juros": "154,62", "Sdo. Dev. Cons.": "3.013,62", "Situação": "DEVEDOR" },
                    ],
                    anotacoes: ["52682158202601001"], naoInterpretado: [],
                  },
                  {
                    // ⚠ O CASO DO LUCRO PRESUMIDO — que o mock não cobria.
                    // Só havia códigos do Simples aqui (4406, 1099, "SIMPLES NAC."), todos curtos.
                    // No Presumido a coluna "Receita" traz a DENOMINAÇÃO inteira do código, e são
                    // strings de ~40 caracteres: é com elas que a tabela de 9 colunas fica ilegível.
                    // As de PIS e COFINS abaixo são as REAIS, conferidas contra o relatório da
                    // DCTFWeb do dono (ver `classificacaoTributoDarf.test.js`); as de IRPJ e CSLL
                    // ficam só com código e tributo, porque a denominação exata não está confirmada
                    // por fonte oficial e o mock não é lugar de inventar rótulo fiscal.
                    titulo: "Pendência - Débito (SIEF) — Lucro Presumido",
                    descricao: [],
                    colunas: ["Receita", "PA/Exerc.", "Dt. Vcto", "Vl. Original", "Sdo. Devedor", "Multa", "Juros", "Sdo. Dev. Cons.", "Situação"],
                    registros: [
                      { "Receita": "2089-01 IRPJ", "PA/Exerc.": "1º TRI/2026", "Dt. Vcto": "30/04/2026", "Vl. Original": "12.480,00", "Sdo. Devedor": "12.480,00", "Multa": "2.496,00", "Juros": "534,72", "Sdo. Dev. Cons.": "15.510,72", "Situação": "DEVEDOR" },
                      { "Receita": "2372-01 CSLL", "PA/Exerc.": "1º TRI/2026", "Dt. Vcto": "30/04/2026", "Vl. Original": "7.488,00", "Sdo. Devedor": "7.488,00", "Multa": "1.497,60", "Juros": "320,83", "Sdo. Dev. Cons.": "9.306,43", "Situação": "DEVEDOR" },
                      { "Receita": "8109-02 PIS - FATURAMENTO - PJ EM GERAL", "PA/Exerc.": "03/2026", "Dt. Vcto": "25/04/2026", "Vl. Original": "1.352,90", "Sdo. Devedor": "1.352,90", "Multa": "270,58", "Juros": "57,96", "Sdo. Dev. Cons.": "1.681,44", "Situação": "DEVEDOR" },
                      { "Receita": "2172-01 COFINS - FATURAMENTO/PJ EM GERAL", "PA/Exerc.": "03/2026", "Dt. Vcto": "25/04/2026", "Vl. Original": "6.240,00", "Sdo. Devedor": "6.240,00", "Multa": "1.248,00", "Juros": "267,36", "Sdo. Dev. Cons.": "7.755,36", "Situação": "DEVEDOR" },
                    ],
                    anotacoes: [], naoInterpretado: [],
                  },
                  {
                    titulo: "Pendência - Processo Fiscal (SIEF)",
                    descricao: [], colunas: ["Processo", "Situação", "Localização"],
                    registros: [{ "Processo": "10642.032.115/2026-17", "Situação": "DEVEDOR", "Localização": "SETOR PROC ELETRONICO REFIS-DRFRJ2-RJ" }],
                    anotacoes: [], naoInterpretado: [],
                  },
                  {
                    // ⚠ O BLOCO DO PARCELAMENTO (SIEFPAR) VIRA TABELA desde 17/08/2026 (decisão do
                    // dono). Ele não tem cabeçalho-e-dados: é rótulo/valor intercalado, e o parser
                    // o lê por PARES (`montarTabelaDePares`). Este mock reproduz a saída de lá.
                    // ⚠ "Parcelamento Simplificado" vem SOLTA no relatório, sem rótulo: não virou
                    // coluna (inventar o rótulo é proibido) e não sumiu — sai em `naoInterpretado`.
                    // ⚠ O número do parcelamento é FABRICADO (formato e comprimento reais).
                    titulo: "Pendência - Parcelamento (SIEFPAR)",
                    descricao: [],
                    colunas: ["Parcelamento", "Parcelas em Atraso", "Valor em Atraso"],
                    registros: [{
                      "Parcelamento": "0211.00012.0055566677.26-45",
                      "Parcelas em Atraso": "3",
                      "Valor em Atraso": "1.585,74",
                    }],
                    anotacoes: [], naoInterpretado: ["Parcelamento Simplificado"],
                  },
                  {
                    // O QUARTO ESTADO continua existindo e continua tendo dono: o bloco do
                    // PARCSN/PARCMEI traz UMA descrição livre e nenhum rótulo. Sem rótulo não há
                    // par — ele sai com o aviso, e é assim que a tela tem de mostrá-lo.
                    titulo: "Parcelamento com Exigibilidade Suspensa (PARCSN/PARCMEI)",
                    descricao: ["SIMPLES NACIONAL - EM PARCELAMENTO"],
                    colunas: [], registros: [], anotacoes: [], naoInterpretado: [],
                  },
                  {
                    titulo: "Pendência - Bloco de exemplo (ilegível)",
                    descricao: [], colunas: [], registros: [], anotacoes: [],
                    naoInterpretado: ["LINHA SOLTA A", "LINHA SOLTA B"],
                  },
                ],
              },
              { orgao: "Procuradoria-Geral da Fazenda Nacional", chave: "PGFN", semPendencia: true, blocos: [] },
            ],
            naoInterpretado: [],
            temTexto: true,
          },
          // Sem PDF no mock → dá pra conferir que a tabela aparece SEM depender do PDF.
          relatorioPdfFileId: null,
          protocolo: null,
          podeConsultar: true,
          proximaConsultaEm: null,
        },
      };
    },
    async listFiscalPendencias() {
      await delay();
      return { items: mockCompanies.map((c) => ({ companyId: c.companyId, razao: c.razao, cnpj: c.cnpj, situacao: null, checkedAt: null, protocolo: null, relatorioPdfFileId: null })) };
    },
    async fetchSitfisPdfBlob() {
      await delay();
      const tinyPdf = "%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF";
      return new Blob([tinyPdf], { type: "application/pdf" });
    },
    async fetchPgdasPdfBlob() {
      await delay();
      const tinyPdf = "%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF";
      return new Blob([tinyPdf], { type: "application/pdf" });
    },
    async runSerproPaymentConfirmation() {
      await delay(500);
      return { ok: true, result: { total: 0, paid: 0, open: 0, errors: 0, results: [] } };
    },
    // Rotinas: espelha o shape do GET /firm/rotinas (rotinas + agenda + empresas).
    async getRotinas() {
      await delay();
      return mockCarregarRotinas(mockCompanies);
    },
    async getPausaCicloFiscal() {
      const { mockLerPausaCicloFiscal } = await import('./rotinasMock');
      return mockLerPausaCicloFiscal();
    },
    async savePausaCicloFiscal(input) {
      const { mockSalvarPausaCicloFiscal } = await import('./rotinasMock');
      return mockSalvarPausaCicloFiscal(input);
    },
    async getOperationEvidence() {
      throw new Error('Conferência de revisões indisponível na demonstração. Nenhuma aprovação simulada.');
    },
    async getOperationConsultas(competencia) {
      await delay(60);
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(competencia || '')) throw Object.assign(new Error('Competência inválida.'), { status: 422 });
      return { ok: true, items: [], total: 0, competencia };
    },
    async getOperationRoutines() {
      await delay();
      const data = mockCarregarRotinas(mockCompanies);
      return { routines: data.rotinas.map(r => ({ ...r, label: r.key === 'parcelamento' ? 'Parcelamento do Simples' : r.label })), items: data.empresas.map(c => {
        const applicability = aplicabilidadeRotinasMock(mockCompanies.find(company => company.companyId === c.companyId));
        const storedEnabledKeys = Object.entries(c.rotinas).filter(([, enabled]) => enabled === true).map(([key]) => key);
        return { companyId: c.companyId, ...applicability, storedEnabledKeys, enabledKeys: storedEnabledKeys.filter(key => applicability.applicableKeys.includes(key)) };
      }) };
    },
    async getOperationAlerts(offset = 0) {
      // Same synthetic evidence as listPendenciasPosFechamento, including recognition.
      const items = mockCompanies.filter(company => !pendenciasConferidas.has(`${company.companyId}|mock-pend-1`)).map(company => ({
        id: `${company.companyId}:mock-pend-1`, portalClientId: company.companyId,
        portalClient: { razao: company.razao }, competencia: '2026-05',
        situacaoPeriodo: 'FECHADA', createdAt: '2026-08-14T11:20:00.000Z',
        observacoes: 'NFS-e 33045572255387580000103000000013006 chegou para 2026-05 (competência já fechada).',
      }));
      return { ok: true, total: items.length, items: items.slice(offset, offset + 200), offset };
    },
    async saveRotinas(input = {}) {
      await delay(400);
      return mockSalvarRotinas(input);
    },
    async runSerproCron(input = {}) {
      await delay(800);
      const competencia = String(input.competencia || "2026-04");
      return {
        ok: true,
        competencia,
        durationMs: 812,
        pgdasd: {
          ok: true,
          summary: { totalCompanies: 4, captured: 3, failed: 0, skippedByProcuration: 1, durationMs: 612 },
        },
        dctfweb: {
          ok: true,
          summary: { totalCompanies: 4, captured: 2, failed: 0, skippedByProcuration: 1, durationMs: 198 },
        },
      };
    },
    async getPendingGuidesReport() {
      await delay(300);
      const data = [];
      for (const company of mockCompanies) {
        const companyGuides = mockGuidesByCompany.get(company.companyId) || [];
        for (const guide of companyGuides) {
          if (!["PENDING", "ERROR", "SENDING"].includes(String(guide.emailStatus || "").toUpperCase())) {
            continue;
          }
          data.push({
            guideId: guide.id,
            companyId: company.companyId,
            companyName: company.razao,
            cnpj: company.cnpj,
            tipo: guide.tipo,
            competencia: guide.competencia,
            valor: Number(guide.valor),
            vencimento: null,
            status: guide.status,
            // Espelha `toPendingGuideReportItem`: sem estes campos a parcela se chamaria "SIMPLES"
            // aqui e "PARCSN Nº … · 3/10" na aba Guias — a mesma guia com dois nomes.
            parcelamentoId: guide.parcelamentoId || null,
            numeroParcela: guide.numeroParcela ?? null,
            quantidadeParcelas: guide.quantidadeParcelas ?? null,
            parcelamentoTipo: guide.parcelamentoTipo || null,
            parcelamentoNumero: guide.parcelamentoNumero || null,
            emailStatus: guide.emailStatus,
            emailAttempts: faker.number.int({ min: 0, max: 3 }),
            emailLastError: guide.emailStatus === "ERROR" ? "smtp_timeout" : null,
            updatedAt: new Date().toISOString(),
          });
        }
      }
      return {
        data,
        page: 1,
        limit: data.length || 25,
        total: data.length,
      };
    },
    async sendSelectedPendingEmails(guideIds) {
      await delay(500);
      const normalized = [...new Set((Array.isArray(guideIds) ? guideIds : []).map((id) => String(id)))];
      let sent = 0;
      let failed = 0;
      const items = [];
      for (const id of normalized) {
        let found = false;
        for (const guides of mockGuidesByCompany.values()) {
          const target = guides.find((item) => item.id === id);
          if (!target) continue;
          found = true;
          const fail = faker.datatype.boolean({ probability: 0.2 });
          if (fail) {
            target.emailStatus = "ERROR";
            failed += 1;
            items.push({
              guideId: id,
              status: "ERROR",
              reason: "smtp_mock_error",
              code: "GUIDE_EMAIL_SEND_ERROR",
              willRetry: true,
            });
          } else {
            target.emailStatus = "SENT";
            sent += 1;
            items.push({
              guideId: id,
              status: "SENT",
              to: faker.internet.email().toLowerCase(),
            });
          }
          break;
        }
        if (!found) {
          failed += 1;
          items.push({
            guideId: id,
            status: "ERROR",
            reason: "guide_not_found_or_not_processed",
            code: "GUIDE_NOT_FOUND_OR_NOT_PROCESSED",
            willRetry: false,
          });
        }
      }
      return {
        ok: true,
        result: {
          totalRequested: normalized.length,
          sent,
          failed,
          items,
        },
      };
    },

    // ── Plano de Contas (mock) ─────────────────────────────────────────────
    async getChartOfAccounts(companyId) {
      await delay();
      // ⚠⚠ A ROTA REAL DEVOLVE A UNIÃO GLOBAL + EMPRESA, DEDUPADA POR `codigo`, COM A EMPRESA
      // VENCENDO — e o mock devolvia SÓ o plano da empresa. Achado por agente de verificação em
      // 26/08/2026.
      //
      // ⚠ Não é detalhe: `ChartOfAccount.portalClientId` é ANULÁVEL, e `null` = conta GLOBAL
      // compartilhada por todas as empresas. É lá que mora a maior parte do plano. Um mock que
      // ignora o escopo global faz a tela offline ver um plano MENOR que o de produção — e é
      // justamente no cruzamento global × empresa que aparece o `codigoCompleto` duplicado que o
      // seletor precisa recusar.
      //
      // ⚠ A precedência é a mesma dos dois lados (`routes/firm/accountingEntries.js` e
      // `AliquotaPorLancamentosService.carregarPlano`): a global é o padrão, a da empresa
      // sobrescreve no `codigo` repetido. Uma segunda regra de desempate aqui faria a tela e o
      // servidor discordarem sobre qual conta o contador está usando.
      const daEmpresa = mockChartOfAccounts.get(companyId) || [];
      const porCodigo = new Map();
      for (const c of mockGlobalChartOfAccounts) porCodigo.set(String(c.codigo), { ...c, scope: "GLOBAL" });
      for (const c of daEmpresa) porCodigo.set(String(c.codigo), { ...c, scope: "COMPANY" });
      return [...porCodigo.values()];
    },
    async createChartOfAccount(companyId, input) {
      await delay();
      const list = mockChartOfAccounts.get(companyId) || [];
      if (list.find((a) => a.codigo === input.codigo)) throw new Error("codigo_ja_existe");
      const account = {
        id: faker.string.uuid(),
        portalClientId: companyId,
        codigo: String(input.codigo),
        nome: String(input.nome),
        tipo: String(input.tipo || "DESPESA").toUpperCase(),
        natureza: String(input.natureza || "DEVEDORA").toUpperCase(),
        codigoCompleto: String(input.codigoCompleto || "").trim() || null,
        status: "PENDENTE_ERP",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      list.push(account);
      // ⚠ A derivação é do ESCOPO, não da linha: a conta nova pode ser a FILHA que torna outra
      // sintética. É o que o backend faz (`rederivarAnaliticaDoEscopo`).
      const derivada = _derivarAnaliticaMock(list);
      mockChartOfAccounts.set(companyId, derivada);
      return { ok: true, account: derivada.find((a) => a.id === account.id) };
    },
    async updateChartOfAccount(companyId, codigo, input) {
      await delay();
      const list = mockChartOfAccounts.get(companyId) || [];
      const idx = list.findIndex((a) => a.codigo === codigo);
      if (idx < 0) throw new Error("conta_nao_encontrada");
      // ⚠ `codigo` NÃO entra: os lançamentos apontam para ele em texto, sem FK.
      const { codigo: _ignorado, ...patch } = input || {};
      if (patch.codigoCompleto !== undefined) patch.codigoCompleto = String(patch.codigoCompleto).trim() || null;
      list[idx] = { ...list[idx], ...patch, updatedAt: new Date().toISOString() };
      const derivada = _derivarAnaliticaMock(list);
      mockChartOfAccounts.set(companyId, derivada);
      return { ok: true, account: derivada[idx] };
    },
    async deleteChartOfAccount(companyId, codigo) {
      await delay();
      const list = mockChartOfAccounts.get(companyId) || [];
      // Excluir a ÚLTIMA filha devolve a mãe à condição de analítica — por isso re-deriva.
      mockChartOfAccounts.set(companyId, _derivarAnaliticaMock(list.filter((a) => a.codigo !== codigo)));
      return { ok: true };
    },
    async importChartOfAccountsFile() {
      await delay(600);
      // ⚠ O contrato do import cresceu: `mantidas` (contas do banco fora do arquivo, que são
      // PRESERVADAS) e `semCodigoCompleto` são RELATÓRIO, não enfeite — sem eles um import parcial
      // fica indistinguível de um completo. O mock os devolve para a tela poder mostrá-los.
      return { ok: true, created: 0, skipped: 0, errors: [], novas: 0, atualizadas: 0, mantidas: 0, mantidasCodigos: [], semCodigoCompleto: 0 };
    },

    // ── Plano de Contas GLOBAL (mock) ──────────────────────────────────────
    //
    // Espelho de `/firm/chart-of-accounts/global*`. Sem estas seis, a `GlobalChartOfAccountsPage`
    // não abre no modo mock — e ela é justamente a tela onde o arquivo do ERP com a conta mãe é
    // importado.
    async getGlobalChartOfAccounts() {
      await delay();
      // ⚠ `scope` é DERIVADO na leitura, como na rota real: o que está guardado é
      // `portalClientId: null`. Gravá-lo no registro daria duas fontes para o mesmo fato.
      return mockGlobalChartOfAccounts.map((a) => ({ ...a, scope: "GLOBAL" }));
    },
    async getGlobalChartStatus() {
      await delay();
      // Formato de `GET /firm/chart-of-accounts/global/status` (`getGlobalChartStatus` no backend):
      // conta os tipos PRESENTES e reporta os que faltam para o mínimo obrigatório.
      const tiposPresentes = [
        ...new Set(mockGlobalChartOfAccounts.map((a) => String(a.tipo || "").toUpperCase()).filter(Boolean)),
      ];
      const tiposFaltantes = REQUIRED_GLOBAL_TIPOS_MOCK.filter((t) => !tiposPresentes.includes(t));
      return {
        ok: true,
        isConfigured: tiposFaltantes.length === 0,
        totalAccounts: mockGlobalChartOfAccounts.length,
        tiposPresentes,
        tiposFaltantes,
      };
    },
    async createGlobalChartOfAccount(input) {
      await delay();
      if (mockGlobalChartOfAccounts.find((a) => a.codigo === String(input.codigo))) {
        throw new Error("codigo_ja_existe");
      }
      const account = {
        id: faker.string.uuid(),
        portalClientId: null,
        codigo: String(input.codigo),
        nome: String(input.nome),
        tipo: String(input.tipo || "DESPESA").toUpperCase(),
        natureza: String(input.natureza || "DEVEDORA").toUpperCase(),
        codigoCompleto: String(input.codigoCompleto || "").trim() || null,
        status: "PENDENTE_ERP",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      // ⚠ A derivação é do ESCOPO, não da linha: a conta nova pode ser a FILHA que torna outra
      // sintética. É o que o backend faz (`rederivarAnaliticaDoEscopo(null)`).
      mockGlobalChartOfAccounts = _derivarAnaliticaMock([...mockGlobalChartOfAccounts, account]);
      return { ok: true, account: mockGlobalChartOfAccounts.find((a) => a.id === account.id) };
    },
    async updateGlobalChartOfAccount(codigo, input) {
      await delay();
      const idx = mockGlobalChartOfAccounts.findIndex((a) => a.codigo === codigo);
      if (idx < 0) throw new Error("conta_nao_encontrada");
      // ⚠ `codigo` NÃO entra: os lançamentos apontam para ele em texto, sem FK.
      const { codigo: _ignorado, ...patch } = input || {};
      if (patch.codigoCompleto !== undefined) patch.codigoCompleto = String(patch.codigoCompleto).trim() || null;
      const lista = [...mockGlobalChartOfAccounts];
      lista[idx] = { ...lista[idx], ...patch, updatedAt: new Date().toISOString() };
      mockGlobalChartOfAccounts = _derivarAnaliticaMock(lista);
      return { ok: true, account: mockGlobalChartOfAccounts[idx] };
    },
    async deleteGlobalChartOfAccount(codigo) {
      await delay();
      if (!mockGlobalChartOfAccounts.some((a) => a.codigo === codigo)) throw new Error("conta_nao_encontrada");
      // Excluir a ÚLTIMA filha devolve a mãe à condição de analítica — por isso re-deriva.
      mockGlobalChartOfAccounts = _derivarAnaliticaMock(
        mockGlobalChartOfAccounts.filter((a) => a.codigo !== codigo)
      );
      return { ok: true };
    },
    async importGlobalChartOfAccountsFile() {
      await delay(600);
      /**
       * ⚠ O mock NÃO LÊ O ARQUIVO — parsear aqui seria uma segunda cópia do parser do ERP (que tem
       * a armadilha das duas colunas de código) vivendo no front. Então nada é criado, e TODA conta
       * que já está no plano cai no caso "estava no banco e não veio no arquivo": **mantida como
       * está**, exatamente a decisão do dono no import real.
       *
       * `mantidas` e `semCodigoCompleto` saem do estado real do mock, não de zeros fixos: são
       * RELATÓRIO, e é com eles na tela que se distingue um import parcial de um completo.
       */
      const mantidasCodigos = mockGlobalChartOfAccounts.map((a) => a.codigo);
      return {
        ok: true,
        created: 0,
        skipped: 0,
        errors: [],
        novas: 0,
        atualizadas: 0,
        mantidas: mantidasCodigos.length,
        // O backend corta em 20 — a lista é para a mensagem, não para conferência linha a linha.
        mantidasCodigos: mantidasCodigos.slice(0, 20),
        // ⚠ `analitica == null` é o "sem resposta" de `resumirDerivacao`, não `!analitica`:
        // `false` é SINTÉTICA, que é uma resposta.
        semCodigoCompleto: mockGlobalChartOfAccounts.filter((a) => a.analitica == null).length,
      };
    },

    // ── Lançamentos (mock) ─────────────────────────────────────────────────
    async getAccountingEntries(companyId, params = {}) {
      await delay();
      prepararInssPagoMock(companyId);
      let list = mockEntriesByCompany.get(companyId) || [];
      if (params.competencia) list = list.filter((e) => String(e.data || '').slice(0, 7) === params.competencia);
      if (params.tipo) list = list.filter((e) => e.tipo === params.tipo);
      if (params.subtipo) list = list.filter((e) => e.subtipo === params.subtipo);
      if (params.origem) list = list.filter((e) => e.origem === params.origem);
      if (params.status) list = list.filter((e) => e.status === params.status);
      if (params.statusPagamento) list = list.filter((e) => e.statusPagamento === params.statusPagamento);
      const page = Math.max(1, Number(params.page || 1));
      const limit = Math.min(200, Number(params.limit || 50));
      const paged = list.slice((page - 1) * limit, page * limit);
      return { data: paged.map((entry) => comRecalculoGuiaMock(companyId, entry)), total: list.length, page, limit };
    },
    async createAccountingEntry(companyId, input) {
      await delay();
      const lines = Array.isArray(input.lines) ? input.lines : [];
      const totalD = lines.filter((l) => l.tipo === "D").reduce((s, l) => s + Number(l.valor || 0), 0);
      const totalC = lines.filter((l) => l.tipo === "C").reduce((s, l) => s + Number(l.valor || 0), 0);
      if (Math.abs(totalD - totalC) > 0.01) throw new Error("entry_nao_balanceada");
      // Lançamento NOVO: não há sintética preexistente a preservar, então qualquer uma recusa.
      const recusa = _recusaContaSinteticaMock(companyId, lines);
      if (recusa) throw recusa;
      const data = input.data ? new Date(input.data) : new Date();
      const entryId = faker.string.uuid();
      const entry = {
        id: entryId,
        portalClientId: companyId,
        data: data.toISOString(),
        competencia: `${data.getUTCFullYear()}-${String(data.getUTCMonth() + 1).padStart(2, "0")}`,
        historico: String(input.historico || ""),
        tipo: String(input.tipo || "DESPESA").toUpperCase(),
        subtipo: input.subtipo ? String(input.subtipo).toUpperCase() : null,
        origem: "MANUAL",
        loteImportacao: null,
        status: "RASCUNHO",
        statusPagamento: input.statusPagamento ? String(input.statusPagamento).toUpperCase() : "NA",
        openEntryId: null,
        lines: lines.map((l, idx) => ({
          id: faker.string.uuid(),
          entryId,
          conta: String(l.conta || ""),
          tipo: String(l.tipo || "D").toUpperCase(),
          valor: Number(l.valor || 0),
          ordem: idx,
        })),
        totalD,
        totalC,
        valor: totalD,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const list = mockEntriesByCompany.get(companyId) || [];
      list.push(entry);
      mockEntriesByCompany.set(companyId, list);

      // Auto-save do histórico no mock
      if (input.historico && lines.length > 0) {
        const compList = mockHistoricosByCompany.get(companyId) || [];
        const dLine = lines.find((l) => String(l.tipo || "").toUpperCase() === "D");
        const cLine = lines.find((l) => String(l.tipo || "").toUpperCase() === "C");
        const existing = compList.find((h) => h.text === input.historico && h.companyPortalClientId === companyId);
        if (existing) {
          existing.usageCount += 1;
        } else {
          compList.push({
            id: faker.string.uuid(), createdByUserId: "mock-user", companyPortalClientId: companyId,
            text: input.historico,
            contaDebito: dLine ? String(dLine.conta || "") : null,
            contaCredito: cLine ? String(cLine.conta || "") : null,
            usageCount: 1, scope: "COMPANY",
          });
        }
        mockHistoricosByCompany.set(companyId, compList);
      }

      return { ok: true, entry };
    },
    // Q52: folha/pró-labore — cada linha vira 1 entry individual (mesmo lote).
    async createFolhaEntries(companyId, payload = {}) {
      await delay();
      const subtipo = String(payload.subtipo || "FOLHA").toUpperCase() === "PROLABORE" ? "PROLABORE" : "FOLHA";
      const loteImportacao = `${subtipo}-${Date.now()}`;
      const list = mockEntriesByCompany.get(companyId) || [];
      const created = [];
      const mk = (data, historico, lines) => {
        const entryId = faker.string.uuid();
        const totalD = lines.filter((l) => l.tipo === "D").reduce((s, l) => s + Number(l.valor || 0), 0);
        const entry = {
          id: entryId, portalClientId: companyId,
          data: new Date(data).toISOString(),
          competencia: String(payload.competencia || ""),
          historico, tipo: "FOLHA", subtipo, origem: "MANUAL", loteImportacao,
          status: "RASCUNHO", statusPagamento: "NA", openEntryId: null,
          lines: lines.map((l, idx) => ({ id: faker.string.uuid(), entryId, conta: l.conta, tipo: l.tipo, valor: Number(l.valor || 0), ordem: idx })),
          totalD, totalC: lines.filter((l) => l.tipo === "C").reduce((s, l) => s + Number(l.valor || 0), 0),
          valor: totalD,
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        };
        list.push(entry);
        created.push({ entryId, historico, valor: Number(lines[0]?.valor || 0) });
      };
      for (const p of payload.provisoes || []) mk(p.data, p.historico || subtipo, [p.line]);
      for (const b of payload.baixas || []) mk(b.data, b.historico || `PAGO ${subtipo}`, b.lines || []);
      mockEntriesByCompany.set(companyId, list);
      return { ok: true, loteImportacao, created };
    },
    // ⚠ ESTA FUNÇÃO NÃO EXISTIA NO MOCK — mesmo defeito, mesma classe, do `getBaixaTemplate` logo
    // abaixo: `handleLoadPayrollTemplate` chamava `api.getPayrollTemplate` e o modo mock estourava
    // `TypeError`, que o `.catch` do `PayrollEntryModal` colocava CRU na tela no lugar da tabela.
    //
    // Espelha `GET /firm/companies/:id/payroll/template?kind=&competencia=` e
    // `resolvePayrollTemplate` — envelope `{ ok, template }`, os mesmos campos por linha, a mesma
    // resolução de conta por dicas (`PAYROLL_TEMPLATES_MOCK`, lá em cima) e o mesmo
    // `UNKNOWN_PAYROLL_KIND` para tipo desconhecido.
    async getPayrollTemplate(companyId, kind, competencia) {
      prepararInssPagoMock(companyId);
      await delay();
      const chave = String(kind || "").toUpperCase();
      const template = PAYROLL_TEMPLATES_MOCK[chave];
      if (!template) {
        // O real responde 400 com este código; um mock que devolvesse `{template: null}` faria o
        // modal abrir vazio e sem motivo, que é o desfecho que este par existe para impedir.
        const err = new Error(`unknown_payroll_kind: ${kind}`);
        err.code = "UNKNOWN_PAYROLL_KIND";
        err.status = 400;
        throw err;
      }

      // Empresa + global, com a da empresa vencendo no mesmo código (o `byCodigo` do backend).
      const porCodigo = new Map();
      for (const acc of [...mockGlobalChartOfAccounts, ...(mockChartOfAccounts.get(companyId) || [])]) {
        const existente = porCodigo.get(acc.codigo);
        if (!existente || (acc.portalClientId && !existente.portalClientId)) porCodigo.set(acc.codigo, acc);
      }
      const accounts = [...porCodigo.values()];

      const lines = template.lines.map((line) => {
        const casada = _acharContaPorDicasMock(accounts, line.accountHints);
        return {
          side: line.side,
          role: line.role,
          label: line.label,
          // ⚠ `null` quando o plano não casa com nenhuma dica — é o que o real devolve, e é o que
          // faz o campo abrir vazio para o contador escolher. Preencher "a conta mais parecida"
          // seria o mock ensinando um comportamento que não existe.
          accountCode: casada?.codigo || null,
          accountName: casada?.nome || null,
          value: 0,
          historico: _payrollHistoricoMock(line.historicoTemplate || "", competencia),
        };
      });

      let baixa = null;
      if (template.baixa) {
        const liquida = lines.find((l) => l.role === template.baixa.debitFromRole);
        const credito = _acharContaPorDicasMock(accounts, template.baixa.creditAccountHints || []);
        baixa = {
          debitAccountCode: liquida?.accountCode || null,
          debitAccountName: liquida?.accountName || null,
          creditAccountCode: credito?.codigo || null,
          creditAccountName: credito?.nome || null,
          historico: _payrollHistoricoMock(template.baixa.historicoTemplate || "", competencia),
        };
      }

      // A guia de INSS da competência — o rodapé do modal mostra o valor dela. Sai das guias do
      // mock, com o MESMO filtro do real (tipo INSS + competência + PROCESSED); não havendo, é
      // `null`, que é o caso normal e não um erro.
      const guias = mockGuidesByCompany.get(companyId) || [];
      const inss = [...guias].sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""))).find(
        (g) => String(g.tipo).toUpperCase() === "INSS"
          && String(g.competencia) === String(competencia)
          && String(g.status).toUpperCase() === "PROCESSED",
      );

      return {
        ok: true,
        template: {
          kind: chave,
          label: template.label,
          competencia: String(competencia),
          historicoTemplate: template.historicoTemplate,
          lines,
          baixa,
          valorRetencaoInss: null,
          inssGuide: inss
            ? {
                guideId: inss.id,
                valor: inss.valor != null ? Number(inss.valor) : null,
                vencimento: inss.vencimento || null,
                paymentStatus: inss.paymentStatus,
              }
            : null,
        },
      };
    },
    async updateAccountingEntry(companyId, entryId, input) {
      await delay();
      const list = mockEntriesByCompany.get(companyId) || [];
      const idx = list.findIndex((e) => e.id === entryId);
      if (idx < 0) throw new Error("lancamento_nao_encontrado");
      const updated = { ...list[idx], updatedAt: new Date().toISOString() };
      if (input.data !== undefined) updated.data = input.data;
      if (input.historico !== undefined) updated.historico = input.historico;
      if (input.tipo !== undefined) updated.tipo = input.tipo;
      if (input.subtipo !== undefined) updated.subtipo = input.subtipo;
      if (input.status !== undefined) updated.status = input.status;
      if (input.statusPagamento !== undefined) updated.statusPagamento = input.statusPagamento;
      if (Array.isArray(input.lines)) {
        const totalD = input.lines.filter((l) => l.tipo === "D").reduce((s, l) => s + Number(l.valor || 0), 0);
        const totalC = input.lines.filter((l) => l.tipo === "C").reduce((s, l) => s + Number(l.valor || 0), 0);
        if (Math.abs(totalD - totalC) > 0.01) throw new Error("entry_nao_balanceada");
        // ⚠ Só o que a edição ACRESCENTA — a sintética que já estava no lançamento não bloqueia,
        // senão o lançamento errado ficaria preso no caminho que existe para corrigi-lo.
        const recusaEdicao = _recusaContaSinteticaMock(
          companyId, input.lines, (list[idx].lines || []).map((l) => l.conta),
        );
        if (recusaEdicao) throw recusaEdicao;
        updated.lines = input.lines.map((l, i) => ({
          id: faker.string.uuid(), entryId,
          conta: String(l.conta || ""), tipo: String(l.tipo || "D").toUpperCase(),
          valor: Number(l.valor || 0), ordem: i,
        }));
        updated.totalD = totalD;
        updated.totalC = totalC;
        updated.valor = totalD;
      }
      list[idx] = updated;
      mockEntriesByCompany.set(companyId, list);
      return { ok: true, entry: list[idx] };
    },
    async deleteAccountingEntry(companyId, entryId) {
      await delay();
      let list = mockEntriesByCompany.get(companyId) || [];
      const target = list.find((e) => e.id === entryId);
      if (target?.tipo === "BAIXA" && target?.openEntryId) {
        list = list.map((e) =>
          e.id === target.openEntryId ? { ...e, statusPagamento: "ABERTO" } : e
        );
      }
      mockEntriesByCompany.set(companyId, list.filter((e) => e.id !== entryId));
      return { ok: true };
    },

    // ═══════════════════════════════════════════════════════════════════════════════════════
    // ESTORNO DA BAIXA — mock com os MESMOS códigos de recusa do backend
    // ═══════════════════════════════════════════════════════════════════════════════════════
    //
    // ⚠ Um mock que só conhece o caminho feliz esconde exatamente o que esta tela existe para
    // mostrar. As recusas são a razão de ser da confirmação: motivo curto, total divergente e mês
    // corrente fechado precisam CHEGAR À TELA com o motivo, e não há como conferir isso offline se
    // o mock sempre responde 200. Por isso as três estão aqui, com `err.code` igual ao do servidor.
    async previewEstornoBaixa(companyId, entryId) {
      await delay();
      return buildMockEstornoPreview(companyId, entryId);
    },
    async estornarBaixa(companyId, entryId, { motivo, totalConferido } = {}) {
      await delay();
      // ⚠ O MOTIVO É A PRIMEIRA COISA CHECADA, antes de qualquer leitura — igual ao serviço. E o
      // teste é sobre o texto APARADO: campo obrigatório que aceita espaço em branco não é
      // obrigatório.
      const motivoLimpo = String(motivo || "").trim();
      if (motivoLimpo.length < 5) {
        throw mockRecusa(
          "MOTIVO_OBRIGATORIO",
          "Informe o motivo do estorno (mínimo 5 caracteres). Desfazer uma baixa confirmada é o tipo de operação que alguém vai questionar meses depois.",
          { minimo: 5 },
        );
      }
      const preview = buildMockEstornoPreview(companyId, entryId);
      if (preview.bloqueios.length) {
        const b = preview.bloqueios[0];
        throw mockRecusa(b.code, b.message, { competencia: b.competencia });
      }
      if (totalConferido != null && Math.abs(Number(totalConferido) - preview.totalEstornado) > 0.01) {
        throw mockRecusa(
          "CONFERENCIA_DIVERGENTE",
          `O que está para ser estornado (R$ ${preview.totalEstornado.toFixed(2)}) não é o que foi confirmado (R$ ${Number(totalConferido).toFixed(2)}). A baixa mudou desde que a tela foi aberta — confira de novo.`,
          { totalEstornado: preview.totalEstornado, totalConferido: Number(totalConferido) },
        );
      }
      const feitos = mockEstornosFeitos.get(companyId) || new Set();
      for (const l of MOCK_ESTORNO_LOTE) feitos.add(l.id);
      mockEstornosFeitos.set(companyId, feitos);
      return {
        ok: true,
        modo: preview.modo,
        motivo: motivoLimpo,
        estornoIds: MOCK_ESTORNO_LOTE.map((l) => `estorno-${l.id}`),
        lancamentosDesfeitos: preview.lancamentos,
        totalEstornado: preview.totalEstornado,
        contraLancamentos: preview.modo === "CONTRA_LANCAMENTO"
          ? preview.lancamentos.map((l) => ({ id: `espelho-${l.id}`, historico: `ESTORNO ${l.historico} (${l.competencia})`, competencia: preview.competenciaContraLancamento }))
          : [],
        competenciaContraLancamento: preview.competenciaContraLancamento,
        guia: { id: MOCK_ESTORNO_GUIA_ID, baixada: false, parcelaEstado: "ESTORNADA", paymentStatus: "OPEN" },
        parcelaEstadoAnterior: "CONFIRMADA",
        parcelaEstadoNovo: "ESTORNADA",
        recalculo: { risco: { nivel: "BAIXO", emAtraso: 0 } },
      };
    },
    // ⚠ ESTA FUNÇÃO NÃO EXISTIA NO MOCK, e é por isso que o defeito da baixa da Circular não se
    // reproduzia offline. `handleLoadBaixaTemplate` chama `api.getBaixaTemplate`; sem par no mock a
    // chamada estourava `TypeError`, engolido pelo `.catch(() => {})` do `BaixaModal` — resultado:
    // no mock o modal NUNCA recebia `saldoInfo` nem `acrescimo`, nunca pré-preenchia nada, e a
    // divergência entre o valor proposto e o saldo da provisão era **inalcançável**.
    // "Toda feature nova precisa de entrada no `mockApi.js`" — esta ficou de fora.
    //
    // Espelha `GET /firm/companies/:id/entries/:entryId/baixa-template`, inclusive no cálculo do
    // saldo: principal = débitos da provisão; abatido = débitos NÃO-acréscimo das baixas penduradas
    // (juros 501 / multa 506 são despesa, não amortização).
    async getBaixaTemplate(companyId, entryId) {
      await delay();
      const list = mockEntriesByCompany.get(companyId) || [];
      const entry = list.find((e) => e.id === entryId);
      if (!entry) throw new Error("lancamento_nao_encontrado");

      const CONTAS_ACRESCIMO = new Set(["501", "506"]);
      const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
      const principal = r2((entry.lines || [])
        .filter((l) => l.tipo === "D")
        .reduce((s, l) => s + Number(l.valor || 0), 0));
      const penduradas = list.filter((e) => e.openEntryId === entryId);
      const baixas = penduradas.filter((e) => String(e.tipo).toUpperCase() !== "ESTORNO");
      const estornos = penduradas.filter((e) => String(e.tipo).toUpperCase() === "ESTORNO");
      const somaLado = (es, lado) => es
        .flatMap((e) => e.lines || [])
        .filter((l) => String(l.tipo).toUpperCase() === lado && !CONTAS_ACRESCIMO.has(String(l.conta).trim()))
        .reduce((s, l) => s + Number(l.valor || 0), 0);
      const abatido = r2(Math.max(0, somaLado(baixas, "D") - somaLado(estornos, "C")));
      const saldoRaw = r2(principal - abatido);
      const saldoInfo = {
        principal,
        abatido,
        saldo: saldoRaw > 0 ? saldoRaw : 0,
        quotasPagas: Math.max(0, baixas.length - estornos.length),
      };
      const quotaNumero = saldoInfo.quotasPagas + 1;

      // Sem regra nem memória o real devolve `template: null` e o modal inverte as linhas da
      // provisão — o mock repete isso em vez de inventar contas.
      if (!entry.lines?.length) {
        return { ok: true, template: null, acrescimo: null, saldoInfo, quotaNumero, reason: "sem_memoria_nem_regra" };
      }
      const debito = entry.lines.find((l) => l.tipo === "D");
      const credito = entry.lines.find((l) => l.tipo === "C");
      return {
        ok: true,
        acrescimo: null,
        saldoInfo,
        quotaNumero,
        template: {
          eventType: entry.eventType || null,
          // A baixa é a contrapartida: debita o que a provisão creditou, e vice-versa.
          debitAccountCode: credito?.conta || "",
          creditAccountCode: debito?.conta || "",
          historico: `PAGAMENTO ${entry.subtipo || "PROVISÃO"} - ${entry.competencia}`,
          // ⚠ O SALDO, não o principal cheio — é o que o real sugere na baixa parcial por quota.
          valor: saldoInfo.saldo > 0 ? saldoInfo.saldo : saldoInfo.principal,
          ruleId: null,
          scope: "FALLBACK",
        },
      };
    },
    async createBaixa(companyId, entryId, { data, historico, lines }) {
      await delay();
      const list = mockEntriesByCompany.get(companyId) || [];
      const openIdx = list.findIndex((e) => e.id === entryId);
      if (openIdx < 0) throw new Error("lancamento_nao_encontrado");
      if (!["ABERTO", "PARCIAL"].includes(list[openIdx].statusPagamento)) throw new Error("lancamento_nao_esta_aberto");
      const linesArr = Array.isArray(lines) ? lines : [];
      const totalD = linesArr.filter((l) => l.tipo === "D").reduce((s, l) => s + Number(l.valor || 0), 0);
      const totalC = linesArr.filter((l) => l.tipo === "C").reduce((s, l) => s + Number(l.valor || 0), 0);
      if (Math.abs(totalD - totalC) > 0.01) throw new Error("entry_nao_balanceada");
      // ⚠ A RECUSA QUE FALTAVA AQUI — e um mock que só sabe aceitar esconde exatamente o que a tela
      // existe para mostrar (mesmo argumento do detector de divergência de fonte, acima).
      // O real recusa com 400 `baixa_excede_saldo` quando o principal desta baixa passa do saldo da
      // provisão; a soma é por CONTA (501/506 fora), igual ao servidor. Foi essa recusa, invisível,
      // que produziu "a baixa da junho do Simples não está funcionando".
      const CONTAS_ACRESCIMO_BAIXA = new Set(["501", "506"]);
      const principalDestaBaixa = Math.round(linesArr
        .filter((l) => String(l.tipo).toUpperCase() === "D" && !CONTAS_ACRESCIMO_BAIXA.has(String(l.conta ?? "").trim()))
        .reduce((s, l) => s + Number(String(l.valor ?? "").replace(",", ".") || 0), 0) * 100) / 100;
      const saldoProvisao = list[openIdx].saldo ?? Math.round((list[openIdx].lines || [])
        .filter((l) => l.tipo === "D")
        .reduce((s, l) => s + Number(l.valor || 0), 0) * 100) / 100;
      if (principalDestaBaixa - saldoProvisao > 0.01) {
        const err = new Error(
          `A baixa (principal R$ ${principalDestaBaixa.toFixed(2)}) excede o saldo da provisão `
          + `(R$ ${saldoProvisao.toFixed(2)}).`,
        );
        err.code = "baixa_excede_saldo";
        err.status = 400;
        throw err;
      }
      const baixaId = faker.string.uuid();
      const dt = data ? new Date(data) : new Date();
      const baixa = {
        id: baixaId,
        portalClientId: companyId,
        data: dt.toISOString(),
        competencia: `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`,
        historico: String(historico || ""),
        tipo: "BAIXA",
        subtipo: null,
        origem: "MANUAL",
        loteImportacao: null,
        status: "CONFIRMADO",
        statusPagamento: "NA",
        openEntryId: entryId,
        lines: linesArr.map((l, i) => ({
          id: faker.string.uuid(), entryId: baixaId,
          conta: String(l.conta || ""), tipo: String(l.tipo || "D").toUpperCase(),
          valor: Number(l.valor || 0), ordem: i,
        })),
        totalD, totalC, valor: totalD,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      };
      list.push(baixa);
      list[openIdx] = { ...list[openIdx], saldo: Math.max(0, Math.round((saldoProvisao - principalDestaBaixa) * 100) / 100), statusPagamento: saldoProvisao - principalDestaBaixa > 0.009 ? "PARCIAL" : "PAGO", updatedAt: new Date().toISOString() };
      mockEntriesByCompany.set(companyId, list);
      return { ok: true, entry: baixa, openEntry: list[openIdx] };
    },
    // Q47: baixa do INSS (guia sintética) — stubs para o modo mock.
    async getInssBaixaTemplate() {
      await delay();
      return { ok: true, template: null, reason: "mock" };
    },
    async saveInssBaixa() {
      await delay();
      return { ok: true, inssBaixa: { ok: true } };
    },
    // ⚠ `createParcelamentoSimples` FOI REMOVIDA (F2.3), junto da rota
    // `POST /firm/companies/:id/entries/parcelamento` que ela espelhava. O par mock/real precisa
    // sumir junto: um mock que continua respondendo `ok:true` para uma rota que o backend removeu
    // é a forma mais eficiente de esconder um 404 até a produção.
    async getCompanyGuideDueReport(companyId, mesVencimento) {
      return relatorioParcelasGuiasMock({ companyId, mesVencimento, empresa: mockCompanies.find(c => c.companyId === companyId),
        guias: mockGuidesByCompany.get(companyId) || [], acompanhamento: acompanhamentoMock.snapshotAcompanhamentoParcelamentos(companyId) });
    },
    async getBatchEmailReport(competencia) {
      await delay(200);
      if (competencia?.mesVencimento) return relatorioVencimentoMock(mockCompanies, competencia);
      const ref = competencia || "2026-04";
      // Gera dataset mock baseado nas empresas mockadas. Cada empresa simula um regime.
      const REGIMES = ["SIMPLES", "LUCRO_PRESUMIDO"];
      const simples = [];
      const presumidos = [];
      mockCompanies.forEach((c, idx) => {
        const regime = REGIMES[idx % REGIMES.length];
        const row = {
          portalClientId: c.companyId,
          razao: c.razao,
          cnpj: c.cnpj,
          regimeTributario: regime,
          tiposGuias: {
            DAS: null, INSS: null, IRPJ: null, CSLL: null,
            PIS_COFINS: null, ISS: null, FGTS: null, PARC_DAS: null,
          },
          pendingGuideIds: [],
        };
        // Aleatoriamente "captura" 0-3 guias do regime correspondente
        const captured = faker.helpers.arrayElement([0, 1, 2, 2, 3]);
        if (regime === "SIMPLES") {
          if (captured >= 1) row.tiposGuias.DAS = { guideId: faker.string.uuid(), valor: 500 };
          // ⚠ Uma em cada cinco empresas tem o INSS em ERROR, com o motivo. A célula "✖ falhou" e a
          // faixa de aviso do topo não têm como ser conferidas num mock em que todo envio ou está
          // pendente ou já saiu — e era assim que a matriz pintava ERROR igual a PENDING.
          if (captured >= 2) {
            const falhou = idx % 5 === 2;
            row.tiposGuias.INSS = falhou
              ? {
                guideId: faker.string.uuid(), valor: 250, emailStatus: "ERROR", falhou: true,
                emailAttempts: 2, emailLastError: "connect ETIMEDOUT smtp.gmail.com:465",
              }
              : { guideId: faker.string.uuid(), valor: 250 };
          }
          // A coluna PARC carrega DOIS conteúdos e o mock precisa dos dois: guia de parcela
          // capturada (com PDF — ENVIÁVEL, entra em pendingGuideIds) e rastreio do parcelamento
          // sem documento (só informa). Enquanto o mock só tinha o segundo, a regressão que fazia a
          // parcela sumir do envio em lote não aparecia em lugar nenhum.
          if (idx % 4 === 0) {
            row.tiposGuias.PARC_DAS = { entryId: faker.string.uuid(), isParcelamento: true };
          } else if (idx % 4 === 1) {
            row.tiposGuias.PARC_DAS = { guideId: faker.string.uuid(), valor: 320, emailStatus: "PENDING" };
          }
          simples.push(row);
        } else {
          if (captured >= 1) row.tiposGuias.IRPJ = { guideId: faker.string.uuid(), valor: 800 };
          if (captured >= 2) row.tiposGuias.CSLL = { guideId: faker.string.uuid(), valor: 400 };
          if (captured >= 3) row.tiposGuias.PIS_COFINS = { guideId: faker.string.uuid(), valor: 350 };
          if (idx % 3 === 0) row.tiposGuias.ISS = { guideId: faker.string.uuid(), valor: 200 };
          if (idx % 2 === 0) row.tiposGuias.INSS = { guideId: faker.string.uuid(), valor: 250 };
          presumidos.push(row);
        }
        // ⚠ `pendingGuideIds` É DERIVADO, e o mock estava MENTINDO sobre o contrato.
        //
        // O backend (`routes/firm/index.js`, `batch-report`) empurra para cá **toda** guia que não
        // esteja `SENT` e não seja marcador `VAZIO` — é literalmente "o que o envio vai mandar".
        // O mock só empurrava a PARCELA (o único `push` do arquivo), então uma empresa com DAS e
        // INSS pendentes na matriz respondia `pendingGuideIds: []`.
        //
        // Ficou invisível enquanto ninguém lia o campo: a página de envio em lote monta a seleção
        // a partir de `tiposGuias`, não daqui. Assim que a prévia da seleção da tabela passou a
        // contar as guias por este campo — que é a MESMA fonte que o envio consome —, o mock
        // passou a dizer "0 guias" numa tela cheia de guias. Contrato mock ≠ real é exatamente o
        // que `apps/web/CLAUDE.md` proíbe.
        row.pendingGuideIds = Object.values(row.tiposGuias)
          .filter((cell) => cell && !cell.vazio && !cell.isParcelamento && cell.emailStatus !== "SENT")
          .map((cell) => cell.guideId)
          .filter(Boolean);
      });
      // ⚠ `competenciasPresentes` faz parte do contrato real (é o dropdown da página). Sem ele o
      //   mock só oferecia "Todas pendentes" — e o lote por WhatsApp, que exige UMA competência,
      //   ficava inalcançável offline (oitava vez que o mock esconde um ramo nesta base).
      return { competencia: ref, competenciasPresentes: [ref], simples, presumidos, outros: [] };
    },
    async sendBatchEmails(items) {
      await delay(800);
      items.forEach(i => (i.guideIds || []).forEach(g => acompanhamentoMock.conferirEnvioGuiaAcompanhamento(i.portalClientId, g)));
      if (items.some((it) => it.mesVencimento)) return enviarVencimentoMock(items);
      return {
        ok: true,
        total: items.length,
        sent: items.length,
        results: items.map((it) => ({
          portalClientId: it.portalClientId, competencia: it.competencia,
          ok: true, status: "sent", sentNow: 2, attachmentsCount: 2,
        })),
      };
    },
    async preverLiberacaoGuias(input) {
      (input?.items || []).forEach(i => (i.guideIds || []).forEach(g => acompanhamentoMock.conferirEnvioGuiaAcompanhamento(i.portalClientId, g)));
      return preverLiberacaoVencimentoMock(mockCompanies, mockContatosWhatsapp, input);
    },
    async liberarGuiasLote(input) {
      (input?.items || []).forEach(i => (i.guideIds || []).forEach(g => acompanhamentoMock.conferirEnvioGuiaAcompanhamento(i.portalClientId, g)));
      return liberarVencimentoMock(mockCompanies, mockContatosWhatsapp, input);
    },
    // ── ENVIO DE GUIAS POR WHATSAPP — o MESMO contrato de `realApi` ──────────────────────────────
    // ⚠ O mock DECIDE como o servidor decide (`elegibilidadeEnvioGuia`): a 1ª empresa tem contato
    // com opt-in (vai por WhatsApp); a 2ª tem contato SEM opt-in (cai para e-mail, SEM_OPT_IN); a 3ª
    // já foi enviada (GUIA_JA_ENVIADA); as demais não têm contato (SEM_CONTATO). Cada motivo da prévia
    // precisa ser alcançável offline — este projeto foi mordido sete vezes por ramo só em produção.
    async getCanalWhatsapp() {
      await delay(60);
      return { ok: true, canal: { disponivel: true, motivo: null, mensagem: null, nomeMeta: "guia_disponivel" } };
    },
    async enviarGuiaWhatsapp(companyId, guideId, { reenviar = false } = {}) {
      await delay(300);
      acompanhamentoMock.conferirEnvioGuiaAcompanhamento(companyId, guideId);
      const contatos = mockContatosWhatsapp[String(companyId)] || [];
      // ⚠ TODOS os que têm opt-in (05/09/2026) — o envio deixou de ser para um contato só.
      const recebem = contatos.filter((c) => c.ativo !== false && c.optInEm && c.telefoneE164);
      const recusa = (code, message) => { const e = new Error(message); e.status = 422; e.code = code; return e; };
      if (!contatos.length) throw recusa("SEM_CONTATO", "Esta empresa não tem contato de WhatsApp cadastrado. A guia pode ir por e-mail.");
      if (!recebem.length) throw recusa("SEM_OPT_IN", "O contato de WhatsApp desta empresa não tem opt-in registrado. Registre a autorização no cadastro; até lá a guia vai por e-mail.");
      // ⚠ O RAMO "JÁ ENVIADA" É ALCANÇÁVEL OFFLINE de propósito: sem ele, a confirmação de reenvio
      // — a decisão do dono de 05/09/2026 — só apareceria em produção. Mock que esconde ramo é
      // defeito conhecido desta casa.
      if (mockGuiasEnviadasWhatsapp.has(String(guideId)) && reenviar !== true) {
        throw recusa("GUIA_JA_ENVIADA", "Esta guia já foi enviada ao cliente por WhatsApp.");
      }
      mockGuiasEnviadasWhatsapp.add(String(guideId));
      const guiaEnviada = (mockGuidesByCompany.get(companyId) || []).find(g => g.id === guideId);
      if (guiaEnviada?.parcelamentoId) guiaEnviada.envio = { jaEnviada: true, canais: [
        ...(guiaEnviada.envio?.canais || []).filter(c => c.canal !== "WHATSAPP"),
        ...recebem.map(c => ({ canal: "WHATSAPP", status: "enviado", destino: c.telefoneE164, em: new Date().toISOString() })),
      ] };
      return {
        ok: true, guideId, enviada: true, canal: "WHATSAPP",
        destino: recebem[0].telefoneE164, destinatarios: recebem.length, enviadas: recebem.length, aceitas: recebem.length, falhas: 0, parcial: false, estado: "aceito",
        resultados: recebem.map(c => ({ ok: true, estado: "aceito", destino: c.telefoneE164, providerMessageId: `wamid.mock.${c.id}.${Date.now()}` })),
        providerMessageId: `wamid.mock.${Date.now()}`,
      };
    },
    async preverLoteWhatsapp({ competencia, mesVencimento, portalClientIds, guideIds } = {}) {
      await delay(250);
      if (mesVencimento) {
        mockUltimaPreviaWhatsapp = previaVencimentoMock(mockCompanies, mockContatosWhatsapp, { mesVencimento, portalClientIds, guideIds });
        return mockUltimaPreviaWhatsapp;
      }
      if (!/^\d{4}-\d{2}$/.test(String(competencia || ""))) {
        const e = new Error("Informe a competência no formato AAAA-MM."); e.status = 400; e.code = "COMPETENCIA_INVALIDA"; throw e;
      }
      const ids = Array.isArray(portalClientIds) && portalClientIds.length ? portalClientIds.map(String) : mockCompanies.map((c) => c.companyId);
      const linhas = [];
      mockCompanies.forEach((c, idx) => {
        if (!ids.includes(String(c.companyId))) return;
        const contatos = mockContatosWhatsapp[String(c.companyId)] || [];
        const recebe = contatos.find((k) => k.ativo !== false && k.optInEm);
        const jaEnviada = idx === 2;
        let motivo = null;
        if (jaEnviada) motivo = "GUIA_JA_ENVIADA";
        else if (!contatos.length) motivo = "SEM_CONTATO";
        else if (!recebe) motivo = "SEM_OPT_IN";
        linhas.push({
          guideId: `mock-guia-das-${c.companyId}`, portalClientId: c.companyId, empresa: c.razao, cnpj: c.cnpj,
          tipo: "SIMPLES", tipoLabel: "DAS", competencia, valor: 500 + idx * 37.5, vencimento: `${competencia}-20`,
          jaEnviada, canalSugerido: motivo ? "EMAIL" : "WHATSAPP",
          destino: recebe?.telefoneE164 || null, contatoNome: recebe?.nome || null,
          motivo, aviso: motivo ? `Cai para e-mail: ${motivo}` : null,
        });
      });
      const previa = {
        competencia,
        canal: { disponivel: true, motivo: null, mensagem: null },
        linhas,
        resumo: {
          total: linhas.length,
          porWhatsapp: linhas.filter((l) => l.canalSugerido === "WHATSAPP").length,
          porEmail: linhas.filter((l) => l.canalSugerido === "EMAIL").length,
          jaEnviadas: linhas.filter((l) => l.jaEnviada).length,
        },
      };
      mockUltimaPreviaWhatsapp = previa;
      return { ok: true, ...previa };
    },
    async executarLoteWhatsapp({ competencia, mesVencimento, assinatura, guideIds, conferencia, enviarPorEmail = true } = {}) {
      await delay(600);
      if (mesVencimento && (mockUltimaPreviaWhatsapp?.assinatura !== assinatura || assinatura !== JSON.stringify(guideIds))) throw Object.assign(new Error("Confira novamente o lote."), { code: "CONFERENCIA_DIVERGENTE" });
      // ⚠ Sem `this`: no modo `real_with_mock_fallback` a função é chamada solta, e `this` seria
      //   `undefined`. A prévia é pré-requisito aqui como no servidor (que a recalcula por dentro).
      const previa = mockUltimaPreviaWhatsapp && mockUltimaPreviaWhatsapp.competencia === competencia ? mockUltimaPreviaWhatsapp : null;
      if (!previa) { const e = new Error("Gere a prévia do lote antes de enviar."); e.status = 400; e.code = "CONFERENCIA_OBRIGATORIA"; throw e; }
      previa.linhas.forEach(l => acompanhamentoMock.conferirEnvioGuiaAcompanhamento(l.portalClientId, l.guideId));
      if (!conferencia) { const e = new Error("Confira os números da prévia antes de enviar."); e.status = 400; e.code = "CONFERENCIA_OBRIGATORIA"; throw e; }
      const r = previa.resumo;
      if (Number(conferencia.total) !== r.total || Number(conferencia.porWhatsapp) !== r.porWhatsapp || Number(conferencia.porEmail) !== r.porEmail) {
        const e = new Error("Os números conferidos não batem com a prévia atual. Recarregue a prévia e confira de novo."); e.status = 409; e.code = "CONFERENCIA_DIVERGENTE"; throw e;
      }
      const porWhatsapp = previa.linhas.filter((l) => l.canalSugerido === "WHATSAPP");
      const porEmail = previa.linhas.filter((l) => l.canalSugerido === "EMAIL");
      if (mesVencimento) {
        const alvos = [...porWhatsapp, ...(enviarPorEmail ? porEmail : [])];
        enviarVencimentoMock([...new Set(alvos.map((l) => l.portalClientId))].map((portalClientId) => {
          const ids = alvos.filter((l) => l.portalClientId === portalClientId).map((l) => l.guideId);
          return { portalClientId, mesVencimento, guideIds: ids, assinatura: JSON.stringify(ids) };
        }));
      }
      return {
        ok: true,
        competencia,
        canal: previa.canal,
        resumo: r,
        whatsapp: {
          total: porWhatsapp.length,
          enviadas: porWhatsapp.length,
          jaEnviadas: 0,
          falhas: [],
          resultados: porWhatsapp.map((l) => ({ ...l, ok: true, enviada: true, providerMessageId: `wamid.mock.${l.guideId}` })),
        },
        email: { total: porEmail.length, guideIds: porEmail.map((l) => l.guideId), linhas: porEmail, executado: enviarPorEmail, enviadas: enviarPorEmail ? porEmail.length : 0, erros: 0 },
      };
    },
    async getPagamentosPendentes(companyId, competencia) {
      return { itens: pagamentosDisponiveis((mockEntriesByCompany.get(companyId) || []).filter(e => e.tipo === 'PROVISAO'), competencia) };
    },
    async listPendenciasContabeis(companyId) {
      const fechamentos = Object.fromEntries([...mockMonthlyCirculars.values()].filter(c => c.portalClientId === companyId && c.fechadoContabilEm).map(c => [c.competencia, { fechadoEm: c.fechadoContabilEm }]));
      const entries = (mockEntriesByCompany.get(companyId) || []).filter(e => e.tipo === 'PROVISAO');
      return { itens: projetarPendenciasContabeis(entries.map(e => sinalizarPendenciaFechamento(e, fechamentos))) };
    },
    async getCircular(companyId, { year } = {}) {
      await delay();
      prepararInssPagoMock(companyId);
      const y = year || new Date().getFullYear();
      const meses = Array.from({ length: 12 }, (_, i) => `${y}-${String(i + 1).padStart(2, "0")}`);
      const list = mockEntriesByCompany.get(companyId) || [];
      const provisoes = list.filter(
        (e) => e.tipo === "PROVISAO" && ["ABERTO", "PARCIAL", "PAGO"].includes(e.statusPagamento) && meses.includes(e.competencia)
      );
      const receitas = {};
      for (const e of list.filter((e) => e.tipo === "RECEITA" && meses.includes(e.competencia))) {
        const total = (e.lines || []).filter((l) => l.tipo === "D").reduce((s, l) => s + Number(l.valor || 0), 0);
        receitas[e.competencia] = (receitas[e.competencia] || 0) + total;
      }
      // Fixture: uma provisão ABERTA garante o botão "Dar baixa" no mock (o modal de baixa só
      // aparece a partir dela). Sem isso não dá pra conferir o modal sem backend.
      //
      // ⚠ São DUAS abertas, com vencimentos opostos de propósito: uma já vencida e uma ainda no
      // prazo. A distinção "vencida × a vencer" é a mudança central da Circular, e com uma única
      // fixture (ou com guias sem `vencimento`) ela seria invisível offline — o mock mostraria a
      // tela antiga e passaria a impressão de que nada mudou.
      if (provisoes.length === 0) {
        const hoje = new Date();
        const diasAtras = (n) => new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() - n).toISOString();
        const daquiA = (n) => new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() + n).toISOString();
        provisoes.push({
          id: "mock-provisao-das",
          competencia: meses[5],
          tipo: "PROVISAO",
          subtipo: "DAS",
          eventType: "DAS_SIMPLES",
          statusPagamento: "ABERTO",
          valor: 1234.56,
          totalD: 1234.56,
          totalC: 1234.56,
          lines: [
            { conta: "265", tipo: "D", valor: 1234.56, ordem: 0 },
            { conta: "553", tipo: "C", valor: 1234.56, ordem: 1 },
          ],
          baixas: [],
          // Vencida há 12 dias e JÁ ENVIADA por WhatsApp — exercita o vermelho com contagem de
          // atraso e a linha "Enviada ao cliente" saindo de `envios`, não de `emailStatus`.
          sourceGuide: {
            id: "mock-guia-das", tipo: "DAS", vencimento: diasAtras(12),
            paymentStatus: "OPEN", emailStatus: "PENDING",
            envios: [{ canal: "WHATSAPP", status: "entregue", destino: "5521999998888", enviadoEm: diasAtras(14), entregueEm: diasAtras(14) }],
          },
        });
        provisoes.push({
          id: "mock-provisao-inss",
          competencia: meses[6],
          tipo: "PROVISAO",
          subtipo: "INSS",
          eventType: "INSS",
          statusPagamento: "ABERTO",
          valor: 487.3,
          totalD: 487.3,
          totalC: 487.3,
          lines: [
            { conta: "240", tipo: "D", valor: 487.3, ordem: 0 },
            { conta: "553", tipo: "C", valor: 487.3, ordem: 1 },
          ],
          baixas: [],
          // Ainda no prazo e NÃO enviada — o âmbar "A vencer · dd/mm" e o "ainda não" do envio.
          sourceGuide: {
            id: "mock-guia-inss", tipo: "INSS", vencimento: daquiA(9),
            paymentStatus: "OPEN", emailStatus: "PENDING", envios: [],
          },
        });

        // ⚠ PIS e COFINS da MESMA competência, com VALORES DIFERENTES e vindos do MESMO DARF.
        // É a fixture que torna o defeito visível: enquanto os dois compartilhavam o subtipo
        // `PIS_COFINS`, a matriz (indexada por `subtipo__competencia`) descartava um deles — a
        // célula mostrava 1.100,00 OU 4.800,00, nunca os dois, e o "Total em aberto" somava 5.900,00.
        // Valores distintos de propósito: se voltarem a colidir, dá para ver QUAL sumiu.
        const darfLp = {
          id: "mock-guia-darf-lp", tipo: "OUTRA", vencimento: daquiA(11),
          paymentStatus: "OPEN", emailStatus: "PENDING", envios: [],
        };
        provisoes.push({
          id: "mock-provisao-pis",
          competencia: meses[6],
          tipo: "PROVISAO", subtipo: "PIS", eventType: "DARF_PIS",
          statusPagamento: "ABERTO",
          valor: 1100, totalD: 1100, totalC: 1100,
          lines: [
            { conta: "268", tipo: "D", valor: 1100, ordem: 0 },
            { conta: "553", tipo: "C", valor: 1100, ordem: 1 },
          ],
          baixas: [], sourceGuide: darfLp,
        });
        provisoes.push({
          id: "mock-provisao-cofins",
          competencia: meses[6],
          tipo: "PROVISAO", subtipo: "COFINS", eventType: "DARF_COFINS",
          statusPagamento: "ABERTO",
          valor: 4800, totalD: 4800, totalC: 4800,
          lines: [
            { conta: "269", tipo: "D", valor: 4800, ordem: 0 },
            { conta: "553", tipo: "C", valor: 4800, ordem: 1 },
          ],
          baixas: [], sourceGuide: darfLp,
        });
      }

      const guiaPaga = (mockGuidesByCompany.get(companyId) || []).find((g) => g.id === `mock-inss-pago-${companyId}` && meses.includes(g.competencia));
      if (guiaPaga) {
        const baixa = list.find((e) => e.sourceGuideId === guiaPaga.id && e.tipo === "BAIXA");
        const pago = baixa ? (baixa.lines || []).filter((l) => l.tipo === "D").reduce((s, l) => s + Number(l.valor), 0) : null;
        const valor = pago ?? 1000;
        provisoes.push({ id: `synthetic-inss-${guiaPaga.id}`, competencia: guiaPaga.competencia,
          tipo: "PROVISAO", subtipo: "INSS", eventType: "INSS_GUIDE_SYNTHETIC", synthetic: true,
          statusPagamento: baixa ? "PAGO" : "ABERTO", valor, totalD: valor, totalC: valor, valorObrigacao: 1000,
          sourceGuide: guiaPaga, baixaEntry: baixa || null, baixas: baixa ? [{ id: baixa.id }] : [],
          recalculatedToValor: 1100,
          pagamentoEfetivo: baixa ? { total: pago, principal: pago, juros: 0, multa: 0, composicaoConhecida: true,
            fonte: "BAIXA_CONTABIL", divergencia: pago !== 1000, data: baixa.data, estadoContabil: baixa.status } : null,
          lines: [{ conta: "INSS", tipo: "D", valor, ordem: 0 }, { conta: "INSS", tipo: "C", valor, ordem: 1 }] });
      }

      // ⚠ A PARCELA JÁ PAGA — a única fixture com `baixas`, e por isso a única célula que oferece
      // "↩ Desfazer baixa". Depois do estorno ela volta ABERTA, com a guia de novo `OPEN`: é o
      // aceite do fluxo ("a parcela volta para a fila") acontecendo de verdade offline, e não um
      // recarregamento que devolve a tela idêntica.
      //
      // ⚠ FORA do `if (provisoes.length === 0)` de propósito. As demais fixtures são um fallback
      // para empresa sem lançamento; esta cobre um FLUXO, e dentro do `if` ela desaparecia
      // exatamente nas empresas que têm dados — que são as que alguém abre para conferir.
      const compEstorno = mockEstornoCompetencia();
      if (meses.includes(compEstorno)) {
        const estornada = mockLoteJaEstornado(companyId);
        const hojeMenos = (n) => {
          const d = new Date();
          d.setDate(d.getDate() - n);
          return d.toISOString();
        };
        provisoes.push({
          id: MOCK_ESTORNO_PROVISAO_ID,
          competencia: compEstorno,
          tipo: "PROVISAO", subtipo: "DAS", eventType: "PARC_DAS_PAGAMENTO",
          statusPagamento: estornada ? "ABERTO" : "PAGO",
          valor: MOCK_ESTORNO_TOTAL, totalD: MOCK_ESTORNO_TOTAL, totalC: MOCK_ESTORNO_TOTAL,
          lines: [
            { conta: "553", tipo: "D", valor: MOCK_ESTORNO_TOTAL, ordem: 0 },
            { conta: "111", tipo: "C", valor: MOCK_ESTORNO_TOTAL, ordem: 1 },
          ],
          baixas: estornada ? [] : MOCK_ESTORNO_LOTE.map((l) => ({ id: l.id })),
          sourceGuide: {
            id: MOCK_ESTORNO_GUIA_ID, tipo: "DAS", vencimento: hojeMenos(20),
            paymentStatus: estornada ? "OPEN" : "PAID",
            paymentStatusSource: estornada ? null : "MANUAL",
            paymentConfirmedAt: estornada ? null : hojeMenos(18),
            emailStatus: "SENT", envios: [],
          },
        });
      }
      // ⚠ O mock NUNCA devolvia `extrato`, então a coluna "Extrato" da Circular (os PDFs da
      // declaração e do recibo do PGDAS-D) era invisível offline — não dava para conferir nem o
      // botão, nem o aviso de arquivo ausente, nem o selo "◌ zerado". Três meses cobrindo os três
      // casos que a tela precisa distinguir.
      const extrato = {
        [meses[3]]: { temDeclaracao: true, temRecibo: true, semFaturamento: false },
        [meses[4]]: { temDeclaracao: true, temRecibo: false, semFaturamento: true },
        [meses[5]]: { temDeclaracao: true, temRecibo: true, semFaturamento: false },
      };
      const fechamentos = Object.fromEntries([...mockMonthlyCirculars.values()].filter(c => c.portalClientId === companyId && c.fechadoContabilEm).map(c => [c.competencia, { fechadoEm: c.fechadoContabilEm }]));
      return { year: y, fechamentos, provisoes: provisoes.map(entry => sinalizarPendenciaFechamento(comRecalculoGuiaMock(companyId, entry), fechamentos)), receitas, extrato };
    },
    async getCircularAccountingEntries(companyId, competencia) {
      await delay();
      const circular = getCircularRecord(companyId, competencia);
      const list = mockEntriesByCompany.get(companyId) || [];
      const entries = list.filter((entry) => entry.competencia === competencia && entry.origem === "SERPRO")
        .map((entry) => comRecalculoGuiaMock(companyId, entry));
      return { circular, entries, allEntries: entries };
    },
    async updateCircular(companyId, competencia, input = {}) {
      await delay();
      const receitaServicos = Number(input.receitaServicos ?? 0);
      const receitaVendas = Number(input.receitaVendas ?? 0);
      const receitaBruta = input.receitaBruta != null ? Number(input.receitaBruta) : receitaServicos + receitaVendas;
      const circular = {
        id: `mock-circular-${companyId}-${competencia}`,
        portalClientId: companyId,
        competencia,
        receitaBruta,
        receitaServicos,
        receitaVendas,
        dasTotal: input.dasTotal ?? null,
        inssTotal: input.inssTotal ?? null,
        inssVencimento: input.inssVencimento ? new Date(input.inssVencimento).toISOString() : null,
        inssPdfFileId: input.inssPdfFileId || null,
        inssPdfUrl: input.inssPdfUrl || null,
        inssStatus: input.inssStatus || null,
        metadata: input.metadata || null,
        hasAccountingDivergence: false,
        accountingDivergenceMessage: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      mockMonthlyCirculars.set(makeCircularKey(companyId, competencia), circular);
      synthesizeCircularEntries(companyId, circular);
      return { ok: true, circular, accounting: { ok: true, generatedEntries: [] } };
    },
    async getPgdasHistorico(companyId, competencia) {
      await delay();
      const c = mockMonthlyCirculars.get(makeCircularKey(companyId, competencia));
      return { ok: true, competencia, atualId: c?.pgdasNumeroDeclaracao || null, mudancaDetectada: false,
        ultimaConsultaEm: c?.serproLastSyncAt || null, ultimaConsultaStatus: c?.serproSyncStatus || null,
        versoes: c?.pgdasNumeroDeclaracao ? [{ id: c.pgdasNumeroDeclaracao, numeroDeclaracao: c.pgdasNumeroDeclaracao,
          receitaBruta: c.receitaBruta, dasTotal: c.dasTotal, legado: true, atual: true, consultadaEm: c.serproLastSyncAt,
          temDeclaracao: !!c.pgdasDeclaracaoFileId, temRecibo: !!c.pgdasReciboFileId }] : [] };
    },
    async syncPgdasCircular(companyId, competencia, input = {}) {
      await delay();
      const company = mockCompanies.find((item) => item.companyId === companyId);
      if (!company) throw new Error("PORTAL_COMPANY_NOT_FOUND");
      const receitaBruta = Number(faker.finance.amount({ min: 15000, max: 95000, dec: 2 }));
      const isServico = faker.datatype.boolean();
      const receitaServicos = isServico ? receitaBruta : 0;
      const receitaVendas = isServico ? 0 : receitaBruta;
      const dasTotal = Number(faker.finance.amount({ min: 800, max: 8000, dec: 2 }));
      const circular = {
        id: `mock-circular-${companyId}-${competencia}`,
        portalClientId: companyId,
        competencia,
        receitaBruta,
        receitaServicos,
        receitaVendas,
        dasTotal,
        inssTotal: 0,
        pgdasNumeroDeclaracao: `${company.cnpj.replace(/\D/g, "").slice(0, 8)}${competencia.replace(/\D/g, "")}001`,
        pgdasDeclaracaoFileId: `mock-pgdas-declaracao-${companyId}-${competencia}.pdf`,
        pgdasDeclaracaoFileUrl: `file:///mock/${companyId}/${competencia}-pgdas-declaracao.pdf`,
        pgdasReciboFileId: `mock-pgdas-recibo-${companyId}-${competencia}.pdf`,
        pgdasReciboFileUrl: `file:///mock/${companyId}/${competencia}-pgdas-recibo.pdf`,
        receitaStatus: "SUCCESS",
        dasStatus: "SUCCESS",
        serproSyncStatus: "SUCCESS",
        serproLastSyncAt: new Date().toISOString(),
        serproLastError: null,
        metadata: {
          integrationSource: "SERPRO_PGDASD_DECLARACAO",
          sistema: "PGDASD",
          servico: "CONSULTIMADECREC14",
        },
        hasAccountingDivergence: false,
        accountingDivergenceMessage: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      mockMonthlyCirculars.set(makeCircularKey(companyId, competencia), circular);
      if (!input.somenteDocumentos) synthesizeCircularEntries(companyId, circular);
      return { ok: true, result: { company: { id: companyId, razao: company.razao, cnpj: company.cnpj }, circular, accounting: { ok: true, generatedEntries: [] } } };
    },
    async approveAccountingEntry(companyId, entryId) {
      await delay();
      const list = mockEntriesByCompany.get(companyId) || [];
      const idx = list.findIndex((entry) => entry.id === entryId);
      if (idx < 0) throw new Error("lancamento_nao_encontrado");
      list[idx] = { ...list[idx], status: "CONFIRMADO", updatedAt: new Date().toISOString() };
      mockEntriesByCompany.set(companyId, list);
      return { ok: true, entry: list[idx] };
    },
    async previewOFX() {
      await delay(400);
      // Mock: parte das linhas vem com match (simulando histórico salvo), parte sem.
      const SAMPLE_DESCS = [
        { desc: "PAGAMENTO FORNECEDOR", match: { historicoSugerido: "Pagamento fornecedor", contaDebito: "411", contaCredito: "5", matchType: "exact", usageCount: 4, scope: "COMPANY" } },
        { desc: "TARIFA BANCARIA", match: { historicoSugerido: "Tarifa bancária", contaDebito: "425", contaCredito: "5", matchType: "exact", usageCount: 12, scope: "GLOBAL" } },
        { desc: "TED RECEBIDA CLIENTE XYZ 12345", match: null },
        { desc: "COMPRA CARTAO POSTO ABC", match: null },
        { desc: "DEBITO AUTOMATICO LUZ", match: { historicoSugerido: "Energia elétrica", contaDebito: "423", contaCredito: "5", matchType: "substring", usageCount: 2, scope: "COMPANY" } },
      ];
      const transactions = Array.from({ length: faker.number.int({ min: 3, max: 8 }) }).map((_, idx) => {
        const sample = faker.helpers.arrayElement(SAMPLE_DESCS);
        return {
          rowIndex: idx,
          fitId: faker.string.alphanumeric(12),
          trnType: "DEBIT",
          data: faker.date.recent({ days: 30 }).toISOString().slice(0, 10),
          descricaoOfx: sample.desc,
          valor: Number(faker.finance.amount({ min: 50, max: 5000, dec: 2 })),
          sinal: "DEBITO",
          match: sample.match,
        };
      });
      return { ok: true, transactions, total: transactions.length };
    },
    async importOFX(companyId, { transactions = [] } = {}) {
      await delay(600);
      const loteImportacao = `OFX-${Date.now()}`;
      const list = mockEntriesByCompany.get(companyId) || [];
      for (const t of transactions) {
        const data = t.data ? new Date(t.data) : new Date();
        const valor = Number(t.valor || 0);
        const entryId = faker.string.uuid();
        list.push({
          id: entryId,
          portalClientId: companyId,
          data: data.toISOString(),
          competencia: `${data.getUTCFullYear()}-${String(data.getUTCMonth() + 1).padStart(2, "0")}`,
          historico: t.historico || t.descricaoOfx || "",
          tipo: t.tipo || "DESPESA",
          subtipo: null,
          origem: "OFX",
          loteImportacao,
          status: "RASCUNHO",
          statusPagamento: "NA",
          openEntryId: null,
          lines: [
            { id: faker.string.uuid(), entryId, conta: t.contaDebito, tipo: "D", valor, ordem: 0 },
            { id: faker.string.uuid(), entryId, conta: t.contaCredito, tipo: "C", valor, ordem: 1 },
          ],
          totalD: valor, totalC: valor, valor,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
      }
      mockEntriesByCompany.set(companyId, list);
      return { ok: true, created: transactions.length, failed: 0, loteImportacao };
    },
    /**
     * ── Importação de Excel — o PAR do OFX acima ────────────────────────────────────────────
     *
     * ⚠ Estes dois só existiam no `realApi`, e por isso o modal era INCONFERÍVEL offline: o
     * "Pré-visualizar" morria em `api.previewExcelImport is not a function` e a tabela de revisão
     * — que é a tela inteira — nunca chegava a renderizar. No modo em que ela se desenvolve.
     *
     * A forma é a da rota (`POST /entries/import/excel`, `routes/firm/accountingEntries.js`):
     *   preview → `{ ok, transactions: [{ rowIndex, data, descricao, valor, match }], total }`
     *   commit  → `{ ok, created, failed, loteImportacao, details: { created[], failed[] } }`
     *
     * ⚠ `match` é o objeto INTEIRO de `findHistoricoMatches`, não só as duas contas que o
     * `renderImportExcelModal` lê hoje. Devolver `{matchType, contaDebito, contaCredito}` passaria
     * na tela de hoje e mentiria para a próxima que ler `usageCount` ou `scope` — é o mesmo motivo
     * pelo qual o `previewOFX` daqui de cima carrega o match completo.
     */
    async previewExcelImport(companyId, file) {
      await delay(400);
      // A rota devolve 400 `file_required` sem arquivo. O modal já barra antes, mas mock que
      // aceita o que o servidor recusa é uma recusa descoberta em produção.
      if (!file) throw mockRecusa("file_required", "Selecione um arquivo Excel.");

      // ⚠ O mock NÃO parseia a planilha (o `xlsx` é do backend) — o que ele espelha é o RESULTADO
      // do parse. Por isso as linhas são FIXAS, e não sorteadas como no OFX: elas cobrem de
      // propósito os três desfechos que a revisão desenha — casada exata, casada parcial (o
      // substring do backend) e pendente. Sorteio devolveria ora uma tela, ora outra.
      const AMOSTRA = [
        { descricao: "PAGO ALUGUEL", valor: 3200 },                    // exato   → 426 / 1
        { descricao: "PAGO CONTA DE ENERGIA CEMIG", valor: 418.77 },   // parcial → 464 / 5
        { descricao: "MERCADO CENTRAL", valor: 88 },                   // pendente
        { descricao: "TARIFA PACOTE DE SERVICOS", valor: 34.9 },       // pendente
        { descricao: "PAGO INTERNET", valor: 199.9 },                  // exato   → 465 / 5
        { descricao: "COMPRA DE MATERIAL DE ESCRITORIO", valor: 256.4 }, // pendente
      ];

      // ⚠ Datas no mês ANTERIOR, que é a competência com que a aba Lançamentos abre
      // (`competenciaPadrao`). Linhas fora dela seriam importadas e a lista continuaria vazia: o
      // modal diria "6 linhas importadas" e a tela atrás dele não mostraria nenhuma.
      const hoje = new Date();
      const mesAnterior = new Date(Date.UTC(hoje.getFullYear(), hoje.getMonth() - 1, 1));
      const diaDoMes = (d) =>
        `${mesAnterior.getUTCFullYear()}-${String(mesAnterior.getUTCMonth() + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

      const transactions = AMOSTRA.map((linha, i) => ({
        // `rowIndex` é a linha da PLANILHA (o parser conta do 0, e a 0 é o cabeçalho), não o
        // índice do array — é ele que volta no commit nomeando a linha que falhou.
        rowIndex: i + 1,
        data: diaDoMes(2 + i * 4),
        descricao: linha.descricao,
        valor: linha.valor,
        match: acharMatchDeHistorico(companyId, linha.descricao),
      }));
      return { ok: true, transactions, total: transactions.length };
    },
    /**
     * ⚠ A assinatura é a do real: um ARRAY de transações, **não** `{ transactions }` como o
     * `importOFX` logo acima. Os dois modais chamam diferente e o mock segue cada um.
     */
    async commitExcelImport(companyId, transactions) {
      await delay(600);
      const linhas = Array.isArray(transactions) ? transactions : [];
      if (!linhas.length) throw mockRecusa("transactions_required", "Nenhum lançamento para importar.");

      const loteImportacao = `EXCEL-${Date.now()}`;
      const list = mockEntriesByCompany.get(companyId) || [];
      const compList = mockHistoricosByCompany.get(companyId) || [];
      const created = [];
      const failed = [];

      for (const t of linhas) {
        const contaDebito = String(t.contaDebito || "").trim();
        const contaCredito = String(t.contaCredito || "").trim();
        const valor = Number(t.valor);
        const descricao = String(t.descricao || "").trim();
        const dataStr = String(t.data || "").slice(0, 10);
        // Mesma recusa da rota: importa com ≥1 conta preenchida; só pula quando as DUAS faltam
        // (a outra se aprende depois). `failed` é contagem E lista — a linha que ficou de fora
        // tem nome, senão "5 de 6" não diz qual.
        if ((!contaDebito && !contaCredito) || !descricao || !valor || !dataStr) {
          failed.push({ rowIndex: t.rowIndex, reason: "campos_obrigatorios" });
          continue;
        }
        const data = new Date(`${dataStr}T00:00:00.000Z`);
        if (Number.isNaN(data.getTime())) {
          failed.push({ rowIndex: t.rowIndex, reason: "data_invalida" });
          continue;
        }
        // ⚠ Mesma recusa POR LINHA da rota: conta de agregação não recebe lançamento (ECD, I250).
        // O lote não cai por causa dela — 1 linha errada não derruba 200 boas.
        const recusaLinha = _recusaContaSinteticaMock(companyId, [{ conta: contaDebito }, { conta: contaCredito }]);
        if (recusaLinha) {
          failed.push({ rowIndex: t.rowIndex, reason: "conta_sintetica", contas: recusaLinha.contas });
          continue;
        }

        const entryId = faker.string.uuid();
        list.push({
          id: entryId,
          portalClientId: companyId,
          data: data.toISOString(),
          competencia: `${data.getUTCFullYear()}-${String(data.getUTCMonth() + 1).padStart(2, "0")}`,
          historico: descricao,
          tipo: String(t.tipo || "DESPESA").toUpperCase(),
          subtipo: null,
          origem: "EXCEL",
          loteImportacao,
          status: "RASCUNHO",
          statusPagamento: "NA",
          openEntryId: null,
          lines: [
            { id: faker.string.uuid(), entryId, conta: contaDebito, tipo: "D", valor, ordem: 0 },
            { id: faker.string.uuid(), entryId, conta: contaCredito, tipo: "C", valor, ordem: 1 },
          ],
          totalD: valor, totalC: valor, valor,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
        created.push({ rowIndex: t.rowIndex, entryId });

        // Auto-save do histórico, como `upsertHistoricoFromImport` faz no commit real (e com a
        // mesma condição: só com as DUAS contas). É o que a própria tela promete — "a partir dali
        // ficam memorizadas para próximos imports" —, e sem isso o segundo preview do mock
        // continuaria pendente, desmentindo a frase offline.
        if (contaDebito && contaCredito) {
          const existente = compList.find((h) => h.text === descricao);
          if (existente) {
            existente.usageCount += 1;
          } else {
            compList.push({
              id: faker.string.uuid(), createdByUserId: "mock-user", companyPortalClientId: companyId,
              text: descricao, contaDebito, contaCredito, usageCount: 1, scope: "COMPANY",
            });
          }
        }
      }

      mockEntriesByCompany.set(companyId, list);
      mockHistoricosByCompany.set(companyId, compList);
      return {
        ok: true,
        created: created.length,
        failed: failed.length,
        loteImportacao,
        details: { created, failed },
      };
    },
    /**
     * ⚠ CSV DE VERDADE, não `#mock-...`.
     * Devolvendo uma âncora falsa, `handleExportEntriesCsv` batia em `url.startsWith("#")` e
     * abortava com "não disponível no modo mock" — e junto com ele abortavam a marcação de
     * exportado, o feedback de quantos foram marcados e o alerta de reexportação. Ou seja: o ciclo
     * inteiro da exportação era inconferível offline, que é justamente onde ele se confere.
     * `data:` URL é buscável por `fetch` e vira blob igual à resposta do servidor.
     */
    /**
     * Relatório de resumo — calculado sobre os MESMOS lançamentos do mock.
     *
     * ⚠ Inclui a competência SEM lançamento com `semLancamento: true`, como o backend. Um mock que
     * devolvesse só os meses com movimento faria a série parecer contínua offline e esconderia
     * justamente o caso que a tela trata em separado (barra tracejada e "sem lançamento").
     */
    async getRelatorioResumo(companyId, de, ate) {
      await delay(160);
      const lista = (mockEntriesByCompany.get(companyId) || [])
        .filter((e) => e.competencia >= de && e.competencia <= ate)
        .filter((e) => String(e.tipo || "").toUpperCase() !== "PARCELA");
      const porComp = new Map();
      for (const e of lista) {
        if (!porComp.has(e.competencia)) porComp.set(e.competencia, { competencia: e.competencia, porTipo: {}, total: 0 });
        const b = porComp.get(e.competencia);
        const v = (e.lines || []).filter((l) => String(l.tipo).toUpperCase() === "D").reduce((s, l) => s + Number(l.valor || 0), 0);
        const tipo = String(e.tipo || "OUTRO").toUpperCase();
        b.porTipo[tipo] = (b.porTipo[tipo] || 0) + v;
        b.total += v;
      }
      const linhas = [];
      let [ano, mes] = de.split("-").map(Number);
      const [af, mf] = ate.split("-").map(Number);
      while (ano < af || (ano === af && mes <= mf)) {
        const comp = `${ano}-${String(mes).padStart(2, "0")}`;
        linhas.push(porComp.get(comp) || { competencia: comp, porTipo: {}, total: 0, semLancamento: true });
        mes += 1; if (mes > 12) { mes = 1; ano += 1; }
      }
      return { ok: true, de, ate, linhas };
    },

    // ── Entrega por arquivo (EFD-Contribuições, ECD, ECF) ─────────────────
    async getEntregasObrigacao(companyId, tipo) {
      await delay(120);
      const entregas = [...mockEntregasObrigacao.values()]
        .filter((e) => e.portalClientId === companyId && e.tipo === tipo)
        .sort((a, b) => b.competencia.localeCompare(a.competencia));
      return { ok: true, tipo, entregas };
    },
    async salvarEntregaObrigacao(companyId, tipo, competencia, patch = {}) {
      await delay(180);
      const chave = `${companyId}|${tipo}|${competencia}`;
      const atual = mockEntregasObrigacao.get(chave) || { portalClientId: companyId, tipo, competencia };
      const novo = { ...atual };
      // ⚠ Mesma regra parcial da rota real: só o que veio é tocado. Se o mock zerasse os outros
      // campos, anexar o recibo apagaria o arquivo AQUI e não em produção — e o mock mentiria
      // sobre o próprio fluxo que existe para exercitar.
      for (const c of ["arquivoFileId", "arquivoNome", "reciboFileId", "reciboNome", "observacao"]) {
        if (patch[c] !== undefined) novo[c] = patch[c] || null;
      }
      if (patch.transmitida === true) novo.transmitidaEm = new Date().toISOString();
      if (patch.transmitida === false) novo.transmitidaEm = null;
      mockEntregasObrigacao.set(chave, novo);
      return { ok: true, entrega: novo };
    },

    getEntriesExportCsvUrl(companyId, params = {}) {
      const ini = params.competenciaInicio || params.competencia || "";
      const fim = params.competenciaFim || params.competencia || "";
      const lista = (mockEntriesByCompany.get(companyId) || [])
        .filter((e) => (!ini || e.competencia >= ini) && (!fim || e.competencia <= fim))
        .filter((e) => String(e.tipo || "").toUpperCase() !== "PARCELA");
      const linhas = ["Data;Debito;Credito;Historico;Valor"];
      for (const e of lista) {
        const d = (e.lines || []).find((l) => String(l.tipo).toUpperCase() === "D");
        const c = (e.lines || []).find((l) => String(l.tipo).toUpperCase() === "C");
        const valor = Number(d?.valor || c?.valor || 0).toFixed(2).replace(".", ",");
        linhas.push([e.data || "", d?.conta || "", c?.conta || "", String(e.historico || "").replace(/;/g, ","), valor].join(";"));
      }
      return `data:text/csv;charset=utf-8,${encodeURIComponent(`\uFEFF${linhas.join("\n")}`)}`;
    },

    /**
     * Emissão de NFS-e no mock.
     *
     * ⚠ RECUSA COM AS MESMAS REGRAS DO VALIDADOR REAL (`validators/nfsePayload.js`). Um mock que
     * aceita tudo faz o wizard parecer pronto e esconde exatamente o que ele existe para evitar:
     * mandar para a prefeitura um payload que o servidor recusaria.
     *
     * Devolve `issued` — o caminho `pending` (prefeitura demorando) é real, mas simulá-lo aqui
     * exigiria inventar um relógio de retorno que não corresponde a nada.
     *
     * ⚠ RECUSA TAMBÉM SEM `totTrib.pTotTribSN`, e essa é a recusa que importa.
     * Sendo a nota declarada como Simples, o servidor exige o percentual: sem ele lança
     * `MISSING_P_TOT_TRIB_SN`. O mock aceitava o payload sem o campo — ou seja, o assistente
     * parecia completo offline e falharia 100% das vezes no real, com o erro chegando ao banco como
     * `rejected` (rejeição fiscal) por não ser mapeado na rota. Com a recusa aqui, dá para caminhar
     * o caso de falta sem emitir nada em lugar nenhum.
     *
     * ⚠⚠ E ELA DEIXOU DE VALER PARA TODA EMPRESA (18/08/2026). O texto acima dizia que
     * "o `NfseService` declara toda empresa como `opSimpNac=3`" — não declara mais: o regime real
     * decide, e a empresa do Lucro Presumido sai como `opSimpNac=1`. Ela NÃO manda `pTotTribSN`
     * (esse número é do extrato do PGDAS-D, que ela não tem) e manda o grupo `totTrib/pTotTrib`.
     * Enquanto a trava de tela do não optante existia, nenhuma empresa do Presumido chegava aqui e
     * a divergência era invisível; destravada a tela, um mock que continuasse exigindo o
     * `pTotTribSN` recusaria offline exatamente a emissão que o real aceita — a mesma classe de
     * defeito, com o sinal trocado. A empresa `i === 1` do mock é LUCRO_PRESUMIDO — ela nasce SEM
     * município emissor e sem os códigos de serviço (é o estado da carteira real), então percorrer
     * este caminho offline exige configurá-la antes, como faz
     * `api/mock/__tests__/emissaoNaoOptanteMock.test.js`.
     */
    async emitirNfse(payload) {
      await delay(400);
      // ⚠ SEM MUNICÍPIO EMISSOR NÃO SAI NADA — e o servidor recusa ANTES de qualquer coisa
      // (`NFSE_MUNICIPIO_NAO_CONFIGURADO`, em `resolverCLocEmi`): o código é o `cLocEmi` e entra no
      // `Id` da DPS. Sem esta recusa aqui, o caminho da empresa não configurada passaria offline —
      // e é exatamente ele que o assistente aprendeu a mostrar antes do clique.
      const empresa = mockCompanies.find((c) => c.companyId === payload?.companyId);
      if (empresa && !String(empresa.legacyCompany?.codigoMunicipioIbge || "").trim()) {
        throw new Error("nfse_municipio_nao_configurado");
      }
      // ⚠ E `buildMissingFields` recusa ANTES DE TUDO — antes até do certificado. Estes três campos
      // existiam na coluna e não tinham formulário: a emissão recusava por eles e não havia por
      // onde preenchê-los. Agora há, e o mock precisa recusar igual, senão o caminho da empresa
      // não configurada volta a passar offline e a morrer só no real.
      const faltando = ["inscricaoMunicipal", "codigoServicoNacional", "codigoServicoMunicipal", "rpsSerie"]
        .filter((campo) => empresa && !String(empresa.legacyCompany?.[campo] || "").trim());
      if (faltando.length) {
        const err = new Error("company_missing_fields");
        err.missing = faltando;
        throw err;
      }
      const doc = normalizarDocumento(payload?.tomador?.cnpjCpf);
      if (doc.length !== 11 && doc.length !== 14) throw new Error("tomador_documento_invalido");
      if (!String(payload?.tomador?.nome || "").trim()) throw new Error("tomador_nome_obrigatorio");
      if (!String(payload?.servico?.descricao || "").trim()) throw new Error("servico_descricao_obrigatoria");
      const valor = Number(payload?.servico?.valorServicos);
      if (!Number.isFinite(valor) || valor <= 0) throw new Error("servico_valor_invalido");
      // ⚠ Com ISS retido o provedor exige alíquota > 0 (erro E0625 do Padrão Nacional); o servidor
      // recusa antes de emitir (`NFSE_ISS_RETIDO_SEM_ALIQUOTA`). O mock recusa igual — senão a
      // combinação "retido + alíquota da prefeitura" passa offline e morre no real.
      const aliq = Number(payload?.servico?.aliquota);
      if (payload?.servico?.issRetido === true && !(Number.isFinite(aliq) && aliq > 0)) {
        throw new Error("nfse_iss_retido_sem_aliquota");
      }
      // ── QUAL DOS DOIS GRUPOS DE TRIBUTOS ESTA NOTA DECLARA ────────────────────────────────
      //
      // ⚠ SÓ O REGIME CONHECIDO E NÃO OPTANTE PEGA O OUTRO CAMINHO. Regime ausente, MEI ou
      // desconhecido **não vira nada por omissão** — no real ele é recusado por
      // `NFSE_REGIME_INDEFINIDO`, de outra fonte (`CadastroFiscal`), e fabricar aqui uma resposta
      // de cadastro seria o mock inventando um fato. Ele cai no ramo do `pTotTribSN`, que é o lado
      // barato do erro e é exatamente o que `regimeDeclaradoNaNota` faz na tela
      // (`exigePTotTribSN: true` quando indefinido).
      const regimeBruto = String(empresa?.legacyCompany?.regimeTributario || "")
        .trim().toUpperCase().replace(/[\s-]+/g, "_");
      const ehNaoOptante = regimeBruto === "LUCRO_PRESUMIDO" || regimeBruto === "LUCRO_REAL";

      if (ehNaoOptante) {
        // ⚠ ESPELHO DO PORTÃO DE `buildDpsXml`: os TRÊS percentuais, resolvidos POR CAMPO
        // (payload → cadastro da empresa), e a recusa NOMEIA quais faltam (`err.faltando`).
        // Nada de `.some()`: um percentual presente NÃO libera os outros dois, senão a nota
        // afirmaria carga 0,00% ao tomador (Lei 12.741/2012) por omissão.
        const informado = (v) => v !== undefined && v !== null && v !== "";
        const faltandoCarga = [];
        for (const campo of ["pTotTribFed", "pTotTribEst", "pTotTribMun"]) {
          const doPayload = payload?.totTrib?.[campo];
          const doCadastro = empresa?.legacyCompany?.[campo];
          // ⚠ `informado`, nunca truthiness: `0` é um percentual DECLARADO e legítimo — a NFS-e
          // real de referência traz 0,00 no estadual e no municipal.
          const bruto = informado(doPayload) ? doPayload : informado(doCadastro) ? doCadastro : null;
          if (bruto === null) { faltandoCarga.push(campo); continue; }
          const n = Number(bruto);
          if (!Number.isFinite(n) || n < 0 || n > 100) throw new Error("invalid_tot_trib_nao_simples");
        }
        if (faltandoCarga.length) {
          const err = new Error("missing_tot_trib_nao_simples");
          err.faltando = faltandoCarga;
          throw err;
        }
      } else {
        const pTotTribSNCru = payload?.totTrib?.pTotTribSN;
        const pTotTribSN = pTotTribSNCru === undefined || pTotTribSNCru === null || pTotTribSNCru === ""
          ? null
          : Number(pTotTribSNCru);
        if (pTotTribSN === null || Number.isNaN(pTotTribSN)) {
          throw new Error("missing_p_tot_trib_sn");
        }
        // Faixa do validador real (`p_tot_trib_sn_invalido`): fora de 0–100 é outra unidade, não um
        // número grande — provavelmente o valor em reais no lugar do percentual.
        if (pTotTribSN < 0 || pTotTribSN > 100) throw new Error("p_tot_trib_sn_invalido");
      }
      const seq = (mockNfseSeq += 1);
      return {
        status: "issued",
        nfse: {
          id: `mock-nfse-${seq}`,
          status: "issued",
          numeroNfse: String(1000 + seq),
          chaveAcesso: `35${String(seq).padStart(42, "0")}`,
          tomadorNome: payload.tomador.nome,
          tomadorDoc: doc,
          valorServicos: valor,
        },
      };
    },

    // As duas escrevem no MESMO estado que o pré-voo lê — é o que permite exercitar offline o
    // ciclo inteiro: exportar → reexportar (com o alerta) → reabrir → o alerta some.
    async confirmarExportacao(companyId, { competenciaInicio, competenciaFim }) {
      await delay(80);
      const lista = mockEntriesByCompany.get(companyId) || [];
      let marcados = 0;
      for (const e of lista) {
        if (e.competencia >= competenciaInicio && e.competencia <= competenciaFim && e.status === "CONFIRMADO") {
          e.status = "EXPORTADO"; marcados += 1;
        }
      }
      return { ok: true, marcados };
    },
    async reabrirExportacao(companyId, { competenciaInicio, competenciaFim }) {
      await delay(80);
      const lista = mockEntriesByCompany.get(companyId) || [];
      let reabertos = 0;
      for (const e of lista) {
        if (e.competencia >= competenciaInicio && e.competencia <= competenciaFim && e.status === "EXPORTADO") {
          e.status = "CONFIRMADO"; reabertos += 1;
        }
      }
      return { ok: true, reabertos };
    },

    // Pré-voo da exportação. Calculado sobre os MESMOS lançamentos do mock, não inventado: é assim
    // que dá para conferir offline a tela de erros/alertas — inclusive o caso de lote limpo.
    async getExportPreflight(companyId, competencia, entryIds) {
      await delay(120);
      const lista = (mockEntriesByCompany.get(companyId) || [])
        .filter((e) => e.competencia === competencia && String(e.tipo || "").toUpperCase() !== "PARCELA" && (!entryIds || entryIds.includes(e.id)));
      if (entryIds && (!entryIds.length || lista.length !== entryIds.length)) throw new Error("Seleção inválida para esta empresa e competência.");
      const erros = []; const alertas = [];
      let totalD = 0; let totalC = 0; let linhas = 0;
      const plano = new Set((mockChartOfAccounts.get(companyId) || []).map((a) => String(a.codigo)));
      for (const e of lista) {
        const ls = e.lines || [];
        if (!ls.length) { erros.push({ entryId: e.id, historico: e.historico, motivo: "lançamento sem nenhuma linha", ocorrencias: 1 }); continue; }
        let d = 0; let c = 0;
        for (const l of ls) {
          linhas += 1;
          const v = Number(l.valor || 0);
          if (String(l.tipo).toUpperCase() === "D") { d += v; totalD += v; } else { c += v; totalC += v; }
          const cod = String(l.conta || "").trim();
          if (!cod) erros.push({ entryId: e.id, historico: e.historico, motivo: "linha sem conta", ocorrencias: 1 });
          else if (plano.size && !plano.has(cod)) erros.push({ entryId: e.id, historico: e.historico, motivo: `conta ${cod} não existe no plano`, ocorrencias: 1 });
        }
        if (Math.abs(d - c) > 0.01 && !e.parcelamentoId) {
          erros.push({ entryId: e.id, historico: e.historico, motivo: "débito ≠ crédito", ocorrencias: 1 });
        }
      }
      const circ = getCircularRecord(companyId, competencia);
      const mesFechado = Boolean(circ?.fechadoContabilEm);
      if (!mesFechado) alertas.push({ entryId: null, historico: null, motivo: "o mês ainda não foi fechado contabilmente", ocorrencias: 1 });
      const jaExportados = lista.filter((e) => e.status === "EXPORTADO").length;
      if (jaExportados > 0) {
        alertas.push({ entryId: null, historico: null, motivo: `${jaExportados} lançamento${jaExportados > 1 ? "s" : ""} desta competência já foi exportado antes`, ocorrencias: 1 });
      }
      return {
        ok: true, competencia, erros, alertas, mesFechado, jaExportados,
        ...(entryIds ? { preflightHash: "mock-selection" } : {}),
        totais: { entries: lista.length, linhas, totalD, totalC, diferenca: Math.abs(totalD - totalC) },
      };
    },

    // ── Históricos (mock) ──────────────────────────────────────────────────
    async getAllHistoricos(companyId) {
      await delay(200);
      const companySpecific = mockHistoricosByCompany.get(companyId) || [];
      return [...mockHistoricos, ...companySpecific]
        .sort((a, b) => b.usageCount - a.usageCount)
        .map((h) => ({ ...h, scope: h.companyPortalClientId ? "COMPANY" : "GLOBAL" }));
    },
    async updateHistorico(companyId, id, input) {
      await delay(150);
      // procura globais
      const gi = mockHistoricos.findIndex((h) => h.id === id);
      if (gi >= 0) {
        const h = mockHistoricos[gi];
        if (input.scope === "COMPANY") { h.companyPortalClientId = companyId; h.scope = "COMPANY"; }
        if (input.scope === "GLOBAL") { h.companyPortalClientId = null; h.scope = "GLOBAL"; }
        if (input.contaDebito !== undefined) h.contaDebito = input.contaDebito || null;
        if (input.contaCredito !== undefined) h.contaCredito = input.contaCredito || null;
        return { ok: true, historico: { ...h } };
      }
      const compList = mockHistoricosByCompany.get(companyId) || [];
      const ci = compList.findIndex((h) => h.id === id);
      if (ci >= 0) {
        const h = compList[ci];
        if (input.scope === "GLOBAL") {
          // promove para global: remove da lista da empresa, adiciona nos globais
          compList.splice(ci, 1);
          mockHistoricosByCompany.set(companyId, compList);
          h.companyPortalClientId = null; h.scope = "GLOBAL";
          mockHistoricos.push(h);
        } else {
          if (input.contaDebito !== undefined) h.contaDebito = input.contaDebito || null;
          if (input.contaCredito !== undefined) h.contaCredito = input.contaCredito || null;
        }
        return { ok: true, historico: { ...h } };
      }
      return { ok: false, error: "not_found" };
    },
    async searchHistoricos(companyId, q) {
      await delay(150);
      const companySpecific = mockHistoricosByCompany.get(companyId) || [];
      const all = [...mockHistoricos, ...companySpecific];
      const nq = String(q || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      const filtered = nq.length < 2
        ? all
        : all.filter((h) => h.text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").includes(nq));
      return filtered
        .sort((a, b) => b.usageCount - a.usageCount)
        .slice(0, 12)
        .map((h) => ({ ...h, scope: h.companyPortalClientId ? "COMPANY" : "GLOBAL" }));
    },
    async getHistoricosByCode(companyId, codigo) {
      await delay(150);
      const companySpecific = mockHistoricosByCompany.get(companyId) || [];
      const all = [...mockHistoricos, ...companySpecific];
      return all
        .filter((h) => h.contaDebito === codigo || h.contaCredito === codigo)
        .sort((a, b) => b.usageCount - a.usageCount)
        .slice(0, 10)
        .map((h) => ({ ...h, scope: h.companyPortalClientId ? "COMPANY" : "GLOBAL" }));
    },
    async deleteHistorico(companyId, id) {
      await delay(100);
      const compList = mockHistoricosByCompany.get(companyId) || [];
      const globalIdx = mockHistoricos.findIndex((h) => h.id === id);
      if (globalIdx >= 0) { mockHistoricos.splice(globalIdx, 1); return { ok: true }; }
      const compIdx = compList.findIndex((h) => h.id === id);
      if (compIdx >= 0) { compList.splice(compIdx, 1); mockHistoricosByCompany.set(companyId, compList); return { ok: true }; }
      return { ok: false, error: "not_found" };
    },

    async runCompanyFiscalAction(companyId, input) {
      await delay(500);
      const action = String(input?.action || "").toLowerCase();
      const competencia = input?.competencia;

      if (!action) throw new Error("action_required");
      if (!competencia) throw new Error("competencia_required");

      const startedAt = new Date().toISOString();
      let result;

      switch (action) {
        case "search_guides": {
          result = {
            action: "search_guides",
            competencia,
            status: "completed",
            guidesFound: faker.number.int({ min: 0, max: 5 }),
            guidesCaptured: faker.number.int({ min: 0, max: 3 }),
            guidesUpdated: faker.number.int({ min: 0, max: 2 }),
            circularUpdated: faker.datatype.boolean(),
            entriesGenerated: faker.number.int({ min: 0, max: 10 }),
            timestamp: startedAt,
          };
          break;
        }
        case "check_payments": {
          const total = faker.number.int({ min: 2, max: 8 });
          const paid = faker.number.int({ min: 0, max: total });
          const overdue = faker.number.int({ min: 0, max: total - paid });
          result = {
            action: "check_payments",
            competencia,
            status: "completed",
            guidesChecked: total,
            guidesPaid: paid,
            guidesOverdue: overdue,
            guidesOpen: total - paid - overdue,
            timestamp: startedAt,
          };
          break;
        }
        case "sync_inss": {
          result = {
            action: "sync_inss",
            competencia,
            status: "completed",
            guidesFound: faker.number.int({ min: 0, max: 2 }),
            guidesCaptured: faker.number.int({ min: 0, max: 1 }),
            circularUpdated: faker.datatype.boolean(),
            timestamp: startedAt,
          };
          break;
        }
        default: {
          const err = new Error(`Unknown action: ${action}`);
          err.code = "UNKNOWN_FISCAL_ACTION";
          throw err;
        }
      }

      // Persist execution to mock store
      const logEntry = {
        id: faker.string.uuid(),
        portalClientId: companyId,
        competencia,
        action,
        status: result.status,
        startedAt,
        completedAt: new Date().toISOString(),
        durationMs: faker.number.int({ min: 200, max: 2000 }),
        guidesFound: result.guidesFound ?? null,
        guidesCaptured: result.guidesCaptured ?? null,
        guidesUpdated: result.guidesUpdated ?? null,
        guidesChecked: result.guidesChecked ?? null,
        guidesPaid: result.guidesPaid ?? null,
        guidesOverdue: result.guidesOverdue ?? null,
        guidesOpen: result.guidesOpen ?? null,
        circularUpdated: result.circularUpdated ?? null,
        entriesGenerated: result.entriesGenerated ?? null,
        errorCode: null,
        errorMessage: null,
        skipReason: result.reason ?? null,
        triggeredBy: null,
      };

      const existing = mockFiscalExecutions.get(companyId) || [];
      mockFiscalExecutions.set(companyId, [logEntry, ...existing]);

      return result;
    },

    async getFiscalExecutions(companyId, params = {}) {
      await delay(200);
      const all = mockFiscalExecutions.get(companyId) || [];
      let filtered = all;
      if (params.competencia) filtered = filtered.filter((e) => e.competencia === params.competencia);
      if (params.action) filtered = filtered.filter((e) => e.action === params.action);
      const limit = Math.min(Number(params.limit) || 20, 100);
      return filtered.slice(0, limit);
    },

    // ── Q12.A: stubs do módulo Notas (mock não persiste) ──
    async listProcuracoes() { await delay(60); return []; },
    async createProcuracao() { await delay(60); return { ok: true, procuracao: null }; },
    async revogarProcuracao() { await delay(60); return { ok: true }; },
    async listCompetenciasNotas(_id, ano) {
      await delay(80);
      const y = ano || new Date().getUTCFullYear();
      return {
        ano: y,
        competencias: Array.from({ length: 12 }, (_, i) => ({
          id: null, competencia: `${y}-${String(i + 1).padStart(2, "0")}`,
          estado: "aberto", lockedAt: null, reopenedAt: null,
          rb12: null, fs12Manual: null, fs12Origem: null, fatorR: null,
          notasCount: 0, pendenciasAbertas: 0,
        })),
      };
    },
    async getCompetenciaNotas(_id, competencia) {
      await delay(60);
      return { competencia, estado: "aberto", notasCount: 0, pendenciasAbertas: 0 };
    },
    async fecharCompetencia() { await delay(60); return { ok: true, competencia: { estado: "fechado" } }; },
    async reabrirCompetencia() { await delay(60); return { ok: true, competencia: { estado: "em_conferencia" } }; },
    // ⚠ NÃO PODE VOLTAR VAZIO. Este método existiu meses sem nenhum consumidor, e a lista
    // (`notas/components/PendenciasList.jsx`) — que responde *"entrou nota depois que eu fechei o
    // mês?"* — só passou a ser renderizada na aba Auditoria em 21/08/2026. Um mock vazio esconderia
    // offline exatamente o bloco novo: `PendenciasList` devolve `null` sem pendência aberta.
    async listPendenciasPosFechamento(companyId) {
      await delay(60);
      return [{
        id: "mock-pend-1",
        competencia: "2026-05",
        notaId: "mock-auditoria-pos",
        motivo: "nota_retroativa",
        observacoes: "NFS-e 33045572255387580000103000000013006 chegou para 2026-05 (competência já fechada).",
        resolvida: false,
        resolvidaAt: null,
        resolvidaByUserId: null,
        createdAt: "2026-08-14T11:20:00.000Z",
      }].filter(p => !pendenciasConferidas.has(`${companyId}|${p.id}`));
    },
    async resolverPendenciaPosFechamento(companyId, pendenciaId) { await delay(60); pendenciasConferidas.add(`${companyId}|${pendenciaId}`); return { ok: true }; },
    async syncDfe() { await delay(80); return { ok: true, result: { totalDocs: 0, byType: {}, newCursor: "0" } }; },
    async getDfeState() { await delay(60); return null; },
    async clearDfeError() { await delay(40); return { ok: true }; },
    async syncAdn() { await delay(80); return { ok: true, result: { totalDocs: 0, byStatus: {}, newCursor: "0" } }; },
    async getAdnState() { await delay(60); return null; },
    async clearAdnError() { await delay(40); return { ok: true }; },
    importInvoicesXml: importarNotasMock,
    // Q48: download de notas em lote — job fake que "conclui" no primeiro poll.
    async createNotasDownload() {
      await delay(80);
      return { ok: true, jobId: `mock-notas-dl-${Date.now()}` };
    },
    // ── Calendário fiscal (mock) ───────────────────────────────────────────────────────────
    // Popula o mês pedido: guias em dias fixos, um marco do escritório e um da empresa. Mês vazio
    // não deixaria conferir a grade, que é justamente o que precisa ser visto.
    // `companyId` é filtro OPCIONAL, como no backend. O mock antigo ignorava o argumento, então a
    // visão por empresa (aba dentro da empresa) era invisível offline.
    async getCalendario(mes, companyId) {
      await delay(80);
      const [y, m] = String(mes || "2026-07").split("-").map(Number);
      const diasNoMes = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const iso = (d) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      // Ids REAIS das empresas do mock — com ids fictícios ("c1") o filtro por empresa descartaria
      // todas as guias e a visão dentro da empresa mostraria só obrigações.
      const e0 = mockCompanies[0] || {}; const e1 = mockCompanies[1] || {}; const e2 = mockCompanies[2] || {};
      const porDia = {
        15: [
          { tipo: "guia", id: "g1", titulo: "INSS", companyId: e0.companyId, empresa: e0.razao, competencia: mes, valor: 193.03, resolvido: false },
          { tipo: "guia", id: "g2", titulo: "INSS", companyId: e1.companyId, empresa: e1.razao, competencia: mes, valor: 421.9, resolvido: true },
        ],
        20: [
          { tipo: "guia", id: "g3", titulo: "SIMPLES", companyId: e0.companyId, empresa: e0.razao, competencia: mes, valor: 1441.25, resolvido: false },
          { tipo: "guia", id: "g4", titulo: "SIMPLES", companyId: e2.companyId, empresa: e2.razao, competencia: mes, valor: 2380.11, resolvido: false },
        ],
        1: [{ tipo: "marco", id: "mk1", titulo: "CBS passa a ser cobrada", descricao: "Fim da fase de teste", importancia: "ALTA", companyId: null, empresa: null, doEscritorio: true }],
        8: [{ tipo: "marco", id: "mk2", titulo: "Reuniao com o cliente", importancia: "BAIXA", companyId: e0.companyId, empresa: e0.razao, doEscritorio: false }],
      };

      // Quinta fonte: as obrigações cadastradas, no mesmo formato do backend. Vêm do estado real do
      // mock (não de uma lista fixa), então criar uma obrigação na aba aparece aqui na hora.
      const hojeStr = new Date().toISOString().slice(0, 10);
      for (const o of mockObrigacoes) {
        if (!o.ativa) continue;
        if (companyId && o.companyId !== companyId) continue;
        for (const oc of o.ocorrencias) {
          if (oc.canceladaEm || oc.foraDaRecorrencia) continue;
          const inicio = oc.dataInicio || oc.dataVencimento;
          const fim = oc.dataFim || oc.dataVencimento;
          if (inicio > iso(diasNoMes) || fim < iso(1)) continue;
          const situacao = oc.status === "CONCLUIDA" ? "CONCLUIDA"
            : oc.dataVencimento < hojeStr ? "VENCIDA" : "PENDENTE";
          const item = {
            tipo: "obrigacao", id: oc.ocorrenciaId, obrigacaoId: o.obrigacaoId,
            natureza: o.tipo || "OBRIGACAO", dataInicio: inicio, dataFim: fim, dataVencimento: oc.dataVencimento,
            // Mesma chave do backend: regra quando vem de regra, senão o nome normalizado.
            grupoChave: o.regraId || `nome:${String(o.nome || "").trim().toLowerCase()}`,
            titulo: o.nome, categoria: o.categoria,
            cor: o.cor, companyId: o.companyId, empresa: o.empresa,
            // Sem estes dois o ciclo (aguardando → aberta → urgente) cai sempre no default de 5
            // dias no mock, e a distinção entre uma anual a 40 dias e uma a 2 ficaria invisível
            // offline — que é justamente o que esta entrega acrescenta.
            periodicidade: o.periodicidade || "MENSAL",
            antecedenciaLembreteDias: o.antecedenciaLembreteDias ?? 5,
            competencia: oc.competenciaRef, data: oc.dataVencimento, situacao,
            resolvido: oc.status === "CONCLUIDA",
            conclusaoAutomatica: Boolean(o.verificador), fonteConclusao: oc.fonteConclusao,
          };
          for (let dia = 1; dia <= diasNoMes; dia += 1) {
            if (iso(dia) >= inicio && iso(dia) <= fim) porDia[dia] = [...(porDia[dia] || []), item];
          }
        }
      }

      // Guias e marcos também respeitam o filtro de empresa (o backend filtra na query).
      if (companyId) {
        for (const dia of Object.keys(porDia)) {
          porDia[dia] = porDia[dia].filter((i) => i.companyId == null || i.companyId === companyId);
          if (!porDia[dia].length) delete porDia[dia];
        }
      }
      return {
        ok: true, competencia: mes, diasNoMes,
        dias: Array.from({ length: diasNoMes }, (_, i) => ({
          dia: i + 1,
          data: iso(i + 1),
          itens: (porDia[i + 1] || []).map((item) => ({ ...item, data: item.data || iso(i + 1) })),
          // Feriado é propriedade do DIA, não item: não se clica nem se conclui.
          feriado: MOCK_FERIADOS[iso(i + 1)] || null,
        })),
        // Mesma regra dos itens do dia: id REAL e filtro respeitado. Com id fictício e sem filtro,
        // a aba de Obrigações de uma empresa listava a pendência de OUTRA — exatamente o vazamento
        // de escopo que o backend evita usando `alvos` em todas as queries.
        pendenciasDoMes: [
          { tipo: "apuracao", companyId: e0.companyId, empresa: e0.razao, competencia: mes, titulo: "Apuracao nao transmitida", estado: "calculada" },
          { tipo: "fechamento", companyId: e1.companyId, empresa: e1.razao, competencia: mes, titulo: "Mes contabil nao fechado" },
        ].filter((p) => !companyId || p.companyId === companyId),
        totais: { guias: 4, marcos: 2, apuracoes: 1, fechamentos: 1 },
      };
    },
    // ── Obrigações (mock com estado em memória) ────────────────────────────────────────────
    // Estado de verdade, não retorno fixo: as regras que importam aqui só aparecem mexendo — a
    // janela de 12 ocorrências, a recusa do clique em obrigação automática e o VENCIDA derivado.
    // Um mock imutável passaria por todas elas sem testar nenhuma.
    async listObrigacoes({ companyId, incluirInativas } = {}) {
      await delay(70);
      const hoje = new Date().toISOString().slice(0, 10);
      const emSeteDias = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
      let pendentes = 0, vencendoEm7Dias = 0, vencidas = 0;

      const lista = mockObrigacoes
        .filter((o) => (companyId ? o.companyId === companyId : true))
        .filter((o) => (incluirInativas ? true : o.ativa))
        .map((o) => {
          const ocorrencias = o.ocorrencias.filter(oc => !oc.canceladaEm && !oc.foraDaRecorrencia).map((oc) => {
            const situacao =
              oc.status === "CONCLUIDA" ? "CONCLUIDA" : oc.dataVencimento < hoje ? "VENCIDA" : "PENDENTE";
            return { ...oc, situacao };
          });
          for (const oc of ocorrencias) {
            if (oc.situacao === "VENCIDA") vencidas += 1;
            else if (oc.situacao === "PENDENTE") {
              pendentes += 1;
              if (oc.dataVencimento <= emSeteDias) vencendoEm7Dias += 1;
            }
          }
          const proxima = ocorrencias.find((oc) => oc.situacao === "PENDENTE");
          return {
            ...o,
            cnpj: mockCompanies.find(e => e.companyId === o.companyId)?.cnpj || null,
            conclusaoAutomatica: Boolean(o.verificador),
            proximoVencimento: proxima?.dataVencimento || null,
            ocorrencias,
          };
        });

      return {
        ok: true,
        obrigacoes: lista,
        resumo: { pendentes, vencendoEm7Dias, vencidas },
        opcoes: {
          periodicidades: ["AVULSA", "MENSAL", "TRIMESTRAL", "SEMESTRAL", "ANUAL"],
          ajustesDiaUtil: ["ANTECIPAR", "POSTERGAR", "MANTER"],
          verificadores: [
            { chave: "APURACAO_TRANSMITIDA", rotulo: "Quando a apuração da competência for transmitida" },
            { chave: "MES_FECHADO", rotulo: "Quando o mês contábil da competência for fechado" },
          ],
        },
      };
    },
    async createObrigacao(companyId, dados) {
      await delay(90);
      const empresa = mockCompanies.find((c) => c.companyId === companyId);
      if (!empresa) return { ok: false, error: "empresa_nao_encontrada", message: "Escolha uma empresa da carteira." };
      const obrigacao = mockCriarObrigacao(companyId, empresa?.razao || null, dados);
      mockObrigacoes.push(obrigacao);
      return { ok: true, obrigacao, ocorrenciasCriadas: obrigacao.ocorrencias.length };
    },
    async updateObrigacao(obrigacaoId, patch) {
      await delay(80);
      const i = mockObrigacoes.findIndex((o) => o.obrigacaoId === obrigacaoId);
      if (i < 0) return { ok: false, error: "nao_encontrada", message: "Obrigação não encontrada." };
      const antes = mockObrigacoes[i];
      if (Object.keys(patch).length === 1 && typeof patch.ativa === 'boolean') {
        antes.ativa = patch.ativa;
        return { ok: true, obrigacao: antes, ocorrenciasCriadas: 0, ocorrenciasRemovidas: 0 };
      }
      if (antes.periodicidade === "AVULSA" && antes.ocorrencias.some((oc) => oc.status === "CONCLUIDA")
        && ["dataInicio", "dataFim", "dataVencimento"].some((campo) => patch[campo] !== undefined && patch[campo] !== antes[campo])) {
        return { ok: false, error: "ocorrencia_concluida", message: "Reabra a ocorrência antes de editar seu período." };
      }
      if (patch.periodicidade && (patch.periodicidade === "AVULSA") !== (antes.periodicidade === "AVULSA")) {
        return { ok: false, error: "periodicidade_incompativel", message: "Crie outro item para mudar entre avulsa e recorrente." };
      }
      // Concluída é histórico: sobrevive à regeração, igual ao backend.
      const concluidas = antes.ocorrencias.filter((oc) => oc.status === "CONCLUIDA" || oc.canceladaEm || oc.foraDaRecorrencia || oc.janelaPersonalizada);
      const nova = mockCriarObrigacao(antes.companyId, antes.empresa, { ...antes, ...patch });
      if (nova.tipo === 'TAREFA' && antes.agendaConfig?.grupoTarefaId && nova.agendaConfig) nova.agendaConfig.grupoTarefaId = antes.agendaConfig.grupoTarefaId;
      nova.obrigacaoId = antes.obrigacaoId;
      nova.sobrescritaLocal = antes.sobrescritaLocal || Boolean(antes.regraId);
      const camposJanela = ["dataInicio", "dataFim", "dataVencimento", "diasPreparacao", "diaVencimento", "mesReferencia", "ajusteDiaUtil", "periodicidade"];
      const mudouJanela = camposJanela.some((campo) => patch[campo] !== undefined && String(nova[campo]) !== String(antes[campo]));
      const jaTem = new Set(concluidas.map((oc) => oc.dataVencimento));
      const ciclosConcluidos = new Set(concluidas.map((oc) => oc.competenciaRef));
      nova.ocorrencias = nova.agendaConfig ? conciliarAgendaMock(antes.ocorrencias, nova.ocorrencias) : [...concluidas, ...nova.ocorrencias.filter((oc) => !jaTem.has(oc.dataVencimento) && !ciclosConcluidos.has(oc.competenciaRef)).map((oc) => {
        const anterior = antes.periodicidade === "AVULSA" ? antes.ocorrencias[0] : antes.ocorrencias.find((x) => x.dataVencimento === oc.dataVencimento || (x.janelaPersonalizada && x.competenciaRef === oc.competenciaRef));
        if (anterior && !mudouJanela) return anterior;
        return anterior ? { ...oc, ocorrenciaId: anterior.ocorrenciaId, janelaPersonalizada: false } : oc;
      })]
        .sort((a, b) => a.dataVencimento.localeCompare(b.dataVencimento));
      if (nova.ativa === false) nova.ocorrencias = antes.ocorrencias;
      mockObrigacoes[i] = nova;
      return { ok: true, obrigacao: nova, ocorrenciasCriadas: 0, ocorrenciasRemovidas: 0 };
    },
    async deleteObrigacao(obrigacaoId) {
      await delay(60);
      const i = mockObrigacoes.findIndex((o) => o.obrigacaoId === obrigacaoId);
      if (i < 0) return { ok: false, error: "nao_encontrada" };
      const removida = mockObrigacoes[i];
      removida.encerradaAPartirDe = "0000-01"; removida.sobrescritaLocal = true;
      for (const oc of removida.ocorrencias) if (oc.status !== "CONCLUIDA") oc.canceladaEm = new Date().toISOString();
      return { ok: true, removida: { id: removida.obrigacaoId, nome: removida.nome } };
    },
    async concluirOcorrencia(ocorrenciaId) {
      await delay(60);
      for (const o of mockObrigacoes) {
        const oc = o.ocorrencias.find((x) => x.ocorrenciaId === ocorrenciaId);
        if (!oc || oc.canceladaEm || oc.foraDaRecorrencia) continue;
        // Mesma recusa do backend: o que se conclui sozinho não aceita clique.
        if (o.verificador) {
          return {
            ok: false,
            error: "conclusao_automatica",
            message: "Esta obrigação se conclui sozinha quando o sistema observa o serviço feito.",
          };
        }
        oc.status = "CONCLUIDA";
        oc.concluidaEm = new Date().toISOString();
        oc.fonteConclusao = "MANUAL";
        return { ok: true, ocorrencia: oc };
      }
      return { ok: false, error: "nao_encontrada" };
    },
    async excluirOcorrencia(ocorrenciaId, { alcance = 'ESTA' } = {}) {
      await delay(60);
      if (!['ESTA', 'ESTA_E_PROXIMAS'].includes(alcance)) return { ok: false, message: 'Escolha um alcance válido.' };
      for (const o of mockObrigacoes) {
        const alvo = o.ocorrencias.find(x => x.ocorrenciaId === ocorrenciaId);
        if (!alvo) continue;
        const corte = cicloRecorrente(alvo, o);
        o.sobrescritaLocal = true;
        if (alcance === 'ESTA_E_PROXIMAS') o.encerradaAPartirDe = o.encerradaAPartirDe && o.encerradaAPartirDe < corte ? o.encerradaAPartirDe : corte;
        let canceladas = 0, concluidasPreservadas = 0;
        for (const oc of o.ocorrencias) {
          if (alcance === 'ESTA' ? oc !== alvo : cicloRecorrente(oc, o) < corte) continue;
          if (oc.status === 'CONCLUIDA') { concluidasPreservadas++; continue; }
          if (!oc.canceladaEm) { oc.canceladaEm = new Date().toISOString(); canceladas++; }
        }
        return { ok: true, alcance, canceladas, concluidasPreservadas };
      }
      return { ok: false, message: 'Ocorrência não encontrada.' };
    },
    async updateOcorrencia(ocorrenciaId, patch) {
      await delay(60);
      for (const o of mockObrigacoes) {
        const oc = o.ocorrencias.find((x) => x.ocorrenciaId === ocorrenciaId);
        if (!oc || oc.canceladaEm || oc.foraDaRecorrencia) continue;
        if (patch.alcance === 'ESTA_E_PROXIMAS') {
          if (o.periodicidade === 'AVULSA') return { ok: false, message: 'Este item não se repete.' };
          const ciclo = cicloRecorrente(oc, o);
          if (patch.janelaTrabalho) janelaRecorrente(ciclo, patch.janelaTrabalho);
          const vigentes = (o.agendaVersoes || []).filter(v => v.aPartirDe <= ciclo && v.regra);
          const regra = { ...o, ...(vigentes.length ? vigentes[vigentes.length - 1].regra : {}), ...(patch.regra || {}) };
          const snapshot = Object.fromEntries(['periodicidade', 'mesReferencia', 'diaVencimento', 'ajusteDiaUtil', 'defasagemMeses', 'diasPreparacao'].map(k => [k, regra[k]]));
          if (!['MENSAL', 'TRIMESTRAL', 'SEMESTRAL', 'ANUAL'].includes(snapshot.periodicidade) || !Number.isInteger(Number(snapshot.diaVencimento)) || !(Number(snapshot.diaVencimento) >= 1 && Number(snapshot.diaVencimento) <= 31) || (snapshot.periodicidade !== 'MENSAL' && !(Number(snapshot.mesReferencia) >= 1 && Number(snapshot.mesReferencia) <= 12)) || !['MANTER', 'ANTECIPAR', 'POSTERGAR'].includes(snapshot.ajusteDiaUtil)) return { ok: false, message: 'Frequência ou vencimento inválido.' };
          o.agendaVersoes = [...(o.agendaVersoes || []), { aPartirDe: ciclo, janela: patch.janelaTrabalho || null, regra: snapshot, alteradaEm: new Date().toISOString() }];
          o.sobrescritaLocal = true;
          const previstas = mockCriarObrigacao(o.companyId, o.empresa, { ...o, _inicioCiclo: ciclo }).ocorrencias;
          const mapa = new Map(previstas.map(p => [p.cicloChave, p]));
          for (const futura of o.ocorrencias) {
            const chave = cicloRecorrente(futura, o);
            const prevista = mapa.get(chave) || mockCriarObrigacao(o.companyId, o.empresa, { ...o, _inicioCiclo: chave }).ocorrencias.find(p => p.cicloChave === chave); mapa.delete(chave);
            if (chave < ciclo || futura.status === 'CONCLUIDA' || futura.canceladaEm || futura.janelaPersonalizada) continue;
            if (prevista) Object.assign(futura, prevista, { ocorrenciaId: futura.ocorrenciaId, foraDaRecorrencia: false });
            else futura.foraDaRecorrencia = true;
          }
          o.ocorrencias.push(...mapa.values());
          return { ok: true, ocorrencia: { ...oc } };
        }
        if (oc.status === "CONCLUIDA") return { ok: false, error: "ocorrencia_concluida", message: "Reabra a ocorrência antes de editar seu período." };
        if (patch.dataVencimento !== undefined) return { ok: false, error: "vencimento_nao_editavel", message: "Editar o período não altera o vencimento." };
        const datas = [patch.dataInicio, patch.dataFim];
        const validas = datas.every((v) => {
          const d = new Date(`${v}T00:00:00.000Z`);
          return /^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) && !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
        });
        if (!validas || patch.dataFim < patch.dataInicio) return { ok: false, error: "periodo_invalido", message: "Informe início e fim válidos, nesta ordem." };
        if (o.tipo === "TAREFA" && o.ocorrencias.some((outra) => outra.ocorrenciaId !== ocorrenciaId && outra.dataVencimento === patch.dataFim)) return { ok: false, status: 409, error: "prazo_em_uso", message: "Já existe outro ciclo desta tarefa com esse prazo. Escolha uma data diferente." };
        if (patch.dataInicio !== oc.dataInicio || patch.dataFim !== oc.dataFim) {
          for (const chave of ['diasAgendados', 'dataInicioOriginal', 'dataFimOriginal']) {
            delete oc[chave];
            if (oc.agendaConfig) delete oc.agendaConfig[chave];
          }
        }
        oc.dataInicio = patch.dataInicio;
        oc.dataFim = patch.dataFim;
        oc.janelaPersonalizada = true;
        if (o.tipo === "TAREFA") oc.dataVencimento = patch.dataFim;
        if (o.periodicidade === "AVULSA") { o.dataInicio = oc.dataInicio; o.dataFim = oc.dataFim; o.dataVencimento = oc.dataVencimento; }
        return { ok: true, ocorrencia: { ...oc } };
      }
      return { ok: false, error: "nao_encontrada" };
    },
    async reabrirOcorrencia(ocorrenciaId) {
      await delay(60);
      for (const o of mockObrigacoes) {
        const oc = o.ocorrencias.find((x) => x.ocorrenciaId === ocorrenciaId);
        if (!oc || oc.canceladaEm || oc.foraDaRecorrencia) continue;
        oc.status = "PENDENTE";
        oc.concluidaEm = null;
        oc.fonteConclusao = null;
        return { ok: true, ocorrencia: oc };
      }
      return { ok: false, error: "nao_encontrada" };
    },
    // ── Regras do escritório (mock com propagação de verdade) ─────────────────────────────
    // A propagação é o comportamento que precisa ser visto: quem entra no filtro, quem sai, e o
    // que acontece com a empresa editada localmente. Um retorno fixo mostraria a tela e esconderia
    // exatamente isso.
    async listRegrasObrigacao() {
      await delay(70);
      return {
        ok: true,
        regras: mockRegras.map((r) => {
          const aplicadas = mockObrigacoes.filter((o) => o.regraId === r.regraId);
          return {
            ...r,
            totalEmpresas: aplicadas.length,
            totalExcecoes: r.excecoes.length,
            totalSobrescritas: aplicadas.filter((o) => o.sobrescritaLocal).length,
            resumoEscopo: mockResumoEscopo(r, aplicadas.length),
            empresas: aplicadas.map((o) => ({
              companyId: o.companyId, razao: o.empresa, obrigacaoId: o.obrigacaoId,
              sobrescritaLocal: o.sobrescritaLocal,
            })),
          };
        }),
        opcoes: {
          escopos: ["TODAS", "POR_FILTRO", "SELECAO_MANUAL"],
          regimes: ["SIMPLES", "LUCRO_PRESUMIDO", "LUCRO_REAL"],
          periodicidades: ["MENSAL", "TRIMESTRAL", "SEMESTRAL", "ANUAL"],
          ajustesDiaUtil: ["ANTECIPAR", "POSTERGAR", "MANTER"],
          verificadores: [
            { chave: "APURACAO_TRANSMITIDA", rotulo: "Quando a apuração da competência for transmitida" },
            { chave: "MES_FECHADO", rotulo: "Quando o mês contábil da competência for fechado" },
          ],
        },
      };
    },
    async previewEscopoRegra({ escopo, filtros }) {
      await delay(50);
      const empresas = mockEmpresasDoEscopo(escopo, filtros);
      return { ok: true, total: empresas.length, empresas };
    },
    async createRegraObrigacao(dados) {
      await delay(120);
      const regraId = `mock-regra-${Math.random().toString(36).slice(2, 9)}`;
      const regra = { ...dados, regraId, excecoes: [], ativa: true };
      mockRegras.push(regra);
      const efeito = mockPropagarRegra(regra);
      return { ok: true, regra, ...efeito };
    },
    async updateRegraObrigacao(regraId, patch) {
      await delay(120);
      const i = mockRegras.findIndex((r) => r.regraId === regraId);
      if (i < 0) return { ok: false, error: "regra_nao_encontrada", message: "Regra não encontrada." };
      mockRegras[i] = { ...mockRegras[i], ...patch };
      const efeito = mockPropagarRegra(mockRegras[i]);
      return { ok: true, regra: mockRegras[i], ...efeito };
    },
    async deleteRegraObrigacao(regraId, modo) {
      await delay(90);
      const i = mockRegras.findIndex((r) => r.regraId === regraId);
      if (i < 0) return { ok: false, error: "regra_nao_encontrada" };
      const [regra] = mockRegras.splice(i, 1);
      const ligadas = mockObrigacoes.filter((o) => o.regraId === regraId);
      if (modo === "desvincular") {
        for (const o of ligadas) { o.regraId = null; o.sobrescritaLocal = false; }
        return { ok: true, nome: regra.nome, desvinculadas: ligadas.length, removidas: 0 };
      }
      for (const o of ligadas) {
        o.regraId = null; o.sobrescritaLocal = true; o.encerradaAPartirDe = "0000-01";
        for (const oc of o.ocorrencias) if (oc.status !== "CONCLUIDA") oc.canceladaEm = new Date().toISOString();
      }
      return { ok: true, nome: regra.nome, desvinculadas: 0, removidas: ligadas.length };
    },
    async addExcecaoRegra(regraId, companyId, motivo) {
      await delay(80);
      const regra = mockRegras.find((r) => r.regraId === regraId);
      if (!regra) return { ok: false, error: "regra_nao_encontrada" };
      if (!regra.excecoes.some((e) => e.companyId === companyId)) regra.excecoes.push({ companyId, motivo });
      return { ok: true, ...mockPropagarRegra(regra) };
    },
    async removeExcecaoRegra(regraId, companyId) {
      await delay(80);
      const regra = mockRegras.find((r) => r.regraId === regraId);
      if (!regra) return { ok: false, error: "regra_nao_encontrada" };
      regra.excecoes = regra.excecoes.filter((e) => e.companyId !== companyId);
      return { ok: true, ...mockPropagarRegra(regra) };
    },
    async listMarcosFiscais() { await delay(50); return { ok: true, marcos: [] }; },
    async createMarcoFiscal(input) { await delay(80); return { ok: true, marco: { id: `mk-${Date.now()}`, ...input } }; },
    async updateMarcoFiscal(marcoId, patch) { await delay(60); return { ok: true, marco: { id: marcoId, ...patch } }; },
    async deleteMarcoFiscal(marcoId) { await delay(50); return { ok: true, removido: { id: marcoId } }; },
    // ── Documentos e anotações (mock com estado em memória) ────────────────────────────────
    // Estado de verdade, não retorno fixo: as duas features têm REGRAS que só dá pra conferir
    // mexendo (fixação exclusiva, seleção múltipla), e um mock imutável passaria por elas.
    ...documentosEmpresaMock,
    // ── Cofre de senhas (mock) ─────────────────────────────────────────────────────────────
    // ⚠ Espelha a invariante do backend: a listagem NUNCA carrega a senha. `_senhaFalsa` é retirada
    // aqui, num `map` explícito, e não por `delete` sobre o objeto — o `delete` mutaria a fixture e
    // a senha sumiria do mock a partir da primeira listagem, fazendo "Ver senha" quebrar depois de
    // um refresh e parecer um defeito da tela.
    async listCompanyCredentials() {
      await delay(60);
      const credenciais = mockCredenciais.map(({ _senhaFalsa, ...c }) => ({ ...c, temSenha: Boolean(_senhaFalsa) }));
      // `podeRevelar: true` para o caminho feliz ser exercitável no mock. Quem quiser ver a recusa
      // de papel troca para `false` aqui — a tela nomeia o motivo com `papelMinimoRevelar`.
      return { ok: true, credenciais, cofre: mockCofre, podeRevelar: true, papelMinimoRevelar: "FIRM_ADMIN" };
    },
    async createCompanyCredential(_companyId, { rotulo, login, senha, observacao }) {
      await delay(100);
      const cred = {
        id: `mock-cred-${mockCredenciais.length + 1}`,
        rotulo, login: login || null, observacao: observacao || null,
        senhaAtualizadaEm: senha ? new Date().toISOString() : null,
        createdAt: new Date().toISOString(),
        vezesRevelada: 0,
        _senhaFalsa: senha || null,
      };
      mockCredenciais = [cred, ...mockCredenciais];
      const { _senhaFalsa, ...semSenha } = cred;
      return { ok: true, credencial: { ...semSenha, temSenha: Boolean(_senhaFalsa) } };
    },
    async updateCompanyCredential(_companyId, credentialId, patch) {
      await delay(80);
      // Espelha a regra do backend: `senha` ausente não mexe; `senha: ""` apaga.
      const temSenhaNoPatch = Object.prototype.hasOwnProperty.call(patch || {}, "senha");
      mockCredenciais = mockCredenciais.map((c) => {
        if (c.id !== credentialId) return c;
        const novo = { ...c };
        if (patch.rotulo !== undefined) novo.rotulo = patch.rotulo;
        if (patch.login !== undefined) novo.login = patch.login || null;
        if (patch.observacao !== undefined) novo.observacao = patch.observacao || null;
        if (temSenhaNoPatch) {
          novo._senhaFalsa = patch.senha || null;
          novo.senhaAtualizadaEm = patch.senha ? new Date().toISOString() : null;
        }
        return novo;
      });
      const atual = mockCredenciais.find((c) => c.id === credentialId);
      // ⚠ LANÇA, não devolve `{ ok: false }`: o real responde 404 e o `request` transforma isso em
      // exceção. Devolvendo um objeto, a tela trataria a recusa como sucesso — recarregaria a lista
      // e ficaria calada, e o defeito só apareceria em produção.
      if (!atual) { const e = new Error("Credencial não encontrada."); e.code = "credencial_nao_encontrada"; e.status = 404; throw e; }
      const { _senhaFalsa, ...semSenha } = atual;
      return { ok: true, credencial: { ...semSenha, temSenha: Boolean(_senhaFalsa) } };
    },
    async deleteCompanyCredential(_companyId, credentialId) {
      await delay(60);
      const alvo = mockCredenciais.find((c) => c.id === credentialId);
      mockCredenciais = mockCredenciais.filter((c) => c.id !== credentialId);
      // `removida` traz `rotulo` igual ao real (`remover` devolve `{ id, rotulo }`) — é o que uma
      // mensagem de confirmação teria de citar, e um mock mais pobre esconderia a falta dele.
      return { ok: true, removida: { id: credentialId, rotulo: alvo?.rotulo ?? null } };
    },
    // ⚠ Recusa sem `confirmado`, igual ao servidor. Um mock permissivo aqui faria a tela passar
    // sem nunca mandar o campo, e a recusa só apareceria em produção.
    async revealCompanyCredential(_companyId, credentialId, { confirmado } = {}) {
      await delay(120);
      if (confirmado !== true) {
        const err = new Error("Ver uma senha é registrado em auditoria. Confirme a ação para continuar.");
        err.code = "CONFIRMACAO_OBRIGATORIA";
        throw err;
      }
      const cred = mockCredenciais.find((c) => c.id === credentialId);
      if (!cred) { const e = new Error("Credencial não encontrada."); e.code = "credencial_nao_encontrada"; throw e; }
      if (!cred._senhaFalsa) {
        const e = new Error("Esta credencial foi cadastrada sem senha — não há valor para mostrar.");
        e.code = "sem_senha";
        throw e;
      }
      cred.vezesRevelada = (cred.vezesRevelada || 0) + 1;
      // `acessoId` acompanha o real (`revelarSenha` devolve o id da linha de auditoria gravada
      // ANTES da decifra). Sem ele, o mock diria que a revelação não deixa rastro.
      return {
        ok: true, id: cred.id, rotulo: cred.rotulo, login: cred.login,
        senha: cred._senhaFalsa, acessoId: `mock-acesso-${Date.now()}`,
      };
    },
    // ── Acesso do CLIENTE ao portal (mock) ─────────────────────────────────────────────────
    //
    // ⚠ O MOCK EXERCITA OS DOIS RAMOS QUE A TELA PRECISA DISTINGUIR, porque este projeto já foi
    // mordido três vezes na mesma semana por ramo inalcançável offline:
    //   `mock-pc-1` → UM usuário (o caso de hoje: 33 empresas, 33 usuários, todos OWNER);
    //   qualquer outra empresa → DOIS usuários, e aí a tela não pode escolher sozinha.
    //
    // ⚠ E o `mock-pc-1` nasce com a última troca feita PELO PRÓPRIO CLIENTE. É de propósito: é o
    // estado que o contador precisa ver e que só existe porque é UMA SENHA SÓ. Um mock que só
    // conhecesse `ESCRITORIO` deixaria a frase dos outros dois caminhos sem exercício.
    async getPortalAccessUsers(companyId) {
      await delay(70);
      const usuarios =
        String(companyId) === "mock-pc-1"
          ? [mockUsuariosPortal[0]]
          : mockUsuariosPortal;
      return {
        ok: true,
        usuarios: usuarios.map((u) => ({ ...u })),
        podeDefinirSenha: true,
        papelMinimoDefinirSenha: "ACCOUNTANT",
      };
    },
    // ── CONTATOS DE WHATSAPP — o MESMO contrato de `realApi` ─────────────────────────────────
    async listarContatosWhatsapp(companyId) {
      await delay(60);
      const id = String(companyId);
      return {
        ok: true,
        contatos: (mockContatosWhatsapp[id] || []).map((c) => ({ ...c, permissoesAssistente: Array.isArray(c.permissoesAssistente) ? [...c.permissoesAssistente] : [] })),
        canalPadraoEnvio: mockCanalPadraoEnvio[id] || "EMAIL",
      };
    },
    // ⚠ O mock DECIDE como o servidor decide (`salvarContato`): telefone inválido e nome vazio
    // são 400 nomeados; `userId` fora dos membros ativos é recusado. Um mock que aceitasse tudo
    // treinaria a tela errada.
    async salvarContatoWhatsapp(companyId, input) {
      await delay(80);
      const id = String(companyId);
      const lista = mockContatosWhatsapp[id] || [];
      const telefoneVeio = input?.telefone !== undefined;
      const emailVeio = input?.email !== undefined;
      // ⚠ ESPELHO de `salvarContato` (api): UM DOS DOIS CANAIS BASTA desde 05/09/2026. O mock exigia
      // telefone e, com ele, o destinatário só de e-mail — o caso mais comum da carteira — era
      // INALCANÇÁVEL offline. Mock que esconde ramo é defeito conhecido desta casa.
      const bruto = String(input?.telefone || "").trim();
      const d = bruto.replace(/\D+/g, "");
      let e164 = null;
      if (bruto) {
        if (bruto.startsWith("+")) e164 = d.length >= 8 && d.length <= 15 ? d : null;
        else if (d.startsWith("55") && (d.length === 12 || d.length === 13)) e164 = d;
        else if (d.length === 10 || d.length === 11) e164 = `55${d}`;
        else if (d.length >= 12 && d.length <= 15) e164 = d;
        if (!e164) {
          const err = new Error("Telefone inválido. Digite DDD + número (ex.: 21 99999-8888) — o +55 entra sozinho.");
          err.status = 400; err.code = "TELEFONE_INVALIDO"; throw err;
        }
      }
      const emailBruto = String(input?.email || "").trim().toLowerCase();
      const email = emailBruto && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailBruto) ? emailBruto : null;
      if (emailBruto && !email) {
        const err = new Error("E-mail inválido. Confira o endereço.");
        err.status = 400; err.code = "EMAIL_INVALIDO"; throw err;
      }
      if (!String(input?.nome || "").trim()) {
        const err = new Error("Informe o nome de quem recebe as mensagens.");
        err.status = 400; err.code = "NOME_OBRIGATORIO"; throw err;
      }
      if (input?.userId && !mockUsuariosPortal.some((u) => u.userId === String(input.userId) && u.situacaoUsuario === "active")) {
        const err = new Error("Este usuário não é membro ativo desta empresa. Vincule-o à empresa antes de ligá-lo a um contato.");
        err.status = 400; err.code = "USUARIO_SEM_VINCULO"; throw err;
      }
      const agora = new Date().toISOString();
      // ⚠ Sem telefone não há chave de upsert (é a mesma regra do servidor): destinatário só de
      // e-mail é sempre CRIADO, e editar o dele exige o `id`.
      const existente = lista.find((c) => (input?.id ? c.id === input.id : (e164 && c.telefoneE164 === e164)));
      const telefoneFinal = telefoneVeio ? e164 : existente?.telefoneE164;
      const emailFinal = emailVeio ? email : existente?.email;
      if (!telefoneFinal && !emailFinal) {
        const err = new Error("Informe ao menos um canal: e-mail, telefone, ou os dois.");
        err.status = 400; err.code = "SEM_CANAL"; throw err;
      }
      const dados = {
        nome: String(input.nome).trim(),
        ...(input?.papel !== undefined ? { papel: String(input.papel || "").trim() || null } : {}),
        ...(telefoneVeio ? { telefoneE164: e164 } : {}),
        ...(emailVeio ? { email } : {}),
        ...(input?.ativo !== undefined ? { ativo: Boolean(input.ativo) } : (!existente ? { ativo: true } : {})),
        ...(input?.optIn === true
          ? { optInEm: agora, optInOrigem: String(input.optInOrigem || "").trim() || "nao_informado" }
          : input?.optIn === false ? { optInEm: null, optInOrigem: null } : {}),
        ...(input?.userId === null ? { userId: null } : input?.userId ? { userId: String(input.userId) } : {}),
        ...(Array.isArray(input?.permissoesAssistente)
          ? { permissoesAssistente: [...new Set(input.permissoesAssistente.map((v) => String(v || "").toUpperCase()))] }
          : {}),
        updatedAt: agora,
      };
      let contato;
      if (existente) {
        Object.assign(existente, dados);
        contato = existente;
      } else {
        contato = { id: `mock-ctt-${Date.now()}`, portalClientId: id, waId: null, optInEm: null, optInOrigem: null, userId: null, createdAt: agora, ...dados };
        mockContatosWhatsapp[id] = [...lista, contato];
      }
      return { ok: true, contato: { ...contato } };
    },
    async salvarPermissoesAssistenteWhatsapp(companyId, contatoId, permissoesAssistente) {
      await delay(60);
      const id = String(companyId);
      const contato = (mockContatosWhatsapp[id] || []).find((c) => c.id === String(contatoId));
      if (!contato) {
        const err = new Error("Contato não encontrado nesta empresa.");
        err.status = 404; err.code = "CONTATO_NAO_ENCONTRADO"; throw err;
      }
      const conhecidas = new Set(["GUIAS", "NOTAS_DANFSE", "DOCUMENTOS_EMPRESA", "SITUACAO_FISCAL", "RECALCULO_GUIA", "EMISSAO_NFSE", "CANCELAMENTO_NFSE"]);
      if (!Array.isArray(permissoesAssistente) || permissoesAssistente.some((v) => !conhecidas.has(String(v || "").trim().toUpperCase()))) {
        const err = new Error("Função do assistente inválida.");
        err.status = 400; err.code = "PERMISSOES_ASSISTENTE_INVALIDAS"; throw err;
      }
      contato.permissoesAssistente = [...new Set(permissoesAssistente.map((v) => String(v).trim().toUpperCase()))];
      if (contato.permissoesAssistente.includes("RECALCULO_GUIA") && !contato.permissoesAssistente.includes("GUIAS")) contato.permissoesAssistente.push("GUIAS");
      if (contato.permissoesAssistente.includes("CANCELAMENTO_NFSE") && !contato.permissoesAssistente.includes("NOTAS_DANFSE")) contato.permissoesAssistente.push("NOTAS_DANFSE");
      contato.updatedAt = new Date().toISOString();
      return { ok: true, contato: { ...contato } };
    },
    async removerContatoWhatsapp(companyId, contatoId) {
      await delay(60);
      const id = String(companyId);
      mockContatosWhatsapp[id] = (mockContatosWhatsapp[id] || []).filter((c) => c.id !== String(contatoId));
      return { ok: true };
    },
    async definirCanalEnvio(companyId, canalPadraoEnvio) {
      await delay(60);
      const canal = String(canalPadraoEnvio || "").toUpperCase();
      if (!["EMAIL", "WHATSAPP", "PERGUNTAR"].includes(canal)) {
        const err = new Error("Canal deve ser um de: EMAIL, WHATSAPP, PERGUNTAR");
        err.status = 400; err.code = "canal_invalido"; throw err;
      }
      mockCanalPadraoEnvio[String(companyId)] = canal;
      return { ok: true, canalPadraoEnvio: canal };
    },
    // ── AS CONVERSAS DE WHATSAPP (F5) — o MESMO contrato de `realApi` ─────────────────────────
    // ⚠ TRÊS fios, os três ramos: vinculado COM a IA (pendência aberta, janela aberta), vinculado
    // ASSUMIDO (janela EXPIRADA — responder é recusado ANTES de digitar), e NÃO vinculado (a fila).
    async preverCorrecaoValorGuia() {
      throw new Error("A conferência do PDF original para correção de valor exige o servidor real. Nenhum valor foi alterado.");
    },
    async preverCorrecaoCompetenciaGuia() {
      throw new Error("A correção de competência exige conferir os vínculos no servidor real. Nenhuma guia foi alterada.");
    },
    async preverEnvioExternoGuia() { throw new Error('O registro de entrega externa exige o servidor para conferir a revisão. Nenhuma entrega foi registrada.'); },
    async registrarEnvioExternoGuia() { throw new Error('Nenhuma entrega externa é registrada no ambiente de demonstração.'); },
    async corrigirCompetenciaGuia() {
      throw new Error("A correção de competência não é aplicada no ambiente de demonstração.");
    },
    async corrigirValorGuia() {
      throw new Error("A correção do valor não é simulada no ambiente de demonstração.");
    },
    async listarArquivosWhatsappNaoVinculados() { return { arquivos: [], temMais: false }; },
    async vincularArquivoWhatsapp() { throw new Error("Vincular um arquivo recebido exige o serviço real de WhatsApp."); },
    async listarArquivosWhatsapp() {
      await delay(80);
      // Nenhum recebimento real é inferido no demo; os componentes têm fixtures próprias de OFX/PDF.
      return { arquivos: [], proximoCursor: null };
    },
    async getConteudoArquivoWhatsapp() {
      const e = new Error("Arquivo não encontrado no ambiente de demonstração."); e.status = 404; throw e;
    },
    async marcarArquivoWhatsappImportado() {
      const e = new Error("Arquivo não encontrado no ambiente de demonstração."); e.status = 404; throw e;
    },
    async getResumoWhatsapp({ area = '' } = {}) {
      await delay(100);
      if ((typeof localStorage !== "undefined" && localStorage.getItem("mock:whatsapp:falhaResumo") === "1") || (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("mockWhatsappResumo") === "falha")) {
        throw new Error("Não foi possível ler o resumo do WhatsApp.");
      }
      const todos = mockConversasWhatsapp.map((c) => resumoMockDaConversa(c)).filter(c => !area || ((c.canais || []).some(canal => canal.finalidade === 'COMERCIAL' || canal.id === 'comercial') || c.canalId === 'comercial') === (area === 'comercial'));
      const itens = todos.filter(c => !c.excluidaEm && !c.legadoNaoVerificado);
      const historico = todos.filter(c => !c.excluidaEm && c.legadoNaoVerificado);
      const lixeira = todos.filter(c => c.excluidaEm);
      return { ok: true, resumo: {
        conversas: itens.length,
        naoVinculadas: itens.filter((c) => !c.portalClientId).length,
        conversasNaoLidas: itens.filter((c) => c.naoLidas > 0).length,
        mensagensNaoLidas: itens.reduce((s, c) => s + c.naoLidas, 0),
        historicoConversas: historico.length, historicoConversasNaoLidas: historico.filter(c => c.naoLidas > 0).length, historicoMensagensNaoLidas: historico.reduce((s,c) => s+c.naoLidas,0),
        lixeiraConversas: lixeira.length, lixeiraConversasNaoLidas: lixeira.filter(c => c.naoLidas > 0).length, lixeiraMensagensNaoLidas: lixeira.reduce((s,c) => s+c.naoLidas,0),
      } };
    },
    whatsappContratoV2: true,
    async listarEmissoesInterrompidasWhatsapp(conversaId) {
      const conversa = mockConversasWhatsapp.find(c => c.id === String(conversaId));
      if (!conversa) throw Object.assign(new Error('Conversa não encontrada.'), { status: 404 });
      const itens = JSON.parse(localStorage.getItem('mock:whatsapp:emissoes-interrompidas') || '[]');
      return { ok: true, itens: itens.filter(i => i.conversaId === conversa.id && i.portalClientId === conversa.portalClientId) };
    },
    async conferirEmissaoInterrompidaWhatsapp(conversaId, acaoId, { versao, motivo }) {
      if (typeof motivo !== 'string' || motivo.trim().length < 10 || motivo.trim().length > 1000) throw Object.assign(new Error('Informe o motivo com 10 a 1000 caracteres.'), { status: 400 });
      const { itens } = await this.listarEmissoesInterrompidasWhatsapp(conversaId);
      const item = itens.find(i => i.acaoId === acaoId);
      if (!item) throw Object.assign(new Error('Emissão não encontrada.'), { status: 404 });
      if (!item.podeConferir || item.versao !== versao) throw Object.assign(new Error('O pedido mudou. Atualize os resultados.'), { status: 409 });
      // Demonstração local: registra uma análise, sem presumir emissão ou consultar provedor.
      const atual = { ...item, versao: `${versao}:conferida`, situacao: item.tentativa ? 'INCONCLUSIVA' : 'LEGADO_SEM_TENTATIVA',
        mensagem: 'Demonstração: resultado permanece pendente de prova. Nenhuma emissão foi realizada.',
        historico: [...(item.historico || []), { motivo: motivo.trim(), iniciadaEm: new Date().toISOString(), concluidaEm: new Date().toISOString(), estado: 'INCONCLUSIVA' }] };
      const todos = JSON.parse(localStorage.getItem('mock:whatsapp:emissoes-interrompidas') || '[]');
      localStorage.setItem('mock:whatsapp:emissoes-interrompidas', JSON.stringify(todos.map(i => i.acaoId === acaoId && i.conversaId === conversaId ? atual : i)));
      return { ok: true, item: atual, estado: atual.situacao, recuperada: false, message: atual.mensagem };
    },
    async listarConversasWhatsapp(filtro = "todas", { empresa = null, cursor = null, limite = 50, q = "", relacionamento = "", naoLidas = false, area = "" } = {}) {
      if (!['', 'suporte', 'comercial'].includes(area)) throw new Error('Área de atendimento inválida.');
      await delay(120);
      // ⚠ `empresa` + `nao-vinculadas` e contradicao (aquele filtro E, por definicao, o sem
      // empresa): o servidor recusa NOMEADO, e o mock recusa igual — mock permissivo esconde ramo.
      if (empresa && filtro === "nao-vinculadas") {
        const e = new Error("A fila de não vinculadas é, por definição, sem empresa — não dá para filtrá-la por empresa.");
        e.status = 400; e.code = "filtro_incompativel"; throw e;
      }
      const todas = mockConversasWhatsapp.map((c) => resumoMockDaConversa(c)).filter(c => filtro === "lixeira" ? Boolean(c.excluidaEm) : !c.excluidaEm && (filtro === "historico" ? c.legadoNaoVerificado : !c.legadoNaoVerificado));
      const doFiltro = filtro === "nao-vinculadas" ? todas.filter((c) => !c.portalClientId)
        : filtro === "atendidas-por-mim" ? todas.filter((c) => c.atendidaPor === "mock-user-1")
          : todas;
      // Com empresa escolhida a fila (sem empresa) nao entra: ela nao e daquela empresa.
      const normalizar = v => String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
      const termo = normalizar(q).trim();
      const lista = (empresa ? doFiltro.filter((c) => c.portalClientId === String(empresa)) : doFiltro).filter(c =>
        (!area || ((c.canais || []).some(canal => canal.finalidade === 'COMERCIAL' || canal.id === 'comercial') || c.canalId === 'comercial') === (area === 'comercial')) &&
        (!relacionamento || c.relacionamento.tipo === relacionamento) && (!naoLidas || c.naoLidas > 0) && (!termo || normalizar([c.contato?.nome, c.nomePerfilProvedor, c.telefoneE164, c.empresa?.razao, c.empresa?.cnpj, ...(c.empresa?.apelidosWhatsapp || [])].filter(Boolean).join(" ")).includes(termo)));
      const pagina = paginaWhatsappMock(lista.sort((a,b) => String(b.ultimaMensagem?.registradaEm || "").localeCompare(String(a.ultimaMensagem?.registradaEm || "")) || String(b.id).localeCompare(String(a.id))), cursor, limite);
      return { ok: true, versaoContrato: 2, buscaConfigurada: true, filtro, empresa, conversas: pagina.itens, temMais: pagina.temMais, proximoCursor: pagina.proximoCursor, consumoIa: { desde: "2026-09-01T03:00:00.000Z", moeda: "USD", estimativa: true, escritorio: { centavos: 137, chamadas: 12, teto: 6000, restantes: 5863, fracao: 0.02, alerta: false, estourado: false }, empresa: null } };
    },
    async getMensagensWhatsapp(conversaId, { cursor = null, limite = 50, empresa = null, mensagemId = null, area = '' } = {}) {
      await delay(100);
      const c = mockConversasWhatsapp.find((x) => x.id === String(conversaId));
      if (c && area && (c.canalId === 'comercial') !== (area === 'comercial')) throw new Error('Conversa não encontrada nesta área.');
      if (!c) { const e = new Error("Conversa não encontrada."); e.status = 404; e.code = "conversa_nao_encontrada"; throw e; }
      if (empresa && c.portalClientId !== empresa) { const e = new Error("Empresa não encontrada."); e.status = 404; e.code = "empresa_nao_encontrada"; throw e; }
      // A leitura é explícita: GET e polling não marcam mensagens vistas.
      // ⚠ `temMidia` e o PONTEIRO, nunca uma URL — a da Meta expira e nao baixamos arquivo ainda.
      const ordenadas = [...c.mensagens].reverse();
      const alvo = mensagemId ? ordenadas.findIndex(m => m.id === mensagemId) : 0;
      if (mensagemId && alvo < 0) throw Object.assign(new Error("Mensagem não encontrada."), { status: 404 });
      const pagina = paginaWhatsappMock(mensagemId ? ordenadas.slice(alvo) : ordenadas, cursor, limite);
      return { ok: true, versaoContrato: 2, notasInternas: c.notasInternas || [], conversa: resumoMockDaConversa(c), temMais: pagina.temMais, proximoCursor: pagina.proximoCursor, mensagens: pagina.itens.reverse().map((m) => ({ ...m, statusEnvio: m.statusEnvio || (m.direcao === "out" && m.providerMessageId ? "enviado" : null), erroEnvio: m.erroEnvio || null, temMidia: Boolean(m.midiaProvedorId) })) };
    },
    // ⚠ O MESMO contrato do real, recusas incluídas — mock permissivo esconde ramo, e este projeto
    // já pagou por isso oito vezes. Fora da janela: 409 FORA_DA_JANELA. Fio sem empresa: 422.
    async enviarDocumentoWhatsapp(conversaId, documentId, { legenda = null } = {}) {
      await delay(200);
      const c = mockConversasWhatsapp.find((x) => x.id === String(conversaId));
      if (!c) { const e = new Error("Conversa não encontrada."); e.status = 404; throw e; }
      recusarChatExcluidoMock(c);
      if (!c.portalClientId) {
        const e = new Error("Este número ainda não está vinculado a uma empresa: não há documento dela para enviar. Vincule o fio primeiro.");
        e.status = 422; e.code = "FIO_SEM_EMPRESA"; e.payload = { error: "FIO_SEM_EMPRESA", message: e.message };
        throw e;
      }
      if (c.janela.situacao !== "ABERTA") {
        const e = new Error("A janela de 24h desde a última mensagem do cliente fechou: a Meta só aceita modelo aprovado agora.");
        e.status = 409; e.code = "FORA_DA_JANELA";
        e.payload = { error: "FORA_DA_JANELA", message: e.message, reabrirConversa: { chave: "reabrir_conversa", statusAprovacao: "DECLARADO", disponivel: false } };
        throw e;
      }
      const { documentos } = await documentosEmpresaMock.listCompanyDocuments(c.portalClientId);
      const doc = documentos.find((d) => d.id === String(documentId));
      if (!doc) { const e = new Error("Documento não encontrado."); e.status = 404; e.code = "documento_nao_encontrado"; throw e; }
      const corpo = String(legenda || "").trim() || doc.nome;
      const m = { id: `mock-msg-${Date.now()}`, direcao: "out", tipo: "document", corpo, autor: "HUMANO", providerMessageId: `wamid.mock.${Date.now()}`, ocorridaEmProvedor: null, registradaEm: new Date().toISOString() };
      c.mensagens.push(m);
      c.updatedAt = m.registradaEm;
      return { ok: true, documento: { id: doc.id, nome: doc.nome, tipo: doc.tipo }, mensagem: { id: m.id, providerMessageId: m.providerMessageId, autor: "HUMANO", corpo } };
    },
    async conferirIdentificacaoWhatsapp() {
      throw Object.assign(new Error("Conferência de identidade disponível apenas na API conectada; a demonstração não altera vínculos reais."), { status: 409 });
    },
    async marcarConversaWhatsappLida(conversaId, mensagemId) {
      const c = mockConversasWhatsapp.find(x => x.id === conversaId);
      const m = c?.mensagens.find(x => x.id === mensagemId && x.direcao === "in");
      if (!m) throw Object.assign(new Error("Mensagem não encontrada nesta conversa."), { status: 404 });
      if (!c.lidaAteEm || c.lidaAteEm < m.registradaEm) c.lidaAteEm = m.registradaEm;
      return { ok: true };
    },
    async criarNotaInternaWhatsapp(conversaId, body) {
      const c = mockConversasWhatsapp.find(x => x.id === conversaId);
      if (!c) throw Object.assign(new Error("Conversa não encontrada."), { status: 404 });
      recusarChatExcluidoMock(c);
      const permitidos = resumoMockDaConversa(c).capacidades.escoposNotas;
      if (!permitidos.some(e => e.escopo === body.escopo && (e.portalClientId || null) === (body.portalClientId || null) && (e.atendimentoLeadId || null) === (body.atendimentoLeadId || null))) throw Object.assign(new Error("Escopo da nota não autorizado."), { status: 403 });
      if (!body.texto?.trim() || !body.chaveIdempotencia) throw Object.assign(new Error("Informe texto e chave da nota."), { status: 400 });
      c.notasInternas ||= [];
      const anterior = c.notasInternas.find(n => n.chaveIdempotencia === body.chaveIdempotencia);
      if (anterior) {
        if (anterior.texto !== body.texto || anterior.escopo !== body.escopo || anterior.portalClientId !== body.portalClientId) throw Object.assign(new Error("A tentativa já corresponde a outra nota."), { status: 409 });
        return { ok: true, nota: anterior };
      }
      const nota = { ...body, id: crypto.randomUUID(), criadaEm: new Date().toISOString(), autor: { id: "mock-user-1", nome: "Equipe de demonstração" } };
      c.notasInternas.push(nota);
      return { ok: true, nota };
    },
    async assumirConversaWhatsapp(conversaId) {
      await delay(80);
      const c = mockConversasWhatsapp.find((x) => x.id === String(conversaId));
      if (!c) { const e = new Error("Conversa não encontrada."); e.status = 404; throw e; }
      recusarChatExcluidoMock(c);
      c.atendidaPor = "mock-user-1"; c.atendente = { id: "mock-user-1", nome: "Usuario Mock", email: null }; c.atendidaDesde = new Date().toISOString();
      return { ok: true, conversa: resumoMockDaConversa(c) };
    },
    async selecionarEmpresaConversaWhatsapp(conversaId, portalClientId) {
      await delay(80);
      const c = mockConversasWhatsapp.find(x => x.id === String(conversaId));
      if (!c) { const e = new Error("Conversa não encontrada."); e.status = 404; throw e; }
      recusarChatExcluidoMock(c);
      // O conjunto demonstrativo atual tem uma empresa por contato; não inventar vínculos.
      if (c.portalClientId !== portalClientId) { const e = new Error("Empresa não autorizada para este contato."); e.status = 409; e.code = "EMPRESA_NAO_AUTORIZADA"; throw e; }
      return { ok: true, conversa: resumoMockDaConversa(c) };
    },
    async salvarApelidosWhatsapp(portalClientId, apelidos) {
      await delay(80);
      const fios = mockConversasWhatsapp.filter(c => c.portalClientId === portalClientId);
      if (!fios.length) { const e = new Error("Empresa não encontrada."); e.status = 404; throw e; }
      if (!Array.isArray(apelidos) || apelidos.length > 5 || apelidos.some(v => typeof v !== "string" || v.trim().length < 2 || v.trim().length > 60 || Array.from(v).some(character => character.charCodeAt(0) < 32))) { const e = new Error("Informe até cinco nomes curtos, cada um com 2 a 60 caracteres."); e.status = 400; throw e; }
      const nomes = [...new Map(apelidos.map(v => [v.trim().toLocaleLowerCase("pt-BR"), v.trim()])).values()];
      for (const c of fios) c.empresa = { ...c.empresa, apelidosWhatsapp: nomes };
      return { ok: true, empresa: { id: portalClientId, apelidosWhatsapp: nomes } };
    },
    async excluirConversaWhatsapp(conversaId) {
      await delay(80);
      const c = mockConversasWhatsapp.find(x => x.id === String(conversaId));
      if (!c) throw Object.assign(new Error("Conversa não encontrada."), { status: 404 });
      c.excluidaEm = c.excluidaEm || new Date().toISOString();
      return { ok: true, conversa: resumoMockDaConversa(c) };
    },
    async restaurarConversaWhatsapp(conversaId) {
      await delay(80);
      const c = mockConversasWhatsapp.find(x => x.id === String(conversaId));
      if (!c) throw Object.assign(new Error("Conversa não encontrada."), { status: 404 });
      c.excluidaEm = null;
      return { ok: true, conversa: resumoMockDaConversa(c) };
    },
    async devolverConversaWhatsapp(conversaId) {
      await delay(80);
      const c = mockConversasWhatsapp.find((x) => x.id === String(conversaId));
      if (!c) { const e = new Error("Conversa não encontrada."); e.status = 404; throw e; }
      recusarChatExcluidoMock(c);
      c.atendidaPor = null; c.atendente = null; c.atendidaDesde = null;
      return { ok: true, conversa: resumoMockDaConversa(c) };
    },
    async vincularConversaWhatsapp(conversaId, body) {
      await delay(150);
      const c = mockConversasWhatsapp.find((x) => x.id === String(conversaId));
      if (!c) { const e = new Error("Conversa não encontrada."); e.status = 404; throw e; }
      recusarChatExcluidoMock(c);
      const empresa = mockCompanies.find((x) => x.companyId === String(body?.portalClientId || ""));
      if (!empresa) { const e = new Error("Escolha a empresa."); e.status = 404; e.code = "empresa_nao_encontrada"; throw e; }
      if (!String(body?.contato?.nome || "").trim()) { const e = new Error("Informe o nome de quem recebe as mensagens."); e.status = 400; e.code = "NOME_OBRIGATORIO"; throw e; }
      // O telefone é o do FIO — o corpo não escolhe o número.
      const contato = { id: `mock-ctt-${Date.now()}`, portalClientId: empresa.companyId, nome: String(body.contato.nome).trim(), papel: body.contato.papel || null, telefoneE164: c.telefoneE164, waId: null, optInEm: body.contato.optIn ? new Date().toISOString() : null, optInOrigem: body.contato.optIn ? (body.contato.optInOrigem || "nao_informado") : null, ativo: true, userId: body.contato.userId || null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      mockContatosWhatsapp[empresa.companyId] = [...(mockContatosWhatsapp[empresa.companyId] || []), contato];
      c.portalClientId = empresa.companyId; c.empresa = { id: empresa.companyId, razao: empresa.razao, cnpj: empresa.cnpj };
      return { ok: true, contato, conversa: resumoMockDaConversa(c), vinculo: { situacao: "VINCULADO" } };
    },
    async getConsumoIa() {
      await delay(50);
      return { ok: true, desde: "2026-09-01T03:00:00.000Z", moeda: "USD", estimativa: true, escritorio: { centavos: 137, chamadas: 12, teto: 6000, restantes: 5863, fracao: 0.02, alerta: false, estourado: false }, empresa: null };
    },
    // ⚠ Recusa sem `confirmado`, igual ao servidor — mock permissivo faria a tela passar sem nunca
    // mandar o campo, e a recusa só apareceria em produção.
    // ⚠ E a senha volta UMA VEZ: o mock NÃO a guarda em `mockUsuariosPortal`, exatamente como o
    // servidor não a guarda em lugar nenhum. Guardá-la aqui faria a próxima listagem devolvê-la, e
    // a tela poderia passar a lê-la de lá sem ninguém notar que a promessa quebrou.
    async resetPortalUserPassword(companyId, userId, { confirmado } = {}) {
      await delay(140);
      if (confirmado !== true) {
        const e = new Error("Trocar a senha do cliente exige confirmação explícita.");
        e.code = "confirmacao_obrigatoria";
        throw e;
      }
      const alvo = mockUsuariosPortal.find((u) => u.userId === userId);
      if (!alvo) {
        const e = new Error("Este usuário não é um usuário ativo do portal desta empresa.");
        e.code = "usuario_nao_e_do_portal";
        throw e;
      }
      const em = new Date().toISOString();
      alvo.ultimaTroca = {
        origem: "ESCRITORIO",
        em,
        autorUserId: "mock-user-firm",
        autorNome: "Contador Fulano",
        autorEmail: "contador@exemplo.com.br",
      };
      return {
        ok: true,
        // Formato IGUAL ao do gerador do servidor (3 blocos de 4, sem caractere ambíguo) — um mock
        // com senha de outra forma esconderia problema de largura/quebra de linha na tela.
        senha: "Kfrp-7twn-Qx3m",
        usuario: { userId: alvo.userId, nome: alvo.nome, email: alvo.email, papel: alvo.papel },
        troca: { ...alvo.ultimaTroca },
      };
    },
    async listCompanyCredentialAccesses() {
      await delay(60);
      return {
        ok: true,
        acessos: [
          { id: "mock-ac-1", acao: "REVELADA", rotuloNoMomento: "gov.br", usuarioEmail: "contador@exemplo.com.br", createdAt: "2026-08-01T14:22:00.000Z" },
          { id: "mock-ac-2", acao: "CRIADA", rotuloNoMomento: "gov.br", usuarioEmail: "admin@exemplo.com.br", createdAt: "2026-01-10T12:00:00.000Z" },
        ],
      };
    },
    // ── "Outras informações" (mock) — NÃO cifradas ─────────────────────────────────────────
    async listCompanyInfos() {
      await delay(50);
      return { ok: true, informacoes: mockInformacoes, cifrado: false };
    },
    async createCompanyInfo(_companyId, { rotulo, valor }) {
      await delay(80);
      const info = { id: `mock-info-${mockInformacoes.length + 1}`, rotulo, valor, createdAt: new Date().toISOString() };
      mockInformacoes = [info, ...mockInformacoes];
      return { ok: true, informacao: info };
    },
    async updateCompanyInfo(_companyId, infoId, patch) {
      await delay(60);
      mockInformacoes = mockInformacoes.map((i) => (i.id === infoId ? { ...i, ...patch } : i));
      return { ok: true, informacao: mockInformacoes.find((i) => i.id === infoId) };
    },
    async deleteCompanyInfo(_companyId, infoId) {
      await delay(60);
      mockInformacoes = mockInformacoes.filter((i) => i.id !== infoId);
      return { ok: true, removida: { id: infoId } };
    },
    // ─── CONSULTA DE NOTAS EM LOTE ──────────────────────────────────────────────────────────
    // ⚠ Este mock NÃO pode ser "tudo deu certo". A tela existe para mostrar POR QUE uma empresa
    // não foi consultada — se o mock só devolve sucesso, o único caminho que importa nunca é
    // exercitado, e foi assim que a rotina quebrada passou meses sem ser vista.
    // Um desfecho diferente por empresa, ciclando: capturou · nada novo · sem A1 · aguardando · erro.
    async createNotasCaptura({ companyIds, alvos } = {}) {
      await delay(200);
      const ids = (companyIds || []).filter(Boolean);
      const alvosOk = (alvos || ["NFSE"]).map((a) => String(a).toUpperCase());
      const DESFECHOS = [
        { status: "capturou", motivo: null, totalDocs: 12, novos: 12 },
        { status: "nada_novo", motivo: null, totalDocs: 0, novos: 0 },
        { status: "pulada", motivo: "sem certificado A1 da empresa", totalDocs: 0, novos: 0 },
        { status: "aguardando", motivo: "consultada há 18 min — a SEFAZ só permite 1×/hora (faltam 42 min)", totalDocs: 0, novos: 0 },
        { status: "erro", motivo: "ADN_REJEICAO: cursor NSU inválido para o contribuinte", totalDocs: 0, novos: 0 },
        // O desfecho que era invisível: o ADN devolveu documento e a guarda de CNPJ descartou.
        // Sem ele no mock, a tela que existe para expor esse caso nunca o mostra.
        {
          status: "recusado", totalDocs: 8, novos: 0, recusadas: 8,
          motivo: "8 documento(s) recusado(s): nem prestador nem tomador é o CNPJ desta empresa. Confira o CNPJ do cadastro (matriz × filial, CPF) — ou são notas de outro contribuinte.",
        },
      ];
      const itens = [];
      ids.forEach((id, i) => {
        const c = mockCompanies.find((x) => x.companyId === id) || {};
        alvosOk.forEach((alvo, j) => {
          const d = DESFECHOS[(i + j) % DESFECHOS.length];
          itens.push({
            portalClientId: id, razao: c.razao || "Empresa mock", cnpj: c.cnpj || null,
            alvo, ...d,
            cursorAntes: "1200", cursorDepois: d.status === "capturou" ? "1212" : "1200",
          });
        });
      });
      const job = {
        jobId: `mock-captura-${Date.now()}`,
        status: "concluido",
        alvos: alvosOk,
        totalEmpresas: ids.length,
        processadas: ids.length,
        totalNotas: itens.reduce((s, i) => s + i.totalDocs, 0),
        erroMensagem: null,
        criadoEm: new Date().toISOString(),
        atualizadoEm: new Date().toISOString(),
        itens,
      };
      mockCapturas = [job, ...mockCapturas].slice(0, 10);
      return { ok: true, job };
    },
    async listNotasCapturas() { await delay(60); return { ok: true, jobs: mockCapturas.map(job => { const resumo = { ...job }; delete resumo.itens; return resumo; }) }; },
    async getNotasCaptura(jobId) {
      await delay(60);
      const job = mockCapturas.find((j) => j.jobId === jobId);
      return job ? { ok: true, job } : { ok: false, error: "job_not_found" };
    },

    async listNotasDownloads() { await delay(60); return { ok: true, jobs: [] }; },
    async getNotasDownload(jobId) {
      await delay(60);
      return {
        ok: true,
        job: {
          id: jobId, status: "concluido", competenciaDe: "2026-01", competenciaAte: "2026-01",
          totalEmpresas: 1, processadas: 1, totalNotas: 0,
          arquivoNome: "notas-mock.zip", arquivoBytes: 0, erroMensagem: null,
        },
      };
    },
    async fetchNotasDownloadBlob() {
      await delay(60);
      return new Blob(["mock"], { type: "application/zip" });
    },
    // Q62: download em lote das SITFIS (mock)
    async createSitfisDownload() { await delay(80); return { ok: true, jobId: `mock-sitfis-dl-${Date.now()}` }; },
    async getSitfisDownload(jobId) {
      await delay(60);
      return { ok: true, job: { id: jobId, status: "concluido", totalEmpresas: 1, processadas: 1, comPdf: 1, arquivoNome: "situacao-fiscal-mock.zip", arquivoBytes: 0, erroMensagem: null } };
    },
    async fetchSitfisDownloadBlob() { await delay(60); return new Blob(["mock"], { type: "application/zip" }); },
    // C9: no mock não há job de verdade rodando — sempre zero (o selo simplesmente não aparece).
    async getJobsAtivos() { await delay(40); return { ok: true, total: 0, jobs: [] }; },
    // C8: grade anual de mentira, só pra conferir o layout (meses passados variam, futuros vazios).
    async getCompaniesAnnual(ano) {
      await delay(80);
      const y = Number(ano) || new Date().getUTCFullYear();
      return {
        ok: true,
        ano: y,
        empresas: mockCompanies.map((c, idx) => ({
          companyId: c.companyId,
          razao: c.razao,
          cnpj: c.cnpj,
          meses: Array.from({ length: 12 }, (_, i) => {
            const passado = i < 6;
            return {
              competencia: `${y}-${String(i + 1).padStart(2, "0")}`,
              mes: i + 1,
              fechado: passado && (i + idx) % 3 !== 0,
              fechadoEm: null,
              apurada: passado && (i + idx) % 2 === 0,
              estadoApuracao: passado && (i + idx) % 2 === 0 ? "transmitida" : null,
            };
          }),
        })),
      };
    },
    // F2: o que trava a carteira. Os BLOQUEIOS saem dos lançamentos de verdade do mock (mesma
    // regra do backend: sem linhas, conta em branco ou D≠C), então mexer nos lançamentos muda a
    // resposta. O check-list é sintético e variado de propósito: o mock não guarda essas caixas
    // por empresa, e um check-list igual para todas deixaria o filtro sem nada para separar.
    async getCarteiraFechamento(competencia) {
      await delay(90);
      const comp = String(competencia || "");
      const CHECKLIST = [
        { chave: "folhaProlabore", label: "Folha/Pró-labore lançada" },
        { chave: "despesas", label: "Despesas lançadas" },
        { chave: "receitas", label: "Receitas lançadas" },
        { chave: "provisoes", label: "Provisões lançadas" },
        { chave: "pagamentos", label: "Pagamentos lançados" },
      ];
      const empresas = mockCompanies.map((c, idx) => {
        const lancamentos = (mockEntriesByCompany.get(c.companyId) || []).filter(
          (e) => e.competencia === comp && String(e.tipo || "").toUpperCase() !== "PARCELA",
        );
        const blockers = [];
        for (const e of lancamentos) {
          const lines = e.lines || [];
          if (!lines.length) { blockers.push({ entryId: e.id, historico: e.historico, motivo: "em_branco" }); continue; }
          if (lines.some((l) => !String(l.conta || "").trim())) { blockers.push({ entryId: e.id, historico: e.historico, motivo: "conta_em_branco" }); continue; }
          const d = lines.filter((l) => String(l.tipo).toUpperCase() === "D").reduce((s, l) => s + Number(l.valor || 0), 0);
          const cr = lines.filter((l) => String(l.tipo).toUpperCase() === "C").reduce((s, l) => s + Number(l.valor || 0), 0);
          if (Math.abs(d - cr) > 0.01) blockers.push({ entryId: e.id, historico: e.historico, motivo: "desbalanceado", totalD: d, totalC: cr });
        }
        const circular = getCircularRecord(c.companyId, comp);
        const fechado = Boolean(circular?.fechadoContabilEm);
        // ⚠⚠ `(idx + 1) % 3`, NÃO `idx % 3` — e a diferença de um decide se um ramo inteiro é
        // alcançável offline. As empresas APURADAS do mock são as de índice 2 e 4
        // (`apuracao.apurada: i === 2 || i === 4`), que são as que caem no chip "Falta fechar". Com
        // `idx % 3` as duas ficavam com check-list pendente ⇒ `podeFechar: false` ⇒ **o botão
        // "🔒 Fechar as N" nunca aparecia no modo offline**, mesmo depois de a condição morta ser
        // consertada em 27/08/2026. Foi assim que se descobriu: o conserto foi verificado no
        // navegador e o botão continuou ausente.
        // ⚠ Com `+ 1`, a de índice 2 fica com ZERO pendências (fecha) e a de índice 4 com duas (não
        // fecha) — o que também deixa alcançável o caso que importa: **o número do botão (1) é MENOR
        // que o do chip (2)**, porque "falta fechar" é apuração e `podeFechar` é contábil.
        const pendentes = CHECKLIST.slice(0, (idx + 1) % 3); // 0, 1 ou 2 itens em aberto
        return {
          companyId: c.companyId,
          razao: c.razao,
          cnpj: c.cnpj,
          fechado,
          fechadoEm: circular?.fechadoContabilEm || null,
          podeFechar: !fechado && !blockers.length && !pendentes.length,
          checklistPendentes: pendentes,
          blockers,
          totalLancamentos: lancamentos.length,
        };
      });
      return { ok: true, competencia: comp, empresas };
    },
    // ⚠ PAGINA DE VERDADE. Com 2 notas fixas (como era antes) a paginação e o rodapé
    // "mostrando 1–100 de 247" eram inalcançáveis offline — e truncar em silêncio foi exatamente
    // o defeito relatado. `total` é o do UNIVERSO filtrado, nunca o tamanho da página: é essa
    // diferença que a tela precisa mostrar.
    async marcarNotaStatus(companyId, notaId, statusEfetivo) {
      await delay(60);
      const nota = notaMockDaEmpresa(companyId, notaId);
      if (!nota) throw Object.assign(new Error('Nota não encontrada nesta empresa.'), { status: 404, code: 'nota_nao_encontrada' });
      if (nota.papel !== 'EMIT') throw Object.assign(new Error('O ajuste local está disponível somente para notas emitidas.'), { status: 409 });
      if (!['autorizada', 'cancelada'].includes(statusEfetivo)) throw Object.assign(new Error('Situação inválida.'), { status: 400 });
      nota.statusEfetivo = statusEfetivo;
      nota.status = statusEfetivo === 'cancelada' ? 'CANCELADA' : 'EMITIDA';
      nota.ciclo = { ...nota.ciclo, situacao: statusEfetivo, eventoRegistrado: false };
      return { ok: true, nota: { id: nota.id, statusEfetivo, status: nota.status } };
    },
    async listNotas(_companyId, filters = {}) {
      await delay(60);
      const universo = mockFiltrarNotas(filters, _companyId);
      const limit = Math.min(Number(filters.limit) || 100, 500);
      const offset = Math.max(Number(filters.offset) || 0, 0);
      // Mesma ordenação da rota real: emissão desc.
      const ordenadas = [...universo].sort(
        (a, b) => new Date(b.issueDate) - new Date(a.issueDate) || String(a.id).localeCompare(String(b.id)),
      );
      return {
        ok: true, total: universo.length, limit, offset, datasIndeterminadas: mockFiltrarNotas({ ...filters, dataInicio: "", dataFim: "" }, _companyId).filter(n => !mockDataEmissao(n).civil).length,
        notas: ordenadas.slice(offset, offset + limit).map(mockNotaDeLista),
      };
    },
    // A ÍNTEGRA de uma nota — mesmo contrato do backend, inclusive nos casos em que NÃO temos:
    // NF-e sem XML e sem nenhum item, nota sem chave identificada só pelo `idNfse`.
    async getNota(_companyId, notaId) {
      await delay(60);
      const n = notaMockDaEmpresa(_companyId, notaId);
      if (!n) {
        const err = new Error("Nota não encontrada nesta empresa.");
        err.code = "nota_nao_encontrada";
        throw err;
      }
      const xml = n.__temXml ? mockXmlDaNota(n) : null;
      // Sem item é caso REAL (29 de 29 NF-e), não falha do mock.
      const itens = n.__descricao || n.__codigoServico || n.__cfop ? [{
        id: `${n.id}-item-1`,
        descricao: n.__descricao, codigoServico: n.__codigoServico,
        cfop: n.__cfop, ncm: n.__ncm, valor: n.total,
        // Classificação v2 nunca rodou na base real: 16.127 de 16.127 itens com `tipoReceita` nulo.
        tipoReceita: null, anexoResolvido: null, sujeitoFatorR: false,
        flagST: false, flagMonofasico: false, flagExportacao: false, classificadoEm: null,
      }] : [];
      return {
        ok: true,
        nota: {
          ...mockNotaDeLista(n),
          idNfse: n.idNfse, idDps: n.idDps, pdfUrl: n.pdfUrl, xmlHash: n.xmlHash,
          lastSyncAt: n.lastSyncAt, createdAt: n.createdAt, updatedAt: n.updatedAt,
          // ⚠ PARIDADE COM O REAL. A rota devolve TODOS os eventos da nota na íntegra (a lista traz
          // só o mais específico, dentro de `ciclo`). Sem isto aqui, o bloco de ciclo do detalhe era
          // inalcançável offline — dava para ver a substituição na tabela e não dava para exercitar
          // a tela que a explica.
          eventos: n.__eventos || [],
          itens,
          xml: {
            disponivel: Boolean(xml),
            bytes: xml ? xml.length : null,
            conteudo: xml,
            truncadoPorTamanho: false,
          },
        },
      };
    },
    // O DANFSe (PDF da NFS-e, NT 008). ⚠ OS **DOIS** CAMINHOS TÊM DE SER EXERCÍVEIS OFFLINE, e é
    // por isso que este mock não devolve PDF para toda nota:
    //   • `mock-nfse-sem-chave` não tem `chaveAcesso` ⇒ **503 `danfse_sem_qrcode`**, a recusa
    //     deliberada do backend (sem chave não há QR, e um DANFSe sem QR não é um DANFSe);
    //   • as NF-e do mock não têm XML ⇒ **404 `xml_indisponivel`**;
    //   • o resto devolve o PDF mínimo, como as demais rotas de PDF deste mock.
    // Um mock que sempre devolvesse o arquivo deixaria a única tela que explica a recusa
    // inalcançável sem backend — que é como a recusa passa despercebida até aparecer em produção.
    async baixarNotasSelecionadas(_companyId, notaIds, formato) {
      await delay(120);
      const { zipDeExemplo } = await import("./zipDeExemplo");
      const arquivos = [], falhas = [];
      for (const id of [...new Set(notaIds)]) {
        const n = notaMockDaEmpresa(_companyId, id);
        if (!n?.__temXml || (formato === "PDF" && !n.chaveAcesso)) { falhas.push(`Nota ${n?.numero || id}: XML completo indisponível.`); continue; }
        const xml = mockXmlDaNota(n);
        const pdf = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF";
        arquivos.push([`EXEMPLO-${id}.${formato.toLowerCase()}`, formato === "XML" ? xml : pdf]);
      }
      if (!arquivos.length) throw new Error("Nenhum arquivo disponível. " + falhas.join(" "));
      const geradas = arquivos.length;
      arquivos.push(["RELATORIO.txt", `PREVIEW: arquivos de exemplo, sem validade fiscal.\n${geradas} arquivos; ${falhas.length} indisponíveis.\n${falhas.join("\n")}`]);
      return { blob: zipDeExemplo(arquivos), geradas, falhas: falhas.length };
    },
    async getAcoesNota(companyId, notaId) {
      const n = notaMockDaEmpresa(companyId, notaId);
      if (!n) throw Object.assign(new Error('Nota não encontrada nesta empresa.'), { status: 404 });
      const XML = n.type === 'NFSE' && n.__temXml ? { estado: 'disponivel', motivo: null } : { estado: 'indisponivel', motivo: 'XML completo indisponível nesta demonstração.' };
      const PDF = n.type === 'NFSE' && n.__temXml && n.chaveAcesso ? { estado: 'disponivel', motivo: null } : { estado: 'indisponivel', motivo: 'Documento auxiliar indisponível nesta demonstração.' };
      return { revisao: `mock-${companyId}-${notaId}`, XML, PDF, cancelar: { estado: 'indisponivel', motivo: 'Cancelamento fiscal indisponível nesta etapa.' } };
    },
    async fetchDocumentoNota(companyId, notaId, formato) {
      const n = notaMockDaEmpresa(companyId, notaId);
      if (!n) throw Object.assign(new Error('Nota não encontrada nesta empresa.'), { status: 404 });
      if (!['PDF', 'XML'].includes(formato) || n.type !== 'NFSE' || !n.__temXml || (formato === 'PDF' && !n.chaveAcesso)) throw new Error('Documento indisponível nesta demonstração.');
      let conteudo = mockXmlDaNota(n);
      if (formato === 'PDF') {
        // Valid, synthetic one-page PDF with byte offsets; never a fiscal document.
        const stream = 'BT /F1 16 Tf 50 750 Td (DEMONSTRACAO - SEM VALOR FISCAL) Tj ET';
        const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`];
        conteudo = '%PDF-1.4\n'; const offsets = [0];
        objects.forEach((obj, i) => { offsets.push(conteudo.length); conteudo += `${i + 1} 0 obj\n${obj}\nendobj\n`; });
        const start = conteudo.length;
        conteudo += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
      }
      return { blob: new Blob([conteudo], { type: formato === 'PDF' ? 'application/pdf' : 'application/xml' }), nome: `demonstracao-${String(n.id).replace(/[^\w.-]/g, '_')}.${formato.toLowerCase()}` };
    },
    async fetchDanfseBlob(_companyId, notaId) {
      await delay(120);
      const n = notaMockDaEmpresa(_companyId, notaId);
      if (!n) {
        const err = new Error("Nota não encontrada nesta empresa.");
        err.code = "nota_nao_encontrada";
        err.status = 404;
        throw err;
      }
      if (!n.__temXml) {
        const err = new Error(
          "Esta nota não tem o XML guardado, e o DANFSe é gerado a partir dele — nada aqui é "
          + "inventado. Recapture a nota para que o XML entre na base.",
        );
        err.code = "xml_indisponivel";
        err.status = 404;
        throw err;
      }
      if (!n.chaveAcesso) {
        const err = new Error("Não foi possível gerar o QR Code obrigatório do DANFSe.");
        err.code = "danfse_sem_qrcode";
        err.status = 503;
        err.motivo = "a nota não tem chave de acesso no XML, e o QR Code do DANFSe é a consulta pública por chave";
        throw err;
      }
      // Mesmo PDF mínimo das outras rotas do mock — o leiaute real é do backend (pdfkit + qrcode),
      // e reproduzi-lo aqui seria manter um segundo gerador que envelheceria sozinho.
      const tinyPdf = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF";
      return new Blob([tinyPdf], { type: "application/pdf" });
    },
    async getNotasSummary(_companyId, filtros = {}) {
      await delay(60);
      if (typeof filtros === 'number') filtros = { ano: filtros };
      // ⚠ Sai do MESMO conjunto que a tabela pagina. Antes eram números fixos (14 notas) — com a
      // tabela mostrando 247, as caixas do resumo e o rodapé se contradiziam dentro da mesma tela,
      // e offline não dava pra distinguir "o resumo está errado" de "o mock é grosseiro".
      // ⚠ `papel` SÓ é ignorado quando não vem — e isso deixou de ser "o resumo nunca respeita
      // papel" em 23/08/2026. As caixas Emitidas/Recebidas SÃO o seletor de papel, então a chamada
      // que as alimenta continua omitindo o campo; mas a rota real (`GET /notas/summary`) sempre
      // aceitou `papel`, e o bloco "Notas recebidas" a chama COM `papel: "DEST"`. Cravar `null`
      // aqui fazia o mock devolver EMIT+DEST para uma pergunta que só pediu DEST — offline, o
      // bloco mostraria número maior que a lista, que é exatamente o defeito que ele existe para
      // não ter. (Quarta vez que um ramo inalcançável/infiel no mock morde este projeto.)
      const annual = !['competencia', 'papel', 'type', 'search', 'cfop', 'servico', 'dataInicio', 'dataFim', 'situacao', 'incluirCanceladas'].some(key => filtros[key]);
      const inYear = n => !annual || String(n.competencia || '').startsWith(String(filtros.ano || new Date().getUTCFullYear()));
      const universo = mockFiltrarNotas({ ...filtros, papel: filtros.papel || null, incluirCanceladas: "1" }, _companyId).filter(inYear);
      const lista = { EMIT: { count: 0, valor: 0, valorCompleto: true }, DEST: { count: 0, valor: 0, valorCompleto: true }, OUTROS: { count: 0, valor: 0, valorCompleto: true } };
      for (const n of mockFiltrarNotas(filtros, _companyId).filter(inYear)) {
        const bucket = lista[n.papel] || lista.OUTROS;
        bucket.count++;
        if (n.total == null || !Number.isFinite(Number(n.total))) bucket.valorCompleto = false;
        else bucket.valor += Number(n.total);
      }
      let totalNotas = 0, totalEmitido = 0, totalRecebido = 0, countNfe = 0, countNfse = 0, countCanceladas = 0;
      for (const n of universo) {
        if (n.statusEfetivo === "cancelada") { countCanceladas++; continue; }
        totalNotas++;
        if (n.type === "NFE") countNfe++; else if (n.type === "NFSE") countNfse++;
        const v = Number(n.total || 0);
        if (n.papel === "DEST") totalRecebido += v; else totalEmitido += v;
      }
      return {
        ok: true,
        ano: filtros.ano || new Date().getUTCFullYear(),
        filtersApplied: { papel: filtros.papel || null, type: filtros.type || null, competencia: filtros.competencia || null, search: filtros.search || null, cfop: filtros.cfop || null, servico: filtros.servico || null,
          dataInicio: filtros.dataInicio || null, dataFim: filtros.dataFim || null, situacao: filtros.situacao || null, incluirCanceladas: String(filtros.incluirCanceladas || '') === '1' },
        lista, datasIndeterminadas: mockFiltrarNotas({ ...filtros, dataInicio: "", dataFim: "" }, _companyId).filter(n => !mockDataEmissao(n).civil).length, totals: { totalNotas, totalEmitido, totalRecebido, countNfe, countNfse, countCanceladas },
        byMonth: [],
      };
    },
    // AUDITORIA PRÉ-APURAÇÃO — só leitura.
    //
    // ⚠ O MOCK NÃO PODE SER "TUDO VERDE". A tela tem três desenhos (`notas/lib/auditoriaTela.js`) e
    // o que ela existe para não confundir é justamente `CONFERIDA com 0 achados` × `NAO_CONFERIVEL`.
    // Um payload só com achados, ou só sem, passaria por essa distinção sem exercê-la.
    //
    // ⚠ E a pergunta da ATIVIDADE nasce NAO_CONFERIVEL de propósito: é o estado real da produção
    // (33 de 33 empresas sem nenhum código de serviço cadastrado, medido em 17/08/2026). O mock que
    // mostrasse a carteira configurada esconderia offline exatamente o caso que existe online.
    //
    // A REGRA não é reimplementada aqui — ela é do backend (`application/notas/auditoria/`) e não é
    // importável (o Dockerfile não copia `packages/`, e cruzar apps quebra o boot). Isto é uma
    // AMOSTRA do contrato, e o par real é `realApi.getAuditoriaNotas`.
    // ── CONFERÊNCIA DE LANÇAMENTOS ──────────────────────────────────────────────────────────
    //
    // ⚠⚠ O MOCK NÃO PODE SER "TUDO IGUAL". Este projeto foi mordido QUATRO vezes por ramo que só
    // existia em produção. A fila abaixo exercita, de propósito, todos os desenhos que a tela tem:
    //
    //   • `AGUARDANDO_PAGAMENTO` (o caso MAIS COMUM — 229 das notas do piso de julho)
    //   • `A_CONFERIR` com data vinda do EXTRATO (prova) e com data DECLARADA (não prova)
    //   • `CONTABILIZADO` (o único verde) e uma linha com `mesFechado`
    //   • ⚠ nota SEM COMPETÊNCIA — o recorte que some da tela se ninguém o pedir
    //   • ⚠ nota APAGADA (`nota: null`), para o link desabilitar COM o motivo
    //   • ⚠ débito de extrato sem documento (`OFX_CLIENTE`)
    //
    // A REGRA não é reimplementada aqui — é do backend (`application/declarados/`). Isto é uma
    // AMOSTRA do contrato, e o par real é `realApi.getConferenciaFila`.
    /**
     * ⚠⚠ A CONTAGEM DO BOTÃO — e o mock devolve as TRÊS filas, não um total redondo.
     *
     * ⚠ Os números são DIFERENTES entre si de propósito: com `2 · 2 · 2` um erro que somasse a
     * mesma fila três vezes daria o total certo. E nenhum é zero, senão o desenho do selo âmbar não
     * seria alcançável offline — a quinta vez que este mock esconderia um ramo.
     * ⚠ `indisponiveis` volta VAZIO aqui: o ramo "não consegui contar" é exercido pelo teste da
     * rota, com P2021, e um mock que o simulasse por padrão treinaria a tela a esperar falha.
     */
    /**
     * ⚠⚠ A FILA DAS SAÍDAS DO CLIENTE, offline.
     *
     * ⚠ Duas linhas de propósito: uma AVULSA típica e outra com valor alto, para o desenho da lista
     * com mais de um item ser alcançável sem backend. ⚠ E `indisponivel: false` — o ramo "a
     * migration não foi aplicada" é exercido pelo teste da rota, e um mock que o simulasse por
     * padrão treinaria a tela a esperar falha.
     */
    async getConferenciaSaidasDoCliente() {
      await delay(60);
      return {
        ok: true,
        indisponivel: false,
        saidas: [
          { id: "sa-1", data: "2026-09-18", valor: "3500.00", descricao: "Reforma da sala", estado: "PENDENTE" },
          { id: "sa-2", data: "2026-09-30", valor: "820.00", descricao: "Curso da equipe", estado: "PENDENTE" },
        ],
      };
    },

    /**
     * ⚠⚠ A QUARTA FILA, no mock — e ela exercita OS DOIS casos (31/08/2026).
     *
     * Um mock com só um deles esconderia metade da tela: "mudou o dia" e "tirou do fluxo" pedem
     * desenhos diferentes (o primeiro tem ANTES e DEPOIS, o segundo não tem depois nenhum).
     * ⚠ O `diaEstimado` da primeira são os dias reais da SPO em produção — 20, 2, 4 → mediana 4.
     */
    async getConferenciaMexidasDoCliente() {
      await delay(60);
      if (mexidasDesfeitas.size) {
        return { ok: true, indisponivel: false, mexidas: MEXIDAS_DO_MOCK.filter((m) => !mexidasDesfeitas.has(m.id)) };
      }
      return { ok: true, indisponivel: false, mexidas: MEXIDAS_DO_MOCK };
    },

    async postConferenciaMexidaDesfazer(_companyId, serieId) {
      await delay(60);
      mexidasDesfeitas.add(String(serieId));
      return { ok: true };
    },

    async postConferenciaSaidaLancar(_companyId, saidaId, { contaDespesa } = {}) {
      await delay(60);
      // ⚠ O mock exerce a recusa do SERVIDOR: sem conta não há lançamento, e o sistema não escolhe
      // uma. Um mock permissivo deixaria a tela mandar o pedido incompleto.
      if (!String(contaDespesa || "").trim()) {
        const e = new Error("Escolha a conta de despesa: o sistema não escolhe uma por você.");
        e.code = "saida_sem_conta";
        e.status = 400;
        throw e;
      }
      return { ok: true, saida: { id: saidaId, estado: "LANCADA", accountingEntryId: "ae-mock" } };
    },

    async postConferenciaSaidaDecidir(_companyId, saidaId, { estado, motivoRecusa } = {}) {
      await delay(60);
      // ⚠ O mock exerce a recusa do SERVIDOR: recusar sem motivo não passa. Um mock permissivo
      // deixaria a tela mandar o pedido incompleto e só descobrir em produção.
      if (estado === "RECUSADA" && !String(motivoRecusa || "").trim()) {
        const e = new Error("sem_motivo");
        e.code = "sem_motivo";
        e.status = 400;
        throw e;
      }
      return { ok: true, saida: { id: saidaId, estado } };
    },

    async getConferenciaPendencias(_companyId, { competencia } = {}) {
      await delay(40);
      // ⚠⚠ O MOCK PRECISA EXERCITAR A DIVERGÊNCIA, senão o aviso "há N em outras competências"
      // nasce inalcançável offline — e foi exatamente essa divergência que apareceu em produção
      // como "aparecem 19 a lançar mas ao abrir não aparece isso tudo".
      // ⚠ 3 declarados no total, 2 no mês pedido: sobra 1 fora. Números diferentes de propósito.
      const naCompetencia = competencia ? 2 : null;
      return {
        ok: true,
        total: 6,
        aLancar: 3,
        noFluxo: 3,
        declarados: 3,
        series: 1,
        saidas: 2,
        declaradosNaCompetencia: naCompetencia,
        declaradosForaDaCompetencia: naCompetencia == null ? null : 3 - naCompetencia,
        indisponiveis: [],
      };
    },

    async getConferenciaFila(_companyId, { competencia, estado } = {}) {
      await delay(80);
      const comp = competencia && competencia !== "sem-competencia" ? competencia : "2026-07";
      const base = [
        {
          id: "dec-1", origem: "NOTA_RECEBIDA", estado: "AGUARDANDO_PAGAMENTO", tipo: "SAIDA",
          valor: "1500.00", valorAjustado: null, competencia: comp,
          descricaoOriginal: "GOOGLE CLOUD BRASIL COMPUTACAO LTDA", cnpjFornecedor: "12345678000190",
          dataDocumento: comp + "-02", detalheServico: "Servicos de computacao em nuvem",
          // ⚠ Sem data e sem procedência: é a resposta honesta, não uma pendência nossa.
          dataPagamento: null, origemPagamento: null,
          contaSugerida: null, contaAplicada: null, accountingEntryId: null, regraId: null,
          // ⚠ Sem regra e sem histórico: a tela precisa mostrar "sem conta" e BLOQUEAR confirmar.
          sugestao: { conta: null, procedencia: null, motivo: "nada_conhecido", frase: "Nenhuma regra e nenhum histórico conhecem esta despesa. Escolha a conta — e o sistema aprende.", regraId: null },
          motivoRecusa: null, mesFechado: false, notaRecebidaId: "nota-1",
          nota: { numero: "1042", serie: "1", chaveAcesso: "3".repeat(50), tipo: "NFSE" },
        },
        {
          id: "dec-2", origem: "NOTA_RECEBIDA", estado: "A_CONFERIR", tipo: "SAIDA",
          valor: "890.00", valorAjustado: null, competencia: comp,
          descricaoOriginal: "KODA BEAR", cnpjFornecedor: "98765432000155",
          dataDocumento: comp + "-05", detalheServico: "Consultoria",
          // ⚠ O EXTRATO datou: isto é PROVA.
          dataPagamento: comp + "-18", origemPagamento: "OFX",
          contaSugerida: "411020008", contaAplicada: null, accountingEntryId: null, regraId: null,
          // ⚠ A sugestão DERIVADA (Fase C), com a procedência. É o campo que o serializador
          // descartava até 25/08/2026 — o mock não o tinha porque ele nunca chegava.
          // ⚠ `credito` entrou em 02/09/2026: a regra tem DUAS contas, e a linha pré-preenche o
          // crédito dela (*"as regras já devem habilitar"*). Sem esta chave o ramo nasceria
          // inalcançável offline — a décima vez neste projeto.
          sugestao: { conta: "411020008", credito: "111020001", procedencia: "REGRA_CNPJ", motivo: null, frase: "Uma regra deste fornecedor (pelo CNPJ) aponta esta conta.", regraId: "r-1" },
          motivoRecusa: null, mesFechado: false, notaRecebidaId: "nota-2",
          nota: { numero: "77", serie: "1", chaveAcesso: "4".repeat(50), tipo: "NFSE" },
        },
        {
          id: "dec-3", origem: "NOTA_RECEBIDA", estado: "A_CONFERIR", tipo: "SAIDA",
          valor: "320.50", valorAjustado: null, competencia: comp,
          descricaoOriginal: "PAPELARIA CENTRAL LTDA", cnpjFornecedor: "11222333000181",
          dataDocumento: comp + "-09", detalheServico: null,
          // ⚠⚠ O ATALHO DO DONO: o contador informou a data SEM comprovante. A tela precisa dizer
          // que isto é DECLARAÇÃO — sem esta linha no mock, o desenho mais delicado da tela fica
          // inalcançável offline.
          dataPagamento: comp + "-09", origemPagamento: "DECLARADO_PELO_CONTADOR",
          contaSugerida: null, contaAplicada: null, accountingEntryId: null, regraId: null,
          // ⚠ O caso FORA_DA_FAIXA — sinal, não silêncio.
          sugestao: { conta: null, procedencia: null, motivo: "fora_da_faixa", frase: "Há uma regra para esta despesa, mas o valor está fora da faixa dela. Confira antes de aplicar.", regraId: "r-9" },
          motivoRecusa: null, mesFechado: false, notaRecebidaId: "nota-3",
          // ⚠ A nota foi apagada da base (a FK é SetNull): o link desabilita COM o motivo.
          nota: null,
        },
        {
          // ⚠⚠ A CONTA CONHECIDA É SINTÉTICA — e este ramo NASCERIA INALCANÇÁVEL OFFLINE sem esta
          // linha. Ele existe desde que `formaDoLancamento` passou a recusar conta de agregação e o
          // motor parou de sugeri-la; a tela precisa mostrar "conta é de agregação" (não "sem
          // conta") e bloquear com o conselho CERTO — corrigir a regra, nunca "confirme uma vez
          // para o sistema aprender", que reensinaria a mesma conta errada.
          // ⚠ Este projeto foi mordido QUATRO vezes por ramo que só existia em produção.
          id: "dec-3b", origem: "NOTA_RECEBIDA", estado: "A_CONFERIR", tipo: "SAIDA",
          valor: "890.00", valorAjustado: null, competencia: comp,
          descricaoOriginal: "COPIADORA SAO JORGE LTDA", cnpjFornecedor: "44555666000177",
          dataDocumento: comp + "-11", detalheServico: null,
          dataPagamento: comp + "-11", origemPagamento: "OFX",
          contaSugerida: null, contaAplicada: null, accountingEntryId: null, regraId: null,
          sugestao: {
            conta: null,
            procedencia: null,
            motivo: "conta_sintetica",
            // ⚠ A frase é a MESMA do servidor (`FRASE_DO_SEM_SUGESTAO`), palavra por palavra — mock
            // que escreve texto próprio faz a tela offline dizer uma coisa e a de produção outra.
            frase: "A conta conhecida para esta despesa é sintética (de agregação) e não recebe lançamento. "
              + "Escolha uma conta analítica abaixo dela — e corrija a regra, senão ela sugere o mesmo no mês que vem.",
            regraId: "r-12",
          },
          motivoRecusa: null, mesFechado: false, notaRecebidaId: null, nota: null,
        },
        {
          // ⚠ É o MESMO débito que `getConferenciaCasamentos` devolve com `nenhum_candidato` — ver
          // o bloco de ids logo abaixo. Despesa sem nota: o lugar dela é o lote.
          id: "dec-4", origem: "OFX_CLIENTE", estado: "A_CONFERIR", tipo: "SAIDA",
          valor: "175.00", valorAjustado: null, competencia: comp,
          descricaoOriginal: "TARIFA PACOTE DE SERVICOS", cnpjFornecedor: null,
          dataDocumento: null, detalheServico: null,
          dataPagamento: comp + "-01", origemPagamento: "OFX",
          contaSugerida: null, contaAplicada: null, accountingEntryId: null, regraId: null,
          // ⚠⚠ A PROPOSTA DA IA (02/09/2026): esta linha não tem regra nem histórico, e é o caso que
          // o botão «Sugerir contas com IA» alcança. Ela vem PREENCHIDA para o chip "proposta da IA"
          // e a justificativa aparecerem offline. ⚠ Contas do plano do mock, nunca inventadas.
          contaSugeridaIa: "411020008", creditoSugeridoIa: "111020001",
          justificativaIa: "Tarifa de pacote de serviços bancários: despesa com serviços, paga pelo banco.",
          sugeridaIaModelo: "claude-opus-5", sugeridaIaEm: "2026-09-02T15:00:00.000Z",
          motivoRecusa: null, mesFechado: false, notaRecebidaId: null, nota: null,
        },
        {
          // ⚠⚠ ESTE DÉBITO CASA COM UMA NOTA DA FILA (`dec-2`), e é por isso que ele existe aqui.
          //
          // Sem ele, o ramo `CASA_COM_NOTA` do lote — o que impede a DESPESA EM DOBRO — seria
          // INALCANÇÁVEL OFFLINE: os débitos dos casamentos usavam ids (`ofx-1`…) que não existiam
          // na fila, então a interseção era VAZIA e nenhuma linha era jamais excluída. Em produção
          // o `debito` é um `LancamentoDeclarado` serializado, ou seja o MESMO id da fila.
          // ⚠ Este projeto foi mordido cinco vezes por ramo que só existia em produção.
          id: "dec-9", origem: "OFX_CLIENTE", estado: "A_CONFERIR", tipo: "SAIDA",
          valor: "890.00", valorAjustado: null, competencia: comp,
          descricaoOriginal: "PAGTO KODA BEAR", cnpjFornecedor: null,
          dataDocumento: null, detalheServico: null,
          dataPagamento: comp + "-18", origemPagamento: "OFX",
          contaSugerida: null, contaAplicada: null, accountingEntryId: null, regraId: null,
          motivoRecusa: null, mesFechado: false, notaRecebidaId: null, nota: null,
        },
        {
          // ⚠⚠ O DÉBITO QUE PAGA UMA NOTA **JÁ CONTABILIZADA** (`dec-5`). Ele não se funde e não
          // pode ser contabilizado à parte — seria a mesma despesa duas vezes. É o caso que o
          // alargamento do casamento (dono, 27/08/2026) passou a reconhecer.
          id: "dec-11", origem: "OFX_CLIENTE", estado: "A_CONFERIR", tipo: "SAIDA",
          valor: "2400.00", valorAjustado: null, competencia: comp,
          descricaoOriginal: "PAGTO SINTROPIA SERVICOS", cnpjFornecedor: null,
          dataDocumento: null, detalheServico: null,
          dataPagamento: comp + "-20", origemPagamento: "OFX",
          contaSugerida: null, contaAplicada: null, accountingEntryId: null, regraId: null,
          motivoRecusa: null, mesFechado: false, notaRecebidaId: null, nota: null,
        },
        {
          // ⚠⚠ O DÉBITO QUE PAGA UMA NOTA CUJA DATA FOI **DECLARADA À MÃO** (`dec-3`) — é o caso
          // central da decisão do dono de 27/08/2026 (*"a prova vence"*), e o que estava FURADO:
          // antes do alargamento, `dec-3` saía do conjunto de candidatas e este débito voltava "sem
          // nota correspondente", entrando no lote como despesa sem nota. Os dois viravam lançamento.
          id: "dec-12", origem: "OFX_CLIENTE", estado: "A_CONFERIR", tipo: "SAIDA",
          valor: "320.50", valorAjustado: null, competencia: comp,
          descricaoOriginal: "PAGTO PAPELARIA CENTRAL", cnpjFornecedor: null,
          dataDocumento: null, detalheServico: null,
          dataPagamento: comp + "-14", origemPagamento: "OFX",
          contaSugerida: null, contaAplicada: null, accountingEntryId: null, regraId: null,
          motivoRecusa: null, mesFechado: false, notaRecebidaId: null, nota: null,
        },
        {
          // ⚠⚠ O DÉBITO QUE CORRIGE UMA DATA PRESUMIDA (30/08/2026) — o par de `dec-r1`, a nota que
          // a REGRA lançou sozinha no dia 15. Ele é a única prova que existe de quando o dinheiro
          // saiu, e casar com ele corrige a data do lançamento que já está no razão.
          //
          // ⚠⚠ ELE PRECISA ESTAR NA FILA, e não só nos casamentos: `contratoDaConferencia.test.js`
          // exige que todo débito do casamento seja uma linha daqui — senão o filtro do lote de
          // contabilização nunca morde nele, e ele entraria no lote como despesa sem nota, virando
          // a MESMA despesa duas vezes. Foi esse teste que pegou a ausência.
          id: "dec-13", origem: "OFX_CLIENTE", estado: "A_CONFERIR", tipo: "SAIDA",
          valor: "1180.00", valorAjustado: null, competencia: comp,
          descricaoOriginal: "PAGTO ALESSANDRO NIGRO", cnpjFornecedor: null,
          dataDocumento: null, detalheServico: null,
          dataPagamento: comp + "-22", origemPagamento: "OFX",
          contaSugerida: null, contaAplicada: null, accountingEntryId: null, regraId: null,
          motivoRecusa: null, mesFechado: false, notaRecebidaId: null, nota: null,
        },
        {
          // ⚠⚠ A QUARTA ORIGEM, e ela NASCERIA INALCANÇÁVEL OFFLINE sem esta linha (01/09/2026).
          //
          // A fila do mock só tinha `NOTA_RECEBIDA` e `OFX_CLIENTE` — ou seja, o chip de origem que
          // responde *"veio da planilha que o cliente mandou"* não podia ser visto no navegador, e
          // foi assim que `leituraDoDocumento` passou a dizer *"a nota de origem não está mais na
          // base"* sobre uma linha que NUNCA teve nota, sem ninguém ver. É a quinta vez que este
          // mock esconde um ramo.
          // ⚠ A forma é COPIADA de `ImportExcelExtratoService`, que é quem grava esta origem de
          // verdade: `A_CONFERIR` (o débito do extrato JÁ é o pagamento), `origemPagamento` próprio
          // — `EXTRATO_EXCEL`, que prova, mas não com a mesma força do OFX —, sem nota e sem CNPJ.
          // ⚠ `CLIENTE_MANUAL` continua fora, e é a resposta honesta: medido no backend, essa
          // origem está no vocabulário e **não tem escritor nenhum**. Fabricá-la aqui inventaria uma
          // linha que o sistema não produz.
          id: "dec-14", origem: "EXTRATO_EXCEL_CLIENTE", estado: "A_CONFERIR", tipo: "SAIDA",
          valor: "417.90", valorAjustado: null, competencia: comp,
          descricaoOriginal: "PAGTO ENERGIA DISTRIBUIDORA", cnpjFornecedor: null,
          dataDocumento: null, detalheServico: null,
          dataPagamento: comp + "-06", origemPagamento: "EXTRATO_EXCEL",
          contaSugerida: null, contaAplicada: null, accountingEntryId: null, regraId: null,
          motivoRecusa: null, mesFechado: false, notaRecebidaId: null, nota: null,
        },
        {
          // ⚠ O AMBÍGUO: duas notas se parecem com ele e o sistema não escolhe. Ele também fica de
          // fora do lote — ambiguidade não autoriza contabilizar à parte.
          id: "dec-10", origem: "OFX_CLIENTE", estado: "A_CONFERIR", tipo: "SAIDA",
          valor: "500.00", valorAjustado: null, competencia: comp,
          descricaoOriginal: "PAGTO MENSALIDADE", cnpjFornecedor: null,
          dataDocumento: null, detalheServico: null,
          dataPagamento: comp + "-20", origemPagamento: "OFX",
          contaSugerida: null, contaAplicada: null, accountingEntryId: null, regraId: null,
          motivoRecusa: null, mesFechado: false, notaRecebidaId: null, nota: null,
        },
        {
          id: "dec-5", origem: "NOTA_RECEBIDA", estado: "CONTABILIZADO", tipo: "SAIDA",
          valor: "2400.00", valorAjustado: null, competencia: comp,
          descricaoOriginal: "SINTROPIA SERVICOS LTDA", cnpjFornecedor: "44555666000177",
          dataDocumento: comp + "-03", detalheServico: "Assessoria",
          dataPagamento: comp + "-20", origemPagamento: "OFX",
          contaSugerida: "411020008", contaAplicada: "411020008", accountingEntryId: "ae-1",
          regraId: null, motivoRecusa: null,
          // ⚠ Mês fechado: desfazer tem de aparecer DESABILITADO com o motivo, não sumir.
          mesFechado: true, notaRecebidaId: "nota-5",
          nota: { numero: "310", serie: "1", chaveAcesso: "5".repeat(50), tipo: "NFSE" },
        },
        {
          id: "dec-6", origem: "NOTA_RECEBIDA", estado: "AGUARDANDO_PAGAMENTO", tipo: "SAIDA",
          valor: "640.00", valorAjustado: null,
          // ⚠⚠ SEM COMPETÊNCIA. Ela não é deduzida da data — seria decidir em qual apuração a
          // despesa entra. Só aparece no recorte `sem-competencia`.
          competencia: null,
          descricaoOriginal: "TRANSPORTADORA VIA SUL", cnpjFornecedor: "77888999000122",
          dataDocumento: comp + "-11", detalheServico: null,
          dataPagamento: null, origemPagamento: null,
          contaSugerida: null, contaAplicada: null, accountingEntryId: null, regraId: null,
          motivoRecusa: null, mesFechado: false, notaRecebidaId: "nota-6",
          nota: { numero: "9", serie: "1", chaveAcesso: "6".repeat(50), tipo: "NFE" },
        },
      ];

      // ⚠ O recorte das sem competência é EXCLUDENTE: pedindo `sem-competencia`, só elas.
      const doRecorte = competencia === "sem-competencia"
        ? base.filter((d) => !d.competencia)
        : base.filter((d) => d.competencia);

      const estados = estado ? String(estado).split(",") : ["AGUARDANDO_PAGAMENTO", "A_CONFERIR"];
      const itens = doRecorte
        .filter((d) => estados.includes(d.estado))
        // ⚠⚠ `contaCredito` VIAJA NA LINHA (01/09/2026) — dono: *"devem ter opção de colocar débito
        // e crédito"*. `null` = ninguém escolheu, e vale o caixa. Sem a chave no mock, o campo do
        // modal nasceria vazio offline mesmo para uma linha que TEM crédito escolhido, e o defeito
        // só apareceria em produção — que é o pior momento possível.
        // ⚠ As colunas da PROPOSTA DA IA (02/09/2026) viajam em toda linha, `null` por padrão —
        // a linha `dec-4` vem com elas preenchidas, para o chip "proposta da IA" e a justificativa
        // não nascerem inalcançáveis offline (sexta vez que o mock esconderia um ramo).
        .map((d) => ({ contaCredito: null, contaSugeridaIa: null, creditoSugeridoIa: null, justificativaIa: null, sugeridaIaModelo: null, sugeridaIaEm: null, ...d }));

      return {
        ok: true,
        // ⚠ O pré-voo do botão «Sugerir contas com IA»: o servidor diz se a integração está ligada.
        // No mock ela está, para o botão e o diálogo serem alcançáveis offline.
        iaClassificacaoLigada: true,
        itens,
        // ⚠⚠ O TOTAL VEM DO SERVIDOR, NUNCA DE `itens.length` — e aqui ele IGNORA o filtro de
        // estado de propósito (senão contaria a própria página filtrada) mas respeita o recorte.
        porEstado: doRecorte.reduce((acc, d) => ({ ...acc, [d.estado]: (acc[d.estado] || 0) + 1 }), {}),
        total: itens.length,
        pagina: 1,
        porPagina: 50,
      };
    },
    async postConferenciaAcao(_companyId, declaradoId, acao, corpo = {}) {
      await delay(120);
      // ⚠ O mock NÃO decide nada: ele ecoa. A regra é do servidor, e reimplementá-la aqui faria a
      // tela offline aceitar o que a de produção recusa.
      return { ok: true, declarado: { id: declaradoId, acao, ...corpo } };
    },
    /**
     * ⚠⚠ AS RECORRÊNCIAS — e os CINCO ramos que a tela precisa distinguir estão TODOS aqui.
     *
     * Este projeto foi mordido sete vezes por ramo que só existia em produção. As leituras
     * (`sugere_entrada`, `sugere_saida`, `sem_observacao`, `continua`, `poucas_observacoes`), as duas
     * origens (DETECTADA × DECLARADA) e o CONFRONTO da declaração precisam ser alcançáveis offline —
     * senão o desenho mais delicado desta tela nasce sem poder ser visto.
     */
    async getRecorrencias(_companyId, cicloAtual) {
      await delay(120);
      return {
        ok: true,
        cicloAtual: cicloAtual || "2026-08",
        // ⚠ A migration `20260826120000` NÃO foi aplicada no banco local. O mock diz `false` porque
        // é o estado que a tela precisa exercitar; o ramo `true` tem teste próprio.
        indisponivel: false,
        series: [
          {
            // ⚠ O caso do dono: *"a Claude sempre aparece com valor de 120 a 140 reais"*.
            id: null, lado: "DESPESA", chave: "98765432000155", contraparteDoc: "98765432000155",
            rotulo: "ANTHROPIC PBC", periodicidade: "MENSAL", estado: null, origem: null,
            valorDeclarado: null, leitura: "sugere_entrada", valorProjetado: 130,
            base: { n: 3, consecutivos: 3, mediana: 130, min: 120, max: 140, cv: 0.0769, janela: { deCiclo: 24317, ateCiclo: 24319, competencias: ["2026-05", "2026-06", "2026-07"] }, ciclosDesdeAUltima: 1 },
            frase: "baseado em 3 observações, entre 120 e 140",
            entraNoFluxo: false, confirmadoPor: null, confirmadoEm: null,
            declaradoPor: null, declaradoEm: null, saidaSugeridaEm: null,
          },
          {
            // ⚠ RECEITA: *"se eu tenho emitido nota para o mesmo cliente há 3 meses…"*
            id: null, lado: "RECEITA", chave: "11222333000181", contraparteDoc: "11222333000181",
            rotulo: "CLINICA LAIF LTDA", periodicidade: "MENSAL", estado: null, origem: null,
            valorDeclarado: null, leitura: "sugere_entrada", valorProjetado: 8000,
            base: { n: 5, consecutivos: 5, mediana: 8000, min: 8000, max: 8000, cv: 0, janela: { deCiclo: 24315, ateCiclo: 24319, competencias: [] }, ciclosDesdeAUltima: 1 },
            frase: "baseado em 5 observações",
            entraNoFluxo: false, confirmadoPor: null, confirmadoEm: null,
            declaradoPor: null, declaradoEm: null, saidaSugeridaEm: null,
          },
          {
            // ⚠⚠ A TAXA ANUAL DO CONSELHO, DECLARADA — e ela está SEM OBSERVAÇÃO NENHUMA, que é o
            // caso que o confronto existe para pegar: *"declarado R$ 1.200; não localizado"*.
            id: "s-3", lado: "DESPESA", chave: "ANUIDADE DO CONSELHO", contraparteDoc: null,
            rotulo: "Anuidade do Conselho", periodicidade: "ANUAL", estado: "PENDENTE",
            origem: "DECLARADA", valorDeclarado: "1200.00", leitura: "poucas_observacoes",
            valorProjetado: null, base: { n: 0, consecutivos: 0, mediana: null, min: null, max: null, cv: null, janela: null, ciclosDesdeAUltima: null },
            frase: null, entraNoFluxo: false, confirmadoPor: null, confirmadoEm: null,
            declaradoPor: "cli-1", declaradoEm: "2026-08-10T12:00:00.000Z", saidaSugeridaEm: null,
          },
          {
            // ⚠⚠ DECLARADA E DIVERGINDO do observado — *"o observado vence"* (decisão do dono).
            id: "s-4", lado: "DESPESA", chave: "JANTAR COM CLIENTES", contraparteDoc: null,
            rotulo: "Jantar com clientes", periodicidade: "MENSAL", estado: "PENDENTE",
            origem: "DECLARADA", valorDeclarado: "1000.00", leitura: "sugere_entrada",
            valorProjetado: 1180,
            base: { n: 3, consecutivos: 3, mediana: 1180, min: 900, max: 1400, cv: 0.21, janela: { deCiclo: 24317, ateCiclo: 24319, competencias: [] }, ciclosDesdeAUltima: 1 },
            frase: "baseado em 3 observações, entre 900 e 1400",
            entraNoFluxo: false, confirmadoPor: null, confirmadoEm: null,
            declaradoPor: "cli-1", declaradoEm: "2026-08-12T12:00:00.000Z", saidaSugeridaEm: null,
          },
          {
            // ⚠ MARCADA e funcionando: ela NÃO pede resposta nenhuma.
            id: "s-5", lado: "DESPESA", chave: "44555666000177", contraparteDoc: "44555666000177",
            rotulo: "COPIADORA SAO JORGE LTDA", periodicidade: "MENSAL", estado: "ATIVA",
            origem: "DETECTADA", valorDeclarado: null, leitura: "continua", valorProjetado: 890,
            base: { n: 6, consecutivos: 6, mediana: 890, min: 850, max: 920, cv: 0.03, janela: { deCiclo: 24314, ateCiclo: 24319, competencias: [] }, ciclosDesdeAUltima: 1 },
            frase: "baseado em 6 observações, entre 850 e 920",
            entraNoFluxo: true, confirmadoPor: "u-1", confirmadoEm: "2026-07-02T12:00:00.000Z",
            declaradoPor: null, declaradoEm: null, saidaSugeridaEm: null,
          },
          {
            // ⚠⚠ MARCADA E SUMIU por 2 ciclos. O detector SUGERE a saída — e não desmarca.
            id: "s-6", lado: "DESPESA", chave: "77888999000122", contraparteDoc: "77888999000122",
            rotulo: "TRANSPORTADORA VIA SUL", periodicidade: "MENSAL", estado: "ATIVA",
            origem: "DETECTADA", valorDeclarado: null, leitura: "sugere_saida", valorProjetado: 640,
            base: { n: 4, consecutivos: 4, mediana: 640, min: 600, max: 700, cv: 0.06, janela: { deCiclo: 24313, ateCiclo: 24317, competencias: [] }, ciclosDesdeAUltima: 2 },
            frase: "baseado em 4 observações, entre 600 e 700",
            entraNoFluxo: true, confirmadoPor: "u-1", confirmadoEm: "2026-05-02T12:00:00.000Z",
            declaradoPor: null, declaradoEm: null, saidaSugeridaEm: null,
          },
          {
            // ⚠⚠ MARCADA E SEM UMA ÚNICA OBSERVAÇÃO — ela está no fluxo projetando dinheiro sem nada
            // por trás. Sumir da tela a deixaria inalcançável.
            id: "s-7", lado: "RECEITA", chave: "22333444000199", contraparteDoc: "22333444000199",
            rotulo: "CLIENTE QUE SAIU", periodicidade: "MENSAL", estado: "ATIVA",
            origem: "DETECTADA", valorDeclarado: null, leitura: "sem_observacao", valorProjetado: null,
            base: { n: 0, consecutivos: 0, mediana: null, min: null, max: null, cv: null, janela: null, ciclosDesdeAUltima: null },
            frase: null, entraNoFluxo: true, confirmadoPor: "u-1", confirmadoEm: "2026-03-02T12:00:00.000Z",
            declaradoPor: null, declaradoEm: null, saidaSugeridaEm: null,
          },
          {
            // ⚠ SEM PADRÃO: ela existe, não pede nada, e não vira ruído na lista.
            id: null, lado: "DESPESA", chave: "11111111000111", contraparteDoc: "11111111000111",
            rotulo: "FORNECEDOR EVENTUAL", periodicidade: "MENSAL", estado: null, origem: null,
            valorDeclarado: null, leitura: "poucas_observacoes", valorProjetado: null,
            base: { n: 2, consecutivos: 1, mediana: 300, min: 200, max: 400, cv: 0.4, janela: null, ciclosDesdeAUltima: 1 },
            frase: "baseado em 2 observações, entre 200 e 400",
            entraNoFluxo: false, confirmadoPor: null, confirmadoEm: null,
            declaradoPor: null, declaradoEm: null, saidaSugeridaEm: null,
          },
        ],
        // ⚠⚠ O QUE O DETECTOR NÃO ALCANÇA sai CONTADO — a despesa que só existe no extrato não forma
        // série porque a chave dela carregaria a data do memo do banco.
        foraDoAlcance: [
          {
            motivo: "chave_de_descricao_carrega_data",
            frase: "Despesas que só aparecem no extrato (tarifa, assinatura, aluguel de pessoa física) ainda não "
              + "formam série: a chave que as identificaria carrega a data do memo do banco, então cada mês "
              + "vira uma série diferente. Enquanto isso, declare a recorrência delas à mão.",
            quantos: 9,
          },
        ],
      };
    },
    async postMarcarRecorrencia(_companyId, corpo) {
      await delay(140);
      // ⚠ O mock NÃO decide nada: ele ecoa. A regra é do servidor, e reimplementá-la aqui faria a
      // tela offline aceitar o que a de produção recusa.
      return { ok: true, serie: { id: "s-novo", ...corpo } };
    },
    async postSaidaSugerida() {
      await delay(90);
      return { ok: true, marcadas: 1 };
    },
    async getConferenciaCasamentos() {
      await delay(90);
      return {
        ok: true,
        // ⚠⚠ A CHAVE É `linhas`, e isto já esteve errado aqui: o mock dizia `casamentos`, e a tela
        // teria funcionado offline e quebrado em produção — o pior defeito possível, porque só
        // aparece depois do deploy. Conferido contra `routes/firm/conferencia.js`.
        linhas: [
          {
            debito: { id: "dec-9", valor: "890.00", dataPagamento: "2026-07-18", descricaoOriginal: "PAGTO KODA BEAR" },
            sugestao: {
              nota: { id: "dec-2", valor: "890.00", descricaoOriginal: "KODA BEAR", dataDocumento: "2026-07-05" },
              // ⚠ O serializador NÃO devolve `palavra` — só `pista` e `frase`. Um campo a mais no
              // mock vira tela que lê `undefined` em produção.
              pista: "NOME_NO_MEMO",
              frase: "O nome do fornecedor aparece na descrição do banco.",
              // ⚠ A nota espera pagamento: é o caso de sempre, e ela se funde.
              leitura: "sem_pagamento",
              podeFundir: true,
              // ⚠ Os DOIS VERBOS nunca são verdade juntos: a nota em aberto se CASA.
              podeAbsorver: false,
              fraseDaCandidata: "Esta nota ainda não tem data de pagamento.",
            },
            candidatos: [
              {
                nota: { id: "dec-2", valor: "890.00", descricaoOriginal: "KODA BEAR", dataDocumento: "2026-07-05", cnpjFornecedor: "98765432000155" },
                pista: "NOME_NO_MEMO",
                frase: "O nome do fornecedor aparece na descrição do banco.",
              },
            ],
            motivo: null, frase: "",
          },
          {
            // ⚠⚠ A NOTA COM DATA **DECLARADA À MÃO** — o caso da decisão do dono. Ela SE FUNDE, e
            // casar SUBSTITUI a declaração pela data do extrato. Sem esta linha o ramo que a decisão
            // criou nasceria inalcançável offline.
            debito: { id: "dec-12", valor: "320.50", dataPagamento: "2026-07-14", descricaoOriginal: "PAGTO PAPELARIA CENTRAL" },
            sugestao: {
              nota: { id: "dec-3", valor: "320.50", descricaoOriginal: "PAPELARIA CENTRAL LTDA", dataDocumento: "2026-07-09" },
              pista: "NOME_NO_MEMO",
              frase: "O nome do fornecedor aparece na descrição do banco.",
              leitura: "pagamento_declarado",
              podeFundir: true,
              podeAbsorver: false,
              fraseDaCandidata: "Você informou esta data à mão. Casar substitui a declaração pela data do extrato, que é prova.",
            },
            candidatos: [
              {
                nota: { id: "dec-3", valor: "320.50", descricaoOriginal: "PAPELARIA CENTRAL LTDA", dataDocumento: "2026-07-09" },
                pista: "NOME_NO_MEMO", frase: "O nome do fornecedor aparece na descrição do banco.",
                leitura: "pagamento_declarado", podeFundir: true,
              },
            ],
            motivo: null, frase: "",
          },
          {
            debito: { id: "dec-10", valor: "500.00", dataPagamento: "2026-07-20", descricaoOriginal: "PAGTO MENSALIDADE" },
            sugestao: null,
            candidatos: [
              {
                nota: { id: "dec-7", descricaoOriginal: "MENSALIDADE ALFA", valor: "500.00", dataDocumento: "2026-07-01", cnpjFornecedor: "11111111000111" },
                pista: "NOME_NO_MEMO", frase: "O nome do fornecedor aparece na descrição do banco.",
              },
              {
                nota: { id: "dec-8", descricaoOriginal: "MENSALIDADE BETA", valor: "500.00", dataDocumento: "2026-07-02", cnpjFornecedor: "22222222000122" },
                pista: "NOME_NO_MEMO", frase: "O nome do fornecedor aparece na descrição do banco.",
              },
            ],
            motivo: "ambiguo",
            frase: "Mais de uma nota se parece com este débito. O sistema não escolhe entre elas — confira qual é a certa.",
          },
          {
            debito: { id: "dec-4", valor: "175.00", dataPagamento: "2026-07-01", descricaoOriginal: "TARIFA PACOTE DE SERVICOS" },
            sugestao: null, candidatos: [], motivo: "nenhum_candidato",
            frase: "Nenhuma nota recebida em aberto se parece com este débito. Ele pode ser uma despesa sem nota, ou a nota ainda não chegou.",
          },
          {
            // ⚠⚠ A NOTA JÁ CONTABILIZADA — o caso que o alargamento do casamento trouxe (dono,
            // 27/08/2026). Ela vira sugestão para o débito ser RECONHECIDO, e o botão "Casar" NÃO
            // aparece: não há o que fundir, a data dela já é a data do lançamento.
            // ⚠ Sem esta linha o ramo nasceria inalcançável offline — a sétima vez neste projeto.
            debito: { id: "dec-11", valor: "2400.00", dataPagamento: "2026-07-20", descricaoOriginal: "PAGTO SINTROPIA SERVICOS" },
            sugestao: {
              nota: { id: "dec-5", valor: "2400.00", descricaoOriginal: "SINTROPIA SERVICOS LTDA", dataDocumento: "2026-07-03" },
              pista: "NOME_NO_MEMO",
              frase: "O nome do fornecedor aparece na descrição do banco.",
              leitura: "ja_contabilizada",
              podeFundir: false,
              // ⚠⚠ E ELA É A ÚNICA QUE SE ABSORVE — o quarto verbo (01/09/2026). Até ele existir,
              // este caso não tinha saída nenhuma: o débito ficava na fila para sempre.
              podeAbsorver: true,
              // ⚠⚠ A DIVERGÊNCIA VIAJA COM A SUGESTÃO, e o mock a traz DIVERGINDO de propósito: o
              // razão diz 15/07 e o extrato prova 20/07. Com as duas datas iguais, o aviso — que é
              // a metade "e AVISA" da decisão do dono — nasceria inalcançável offline.
              divergencia: { diverge: true, dias: 5, dataDoLancamento: "2026-07-15", dataDoExtrato: "2026-07-20" },
              fraseDaCandidata: "Esta nota já virou lançamento, e por isso não há o que casar — mas este débito é o "
                + "pagamento dela. Não o contabilize à parte: seria a mesma despesa duas vezes. Absorver tira o débito "
                + "da fila sem criar lançamento nenhum, e sem tocar no que já está no razão. Para corrigir a data, "
                + "desfaça o lançamento e refaça.",
            },
            candidatos: [
              {
                nota: { id: "dec-5", valor: "2400.00", descricaoOriginal: "SINTROPIA SERVICOS LTDA", dataDocumento: "2026-07-03" },
                pista: "NOME_NO_MEMO", frase: "O nome do fornecedor aparece na descrição do banco.",
                leitura: "ja_contabilizada", podeFundir: false, podeAbsorver: true,
                divergencia: { diverge: true, dias: 5, dataDoLancamento: "2026-07-15", dataDoExtrato: "2026-07-20" },
              },
            ],
            motivo: null, frase: "",
          },
          {
            /**
             * ⚠⚠ A NOTA DE DATA PRESUMIDA — o ramo que a Fase 6 abriu (29/08/2026).
             *
             * Ela TAMBÉM está contabilizada, e mesmo assim **é fusível**: a data dela é o dia fixo
             * que a regra do fornecedor configurou, e ninguém provou que o dinheiro saiu ali. Casar
             * CORRIGE a data do lançamento que já existe — não cria um segundo.
             *
             * ⚠⚠ SEM ESTA LINHA O RAMO NASCERIA INALCANÇÁVEL OFFLINE, e a diferença entre ele e o
             * `ja_contabilizada` de cima (que NÃO tem botão) é justamente o que precisa ser visto
             * lado a lado. Oitava vez neste projeto.
             */
            debito: { id: "dec-13", valor: "1180.00", dataPagamento: "2026-07-22", descricaoOriginal: "PAGTO ALESSANDRO NIGRO" },
            sugestao: {
              nota: { id: "dec-r1", valor: "1180.00", descricaoOriginal: "ALESSANDRO NIGRO", dataDocumento: "2026-07-02" },
              pista: "NOME_NO_MEMO",
              frase: "O nome do fornecedor aparece na descrição do banco.",
              leitura: "data_presumida",
              podeFundir: true,
              // ⚠⚠ ELA TAMBÉM ESTÁ CONTABILIZADA e mesmo assim NÃO se absorve: ali o extrato
              // CORRIGE a data que a regra presumiu. Absorvê-la jogaria fora a única prova do dia.
              podeAbsorver: false,
              fraseDaCandidata: "Esta nota foi lançada sozinha, na data fixa que a regra deste fornecedor configurou — "
                + "ninguém provou que o dinheiro saiu naquele dia. Casar troca a data presumida pela do extrato, no "
                + "lançamento que já existe. Nenhum lançamento novo é criado.",
            },
            candidatos: [
              {
                nota: { id: "dec-r1", valor: "1180.00", descricaoOriginal: "ALESSANDRO NIGRO", dataDocumento: "2026-07-02" },
                pista: "NOME_NO_MEMO", frase: "O nome do fornecedor aparece na descrição do banco.",
                leitura: "data_presumida", podeFundir: true,
              },
            ],
            motivo: null, frase: "",
          },
        ],
        totalDebitos: 3,
        totalNotas: 4,
      };
    },
    async postConferenciaFundir(_companyId, { declaradoOfxId, declaradoNotaId }) {
      await delay(140);
      return { ok: true, nota: { id: declaradoNotaId, estado: "A_CONFERIR" }, debito: { id: declaradoOfxId, estado: "FUNDIDO" } };
    },
    /**
     * ⚠⚠ ABSORVER, offline — e a resposta é DIFERENTE da de fundir, de propósito.
     *
     * A nota volta `CONTABILIZADO` (não `A_CONFERIR`): ela não foi tocada. E a `divergencia` vem
     * junto, divergindo — é ela que a tela mostra como aviso.
     */
    async postConferenciaAbsorver(_companyId, { declaradoOfxId, declaradoNotaId }) {
      await delay(140);
      return {
        ok: true,
        declarado: { id: declaradoOfxId, estado: "FUNDIDO", parDeclaradoId: declaradoNotaId },
        nota: { id: declaradoNotaId, estado: "CONTABILIZADO" },
        divergencia: { diverge: true, dias: 5, dataDoLancamento: "2026-07-15", dataDoExtrato: "2026-07-20" },
      };
    },
    /**
     * ⚠⚠ O BOTÃO «Sugerir contas com IA» (02/09/2026). O relatório volta INTEIRO, com a MESMA forma
     * de `ClassificacaoPorIaService.classificarFila` — e exercita os dois lados: propostas gravadas
     * E uma recusada com motivo (a IA apontando conta sintética). Sem a recusada, o bloco "recusadas
     * pelo sistema, e por quê" nasceria inalcançável offline.
     */
    async postClassificarIa(_companyId, { competencia } = {}) {
      await delay(400);
      return {
        ok: true, recusa: null, semLinhas: false,
        linhasOlhadas: 9, linhasEnviadas: 2, lotes: 1,
        propostas: 1, gravadas: 1,
        recusadas: [{ id: "dec-1", motivo: "conta_sintetica", frase: "A IA indicou uma conta sintética (de agregação), que não recebe lançamento." }],
        ilegiveis: 0, erros: [], recusadaPelaGuarda: null,
        custoEstimadoCentavos: 3, modelo: "claude-opus-5",
        competencia: competencia ?? null,
      };
    },
    async postVarrerNotas(_companyId, desde) {
      await delay(200);
      // ⚠ O relatório volta INTEIRO: o que entrou, o que já existia e o que foi RECUSADO com o
      // motivo. Um "criei 12" sozinho deixaria "não veio nada" indistinguível de "deu erro".
      return {
        // ⚠ O relatório real traz `varridas`, `criados`, `jaExistiam`, `fora` e `recusados` —
        // conferido em `VarreduraDeNotasService`. `fora` são as que o PISO cortou.
        ok: true, desde,
        varridas: 18, criados: 12, jaExistiam: 4,
        fora: [{ notaId: "nota-80", motivo: "anterior_ao_piso" }],
        recusados: [
          { notaId: "nota-90", motivo: "sem_valor", frase: "A nota não tem valor — não vira despesa." },
          { notaId: "nota-91", motivo: "cancelada", frase: "A nota foi cancelada." },
        ],
      };
    },
    /**
     * ⚠⚠ A VARREDURA AUTOMÁTICA, offline — e ela nasce LIGADA no mock, de propósito.
     *
     * O estado interessante é o ligado: é ele que tem data-piso, «olhei» e «trouxe» para desenhar.
     * Nascendo desligada, a linha de estado — que é a metade visível desta entrega — só apareceria
     * para quem ligasse à mão, e o ramo ficaria inalcançável numa conferência offline.
     *
     * ⚠ `ultimaTentativaEm` é DEPOIS de `ultimoResultadoEm` de propósito: é o caso normal (olhei
     * hoje, não veio nada; a última que veio foi anteontem) e o único em que a distinção aparece.
     */
    async getVarreduraAutomatica() {
      await delay(60);
      if (!varreduraAutomaticaDoMock) {
        return { ok: true, ligada: false, indisponivel: false, desde: null };
      }
      return { ok: true, indisponivel: false, ...varreduraAutomaticaDoMock };
    },
    async postVarreduraAutomatica(_companyId, desde) {
      await delay(180);
      varreduraAutomaticaDoMock = {
        ligada: true,
        desde,
        ligadaEm: new Date().toISOString(),
        ultimaTentativaEm: new Date().toISOString(),
        ultimoResultadoEm: new Date().toISOString(),
        ultimoCriados: 12,
        ultimoErro: null,
      };
      // ⚠ O relatório volta com as MESMAS chaves do botão avulso — no servidor as duas portas
      // compartilham o corpo (`varrerAgora`), e um mock que divergisse esconderia isso.
      return {
        ok: true, ligada: true, desde,
        varridas: 18, criados: 12, jaExistiam: 4,
        fora: [{ notaId: "nota-80", motivo: "anterior_ao_piso" }],
        recusados: [
          { notaId: "nota-90", motivo: "sem_valor", frase: "A nota não tem valor — não vira despesa." },
        ],
      };
    },
    async deleteVarreduraAutomatica() {
      await delay(80);
      varreduraAutomaticaDoMock = null;
      return { ok: true, ligada: false, desligadas: 1 };
    },
    async getConferenciaVarredura() {
      await delay(60);
      // ⚠ Base saudável no mock: as quatro invariantes vazias. Quem quiser ver o desenho de achado
      // troca aqui — mas o estado normal é este, e fingir problema permanente treinaria o olho a
      // ignorar o aviso.
      return { ok: true, lancamentoForaDeContabilizado: [], contabilizadoSemLancamento: [], ponteiroPendurado: [], semDataDePagamento: [] };
    },

    /**
     * ⚠⚠ AS REGRAS DO FORNECEDOR, offline (29/08/2026).
     *
     * ⚠ TRÊS linhas, e as diferenças entre elas são o ponto — este projeto já foi mordido cinco
     * vezes por ramo inalcançável no mock:
     *   • a do Alessandro Nigro **lança sozinha**, com dia e com crédito escolhido;
     *   • a segunda tem regra e **NÃO lança** (é o estado de toda regra que já existe hoje);
     *   • a terceira está **desligada**, e é ancorada por DESCRIÇÃO — sem CNPJ ela nunca poderia
     *     lançar sozinha, e é o desenho que a tela precisa saber desabilitar.
     * ⚠ Os valores NÃO são redondos: o mock deste projeto já escondeu dois ramos inteiros por usar
     * só múltiplos de 100.
     */
    async getConferenciaRegras(companyId) {
      await delay(60);
      if (regrasConferenciaPorEmpresa.has(companyId)) return { ok: true, regras: structuredClone(regrasConferenciaPorEmpresa.get(companyId).filter(r => !r.revogadaEm)) };
      const inicial = {
        ok: true,
        indisponivel: false,
        regras: [
          {
            id: "reg-1", origemRegra: "MANUAL", ativa: true, suspensaEm: null,
            cnpjFornecedor: "12345678000190", padraoDescricao: null,
            valorMin: "1050.00", valorMax: "1180.00",
            contaDestino: "411030012", contaCredito: "111010001",
            lancaSozinha: true, diaDoLancamento: 15, aplicacoes: 3,
          },
          {
            id: "reg-2", origemRegra: "APRENDIDA", ativa: true, suspensaEm: null,
            cnpjFornecedor: "98765432000110", padraoDescricao: null,
            valorMin: "312.40", valorMax: "418.90",
            contaDestino: "411020008", contaCredito: null,
            lancaSozinha: false, diaDoLancamento: null, aplicacoes: 7,
          },
          {
            // ⚠⚠ ATIVA, e ancorada em DESCRIÇÃO — o ramo "não PODE lançar sozinha".
            // ⚠ Ela nasceu `ativa: false` e isso COLAPSAVA dois estados no navegador: uma regra
            // desligada e uma que é impedida de lançar mostram o mesmo botão desabilitado, e só
            // esta segunda precisa dizer POR QUÊ. Achado na tela — o teste já cobria, o mock não.
            id: "reg-3", origemRegra: "APRENDIDA", ativa: true, suspensaEm: null,
            cnpjFornecedor: null, padraoDescricao: "TARIFA PACOTE SERVICOS",
            valorMin: "46.20", valorMax: "46.20",
            contaDestino: "411050003", contaCredito: null,
            lancaSozinha: false, diaDoLancamento: null, aplicacoes: 11,
          },
          {
            // ⚠ A DESLIGADA, que o `reg-3` representava antes. Os dois estados precisam coexistir:
            // é lado a lado que se vê que eles dizem coisas diferentes.
            id: "reg-4", origemRegra: "APRENDIDA", ativa: false, suspensaEm: null,
            cnpjFornecedor: "11222333000181", padraoDescricao: null,
            valorMin: "89.90", valorMax: "134.70",
            contaDestino: "411050007", contaCredito: null,
            lancaSozinha: false, diaDoLancamento: null, aplicacoes: 4,
          },
        ],
      };
      regrasConferenciaPorEmpresa.set(companyId, inicial.regras.map(r => ({ ...r, portalClientId: companyId })));
      return structuredClone(inicial);
    },

    async postConferenciaRegra(_companyId, corpo = {}) {
      await delay(80);
      // ⚠ O mock exerce as recusas do SERVIDOR. Um mock permissivo deixaria a tela mandar o pedido
      // incompleto e só descobrir em produção — e aqui o que passa vira lançamento contábil.
      const recusa = (codigo, message) => {
        const e = new Error(codigo);
        e.code = codigo;
        e.status = 400;
        e.body = { error: codigo, message };
        throw e;
      };
      if (!String(corpo?.cnpjFornecedor || "").trim() && !String(corpo?.padraoDescricao || "").trim()) {
        recusa("sem_ancora", "A regra precisa de uma âncora: o CNPJ do fornecedor ou um padrão de descrição.");
      }
      if (!String(corpo?.contaDestino || "").trim()) {
        recusa("conta_fora_do_plano", "Escolha a conta de débito (a despesa).");
      }
      // ⚠⚠ O CRÉDITO SÓ PODE SER DISPONIBILIDADE (caixa/banco) — resposta do dono. No mock a prova
      // é o prefixo `111`, que é o que `entraNoFluxoDeCaixa` decide pelo `codigoCompleto`.
      const credito = String(corpo?.contaCredito || "").trim();
      if (credito && !credito.startsWith("111")) {
        recusa("credito_nao_e_disponibilidade", "O crédito tem de ser conta de caixa ou banco.");
      }
      await this.getConferenciaRegras(_companyId);
      const regra = { ...corpo, portalClientId: _companyId, id: crypto.randomUUID(), origemRegra: "MANUAL", ativa: true, suspensaEm: null, revogadaEm: null };
      regrasConferenciaPorEmpresa.get(_companyId).push(regra);
      return { ok: true, regra: structuredClone(regra) };
    },

    async patchConferenciaRegra(companyId, regraId, patch = {}) {
      await this.getConferenciaRegras(companyId);
      const regra = regrasConferenciaPorEmpresa.get(companyId).find(r => r.id === regraId);
      if (!regra) throw Object.assign(new Error("Regra não encontrada nesta empresa."), { status: 404 });
      if (regra.revogadaEm && patch.acao === 'revogar') return { ok: true, regra: structuredClone(regra) };
      if (regra.revogadaEm) throw new Error('Esta regra foi revogada.');
      if (patch.acao) {
        if (!['editar', 'revogar'].includes(patch.acao) || !patch.motivo?.trim()) throw new Error('Informe ação e motivo.');
        const campos = ['cnpjFornecedor','padraoDescricao','valorMin','valorMax','contaDestino','contaCredito','ativa','lancaSozinha','diaDoLancamento'];
        if (!patch.anterior || campos.some(c => String(patch.anterior[c] ?? '') !== String(regra[c] ?? ''))) throw Object.assign(new Error('A regra mudou. Recarregue.'), { status: 409 });
        const antes = structuredClone(regra);
        if (patch.acao === 'revogar') Object.assign(regra, { ativa: false, lancaSozinha: false, revogadaEm: new Date().toISOString() });
        else {
          const c = patch.campos || {};
          if (!c.contaDestino || (!c.cnpjFornecedor && !c.padraoDescricao) || !Number.isFinite(Number(c.valorMin)) || Number(c.valorMax) < Number(c.valorMin)) throw new Error('Confira as contas e a faixa da regra.');
          for (const campo of campos.slice(0, 6)) regra[campo] = c[campo] ?? null;
          Object.assign(regra, { origemRegra: 'MANUAL', confirmacoesBase: [], suspensaEm: null, motivoSuspensao: null });
        }
        regra.historico = [...(antes.historico || []), { acao: patch.acao, motivo: patch.motivo, antes: { ...antes, historico: undefined } }];
      } else regra.ativa = patch.ativa === true;
      return { ok: true, regra: structuredClone(regra) };
    },
    async patchConferenciaRegraAutomatico(_companyId, regraId, { lancaSozinha, diaDoLancamento } = {}) {
      await delay(60);
      // ⚠ O mock exerce as DUAS recusas do servidor — elas são o que impede uma regra marcada
      // "lança sozinha" que nunca lança.
      if (lancaSozinha === true) {
        const dia = Number(diaDoLancamento);
        if (!Number.isInteger(dia) || dia < 1 || dia > 31) {
          const e = new Error("regra_sem_dia_de_lancamento");
          e.code = "regra_sem_dia_de_lancamento";
          e.status = 400;
          e.body = {
            error: "regra_sem_dia_de_lancamento",
            message: "Para lançar sozinha, a regra precisa dizer em que dia do mês (1 a 31). A data não se arbitra.",
          };
          throw e;
        }
        // ⚠ `reg-3` é a regra ancorada em DESCRIÇÃO. Ela nunca pode lançar sozinha, e o mock diz
        // isso — sem esse ramo, o desenho do impedimento seria inalcançável offline.
        if (regraId === "reg-3") {
          const e = new Error("automatico_sem_cnpj");
          e.code = "automatico_sem_cnpj";
          e.status = 400;
          e.body = {
            error: "automatico_sem_cnpj",
            message: "Só uma regra ancorada no CNPJ do fornecedor pode lançar sozinha.",
          };
          throw e;
        }
      }
      await this.getConferenciaRegras(_companyId);
      const regra = regrasConferenciaPorEmpresa.get(_companyId).find(r => r.id === regraId && !r.revogadaEm);
      if (!regra) throw new Error("Regra não encontrada.");
      Object.assign(regra, { lancaSozinha: lancaSozinha === true, diaDoLancamento: lancaSozinha === true ? Number(diaDoLancamento) : null });
      return { ok: true, regra: structuredClone(regra) };
    },

    /**
     * ⚠⚠ O EXTRATO DO QUE ENTROU SEM CLIQUE, offline.
     *
     * ⚠ DUAS linhas e valores diferentes: uma lista de um item esconderia o desenho da seleção em
     * lote, que é a razão de esta tela existir.
     */
    async getLancadosPorRegra(_companyId, competencia) {
      await delay(70);
      const comp = competencia || "2026-08";
      /**
       * ⚠⚠ AS TRÊS RESPOSTAS DA PERGUNTA DO DONO precisam ser alcançáveis OFFLINE — *"no caso de não
       * ter uma nota comprovando a ocorrência desse lançamento ela deve ser retirada"*:
       *
       *   1. TEM nota (o caso normal);
       *   2. NUNCA teve — nasceu de um débito de extrato;
       *   3. TEVE e a nota sumiu (a FK é `SetNull`).
       *
       * Com só o primeiro, os dois avisos âmbar da tela nasceriam inalcançáveis no navegador — é a
       * sexta vez que este mock esconderia um ramo.
       * ⚠ E a terceira linha traz `lancamentoNoRazao: false`: o lançamento apagado por fora, que é
       * o que impede a tela de oferecer "tirar" o que já não existe.
       */
      const linhas = [
        {
          id: "dec-r1", descricaoOriginal: "ALESSANDRO NIGRO", cnpjFornecedor: "12345678000190",
          valor: "1180.00", valorAjustado: null, competencia: comp,
          dataPagamento: `${comp}-15`, contaAplicada: "411030012",
          regraId: "reg-1", accountingEntryId: "ae-r1", decididoEm: `${comp}-15T03:00:00.000Z`,
          origem: "NOTA_RECEBIDA",
          notaRecebidaId: "nota-r1",
          notaRecebida: { numero: "1042", serie: "1", type: "NFSE" },
          historicoDoLancamento: "ALESSANDRO NIGRO",
          dataDoLancamento: `${comp}-15`,
          lancamentoNoRazao: true,
        },
        {
          // ⚠ Nasceu de um débito de EXTRATO: nunca houve documento. É o caso que o dono quer ver.
          id: "dec-r2", descricaoOriginal: "PAGTO ALESSANDRO NIGRO", cnpjFornecedor: "12345678000190",
          valor: "1050.00", valorAjustado: null, competencia: comp,
          dataPagamento: `${comp}-15`, contaAplicada: "411030012",
          regraId: "reg-1", accountingEntryId: "ae-r2", decididoEm: `${comp}-15T03:00:00.000Z`,
          origem: "OFX_CLIENTE",
          notaRecebidaId: null,
          notaRecebida: null,
          historicoDoLancamento: "PAGTO ALESSANDRO NIGRO",
          dataDoLancamento: `${comp}-15`,
          lancamentoNoRazao: true,
        },
        {
          // ⚠ Teve nota e ela sumiu, E o lançamento sumiu do razão — as duas ausências que a tela
          // distingue de "nunca houve".
          id: "dec-r3", descricaoOriginal: "COPIADORA SAO JORGE LTDA", cnpjFornecedor: "44555666000177",
          valor: "312.40", valorAjustado: null, competencia: comp,
          dataPagamento: `${comp}-08`, contaAplicada: "411020008",
          regraId: "reg-2", accountingEntryId: "ae-r3", decididoEm: `${comp}-08T03:00:00.000Z`,
          origem: "NOTA_RECEBIDA",
          notaRecebidaId: "nota-apagada",
          notaRecebida: null,
          historicoDoLancamento: null,
          dataDoLancamento: null,
          lancamentoNoRazao: false,
        },
      ];
      return {
        ok: true,
        indisponivel: false,
        competencia: comp,
        total: linhas.length,
        valor: 2542.4,
        // ⚠ O número vem do SERVIDOR, e a tela não o reconta: duas contagens da mesma coisa
        // divergem, e a que ninguém confere é a que erra.
        semNota: linhas.filter((l) => !l.notaRecebidaId).length,
        linhas,
      };
    },

    /**
     * ⚠⚠ O que FALHA volta NOMEADO e o lote NÃO PARA — e o mock exerce esse desfecho, que é o
     * desenho que a tela mais precisa acertar: um lote que só dissesse "desfiz 1" faria a outra
     * linha sumir sem ninguém saber por quê.
     */
    async postDesfazerLancadosPorRegra(_companyId, ids = []) {
      await delay(90);
      const lista = Array.isArray(ids) ? ids : [];
      const recusados = lista.includes("dec-r2")
        ? [{ id: "dec-r2", motivo: "mes_fechado", frase: "A competência está fechada. Reabra o mês para desfazer." }]
        : [];
      const desfeitos = lista.filter((i) => !recusados.some((r) => r.id === i));
      return { ok: true, pedidos: lista.length, desfeitos: desfeitos.length, ids: desfeitos, recusados };
    },
    async getAuditoriaNotas(_companyId, competencia) {
      await delay(80);
      const notaRef = (id, numero) => ({
        notaId: id, numero, chaveAcesso: `330455722553875800001030000000${numero}26088969924100`,
        emissao: `${competencia}-04`, competencia, valor: 1250,
      });
      const perguntas = [
        {
          id: "ATIVIDADE_FORA_DO_CADASTRO", titulo: "Atividade fora do cadastro",
          pergunta: "Alguma nota saiu num código de serviço que não está cadastrado na empresa?",
          achado: "esta nota usa um código de serviço que não está no cadastro da empresa",
          situacao: "NAO_CONFERIVEL", motivo: "EMPRESA_SEM_CODIGOS_CADASTRADOS",
          avaliadas: 0, achados: [], naoAvaliadas: [], cadastrados: [],
        },
        {
          id: "EMISSAO_FORA_DA_COMPETENCIA", titulo: "Emissão em mês distante da competência",
          pergunta: "Alguma nota está sendo contada num mês DOIS ou mais meses distante do da emissão?",
          achado: "esta nota está contada numa competência distante do mês da data de emissão",
          situacao: "CONFERIDA", motivo: null, avaliadas: 12, naoAvaliadas: [],
          // ⚠ O MOCK TEM DE EXERCER OS DOIS LADOS DO CORTE DE 21/08/2026: o achado (2+ meses, que
          // vira linha) E a contagem da virada de mês (1 mês, que vira UMA linha de resumo). Um
          // payload só com achados nunca renderizaria a linha que impede a pergunta de esconder
          // 1.727 notas em produção.
          viradaDeMes: 9, mesesDeDesvioMinimo: 2,
          achados: [{
            pergunta: "EMISSAO_FORA_DA_COMPETENCIA", ...notaRef("mock-nfse-1", "13000"),
            dados: { mesDaCompetencia: competencia, mesDaEmissao: "2026-09", mesesDeDesvio: -3 },
          }],
        },
        {
          id: "ISS_ZERADO_ONDE_TRIBUTA", titulo: "ISS zerado onde a atividade tributa",
          pergunta: "Alguma nota tem base ou alíquota de ISSQN e mesmo assim saiu com imposto zero?",
          achado: "esta nota tem base/alíquota de ISSQN e o valor do imposto saiu zerado",
          situacao: "CONFERIDA", motivo: null, avaliadas: 10, achados: [],
          // ⚠ Nota sem ISSQN no XML NÃO é achado — sai nomeada, e a tela precisa desenhar isso.
          naoAvaliadas: [{ ...notaRef("mock-nfse-2", "13001"), motivo: "SEM_ISSQN_NO_XML" }],
        },
        // ⚠ `NUMERACAO_DA_DPS` e `NOTA_NAO_LIDA` SAÍRAM DAQUI EM 21/08/2026, com o corte aprovado
        // pelo dono. A primeira era falso positivo (não existe regra de numeração contínua da DPS no
        // ANEXO_I — ver `application/notas/auditoria/auditoriaNotas.js`); a segunda é manutenção do
        // sistema e migrou para `auditoria.manutencao`, que a tela não desenha como bloco.
      ];
      return {
        ok: true,
        auditoria: {
          competencia,
          totalNotas: 13, totalNotasApuradas: 12,
          totalAchados: perguntas.reduce((s, p) => s + p.achados.length, 0),
          perguntasConferidas: perguntas.filter((p) => p.situacao === "CONFERIDA").length,
          perguntasNaoConferiveis: perguntas.filter((p) => p.situacao === "NAO_CONFERIVEL").length,
          perguntas,
          // ⚠ NÃO É PERGUNTA e NÃO conta em `totalAchados` — sobe para quem opera o sistema.
          manutencao: {
            notasNaoLidas: 1,
            leitura: {
              id: "NOTA_NAO_LIDA", titulo: "Nota que não pôde ser lida", manutencao: true,
              situacao: "CONFERIDA", motivo: null, avaliadas: 13, naoAvaliadas: [],
              achados: [{
                pergunta: "NOTA_NAO_LIDA", ...notaRef("mock-nfse-9", "13009"),
                dados: { especie: "NUNCA_EXTRAIDA", motivo: null, temXml: true },
              }],
            },
          },
          // ⚠ O MOCK PRECISA TER UMA ÓRFÃ. Este bloco existe porque a nota sem competência sumia
          // antes de a regra existir, e um mock sem nenhuma deixaria o conserto sem exercício
          // offline — que é como este projeto já foi mordido três vezes na mesma semana.
          foraDaConferencia: {
            motivo: "SEM_COMPETENCIA_GRAVADA",
            total: 2, listadas: 2, truncada: false,
            notas: [
              { notaId: "mock-auditoria-sem-comp-1", numero: "13007", chaveAcesso: null, emissao: `${competencia}-19`, competencia: null, valor: 890 },
              { notaId: "mock-auditoria-sem-comp-2", numero: "13008", chaveAcesso: null, emissao: `${competencia}-22`, competencia: null, valor: 1500 },
            ],
          },
          empresa: {
            portalClientId: _companyId, razao: "EMPRESA EXEMPLO MOCK LTDA", cnpj: "00000000000191",
            codigosServicoNacional: [], codigoServicoNacionalDaDps: null, temCadastroDeServicos: false,
          },
        },
      };
    },
    async listApuracao({ competencia } = {}) { await delay(60); return { competencia, items: [] }; },
    async calcularApuracao() { await delay(120); return { ok: true, result: { rb12: 0, fs12: 0, fatorR: 0, receitaMes: 0, receitaPorAnexo: {}, divergencias: 0 } }; },
    async getApuracao() { await delay(60); return null; },
    async revisarApuracao() { await delay(60); return { ok: true }; },
    async transmitirApuracao() { await delay(200); return { ok: true, result: { estado: "transmitida", numeroDeclaracao: "MOCK-001", reciboNumero: "MOCK-REC-001", dasValor: 0 } }; },
    async conferirApuracao() { await delay(150); return { ok: true, result: { estado: "confirmada", conferiu: true, divergencias: 0, totalDeclaracoesNoSerpro: 1 } }; },
    async classificarNotas() { await delay(80); return { ok: true, result: { processed: 0, classified: 0, defaultUsed: 0, byAnexo: {} } }; },
    // Q14.2 — apuração v2
    // ⚠⚠ ERA `cadastro: null` FIXO, e isso escondia o caso de PRODUÇÃO. Lá, quando não há linha em
    // `cadastros_fiscais`, o backend NÃO devolve null: ele MONTA um cadastro a partir da `Company`
    // — com o regime vindo de `mapRegime`, que termina em `return "SIMPLES_NACIONAL"` — e marca
    // `prefill: true`. É por isso que o dono viu "Regime tributário: Simples Nacional" numa empresa
    // que a aba Apuração dizia não ter cadastro. Com `null` no mock, esse caminho não existia.
    async getCadastroFiscal(companyId) {
      await delay(40);
      const idx = Math.max(0, mockCompanies.findIndex((c) => c.companyId === companyId));
      const temCadastro = idx === 0;
      return {
        ok: true,
        cadastro: {
          portalClientId: companyId,
          regime: "SIMPLES_NACIONAL",
          cnaePrincipal: "7319003",
          cnaesSecundarios: ["6319400", "6462000"],
          dataOpcaoSN: null,
          sublimiteICMSISS: false,
          usaFatorR: temCadastro,
          forcarTipoReceitaPorCnae: false,
          observacoes: null,
        },
        cnaePrincipalRef: null,
        // ⚠ O CAMPO QUE NINGUÉM LIA. `true` = o cadastro acima NÃO existe no banco.
        prefill: !temCadastro,
      };
    },
    async saveCadastroFiscal() { await delay(60); return { ok: true, cadastro: null }; },
    // ⚠⚠ ERA `candidatos: []` FIXO — ou seja, a tela do Perfil Fiscal caía em "Nenhum CNAE
    // encontrado" e a aba INTEIRA era inalcançável offline. Sexta vez que este projeto encontra um
    // ramo que só existia em produção.
    //
    // ⚠ E os DOIS estados de `temCadastro` são caminháveis de propósito: é a distinção que o dono
    // não tinha como ver (28 das 34 empresas em produção não têm linha em `cadastros_fiscais`, e a
    // tela desenhava o perfil DERIVADO com a mesma cara de um salvo).
    // ── Perfis de emissão de NFS-e ────────────────────────────────────────────────────────────
    //
    // ⚠⚠ O MOCK EXERCITA OS DOIS RAMOS, e isto não é zelo: este projeto já foi mordido TRÊS vezes
    // na mesma semana por ramo inalcançável offline (o RBT12 fixo em 480.000, os valores redondos
    // que escondiam o parser ×100, e o faturamento zero em 6 de 6 empresas).
    //   • empresa SEM perfil  → o painel mostra o comportamento de hoje, com os dois CRAVADOS;
    //   • empresa COM perfil  → um campo que MUDARIA (`tribISSQN` 1 → 3, a exportação).
    _perfisEmissao: {},
    ...parametrosMunicipaisMock(),

    async previaEmissaoNfse(companyId, entrada) {
      await delay();
      // Sem histórico fiscal comprovado no mock, não simular aprovação de uma emissão real.
      return { ok: false, demonstracao: true, ambiente: 'homolog', competencia: entrada.competencia,
        validacaoIntegral: false, pendencias: [{ codigo: 'PREVIA_DEMONSTRACAO', mensagem: 'Prévia fiscal em demonstração: a conferência do histórico e das regras exige a API conectada.' }] };
    },

    async getPerfisEmissao(companyId) {
      // O modo de demonstração não comprova uma liberação real.
      await delay();
      const empresa = mockCompanies.find(item => item.companyId === companyId);
      if (!empresa) throw new Error('Empresa não encontrada.');
      const cadastro = empresa.legacyCompany || {};
      const nacional = cadastro.codigoServicoNacional || null;
      const municipal = cadastro.codigoServicoMunicipal || null;
      const habilitados = cadastro.codigosServicoNacional?.length
        ? cadastro.codigosServicoNacional : [nacional].filter(Boolean);
      const perfis = this._perfisEmissao[companyId] || [];
      const escolhido = perfis.find((p) => p.padrao && p.ativo) || (perfis.length === 1 ? perfis[0] : null);
      const cravado = (id, valor) => ({ valor, fonte: "CRAVADO", valorHoje: valor, mudariaComPerfil: false, cravadoHoje: true });
      const doCadastro = {
        codigoServicoNacional: { valor: nacional, fonte: nacional ? "COMPANY" : "INDEFINIDO", valorHoje: nacional, mudariaComPerfil: false, cravadoHoje: false },
        codigoServicoMunicipal: { valor: municipal, fonte: municipal ? "COMPANY" : "INDEFINIDO", valorHoje: municipal, mudariaComPerfil: false, cravadoHoje: false },
        cLocPrestacao: { valor: null, fonte: "INDEFINIDO", valorHoje: null, mudariaComPerfil: false, cravadoHoje: false },
        regEspTrib: { ...cravado("regEspTrib", "0"), cravadoHoje: false },
        regApTribSN: cravado("regApTribSN", "1"),
        tribISSQN: cravado("tribISSQN", "1"),
      };
      // ⚠ A metadata sai da MESMA lista que a tela usa — o mock não escreve rótulo nem caminho de
      // XML por conta própria, senão ele e a tela diriam coisas diferentes sobre o mesmo campo.
      const { CAMPOS_PERFIL_EMISSAO } = await import("../../lib/nfse/perfilEmissao.js");
      const campos = {};
      for (const def of CAMPOS_PERFIL_EMISSAO) {
        const base = doCadastro[def.id] || { valor: null, valorHoje: null, fonte: "INDEFINIDO", mudariaComPerfil: false };
        const doPerfil = escolhido ? escolhido[def.id] : null;
        campos[def.id] = doPerfil != null
          ? { ...base, valor: doPerfil, fonte: "PERFIL", mudariaComPerfil: doPerfil !== base.valorHoje }
          : { ...base };
        campos[def.id].rotulo = def.rotulo;
        campos[def.id].tag = def.tag;
        campos[def.id].caminhoNoXml = def.caminhoNoXml;
        campos[def.id].cravadoHoje = def.cravadoHoje;
      }
      return {
        ok: true,
        integracaoLigada: false,
        ibscbsLigado: false,
        sugestoes: { fonte: "Modo de demonstração", porServico: [...new Set(habilitados)].map(codigo => ({ codigo, nbs: [], combinacoes: [] })) },
        perfis,
        derivadoDoCadastro: {
          origem: "DERIVADO_DO_CADASTRO",
          codigoServicoNacional: nacional,
          codigoServicoMunicipal: municipal,
          cLocPrestacao: null,
          regEspTrib: "0",
          regApTribSN: "1",
          tribISSQN: "1",
        },
        proximaDps: { temPerfil: Boolean(escolhido), perfil: escolhido || null, perfisAtivos: perfis.length, campos, avisos: [] },
        campos: CAMPOS_PERFIL_EMISSAO,
      };
    },

    async sugerirPerfilEmissao() {
      throw new Error('Sugestões com IA estão disponíveis somente no ambiente conectado.');
    },
    async getImplantacao() {
      throw new Error('O acompanhamento da implantação está disponível no ambiente conectado.');
    },
    async salvarImplantacao() {
      throw new Error('O acompanhamento da implantação está disponível no ambiente conectado.');
    },
    async criarPerfilEmissao(companyId, corpo) {
      await delay();
      const lista = this._perfisEmissao[companyId] || (this._perfisEmissao[companyId] = []);
      if (lista.some((p) => p.nome === corpo.nome)) {
        const err = new Error("perfil_nome_duplicado");
        err.code = "perfil_nome_duplicado";
        throw err;
      }
      if (corpo.padrao === true) lista.forEach((p) => { p.padrao = false; });
      const novo = {
        id: `pf-${lista.length + 1}`,
        ativo: true,
        padrao: false,
        origem: "MANUAL",
        codigoServicoMunicipal: null,
        cLocPrestacao: null,
        regEspTrib: null,
        regApTribSN: null,
        tribISSQN: null,
        habilitaObra: false,
        habilitaExportacao: false,
        ...corpo,
      };
      lista.push(novo);
      return { ok: true, perfil: novo };
    },

    async salvarPerfilEmissao(companyId, perfilId, corpo) {
      await delay();
      const lista = this._perfisEmissao[companyId] || [];
      const alvo = lista.find((p) => p.id === perfilId);
      if (!alvo) throw new Error("perfil_nao_encontrado");
      if (corpo.padrao === true) lista.forEach((p) => { p.padrao = false; });
      Object.assign(alvo, corpo, { origem: "MANUAL" });
      return { ok: true, perfil: alvo };
    },

    async getPerfilFiscal(companyId) {
      if (perfisSalvos.has(companyId)) return copiar(perfisSalvos.get(companyId));
      await delay(40);
      const idx = Math.max(0, mockCompanies.findIndex((c) => c.companyId === companyId));
      // A 1ª empresa tem cadastro SALVO; as demais mostram o perfil DERIVADO da ficha.
      const temCadastro = idx === 0;
      const candidatos = [
        {
          cnae: "7319003", descricao: "Marketing direto", tipoReceita: "SERVICO_FATOR_R",
          anexo: null, anexoLabel: "III ou V (Fator R)", sujeitoFatorR: true,
          ambiguo: false, impeditivo: false, revisao: false, isPrincipal: true,
          ativo: true, padrao: temCadastro, aliquotaIss: temCadastro ? 3.5 : null,
          codigoServicoMunicipal: null, retencaoFonte: null, domicilioFiscal: null, obs: null,
        },
        {
          cnae: "6319400", descricao: "Portais, provedores conteúdo e outros serviços de informação na internet",
          tipoReceita: "SERVICO_FATOR_R", anexo: null, anexoLabel: "III ou V (Fator R)",
          sujeitoFatorR: true, ambiguo: false, impeditivo: false, revisao: false, isPrincipal: false,
          ativo: true, padrao: false, aliquotaIss: null,
          codigoServicoMunicipal: null, retencaoFonte: null, domicilioFiscal: null, obs: null,
        },
        // ⚠ Um CNAE FORA do catálogo — 18 dos 64 da carteira estão nesse estado, e é ele que faz a
        // derivação do Fator R e a sugestão de presunção responderem "indefinido".
        {
          cnae: "6462000", descricao: "CNAE não catalogado — revisar", tipoReceita: null,
          anexo: null, anexoLabel: "—", sujeitoFatorR: false, ambiguo: false, impeditivo: true,
          revisao: true, isPrincipal: false, ativo: true, padrao: false, aliquotaIss: null,
          codigoServicoMunicipal: null, retencaoFonte: null, domicilioFiscal: null, obs: null,
        },
      ];
      return {
        ok: true,
        regime: "SIMPLES_NACIONAL",
        usaFatorR: temCadastro,
        temCadastro,
        temFatorR: true,
        // ⚠ A resposta da regra nova, com a DIVERGÊNCIA quando o cadastro não marca o Fator R.
        fatorR: {
          resposta: "sim",
          origem: "perfil_de_atividades",
          cnaes: ["7319003", "6319400"],
          divergencia: temCadastro ? null : {
            codigo: "CADASTRO_NAO_MARCA_FATOR_R",
            frase: "O cadastro fiscal está com \"usa Fator R\" desmarcado, mas o perfil tem "
              + "atividade sujeita ao Fator R. Vale o perfil — confirme o cadastro.",
          },
        },
        // A primeira empresa exercita serviços sem IE; as demais preservam o CNAE pendente.
        candidatos: idx === 0 ? candidatos.filter(c => !c.impeditivo) : candidatos,
      };
    },
    async savePerfilFiscal(companyId, perfilAtividades) {
      await delay(60);
      const anterior = await this.getPerfilFiscal(companyId);
      const candidatos = Array.isArray(perfilAtividades) ? perfilAtividades : [];
      const perfil = { ...anterior, candidatos: copiar(candidatos), temCadastro: true, temFatorR: candidatos.some(c => c.ativo !== false && c.sujeitoFatorR) };
      perfisSalvos.set(companyId, perfil);
      return copiar(perfil);
    },
    async listProdutosServicos() { await delay(40); return { ok: true, items: [] }; },
    async createProdutoServico() { await delay(60); return { ok: true, produto: null }; },
    async updateProdutoServico() { await delay(60); return { ok: true, produto: null }; },
    async deleteProdutoServico() { await delay(40); return { ok: true }; },
    // ⚠⚠ ELA DEVOLVIA `items: []` — e com a lista vazia o `ResolverPendenciaModal` NUNCA ABRE
    // offline. A tela inteira de resolução de pendência era inalcançável no mock, e com ela os
    // quatro ramos de `escopoDaResolucao`. É a QUARTA vez nesta rodada que o mock esconde um ramo
    // (antes: valores redondos escondendo o parser ×100, faturamento zero em 6 de 6, RBT12 cravado
    // em 480.000).
    //
    // ⚠ Os quatro casos são escolhidos PELO RAMO que exercitam, não por realismo — e o campo
    // `esperandoAMesmaDecisao` é o derivado que o backend calcula na listagem:
    //   3    → plural, "3 outras empresas estão paradas"
    //   1    → singular, a concordância que um `n > 1` errado quebraria
    //   0    → ⚠ AFIRMAÇÃO ("conferi, nenhuma outra"), e GLOBAL ainda vale para o futuro
    //   —    → ⚠⚠ AUSENTE: a tela não pode dizer nem uma coisa nem outra. `Number(null)` é 0, e
    //          colapsar os dois faria a tela afirmar sobre o banco a partir de campo que não veio.
    async listPendencias() {
      await delay(40);
      const base = (id, codigo, resumo, extra) => ({
        id, tipo: "ITEM_SEM_REGRA", resolvida: false, competencia: "2026-07",
        resumo, detalhes: { codigo, tipoCodigo: "LC116", ocorrencias: 4 }, ...extra,
      });
      return {
        ok: true,
        items: [
          base("pend-mock-1", "171201", "Administração em geral — sem regra", { esperandoAMesmaDecisao: 3 }),
          base("pend-mock-2", "042301", "Medicina veterinária — sem regra", { esperandoAMesmaDecisao: 1 }),
          base("pend-mock-3", "071301", "Dedetização/higienização — sem regra", { esperandoAMesmaDecisao: 0 }),
          // ⚠ SEM o campo, de propósito — é o contrato antigo, e ele tem de continuar renderizando.
          base("pend-mock-4", "990101", "Código fora da lista da LC 116 — sem regra", {}),
        ],
        counts: [{ tipo: "ITEM_SEM_REGRA", _count: 4 }],
      };
    },
    // ⚠ O `escopo` e as `irmas` VOLTAM no mock porque a mensagem de sucesso depende deles: sem
    // eles, resolver como GLOBAL offline seria indistinguível de resolver para uma empresa só — e o
    // ganho que o escopo existe para dar não apareceria em lugar nenhum.
    async resolverPendencia(_companyId, _pendenciaId, payload = {}) {
      await delay(60);
      const global = payload?.escopo === "GLOBAL";
      return {
        ok: true,
        result: {
          escopo: global ? "GLOBAL" : "EMPRESA",
          regraCriada: { id: "regra-mock", tipoReceita: payload?.tipoReceita || null, escopo: global ? "GLOBAL" : "EMPRESA" },
          produtoCriado: null,
          reclassificacao: { classified: 4 },
          irmas: global ? { fechadas: 3, empresas: ["emp-b", "emp-c", "emp-d"] } : { fechadas: 0, empresas: [] },
        },
      };
    },
    // ⚠ O `escopo` e o `foraDoEscopo` VIAJAM no mock porque a frase da tela depende deles — e
    // porque o defeito que os criou ("Classificar competência" classificando a EMPRESA INTEIRA) só
    // era visível pelo que a resposta NÃO dizia. Mock sem eles deixaria a frase nova sem caminho.
    async classificarV2(companyId, opts = {}) {
      await delay(120);
      const comp = /^\d{4}-\d{2}$/.test(String(opts?.competencia || "")) ? String(opts.competencia) : null;
      return {
        ok: true,
        result: {
          processed: 33, classified: 31, pendentes: 2, byTipo: {}, byFonte: {},
          escopo: comp ? { tipo: "COMPETENCIA", competencia: comp } : { tipo: "EMPRESA", competencia: null },
          // ⚠ O caso que se quer ver na tela: itens que ficaram de fora por nota sem competência.
          foraDoEscopo: comp ? { semCompetencia: 4, motivo: "SEM_COMPETENCIA_GRAVADA" } : null,
        },
      };
    },
    async apurarV2() { await delay(150); return { ok: true, result: { ok: true, snapshot: null, dasCalculadoLocal: 0, rbt12: 0, receitaPorAnexo: {}, aliquotaEfetivaPorAnexo: {} } }; },
    async getApuracaoSnapshot(companyId, competencia) {
      const salvo = fechamentosSalvos.get(chaveFechamento(companyId, competencia));
      if (salvo) return { ok: true, snapshot: { portalClientId: companyId, competencia, estado: salvo.estado,
        idempotencyKey: salvo.calculoId, dasSimuladoSerpro: salvo.resultado?.dasValor ?? null,
        dasRetornadoSerpro: salvo.estado === 'transmitida' ? salvo.resultado?.dasValor ?? null : null,
        numeroDeclaracao: salvo.numeroDeclaracao || null, dasCalculadoLocal: null, dasCalculadoLocalProcedencia: null } };
      await delay(40);
      // ⚠ Era `snapshot: null` fixo, e por isso o KPI "DAS apurado" da aba não tinha COMO ser
      // conferido offline — nem o valor, nem (agora) a procedência dele. O snapshot sai da mesma
      // fonte que o relatório usa em `preApurado.oficial`: um mock com duas leituras do mesmo
      // número acabaria mostrando um valor no KPI e outro logo abaixo, na mesma tela.
      const dados = mockRelatorioFaturamentoDados(companyId, competencia);
      const of = dados.preApurado?.oficial || {};
      if (of.dasRetornadoSerpro == null && of.dasSimuladoSerpro == null && of.dasCalculadoLocalNoSnapshot == null) {
        return { ok: true, snapshot: null };
      }
      return {
        ok: true,
        snapshot: {
          portalClientId: companyId, competencia,
          estado: of.estado || null,
          dasRetornadoSerpro: of.dasRetornadoSerpro ?? null,
          dasSimuladoSerpro: of.dasSimuladoSerpro ?? null,
          // ⚠ Só o LEGADO chega aqui com valor, e ele vem SEM marca de procedência — que é
          // exatamente o que o KPI precisa ver para dizer "ambígua". Snapshot novo com número
          // nosso viria com `dasCalculadoLocalProcedencia: "MOTOR_LOCAL"`.
          dasCalculadoLocal: of.dasCalculadoLocalNoSnapshot?.valor ?? null,
          dasCalculadoLocalProcedencia: null,
          numeroDeclaracao: of.numeroDeclaracao || null,
          reciboNumero: of.reciboNumero || null,
          transmitidoEm: of.transmitidoEm || null,
          conferenciaStatus: mockConferenciaAdn(companyId, competencia).status,
        },
      };
    },
    // ── Apuração do LUCRO PRESUMIDO ───────────────────────────────────────────────────────────
    //
    // ⚠⚠ O MOCK VARIA POR COMPETÊNCIA, E ISSO É O PONTO. Só UMA das seis empresas do mock é do
    // Presumido (a de índice 1), então todos os ramos desta tela têm de ser alcançáveis navegando o
    // MÊS — senão a maioria deles só existiria em produção. Este projeto foi mordido SETE vezes na
    // mesma rodada por ramo que o mock escondia: o RBT12 cravado, o faturamento zero em 6 de 6, a
    // lista de pendências sempre vazia, o `myRole` ausente.
    //
    // O mapa dos meses, e o que cada um exercita:
    //   01 ......... receita ZERO → alíquota efetiva `null` (o traço, nunca "0,00%")
    //   06/09/12 ... fecha trimestre → IRPJ + adicional + CSLL, carga COMPLETA
    //   03 ......... fecha trimestre COM receita de mercadorias → a base com DUAS presunções
    //   05 ......... não fecha, e há DARF de IRPJ/CSLL → o aviso de quota
    //   06 ......... tem declaração capturada, com COFINS DIVERGENTE → a conferência com alerta
    //   demais ..... não fecha e sem declaração → "não há com o que comparar"
    //
    // ⚠ Os números aqui reproduzem a FORMA do payload, não a autoridade: quem calcula de verdade é
    // `application/fiscal/lp/lib/apuracaoPresumido.js`, e é ele que tem os testes.
    async getApuracaoLp(companyId, competencia, { servicos16 = null } = {}) {
      await delay(80);
      const ano = String(competencia).slice(0, 4);
      const mes = Number(String(competencia).split("-")[1]) || 1;
      const fecha = [3, 6, 9, 12].includes(mes);
      const r2 = (n) => Math.round(n * 100) / 100;

      const servicosMes = mes === 1 ? 0 : 40000;
      // ⚠⚠ MARÇO, NÃO SETEMBRO. O `CompetenciaSwitcher` tem TETO no mês corrente ("não há o que
      // apurar num mês que não terminou"), e o mock nasce em 2026 — setembro cairia depois do teto e
      // o ramo das DUAS presunções ficaria inalcançável offline. Ramo escondido pelo mock é o
      // defeito que este projeto já pagou sete vezes; aqui ele quase entrou pelo calendário.
      const mercadoriasMes = mes === 3 ? 15000 : 0;
      const receitaMes = r2(servicosMes + mercadoriasMes);
      const pis = r2(receitaMes * 0.0065);
      const cofins = r2(receitaMes * 0.03);

      // ⚠ A presunção de 16% só entra quando o contador CONFIRMA — e ela é derrubada quando a
      // receita de serviços do trimestre sozinha já passa dos R$ 120.000. Com 40.000/mês o trimestre
      // dá exatamente 120.000, que CABE: é o que deixa os dois ramos alcançáveis (basta ir a 09,
      // onde há mercadoria, ou mudar o mês, para ver o outro).
      const servTri = r2(servicosMes * 3);
      const mercTri = r2(mercadoriasMes * 3);
      const receitaTri = r2(servTri + mercTri);
      const presuncaoServicos = servicos16 === true && servTri <= 120000 ? 0.16 : 0.32;
      const estado16 = servicos16 === true
        ? (servTri > 120000 ? "impossivel_pela_receita" : "confirmado")
        : (servicos16 === false ? "recusado" : "nao_perguntado");

      let irpj = null;
      let csll = null;
      let trimestre = null;
      let cargaEfetiva = null;

      if (fecha) {
        const baseIrpj = r2(servTri * presuncaoServicos + mercTri * 0.08);
        const baseCsll = r2(servTri * 0.32 + mercTri * 0.12);
        const normal = r2(baseIrpj * 0.15);
        const adicional = r2(Math.max(0, baseIrpj - 60000) * 0.1);
        irpj = { base: baseIrpj, presuncaoAplicadaServicos: presuncaoServicos, normal, adicional, total: r2(normal + adicional) };
        csll = { base: baseCsll, presuncaoAplicadaServicos: 0.32, total: r2(baseCsll * 0.09) };
        const pisTri = r2(receitaTri * 0.0065);
        const cofinsTri = r2(receitaTri * 0.03);
        trimestre = {
          meses: [0, 1, 2].map((i) => ano + "-" + String(mes - 2 + i).padStart(2, "0")),
          receitaServicos: servTri,
          receitaMercadorias: mercTri,
          receita: receitaTri,
          pis: pisTri,
          cofins: cofinsTri,
          total: r2(pisTri + cofinsTri + irpj.total + csll.total),
        };
        cargaEfetiva = {
          valor: receitaTri > 0 ? trimestre.total / receitaTri : null,
          total: trimestre.total,
          receita: receitaTri,
          base: "TRIMESTRE",
          completa: true,
          motivo: receitaTri > 0 ? null : "Sem receita na competência: não há alíquota efetiva a calcular (zero afirmaria carga zero).",
        };
      } else {
        cargaEfetiva = {
          valor: receitaMes > 0 ? r2(pis + cofins) / receitaMes : null,
          total: r2(pis + cofins),
          receita: receitaMes,
          base: "MES",
          completa: false,
          motivo: receitaMes > 0
            ? "Só PIS e COFINS entram: IRPJ e CSLL fecham no último mês do trimestre. A carga completa do Presumido só se lê no fechamento trimestral."
            : "Sem receita na competência: não há alíquota efetiva a calcular (zero afirmaria carga zero).",
        };
      }

      // ⚠⚠ A DARF SÓ EXISTE EM DOIS MESES, e é isso que torna alcançável offline o estado "sem
      // declaração capturada para comparar" — que NÃO pode se parecer com "confere". Mock com
      // declaração em todo mês esconderia justamente a distinção que a conferência existe para dar.
      const composicao = mes === 5
        ? [
          { codigo: "2172", tributo: "IRPJ", total: 6000 },
          { codigo: "2372", tributo: "CSLL", total: 2880 },
        ]
        : mes === 6
          ? [
            { codigo: "8109", tributo: "PIS", total: pis },
            // ⚠ COFINS fora da tolerância de 2% DE PROPÓSITO: sem isto o ramo "divergente" nunca
            // apareceria offline, e ele é a razão de a conferência existir.
            { codigo: "2172", tributo: "COFINS", total: r2(cofins * 1.2) },
            { codigo: "2362", tributo: "IRPJ", total: irpj ? irpj.total : 0 },
            { codigo: "2372", tributo: "CSLL", total: csll ? csll.total : 0 },
          ]
          : [];

      const debitosDaGuia = {};
      for (const c of composicao) debitosDaGuia[c.tributo] = r2((debitosDaGuia[c.tributo] || 0) + c.total);

      // ⚠ Mesma tolerância do backend (2%), e `null` continua sendo `sem_dctfweb` — nunca `ok`.
      const conferir = (calculado, declarado) => {
        if (declarado == null) return { calculado: r2(calculado), dctfweb: null, status: "sem_dctfweb" };
        const dif = r2(Math.abs(r2(calculado) - r2(declarado)));
        const tol = Math.max(0.02, declarado * 0.02);
        return { calculado: r2(calculado), dctfweb: r2(declarado), diferenca: dif, status: dif <= tol ? "ok" : "divergente" };
      };
      const reconciliacao = { PIS: conferir(pis, debitosDaGuia.PIS), COFINS: conferir(cofins, debitosDaGuia.COFINS) };
      if (irpj) reconciliacao.IRPJ = conferir(irpj.total, debitosDaGuia.IRPJ);
      if (csll) reconciliacao.CSLL = conferir(csll.total, debitosDaGuia.CSLL);

      const trimestrais = composicao.filter((c) => c.tributo === "IRPJ" || c.tributo === "CSLL");
      const totalQuota = r2(trimestrais.reduce((s, c) => s + c.total, 0));
      const quotaDeTrimestreAnterior = !fecha && trimestrais.length
        ? {
          tributos: trimestrais.map((c) => ({ tributo: c.tributo, valor: c.total })),
          total: totalQuota,
          leitura: "Este mês não fecha trimestre, então o cálculo não apura IRPJ nem CSLL — mas há DARF de "
            + "IRPJ e CSLL nesta competência (" + totalQuota.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })
            + "). A apuração trimestral pode ser recolhida em até três quotas mensais (Lei 9.430/1996), "
            + "então confira a que trimestre esta DARF pertence.",
        }
        : null;

      const observacoes = [];
      if (mercTri > 0) {
        observacoes.push("Há receita de mercadorias — presunção 8%/12% aplicada; confira casos especiais (transporte/hospitalar/combustível não cobertos).");
      }
      if (estado16 === "impossivel_pela_receita") {
        observacoes.push("A receita de serviços SÓ DESTE TRIMESTRE já passa do limite anual de R$ 120.000,00.");
      }

      const motivo16 = estado16 === "confirmado"
        ? "IRPJ presumido a 16% POR CONFIRMAÇÃO DO CONTADOR (Lei 9.249/1995, art. 15, § 4º). ⚠ A CSLL continua em 32%. Passando de R$ 120.000,00 no ano, a presunção vira 32% RETROATIVA e a diferença é recolhida (§ 5º)."
        : estado16 === "recusado"
          ? "O contador informou que a empresa NÃO se enquadra no art. 15, § 4º. Presunção de IRPJ de 32%."
          : estado16 === "impossivel_pela_receita"
            ? "A receita de serviços SÓ DESTE TRIMESTRE já passa do limite anual de R$ 120.000,00, então o art. 15, § 4º não pode valer no ano. A presunção volta a 32% mesmo com a confirmação."
            : "A redução do art. 15, § 4º (IRPJ de 16%) não foi confirmada para esta empresa. Presunção de 32%, que é o padrão dos serviços em geral.";

      return {
        ok: true,
        regime: "LUCRO_PRESUMIDO",
        apuracao: "PRESUMIDO",
        avisoDeRegime: null,
        competencia,
        receita: { servicos: servicosMes, mercadorias: mercadoriasMes, total: receitaMes },
        pis,
        cofins,
        irpj,
        csll,
        trimestre,
        fechaTrimestre: fecha,
        servicos16: fecha
          ? {
            presuncao: presuncaoServicos,
            estado: estado16,
            motivo: motivo16,
            excecoes: [
              "não vale para serviços hospitalares",
              "não vale para serviços de transporte",
              "não vale para sociedades de profissão legalmente regulamentada",
              "a empresa tem de ser EXCLUSIVAMENTE prestadora de serviços em geral",
            ],
          }
          : null,
        cargaEfetiva,
        quotaDeTrimestreAnterior,
        naoCalculado: [
          { chave: "iss", rotulo: "ISS", motivo: "A alíquota varia por município e por código de serviço, e não é calculada aqui. O ISS devido sai da nota e da legislação municipal." },
          { chave: "cpp", rotulo: "CPP (INSS patronal)", motivo: "No Lucro Presumido a contribuição patronal é recolhida POR FORA, sobre a folha — ela não entra nesta apuração e não está no DARF consolidado." },
          { chave: "majoracaoLc224", rotulo: "Majoração da LC 224/2025", motivo: "A majoração de 10% da presunção sobre a receita acima do limite não é aplicada aqui, por decisão do escritório. Quem a aplica é o simulador de planejamento." },
          { chave: "icmsIpi", rotulo: "ICMS / IPI", motivo: "Tributos sobre mercadoria, apurados fora deste módulo." },
        ],
        observacoes,
        guia: composicao.length
          ? { id: "mock-darf-" + competencia, valor: r2(composicao.reduce((s, c) => s + c.total, 0)), vencimento: null, paymentStatus: "OPEN" }
          : null,
        debitosDaGuia,
        reconciliacao,
        receitaImplicita: {
          porPis: debitosDaGuia.PIS != null ? r2(debitosDaGuia.PIS / 0.0065) : null,
          porCofins: debitosDaGuia.COFINS != null ? r2(debitosDaGuia.COFINS / 0.03) : null,
          dasNotas: receitaMes,
        },
        alerta: Object.values(reconciliacao).some((x) => x.status === "divergente"),
      };
    },
    // ── Relatório "Faturamento no Período — Consolidado" ──────────────────────────────────────
    //
    // ⚠ LER NÃO GERA, e o mock precisa disso para o estado "nunca gerado" ser caminhável: abrir a
    // aba tem de mostrar o vazio com o botão, não uma foto que apareceu sozinha.
    async getRelatorioFaturamento(companyId, competencia) {
      await delay(60);
      const salvo = mockRelatoriosFaturamento.get(`${companyId}|${competencia}`) || null;
      if (!salvo) return { ok: true, relatorio: null };
      // ⚠⚠ O `diagnostico` É O QUE TORNA CAMINHÁVEL, OFFLINE, O DEFEITO REAL DE 25/08/2026: a foto
      // da LENTE era das 12:26:57 e o `CadastroFiscal` foi criado às 12:55:24 — a tela seguia
      // dizendo "não tem Cadastro Fiscal" com a linha existindo. Sem este bloco no mock, o aviso
      // "este relatório é uma foto e o que ele diz já mudou" só existiria em produção — que é
      // exatamente o tipo de ramo que já mordeu este projeto quatro vezes.
      //
      // ⚠ Ele é DERIVADO da foto, como no backend (`conferirBloqueiosDaFoto`), e as três respostas
      // aparecem: `false` (caiu), `true` (continua valendo) e `null` (não conferido).
      const blockers = salvo.dados?.preApurado?.blockers || [];
      const CONFERIVEIS = new Set(["CADASTRO_FALTANDO", "REGIME_INVALIDO", "PENDENCIAS_ABERTAS"]);
      const diagnostico = blockers.length
        ? (() => {
          const bloqueios = blockers.map((b) => ({
            tipo: b.tipo,
            mensagem: b.mensagem || null,
            // No mock, o cadastro "foi preenchido" — é o cenário que se quer ver na tela.
            aindaVale: CONFERIVEIS.has(b.tipo) ? false : null,
          }));
          return {
            conferidoEm: new Date().toISOString(),
            geradoEm: salvo.geradoEm,
            bloqueios,
            algumDeixouDeValer: bloqueios.some((b) => b.aindaVale === false),
          };
        })()
        : null;
      return { ok: true, relatorio: { ...salvo, diagnostico } };
    },
    async gerarRelatorioFaturamento(companyId, competencia) {
      await delay(140);
      if (!/^\d{4}-\d{2}$/.test(String(competencia || ""))) {
        return { ok: false, error: "INVALID_COMPETENCIA", message: `Formato YYYY-MM esperado, recebido: ${competencia}` };
      }
      const relatorio = {
        id: `mock-relatorio-${companyId}-${competencia}`,
        portalClientId: companyId,
        competencia,
        dados: mockRelatorioFaturamentoDados(companyId, competencia),
        geradoEm: new Date().toISOString(),
        geradoPor: "mock-user",
      };
      const fechamento = fechamentosSalvos.get(chaveFechamento(companyId, competencia));
      if (fechamento) {
        relatorio.dados.preApurado.oficial = { ...(await this.getApuracaoSnapshot(companyId, competencia)).snapshot, fonte: 'ApuracaoSnapshot', dasCalculadoLocalNoSnapshot: null };
      }
      mockRelatoriosFaturamento.set(`${companyId}|${competencia}`, relatorio);
      return { ok: true, relatorio };
    },
    async getSugestaoAnexo() { await delay(60); return { ok: true, competencia: null, totalNotas: 0, perfilConfigurado: false, anexosAtivos: [], resumo: { alta: 0, media: 0, revisao: 0, porAnexo: {} }, notas: [] }; },
    // ─── Planejamento tributário — dados da empresa, cada campo com a PROCEDÊNCIA ──────────────
    //
    // ⚠ O CASO QUE ESTE MOCK EXISTE PARA TORNAR CAMINHÁVEL É O DA FOLHA AUSENTE (4ª empresa, com
    // atividade sujeita ao Fator R e nenhuma folha conhecida). É ele que prova offline que a tela
    // deixa o campo VAZIO, diz que não foi possível apurar, e o Simples sai INDISPONÍVEL — em vez
    // de virar Fator R 0%, Anexo V e um vencedor calculado sobre um zero que ninguém informou.
    //
    // Os demais cenários existem porque cada FONTE de folha/RBT12 se lê diferente na tela: folha do
    // fechamento, folha digitada na circular, folha somada dos lançamentos, e o nada.
    // ⚠⚠ O MOCK GUARDA ESTADO DE VERDADE, e não devolve resposta fixa: as regras que importam aqui
    // (a foto sobreviver ao PDF falhar, a lista crescer a cada salvamento) só se conferem mexendo.
    // Mock imutável passaria por elas sem testar nada — este projeto foi mordido por isso.
    async listarSimulacoesPlanejamento(companyId) {
      await delay(50);
      return { ok: true, simulacoes: (mockSimulacoesPlanejamento[companyId] || []).slice().reverse() };
    },
    async salvarSimulacaoPlanejamento(companyId, payload) {
      await delay(80);
      const lista = mockSimulacoesPlanejamento[companyId] || (mockSimulacoesPlanejamento[companyId] = []);
      const simulacao = {
        id: `sim-${lista.length + 1}`,
        portalClientId: companyId,
        competencia: payload?.competencia || null,
        entradas: payload?.entradas || {},
        resultado: payload?.resultado || {},
        procedencias: payload?.procedencias || null,
        vigenciaTabelas: payload?.vigenciaTabelas || null,
        documentoId: null,
        geradoEm: new Date().toISOString(),
      };
      lista.push(simulacao);
      return { ok: true, simulacao };
    },
    async gerarDocumentoDaSimulacao(companyId, simulacaoId) {
      await delay(120);
      const lista = mockSimulacoesPlanejamento[companyId] || [];
      const simulacao = lista.find((s) => s.id === simulacaoId);
      if (!simulacao) return { ok: false, error: "simulacao_nao_encontrada" };
      // ⚠ A sentinela reproduz OFFLINE a falha de armazenamento — sem ela, o ramo em que "a foto
      // sobrevive e o PDF não" só existiria em produção, que é onde este projeto já foi mordido
      // quatro vezes por ramo inalcançável.
      if (String(companyId).includes("sem-storage")) {
        return {
          ok: false,
          error: "documento_nao_gerado",
          message: "A simulação foi salva, mas o PDF não pôde ser guardado. Verifique o armazenamento de arquivos.",
        };
      }
      simulacao.documentoId = `doc-${simulacaoId}`;
      return { ok: true, simulacao, documento: { id: simulacao.documentoId, nome: "Planejamento tributário" } };
    },
    async getOpcaoApuracao(companyId, competencia) {
      return { ok: true, opcao: { portalClientId: companyId, competencia, valor: null, revisao: 0,
        comprovada: false, legado: null, historico: [], sugestao: null,
        aviso: 'Ambiente demonstrativo. Nenhuma opção produtiva é confirmada aqui.' } };
    },
    async confirmarOpcaoApuracao() {
      return { ok: false, message: 'Registro produtivo indisponível no ambiente demonstrativo.' };
    },
    async getDadosPlanejamento(companyId) {
      await delay(70);
      const idx = mockCompanies.findIndex((c) => c.companyId === companyId);
      const empresa = idx >= 0 ? mockCompanies[idx] : null;
      if (!empresa) return { ok: false, error: "company_not_found" };

      const hoje = new Date();
      const ref = `${hoje.getUTCFullYear()}-${String(hoje.getUTCMonth() + 1).padStart(2, "0")}`;
      const de = new Date(Date.UTC(hoje.getUTCFullYear() - 1, hoje.getUTCMonth(), 1));
      const janelaRotulo = `${String(de.getUTCMonth() + 1).padStart(2, "0")}/${de.getUTCFullYear()}`
        + ` a ${String(hoje.getUTCMonth() || 12).padStart(2, "0")}/${hoje.getUTCMonth() === 0 ? hoje.getUTCFullYear() - 1 : hoje.getUTCFullYear()}`;

      const ok = (valor, origem) => ({ valor, apurado: true, origem, motivoAusencia: null });
      const nao = (motivoAusencia) => ({ valor: null, apurado: false, origem: null, motivoAusencia });

      const semAtividadePresumido = nao(
        "Selecione e confira a atividade do Lucro Presumido. Ela define os percentuais de presunção usados na comparação.",
      );

      // ⚠⚠ OS VALORES TÊM CENTAVOS DE PROPÓSITO, E ISSO É REGRESSÃO, NÃO CAPRICHO.
      // Até 25/08/2026 todos os cenários daqui usavam inteiros redondos (1_850_000, 560_000), e foi
      // exatamente isso que manteve invisível, offline, o defeito que quebrava 12 das 18 empresas
      // com dado em produção: o prefill escrevia `String(n)` no input e o parser lia o ponto decimal
      // como separador de milhar — mas só quando HAVIA ponto, ou seja, só com centavos. O mock
      // rodava verde sobre o único formato que não podia falhar. Ver `lib/campoNumerico.js`.
      const cenarios = [
        // 0 — tudo apurado, Fator R com folha vinda do fechamento.
        {
          receitaAnual: ok(1_850_000.37, `notas fiscais emitidas e autorizadas de ${janelaRotulo} (214 notas)`),
          rbt12: ok(1_790_000.42, "apuração de 05/2026 (transmitida)"),
          folhaAnual: ok(560_412.55, "folha de 12 meses informada no fechamento de 05/2026"),
          regimeAtual: ok("SIMPLES_NACIONAL", "cadastro fiscal da empresa"),
          anexo: nao("Atividade sujeita ao Fator R: o anexo sai da folha (III a partir de 28%, V abaixo), não do cadastro."),
          // ⚠⚠ DERIVADO DO PERFIL, e com a DIVERGÊNCIA — é o caso da LENTE: os CNAEs são de Fator R
          // e o cadastro está com a caixa desmarcada. Sem ele no mock, o aviso de divergência só
          // existiria em produção, que é a classe de defeito que já mordeu este projeto cinco vezes.
          sujeitoFatorR: ok(true, "As atividades 7319003, 6319400 são sujeitas ao Fator R: o anexo sai da folha (III a partir de 28%, V abaixo), não da escolha."),
          aliquotaIss: ok(0.035, "perfil de atividades — CNAE 6202300 (3,5%)"),
          atividadePresumido: semAtividadePresumido,
        },
        // 1 — Lucro Presumido, folha digitada na circular, sem ISS no perfil.
        {
          receitaAnual: ok(4_100_318.90, `notas fiscais emitidas e autorizadas de ${janelaRotulo} (98 notas)`),
          rbt12: ok(4_050_777.13, "circular de 06/2026 (soma móvel de 12 meses)"),
          folhaAnual: ok(1_240_066.08, "folha de 12 meses digitada na circular de 06/2026 (MANUAL)"),
          regimeAtual: ok("LUCRO_PRESUMIDO", "cadastro da empresa (regime tributário: \"LUCRO_PRESUMIDO\")"),
          anexo: nao("Anexo do Simples não cadastrado — escolha na tela."),
          sujeitoFatorR: ok(false, "cadastro fiscal da empresa (campo \"usa Fator R\")"),
          aliquotaIss: nao("Alíquota de ISS não informada no perfil de atividades da empresa."),
          atividadePresumido: semAtividadePresumido,
        },
        // 2 — a folha vem dos LANÇAMENTOS, e parcial: 9 dos 12 meses. A origem diz isso.
        {
          receitaAnual: ok(820_145.61, `notas fiscais emitidas e autorizadas de ${janelaRotulo} (63 notas)`),
          rbt12: ok(810_209.74, "extrato de RBT12 de 06/2026 · origem PARCIAL_LOCAL"),
          folhaAnual: ok(198_437.29, `soma dos lançamentos de folha/pró-labore de ${janelaRotulo} (9 de 12 meses com lançamento)`),
          regimeAtual: ok("SIMPLES_NACIONAL", "cadastro fiscal da empresa"),
          anexo: ok("III", "cadastro da empresa (anexo do Simples)"),
          sujeitoFatorR: ok(false, "cadastro fiscal da empresa (campo \"usa Fator R\")"),
          aliquotaIss: ok(0.02, "perfil de atividades — CNAE 4711302 (2%)"),
          atividadePresumido: semAtividadePresumido,
        },
        // 3 — ⚠⚠ FOLHA AUSENTE COM ATIVIDADE DE FATOR R. O caso caro, e o único que prova a regra.
        {
          receitaAnual: ok(1_200_555.06, `notas fiscais emitidas e autorizadas de ${janelaRotulo} (140 notas)`),
          rbt12: ok(1_150_931.88, "apuração de 06/2026 (fechada)"),
          folhaAnual: nao(
            "Não foi possível apurar a folha dos 12 meses. Sem ela o Fator R não se calcula — e um zero "
            + "aqui jogaria a empresa no Anexo V sem que ninguém tivesse informado a folha.",
          ),
          regimeAtual: ok("SIMPLES_NACIONAL", "cadastro fiscal da empresa"),
          anexo: nao("Atividade sujeita ao Fator R: o anexo sai da folha (III a partir de 28%, V abaixo), não do cadastro."),
          sujeitoFatorR: ok(true, "cadastro fiscal da empresa (campo \"usa Fator R\")"),
          aliquotaIss: nao("Alíquota de ISS não informada no perfil de atividades da empresa."),
          atividadePresumido: semAtividadePresumido,
        },
        // 4 — regime NÃO cadastrado: a tela tem de dizer que não sabe, não supor Simples.
        {
          receitaAnual: ok(390_284.17, `notas fiscais emitidas e autorizadas de ${janelaRotulo} (22 notas)`),
          rbt12: ok(380_612.45, "extrato de RBT12 de 06/2026 · origem PARCIAL_LOCAL"),
          folhaAnual: nao(
            "Não foi possível apurar a folha dos 12 meses. Sem ela o Fator R não se calcula — e um zero "
            + "aqui jogaria a empresa no Anexo V sem que ninguém tivesse informado a folha.",
          ),
          regimeAtual: nao("Regime atual não cadastrado. Sem ele a comparação continua valendo, mas ninguém pode dizer de onde a empresa está saindo."),
          anexo: nao("Anexo do Simples não cadastrado — escolha na tela."),
          sujeitoFatorR: nao("Sem cadastro fiscal não há como saber se a atividade é sujeita ao Fator R."),
          aliquotaIss: nao("Alíquota de ISS não informada no perfil de atividades da empresa."),
          atividadePresumido: semAtividadePresumido,
        },
        // 5 — empresa zerada: NENHUMA nota no período. Receita AUSENTE, não R$ 0,00.
        {
          receitaAnual: nao(`Não foi possível apurar a receita: nenhuma nota emitida autorizada em ${janelaRotulo}.`),
          rbt12: nao("Não foi possível apurar o RBT12: nenhuma apuração, extrato ou circular com receita acumulada nos 12 meses anteriores."),
          folhaAnual: nao(
            "Não foi possível apurar a folha dos 12 meses. Sem ela o Fator R não se calcula — e um zero "
            + "aqui jogaria a empresa no Anexo V sem que ninguém tivesse informado a folha.",
          ),
          regimeAtual: ok("SIMPLES_NACIONAL", "cadastro fiscal da empresa"),
          anexo: ok("I", "cadastro da empresa (anexo do Simples)"),
          sujeitoFatorR: ok(false, "cadastro fiscal da empresa (campo \"usa Fator R\")"),
          aliquotaIss: nao("Alíquota de ISS não informada no perfil de atividades da empresa."),
          atividadePresumido: semAtividadePresumido,
        },
      ];

      return {
        ok: true,
        empresa: { id: empresa.companyId, razao: empresa.razao, cnpj: empresa.cnpj },
        referencia: { competencia: ref, janela: [], janelaRotulo },
        historicoMensal: [...Array.from({ length: 12 }, (_, i) => ({
          competencia: `${hoje.getUTCFullYear() - 1}-${String(i + 1).padStart(2, "0")}`,
          receita: 100000, folha: 28000, origem: "notas autorizadas · demonstração", origemFolha: "folha informada na apuração · demonstração",
        })), ...Array.from({ length: hoje.getUTCMonth() }, (_, i) => ({
          competencia: `${hoje.getUTCFullYear()}-${String(i + 1).padStart(2, "0")}`,
          receita: 100000 + i * 1500, folha: i === 1 ? null : 28000, folhaContabil: i === 1 ? 28000 : null,
          tributoApurado: i % 3 === 0 ? 13030 + i * 195.45 : null,
          origem: ["apuração salva · demonstração", "lançamentos contábeis confirmados · demonstração", "notas autorizadas · demonstração"][i % 3],
          origemFolha: "folha informada na apuração · demonstração", origemFolhaContabil: "despesa de folha/pró-labore · demonstração; conferir pagamento e encargos", origemTributo: "calculado localmente",
        }))],
        campos: cenarios[idx % cenarios.length],
        // ⚠⚠ A DIVERGÊNCIA ENTRE PERFIL E CADASTRO — só no cenário 0, que é o da LENTE: o perfil
        // afirma Fator R e o cadastro está com a caixa desmarcada. O aviso na tela depende deste
        // bloco; sem ele, ele só apareceria em produção.
        // ⚠ A SUGESTÃO DA CATEGORIA DE PRESUNÇÃO, com os TRÊS desfechos caminháveis offline:
        //   cenário 0 → serviço, confiança MÉDIA (o caso comum, e o que carrega as exceções)
        //   cenário 1 → comércio, confiança ALTA
        //   demais    → SEM sugestão (CNAE fora do catálogo) — que NÃO pode virar "serviços"
        // Este projeto foi mordido cinco vezes por ramo que só existia em produção.
        presumido: (() => {
          const i = idx % cenarios.length;
          if (i === 0) {
            return {
              sugestao: "servicos", rotulo: "Serviços em geral", confianca: "media",
              motivo: "O CNAE 6202300 (Desenvolvimento e licenciamento de programas customizáveis) é de "
                + "SERVIÇO no catálogo do Simples. Isso SUGERE \"serviços em geral\" (32%), mas o catálogo "
                + "mapeia anexo do Simples — outra lei — e não distingue as exceções da presunção. Confirme.",
              excecoes: [
                "serviços hospitalares e de auxílio diagnóstico não são \"serviços em geral\": a presunção de IRPJ cai para 8%",
                "transporte de CARGAS é 8% de IRPJ; de PASSAGEIROS, 16% — nenhum dos dois é 32%",
                "obra de construção por empreitada COM fornecimento de material sai dos 32%",
                "a empresa precisa ser prestadora de serviços em geral de fato, não só pelo CNAE",
              ],
              confirmadoPeloContador: false,
            };
          }
          if (i === 1) {
            return {
              sugestao: "comercio", rotulo: "Comércio / Indústria", confianca: "alta",
              motivo: "O CNAE 4751201 (Comércio varejista de computadores) é de mercadoria/indústria no "
                + "catálogo, o que corresponde à regra geral de 8% de IRPJ e 12% de CSLL. Confirme.",
              excecoes: ["revenda de COMBUSTÍVEL derivado de petróleo, álcool carburante e gás natural presume 1,6%, não 8%"],
              confirmadoPeloContador: false,
            };
          }
          return {
            sugestao: null, rotulo: null, confianca: null,
            motivo: "O CNAE 6462000 não está no catálogo do portal, então não há de onde sugerir a "
              + "categoria de presunção. Escolha na tela.",
            excecoes: [], confirmadoPeloContador: false,
          };
        })(),
        fatorR: (idx % cenarios.length) === 0
          ? {
            resposta: "sim",
            origem: "perfil_de_atividades",
            cnaes: ["7319003", "6319400"],
            divergencia: {
              codigo: "CADASTRO_NAO_MARCA_FATOR_R",
              frase: "O cadastro fiscal está com \"usa Fator R\" desmarcado, mas o perfil tem "
                + "atividade sujeita ao Fator R. Vale o perfil — confirme o cadastro.",
            },
          }
          : null,
      };
    },
    // Mock com atividade SUJEITA A FATOR R e folha derivada dos lançamentos — é a única forma de
    // conferir a comparação da folha sem backend. A folha digitada vem DIFERENTE da derivada de
    // propósito: o caso que precisa avisar é a divergência, não a coincidência.
    async getFs12Fechamento(companyId, competencia) {
      // Demo não simula autenticidade fiscal nem replica a janela da política B1.
      return { ok: true, fs12: { portalClientId: companyId, competencia,
        politica: { empresaId: `demo:${companyId}`, competenciaApuracao: competencia,
          situacao: 'PENDENTE', regra: 'CONTEXTO_DEMONSTRATIVO', exigida: null, janela: null,
          impedimentos: ['REGIME_DO_PERIODO_NAO_COMPROVADO'] },
        qualidade: { situacao: 'NAO_AVALIADA', cobertura: null, totalCentavos: null },
        evidenciaSuficiente: false, autorizaEfeitoFiscal: false,
        integracao: { situacao: 'PENDENTE', permiteNovoCalculo: false },
      } };
    },
    async recuperarDocumentosPgdas() {
      return { ok: false, message: 'Consulta oficial indisponível na demonstração. Nenhum documento foi recuperado.' };
    },
    async getComposicaoRbt12(companyId, competencia) {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(competencia)) return { ok: false, error: 'COMPETENCIA_INVALIDA' };
      const [ano, mes] = competencia.split('-').map(Number);
      const manual = rbt12Manuais.get(chaveFechamento(companyId, competencia)) || null;
      const meses = Array.from({ length: 12 }, (_, i) => {
        const pa = new Date(Date.UTC(ano, mes - 13 + i, 1)).toISOString().slice(0, 7);
        const m = manual?.serie.find(m => m.pa === pa);
        return { pa, declarada: m ? { valorInterno: m.valorInternoCentavos / 100, valorExterno: m.valorExternoCentavos / 100, total: (m.valorInternoCentavos + m.valorExternoCentavos) / 100 } : null,
          origem: m ? 'MANUAL_APURACAO' : null, manual: m ? { ...m, revisao: manual.revisao, autorId: manual.autorId, registradoEm: manual.registradoEm } : null,
          documental: null, quantidadeNotas: 0, situacao: m ? 'MANUAL' : 'LACUNA', fonteId: null, fontes: [], motivos: [], divergencia: false, anteriorAbertura: false };
      });
      const completo = meses.every(m => m.declarada);
      return { ok: true, composicao: { portalClientId: companyId, competencia, meses, manual: copiar(manual), revisaoManual: manual?.revisao || 0,
        manifesto: 'mock:' + companyId + ':' + competencia + ':' + (manual?.revisao || 0), mesesDeclarados: meses.filter(m => m.declarada).length, mesesExigidos: 12,
        totalDeclarado: completo ? meses.reduce((s, m) => s + Math.round(m.declarada.total * 100), 0) / 100 : null,
        coberturaCompleta: completo, autorizaCalculo: false, fontes: [], abertura: null, limitado: false,
        limite: 'Demonstração de empresa estabelecida, sem fontes históricas oficiais. Nenhum efeito fiscal.' } };
    },
    async salvarComposicaoRbt12(companyId, competencia, payload) {
      const chave = chaveFechamento(companyId, competencia), atual = rbt12Manuais.get(chave);
      const pedidoKey = chave + ':' + payload.chaveIdempotencia, assinatura = JSON.stringify(payload), anterior = pedidosRbt12.get(pedidoKey);
      if (anterior) return anterior.assinatura === assinatura && anterior.manual.revisao === atual?.revisao
        ? { ok: true, manual: copiar(atual), repetido: true } : obsoleto();
      const c = (await this.getComposicaoRbt12(companyId, competencia)).composicao;
      if (!c || !payload.chaveIdempotencia || payload.revisaoEsperada !== c.revisaoManual || payload.manifestoEsperado !== c.manifesto) return obsoleto();
      if (['transmitida', 'transmitindo', 'erro_transmissao'].includes(fechamentosSalvos.get(chave)?.estado)) return obsoleto();
      if (!Array.isArray(payload.serie) || new Set(payload.serie.map(m => m.pa)).size !== payload.serie.length
        || payload.serie.some(m => !c.meses.some(x => x.pa === m.pa) || !Number.isSafeInteger(m.valorInternoCentavos) || m.valorInternoCentavos < 0 || !Number.isSafeInteger(m.valorExternoCentavos) || m.valorExternoCentavos < 0))
        return { ok: false, error: 'RBT12_SERIE_INVALIDA' };
      const manual = { portalClientId: companyId, competencia, origem: 'MANUAL_APURACAO', revisao: c.revisaoManual + 1,
        autorId: 'contador-demonstracao', registradoEm: new Date().toISOString(), serie: copiar(payload.serie) };
      rbt12Manuais.set(chave, manual); pedidosRbt12.set(pedidoKey, { assinatura, manual });
      return { ok: true, manual: copiar(manual) };
    },
    async confirmarDecisaoRbt12() {
      return { ok: false, message: 'A demonstração não possui fontes documentais verificadas para esta decisão.' };
    },
    async getFechamento(companyId, competencia) {
      await delay(60);
      const pas = [];
      const [y, m] = String(competencia || "2026-06").split("-").map(Number);
      for (let i = 12; i >= 1; i--) {
        const d = new Date(Date.UTC(y, m - 1 - i, 1));
        // `pa` como STRING "YYYY-MM": é o formato que o modal usa (`pasAnteriores`) e que ele
        // envia de volta ao salvar. Usar número aqui fazia o prefill não casar.
        pas.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
      }
      // ⚠ A EMPRESA SEM FATURAMENTO PRECISA EXISTIR AQUI — era ela que faltava.
      // O mock devolvia 120.000 fixos, então a competência zerada (`semMovimentoDisponivel`) e a
      // caixa "Declarar SEM MOVIMENTO" eram **inalcançáveis offline** — e foi exatamente esse o
      // caminho que quebrou em produção sem ninguém ver. A regra é a MESMA que o resto do mock já
      // usa (`mockFaturamentoDaCompetencia`: competência ímpar = 0), não uma convenção nova.
      //
      // E a lista de atividades vem preenchida com **R$ 0,00**, reproduzindo o que
      // `montarAtividadesDoCnae` faz no backend ("emite a linha mesmo com faturamento 0, só pra
      // TRAZER o ANEXO"): é essa linha que escondia a caixa dentro do ramo "lista vazia".
      const fat = mockFaturamentoDaCompetencia(companyId, competencia);
      const zerada = fat === 0;
      // ⚠ A MARCA DE "EMPRESA ZERADA" E O ESTADO DA ENTREGA PRECISAM SOBREVIVER AO RELOAD AQUI.
      // Era `semFaturamento: false` fixo: marcar a competência e reabrir o modal mostrava tudo de
      // novo como se ninguém tivesse marcado nada — justamente o caminho que se quer conferir
      // offline. Agora lê a mesma Circular que `setSemFaturamento` escreve.
      const circular = mockMonthlyCirculars.get(makeCircularKey(companyId, competencia)) || {};
      const entregaFora = mockEntregaPgdasExterna.get(makeCircularKey(companyId, competencia)) || null;
      // `razao`/`cnpj` fazem parte do contrato do backend (`getDadosFechamento`) e faltavam aqui.
      // A confirmação de "empresa zerada" REPETE empresa e competência — sem o CNPJ, o mock
      // mostrava uma confirmação diferente da de produção, que é justamente onde o erro custa.
      const empresa = mockCompanies.find((c) => c.companyId === companyId) || null;
      // ─── O VALOR VEM DA PRÓPRIA COMPETÊNCIA, E A FORMA VEM DA MEMÓRIA ────────────────────────
      //
      // A memória perdeu o valor (`ApuracaoConfigMemory` não tem competência: guardar valor ali
      // carregava o faturamento de um mês para dentro de outro). Sobraram TRÊS caminhos, e o mock
      // precisa dos três — o segundo e o terceiro são os que não existiam offline:
      //
      //  1. uma atividade, mercado interno → o total da competência entra em `valorInterno`;
      //  2. uma atividade, mercado EXTERNO → o total entra em `valorExterno`. É o caso da empresa
      //     que presta serviço ao exterior; `flagExportacao` nunca é escrita para NFS-e, então SÓ a
      //     memória sabe disso, e é aqui que se confere que a informação sobrevive;
      //  3. DUAS atividades → valor `null` nas duas, porque não existe regra de rateio. É o caso que
      //     prova o `?? ""` do input: com `|| 0` a tela mostraria um zero fabricado.
      //
      // Distribuição por índice de empresa (mesmo padrão de `mockConferenciaAdn`) — variar por
      // competência esconderia um caminho atrás de "abra outro mês".
      const idxEmpresa = mockCompanies.findIndex((c) => c.companyId === companyId);
      const formaMock = idxEmpresa < 0 ? 0 : idxEmpresa % 3;
      const rbt12Mock = rbt12DoMock(idxEmpresa);
      const atividadeFatorR = { idAtividade: 11, descricao: "Serviços sujeitos ao Fator R", anexoImplicito: "III", sujeitoFatorR: true, tipoReceita: "SERVICO_FATOR_R" };
      const atividadesMock = formaMock === 2
        ? [
          { ...atividadeFatorR, mercado: "INTERNO", valorInterno: null, valorExterno: null },
          { idAtividade: 1, descricao: "Revenda de mercadorias", anexoImplicito: "I", mercado: "INTERNO", sujeitoFatorR: false, tipoReceita: "REVENDA", valorInterno: null, valorExterno: null },
        ]
        : formaMock === 1
          ? [{ ...atividadeFatorR, mercado: "EXTERNO", valorInterno: 0, valorExterno: fat }]
          : [{ ...atividadeFatorR, mercado: "INTERNO", valorInterno: fat, valorExterno: 0 }];
      const prefillValorMock = formaMock === 2
        ? {
          total: fat, indefinido: true, mercadoAplicado: null, origem: "faturamento_da_competencia",
          motivo: "A configuração lembrada desta empresa tem 2 atividades, e o portal não tem como "
            + "saber quanto do faturamento da competência cabe a cada uma — não existe regra de "
            + "rateio. Preencha os valores.",
        }
        : {
          total: fat, indefinido: false, motivo: null,
          mercadoAplicado: formaMock === 1 ? "EXTERNO" : "INTERNO",
          origem: "faturamento_da_competencia",
        };
      return {
        ok: true,
        dados: {
          razao: empresa?.razao || null,
          cnpj: empresa?.cnpj || null,
          // ⚠ O faturamento exibido é o MESMO que `mockFaturamentoDaCompetencia` devolve. Eram
          // 120.000 fixos aqui contra 18.500,75 lá: a tela dizia um número e a recusa do Calcular
          // citava outro — offline, o contador conferia uma incoerência que produção não tem.
          faturamento: { interno: formaMock === 1 ? 0 : fat, externo: formaMock === 1 ? fat : 0, total: fat },
          semMovimentoDisponivel: zerada,
          empresaZerada: false,
          semFaturamento: circular.semFaturamento === true,
          semFaturamentoEm: circular.semFaturamentoEm || null,
          semFaturamentoConferencia: circular.semFaturamentoConferencia || null,
          // Fatos crus, como no backend: quem os combina é `features/apuracao/lib/entregaPgdas.js`.
          entregaPgdas: {
            extratoSalvo: circular.pgdasNumeroDeclaracao || circular.pgdasDeclaracaoFileId ? {
              dados: { receitaBruta: circular.receitaBruta, dasTotal: circular.dasTotal, numeroDeclaracao: circular.pgdasNumeroDeclaracao },
              files: { declaracaoFileId: circular.pgdasDeclaracaoFileId, reciboFileId: circular.pgdasReciboFileId },
              consultadoEm: circular.serproLastSyncAt,
            } : null,
            numeroDeclaracaoRfb: circular.pgdasNumeroDeclaracao || null,
            temPdfDaDeclaracao: Boolean(circular.pgdasDeclaracaoFileId),
            extratoStatus: circular.serproSyncStatus || null,
            extratoConsultadoEm: circular.serproLastSyncAt || null,
            declaradaForaEm: entregaFora?.transmitidaEm || null,
            declaradaForaPor: entregaFora?.transmitidaPorId || null,
            declaradaForaObservacao: entregaFora?.observacao || null,
          },
          atividades: atividadesMock,
          origemAtividades: "memoria(2026-07-31)",
          prefillValor: prefillValorMock,
          rbt12: rbt12Mock, disparidades: [], estado: "aberta", regimeApuracao: "COMPETENCIA",
          // Digitado: 5.000 em todos os meses. Derivado: 5.000, MENOS num mês (4.200) — divergência
          // de 800, que é a que a tela precisa apontar, inclusive na célula do mês.
          folhaMensal12: pas.map((pa) => ({ pa, valor: 5000 })),
          ...(fechamentosSalvos.has(chaveFechamento(companyId, competencia)) ? (() => {
            const salvo = fechamentosSalvos.get(chaveFechamento(companyId, competencia));
            const calculoRecuperavel = (salvo.rbt12Revisao || 0) === (rbt12Manuais.get(chaveFechamento(companyId, competencia))?.revisao || 0) && ['calculada', 'fechada'].includes(salvo.estado) && salvo.calculoId
              ? { ...copiar(salvo.resultado), calculoId: salvo.calculoId, formulario: copiar(salvo.formulario) } : null;
            return { ...copiar(salvo.formulario), estado: salvo.estado, calculoId: salvo.calculoId, calculoRecuperavel, rbt12Consumido: copiar(salvo.resultado?.rbt12Base || null), snapshot: copiar(salvo), simulacaoSerpro: copiar(salvo.resultado), numeroDeclaracao: salvo.numeroDeclaracao || null };
          })() : {}),
          folhaDerivada: {
            disponivel: true,
            total: 59200,
            mesesComLancamento: 12,
            competencias: pas,
            porMes: pas.map((pa, i) => ({ competencia: pa, valor: i === 3 ? 4200 : 5000, lancamentos: 1 })),
            serie: pas.map((pa, i) => ({ pa: Number(pa.replace("-", "")), valor: i === 3 ? 4200 : 5000 })),
          },
        },
      };
    },
    // Antes devolvia SEMPRE `ok:true` com `dasValor: 0` — ou seja, o caminho de erro do Calcular
    // não existia offline, e foi exatamente ali que o bug morava (o erro chegava e era engolido).
    // Agora o mock reproduz os DOIS desfechos que o backend real produz:
    //  1. recusa `ok:false` — a guarda anti-zero da Q55 (`APURACAO_ZERADA_COM_FATURAMENTO`): as
    //     atividades somam zero numa empresa que TEM faturamento. É alcançável na tela (basta
    //     zerar o valor da atividade) e o mock tem 120.000 fixos de faturamento;
    //  2. 200 SEM `valoresDevidos` — a RFB responde só com mensagens, `dasValor` fica null e a
    //     caixa de resultado precisa avisar em vez de pintar de verde com "—".
    // ⚠ A mensagem do caso 2 é ROTULADA como mock de propósito: não inventamos texto da RFB.
    async calcularFechamento(companyId, competencia, payload = {}) {
      if ((payload.regimeApuracao || 'COMPETENCIA') !== 'COMPETENCIA') return { ok: false, error: 'REGIME_APURACAO_NAO_SUPORTADO', message: 'Regime de caixa indisponível neste fluxo.' };
      const chave = chaveFechamento(companyId, competencia);
      if (['transmitindo', 'transmitida'].includes(fechamentosSalvos.get(chave)?.estado)) return { ok: false, error: 'FECHAMENTO_BLOQUEADO', message: 'Reabra a competência antes de calcular novamente.' };
      const composicaoRbt12 = (await this.getComposicaoRbt12(companyId, competencia)).composicao;
      if (payload.rbt12ManifestoEsperado !== undefined && payload.rbt12ManifestoEsperado !== composicaoRbt12?.manifesto) return obsoleto();
      const concluir = resultado => {
        if (composicaoRbt12.manual) {
          if (!composicaoRbt12.coberturaCompleta) return { ok: false, error: 'RBT12_NAO_COMPROVADO' };
          resultado = { ...resultado, rbt12: composicaoRbt12.totalDeclarado, rbt12Base: { rbt12: composicaoRbt12.totalDeclarado, origem: 'COMPOSICAO_MANUAL', manifesto: composicaoRbt12.manifesto,
            detalhePorMes: composicaoRbt12.meses.map(m => ({ pa: m.pa, valorInterno: m.declarada.valorInterno, valorExterno: m.declarada.valorExterno })) } };
        }
        const calculoId = 'mock-calculo-' + (++sequenciaCalculo);
        const snapshot = { rbt12Revisao: composicaoRbt12.revisaoManual, estado: 'calculada', idempotencyKey: calculoId, calculoId, formulario: copiar(formularioCalculo(payload)), resultado: copiar(resultado) };
        fechamentosSalvos.set(chave, snapshot);
        return { ok: true, result: { ...resultado, calculoId, snapshot: copiar(snapshot) } };
      };
      await delay(150);
      const atividades = Array.isArray(payload.atividades) ? payload.atividades : [];
      const somaAtividades = atividades.reduce(
        (s, a) => s + Number(a?.valorInterno || 0) + Number(a?.valorExterno || 0), 0,
      );
      // ⚠ A DECISÃO É PELA SOMA, igual ao backend — lista vazia e lista de R$ 0,00 produzem o
      // mesmo payload, porque `buildDeclaracaoPayload` descarta a linha de valor 0.
      if (somaAtividades === 0) {
        // ⚠ Faturamento consultado ANTES da mensagem, na mesma ordem do backend: mandar quem tem
        // nota "marcar sem movimento" é apontar para uma ação que a trava seguinte recusa.
        const fat = mockFaturamentoDaCompetencia(companyId, competencia);
        if (fat > 0) {
          return payload.semMovimento
            ? {
              ok: false,
              error: "SEM_MOVIMENTO_COM_FATURAMENTO",
              message: `Não é possível declarar sem movimento: a empresa tem faturamento de R$ ${fat.toFixed(2)} na competência.`,
            }
            : {
              ok: false,
              error: "APURACAO_ZERADA_COM_FATURAMENTO",
              message: `Empresa com faturamento de R$ ${fat.toFixed(2)} na competência, mas as atividades somam R$ 0,00. Classifique/preencha as receitas antes de apurar.`,
            };
        }
        if (!payload.semMovimento) {
          return {
            ok: false,
            error: "NO_ATIVIDADES",
            message: atividades.length
              ? "As atividades somam R$ 0,00. Preencha os valores, ou marque \"Declarar SEM MOVIMENTO\" se o mês realmente não teve receita."
              : "Sem atividades pra calcular. Adicione a atividade, ou marque \"Declarar SEM MOVIMENTO\" se o mês realmente não teve receita.",
          };
        }
        // ⚠ A DECLARAÇÃO ZERADA PASSA — e é o desfecho que precisa ser caminhável offline.
        //
        // O mock devolvia aqui a recusa da RFB ("O valor da atividade deve ser maior que zero"),
        // que era o desfecho real enquanto o payload saía com `atividades: []`. A causa foi
        // corrigida em `buildDeclaracaoPayload` (a chave é OMITIDA quando não há atividade, como a
        // documentação do TRANSDECLARACAO11 manda), então manter a recusa aqui ensinaria offline um
        // comportamento que o backend não tem mais.
        //
        // ⚠ A recusa continua coberta — em `apuracao/v2/__tests__/declaracaoZerada.test.js`, onde
        // ela é exceção testada, e não a paisagem de quem abre a tela.
        //
        // ⚠ E o DAS zero não é "nada a pagar por engano": mês sem receita não gera DAS, e a
        // declaração continua sendo obrigatória (Manual PGDAS-D/DEFIS §6.4.1).
        return concluir({
            dasValor: 0,
            rbt12: 0,
            mensagens: ["MOCK: declaração sem movimento — receita R$ 0,00, nenhuma atividade informada."],
          });
      }
      const folha = Array.isArray(payload.folhaMensal12) ? payload.folhaMensal12 : [];
      const totalFolha = folha.reduce((s, f) => s + Number(f?.valor || 0), 0);
      if (atividades.some((a) => a?.sujeitoFatorR) && totalFolha === 0) {
        return concluir({
            dasValor: null,
            rbt12: null,
            mensagens: ["MOCK: cenário de retorno sem valores devidos, para conferir a tela. Não é texto da RFB."],
          });
      }
      return concluir({ dasValor: 12345.67, rbt12: 480000, mensagens: [] });
    },
    async salvarFechamento(companyId, competencia, payload = {}) {
      await delay(80);
      const salvo = fechamentosSalvos.get(chaveFechamento(companyId, competencia));
      if (!salvo || (salvo.rbt12Revisao || 0) !== (rbt12Manuais.get(chaveFechamento(companyId, competencia))?.revisao || 0) || !['calculada', 'fechada'].includes(salvo.estado) || payload.calculoId !== salvo.calculoId || JSON.stringify(formularioCalculo(payload)) !== JSON.stringify(salvo.formulario)) return obsoleto();
      salvo.estado = 'fechada';
      return { ok: true, result: { snapshot: copiar(salvo) } };
    },
    async transmitirFechamento(companyId, competencia, confirmCompetencia, calculoId) {
      const salvo = fechamentosSalvos.get(chaveFechamento(companyId, competencia));
      if (confirmCompetencia !== competencia) return { ok: false, error: 'confirm_competencia_mismatch', message: 'Confirme a competência.' };
      if (!salvo || !['calculada', 'fechada'].includes(salvo.estado) || !calculoId || calculoId !== salvo.calculoId) return obsoleto();
      salvo.estado = 'transmitindo';
      await delay(200);
      salvo.estado = 'transmitida'; salvo.numeroDeclaracao = 'MOCK-' + calculoId;
      return { ok: true, result: { ...copiar(salvo.resultado), numeroDeclaracao: salvo.numeroDeclaracao, snapshot: copiar(salvo) } };
    },
    async conferirTransmissaoFechamento() { await delay(80); return { ok: true, result: { ok: true, confirmada: false, mensagem: 'Envio ainda não confirmado no ambiente de demonstração.' } }; },
    async reabrirFechamento(companyId, competencia, motivo) {
      await delay(80);
      if (!String(motivo || '').trim()) return { ok: false, error: 'motivo_required', message: 'Informe o motivo da reabertura.' };
      const chave = chaveFechamento(companyId, competencia), salvo = fechamentosSalvos.get(chave);
      if (salvo?.estado === 'transmitindo') return { ok: false, error: 'TRANSMISSAO_PENDENTE_CONFERENCIA' };
      const reaberto = { formulario: {}, resultado: {}, ...(salvo || {}), estado: 'aberta', calculoId: null, idempotencyKey: null };
      fechamentosSalvos.set(chave, reaberto);
      return { ok: true, result: { snapshot: copiar(reaberto) } };
    },
    async retificarFechamento(companyId, competencia, confirmCompetencia, calculoId) { return this.transmitirFechamento(companyId, competencia, confirmCompetencia, calculoId); },
    // ⚠ Registra a AFIRMAÇÃO de entrega feita fora do portal — não transmite nada e não vira prova.
    // A recusa da confirmação é reproduzida de propósito: é ato de consequência.
    async registrarEntregaPgdasExterna(companyId, competencia, { entregue, confirmCompetencia, observacao } = {}) {
      await delay(80);
      if (entregue === true && confirmCompetencia !== competencia) {
        return {
          ok: false,
          error: "confirm_competencia_mismatch",
          message: "Confirme a competência exata para registrar a entrega feita fora do portal.",
        };
      }
      const chave = makeCircularKey(companyId, competencia);
      if (entregue === true) {
        mockEntregaPgdasExterna.set(chave, {
          transmitidaEm: new Date().toISOString(),
          transmitidaPorId: "mock-user",
          observacao: String(observacao || "").trim() || null,
        });
      } else {
        mockEntregaPgdasExterna.delete(chave);
      }
      return { ok: true, result: { competencia, entregueFora: entregue === true } };
    },
    async listAtividadesPgdasd() { await delay(40); return { ok: true, atividades: [] }; },
    async criarApuracaoBatch() { await delay(100); return { ok: true, jobId: "mock-job", totalEmpresas: 0 }; },
    async getApuracaoBatch() { await delay(60); return { ok: true, job: { status: "completed", okCount: 0, errorCount: 0, pendenteCount: 0, totalEmpresas: 0 }, items: [] }; },
    async runApuracaoBatch() { await delay(80); return { ok: true, job: { status: "completed", okCount: 0, errorCount: 0, pendenteCount: 0, totalEmpresas: 0 } }; },
    async getCompanyCert() { await delay(60); return { hasCertificate: false, uploadedAt: null, expiresAt: null }; },
    async uploadCompanyCert() { await delay(150); return { ok: true, certificate: { uploadedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 365*86400000).toISOString() } }; },
    async deleteCompanyCert() { await delay(60); return { ok: true }; },

    // ── Q6: stubs (mock não persiste; só retorna estrutura básica para não quebrar UI) ──
    async listAccountingFunctions() { await delay(80); return []; },
    async createAccountingFunction() { await delay(80); return { ok: true, data: null }; },
    async updateAccountingFunction() { await delay(80); return { ok: true, data: null }; },
    async deleteAccountingFunction() { await delay(80); return { ok: true }; },
    async applyAccountingFunction() { await delay(80); return { ok: true, entries: [] }; },

    // ── Parcelamentos (mock COM ESTADO) ─────────────────────────────────
    // ⚠ Este mock era `[]`, e por isso a aba Parcelamento não tinha COMO ser conferida offline —
    // nenhuma mudança no card aparecia. Os três casos fixos abaixo existem para exercitar o aviso
    // de risco de rescisão nos seus três desfechos: em dia, uma em atraso, e já rescindível.
    // As datas são relativas a hoje, senão o mock envelhece e os três viram "rescindível".
    //
    // ⚠ F2.3 — ELE AGORA GUARDA O QUE O WIZARD CRIA. Sem isso o aceite da fase ("registrar um
    // parcelamento migrado — 23ª de 60, saldo declarado, débito automático — SEM NENHUM PDF, e o
    // card mostrar 22 pagas (históricas) / 38 restantes") não teria como ser exercido offline: a
    // lista voltaria sempre a mesma e a criação pareceria não fazer nada. Mock que só sabe o
    // caminho feliz esconde exatamente o que a tela existe para mostrar.
    async listParcelamentos(companyId) {

      await delay(80);
      // Os criados nesta sessão vêm primeiro — é o que o contador acabou de fazer.
      return contratosParcelamentoMock(companyId);
    },
    async createParcelamento() { await delay(80); return { ok: true, data: null }; },

    // ⚠ A PORTA DO PARCELAMENTO-FIRST. `guideId` AUSENTE é o caminho principal, não a exceção:
    // cria o CONTRATO sem documento nenhum. Com `guideId`, apenas ANEXA a guia a uma prestação de
    // um contrato que já existe — e NÃO confirma pagamento nem lança baixa.
    async ingestParcelamento(companyId, body = {}) {
      const { mockParcelamentosCriados } = estadoParcelamentoMock(companyId);
      await delay(120);
      const header = body.header || {};
      const numero = String(header.numeroParcelamento || "").trim();

      // ── Caminho de RECUSA, exercitável na tela: nº "0" devolve o erro de composição do backend.
      if (numero === "0") {
        const err = new Error("Σ dos tributos não fecha com o valor total da parcela.");
        err.error = "COMPOSICAO_INVALIDA";
        throw err;
      }
      if (!numero) {
        const err = new Error("Informe o nº do parcelamento.");
        err.error = "numero_parcelamento_required";
        throw err;
      }

      const chave = `${header.tipo}|${numero}`;
      const existente = [...mockParcelamentosCriados.values()].find((p) => `${p.tipo}|${p.numeroParcelamento}` === chave);

      // ── ANEXAR guia a um contrato existente ────────────────────────────────────────────────────
      if (body.guideId) {
        const alvo = existente;
        if (!alvo) {
          const err = new Error("Parcelamento não encontrado para esta guia.");
          err.error = "parcelamento_not_found";
          throw err;
        }
        const n = Number(header.numeroParcela);
        const linha = alvo.parcelasContratadas.find((p) => p.numeroParcela === n);
        if (linha) {
          linha.guia = { id: body.guideId, vencimento: header.vencimento || linha.vencimento, paymentStatus: "OPEN", baixada: false };
          alvo.guides.push({
            id: body.guideId, numeroParcela: n, valor: alvo.valorParcelaReferencia,
            paymentStatus: "OPEN", baixada: false,
            competencia: (header.anoMesParcela || "").replace(/^(\d{4})(\d{2})$/, "$1-$2"),
            anoMesParcela: header.anoMesParcela, vencimento: header.vencimento || linha.vencimento,
            numeroDocumento: `07202600009${String(n).padStart(3, "0")}`,
            comprovante: null, paymentConfirmedAt: null,
            serproLastCheckedAt: null, serproLastCheckResult: null,
          });
        }
        // ⚠ NADA DE PAGAMENTO AQUI. Anexar é só anexar — o `paymentStatus` continua OPEN.
        return { ok: true, data: { parcelamentoId: alvo.id, criouParcelamento: false, marcadasHistorico: 0 } };
      }

      // ── CRIAR o contrato, SEM GUIA ─────────────────────────────────────────────────────────────
      const total = Math.max(1, Number(header.quantidadeParcelas) || 1);
      const jaPagas = Math.max(0, Math.min(total - 1, Number(body.parcelasJaPagas) || 0));
      const compInicial = String(header.anoMesParcela || "").replace(/^(\d{4})(\d{2})$/, "$1-$2");
      const diaVenc = Math.min(31, Math.max(1, Number(header.diaPagamento) || 1));
      const cronogramaParcelas = validarCronogramaParcelamento(header.cronogramaParcelas, total);
      const linhas = [];
      for (let n = 1; n <= total; n += 1) {
        const m = compInicial.match(/^(\d{4})-(\d{2})$/);
        let vencimento = null;
        if (m) {
          const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1 + (n - 1), 1));
          const ultimo = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
          vencimento = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), Math.min(diaVenc, ultimo), 12)).toISOString();
        }
        linhas.push({
          id: `novo-${companyId}-${numero}-p${n}`,
          numeroParcela: n,
          // ⚠ SEM `competencia`, de propósito: `SELECT_PARCELA_PARA_QUADRO` (o select real que
          // alimenta `parcelasContratadas`) não a traz. Um mock que a mandasse esconderia o campo
          // Competência do modal de anexo nascendo vazio em produção — foi assim que o defeito
          // apareceu. Quem precisa dela a deriva do vencimento (`competenciaDaParcela`).
          vencimento: cronogramaParcelas?.[n - 1]?.vencimento ? cronogramaParcelas[n - 1].vencimento + 'T12:00:00.000Z' : vencimento,
          valorPrevisto: cronogramaParcelas?.[n - 1]?.valorPrevisto ?? Number(header.valorParcela),
          // ⚠ `HISTORICO` é VOCABULÁRIO de `origemBaixa`, não coluna nova: as N primeiras contam
          // como quitadas e NÃO geram lançamento nenhum.
          origemBaixa: n <= jaPagas ? "HISTORICO" : null,
          guia: null,
        });
      }
      // ⚠ O VALOR DA PRESTAÇÃO VEM DO PAYLOAD, e não mais de uma derivação inventada aqui.
      // O mock dividia `valorPrincipal` pelas restantes — o real NÃO faz isso: `buildDTOsFromManual`
      // deriva a parcela da composição por tributo e, sem guia e sem tributos, ela é ZERO. O mock
      // "resolvia" sozinho o defeito que fez a SINTROPIA nº 1 nascer com `valorParcelaReferencia = 0`,
      // e por isso ele nunca apareceu offline. Agora o wizard envia `header.valorParcela` (o valor
      // CHEIO da prestação) e os dois lados leem o mesmo campo.
      const valorParcela = Number(header.valorParcela) > 0 ? Math.round(Number(header.valorParcela) * 100) / 100 : 0;
      // ⚠ O PRINCIPAL POR PRESTAÇÃO É OUTRA COISA — sai de `principalTotal / numParcelas`, e é
      // `null` quando não se sabe (`principalPorParcelaDoContrato`, no backend).
      const principalTotalMock = Number(header.valorPrincipal) || 0;
      const principalPorParcela = !cronogramaParcelas && principalTotalMock > 0 && total >= 1
        ? Math.round((principalTotalMock / total) * 100) / 100
        : null;
      const principalPagoMock = principalPorParcela != null
        ? Math.round(jaPagas * principalPorParcela * 100) / 100
        : null;
      const novo = {
        id: `novo-${companyId}-${numero}`,
        label: `PARCELAMENTO ${header.tipo}${numero ? ` Nº ${numero}` : ""}`,
        tipo: header.tipo,
        numeroParcelamento: numero,
        status: "ATIVO",
        numParcelas: total,
        principalTotal: Number(header.valorPrincipal) || 0,
        jurosTotal: Number(header.valorJuros) || 0,
        valorMulta: Number(header.valorMulta) || 0,
        totalValue: Number(header.valorTotal) || Number(header.valorPrincipal) || 0,
        principalPerParcela: valorParcela,
        valorParcelaReferencia: valorParcela,
        cronogramaParcelas,
        numEntradas: cronogramaParcelas?.filter(p => p.tipo === 'ENTRADA').length || 0,
        formaPagamento: header.formaPagamento || null,
        diaPagamento: diaVenc,
        saldoConsolidado: header.saldoConsolidado ?? null,
        observacoes: header.descricao || null,
        parcelasPagas: jaPagas,
        parcelasTotal: total,
        // Prestação sem guia e sem baixa não tem evidência nenhuma — e isso NÃO é inadimplência.
        parcelasSemEvidencia: total - jaPagas,
        // ⚠ OS QUATRO NÚMEROS DERIVADOS, com os mesmos nomes e a mesma NULABILIDADE do backend
        // (`decorateParcelamento`). `saldoRestante` SAIU: ele misturava o consolidado do acordo com
        // um "principal" que vinha de `principalPerParcela` — coluna que guarda o valor CHEIO no V2.
        principalPorParcela,
        principalPago: principalPagoMock,
        saldoContratual: principalTotalMock > 0 && principalPagoMock != null
          ? Math.max(0, Math.round((principalTotalMock - principalPagoMock) * 100) / 100)
          : null,
        // O passivo do razão: a provisão da adesão credita `PARC` pela soma das linhas.
        saldoPassivo: Number(header.valorTotal) || null,
        parcelas: [],
        guides: [],
        parcelasContratadas: linhas,
        // ⚠ Sem evidência de pagamento nenhuma, o risco NÃO é avaliável — acender "rescindível" num
        // débito automático saudável seria inventar inadimplência a partir de ausência de dado.
        risco: { avaliavel: false, nivel: null, emAtraso: 0, parcelasEmAtraso: [], regra: null },
      };
      acompanhamentoMock.vincularContabilizacaoAcompanhamento(companyId, novo);
      mockParcelamentosCriados.set(novo.id, novo);
      return { ok: true, data: { parcelamentoId: novo.id, criouParcelamento: true, marcadasHistorico: jaPagas } };
    },

    /**
     * ⚠⚠ O RECIBO DA NEGOCIAÇÃO, OFFLINE — e ele traz os números do documento REAL (01/09/2026).
     *
     * Sem isto o caminho inteiro do parcelamento do Lucro Presumido (o botão, o preenchimento por
     * tributo, a divergência) só existiria em produção — a sétima vez que um mock esconderia um
     * ramo nesta base.
     *
     * ⚠ Os valores são os do recibo anexado pelo dono (SINTROPIA, 60 × 4.714,17), com **CNPJ e
     * número do parcelamento ANONIMIZADOS** — mesmo formato, dígitos fabricados, como as fixtures
     * do SITFIS. Os VALORES e os CÓDIGOS DE RECEITA não foram tocados: são estrutura, e é deles
     * que a conferência da soma depende.
     */
    async lerReciboParcelamento(companyId, file) {
      await delay(120);
      // ⚠ O nome do arquivo é a sentinela do caso de falha, como no lote de NFS-e — sem ela, o
      // ramo "este PDF não é um recibo" só existiria em produção.
      if (/#ilegivel/i.test(String(file?.name || ""))) {
        const err = new Error("Não encontramos a lista de débitos neste PDF.");
        err.status = 422;
        err.code = "recibo_sem_debitos";
        throw err;
      }
      return {
        ok: true,
        recibo: {
          numeroParcelamento: "0211.00012.0104884128.26-54",
          modalidade: "Parcelamento Simplificado",
          dataConsolidacao: "17/08/2026",
          quantidadeParcelas: 60,
          valorParcela: 4714.17,
          saldoAParcelar: 282850.29,
          consolidado: { principal: 232466.4, multa: 46493.25, juros: 3890.64, total: 282850.29 },
          debitos: [],
          porTributo: [
            { tributo: "IRPJ", codigo: "2089", principal: 135952.51, multa: 27190.5, juros: 2310.03, total: 165453.04, periodos: ["1º Trimestre/2026", "2º Trimestre/2026"] },
            { tributo: "COFINS", codigo: "2172", principal: 36425.3, multa: 7285.05, juros: 568.71, total: 44279.06, periodos: ["maio/2026", "junho/2026"] },
            { tributo: "CSLL", codigo: "2372", principal: 52196.45, multa: 10439.28, juros: 888.69, total: 63524.42, periodos: ["1º Trimestre/2026", "2º Trimestre/2026"] },
            { tributo: "PIS", codigo: "8109", principal: 7892.14, multa: 1578.42, juros: 123.21, total: 9593.77, periodos: ["maio/2026", "junho/2026"] },
          ],
          divergencias: [],
        },
      };
    },

    // ⚠ A MEMÓRIA DE CONTAS É DO ESCRITÓRIO E NASCE VAZIA numa modalidade nova. É essa distinção
    // que o passo 3 do wizard usa para abrir em modo edição na PRIMEIRA VEZ de uma modalidade —
    // um mock que sempre devolvesse contas esconderia esse caminho inteiro.
    async getContasProvisao(companyId, tipo) {
      await delay(40);
      const comMemoria = ["PARCSN", "PARCMEI"];
      if (comMemoria.includes(String(tipo || "").toUpperCase())) {
        return { ok: true, contas: { PRINCIPAL: "265", PARC: "553", JUROS: "501", CAIXA: "111" } };
      }
      return { ok: true, contas: { PRINCIPAL: "", PARC: "", JUROS: "", CAIXA: "" } };
    },

    // ⚠ CAMINHO DE FALHA ESPERADO, e é o estado REAL de produção: a flag
    // `INTEGRACAO_SERPRO_PARCELAMENTO` está DESLIGADA, então a rota responde 400 com a mensagem.
    // O mock que devolvia dados fazia o atalho do wizard parecer funcionar offline e falhar só no
    // ar — exatamente o caso que a tela precisa tratar como recusa nomeada.
    // O número `999` devolve dados, para o caminho feliz também ser exercível.
    async consultarParcelamentoSerpro(companyId, { numeroParcelamento } = {}) {
      await delay(60);
      if (String(numeroParcelamento || "").trim() === "999") {
        return { ok: true, parcelamento: { tipo: "PARCSN", numeroParcelamento: "999", valorTotal: 45600, quantidadeParcelas: 60, situacao: "EM_DIA", origem: "SERPRO" } };
      }
      const err = new Error("Integração SERPRO de parcelamento está desligada — ative após validar no sandbox para buscar por código.");
      err.error = "SERPRO_PARC_FLAG_OFF";
      throw err;
    },
    async getParcelamentoConfig(companyId, parcId) {
      await delay(40);
      return { ok: true, parcelamento: { id: parcId, configProvisao: null, configPagamento: null,
        ...estadoParcelamentoMock(companyId).configs.get(parcId) } };
    },
    async saveParcelamentoConfig(companyId, parcId, body) {
      await delay(40);
      estadoParcelamentoMock(companyId).configs.set(parcId, JSON.parse(JSON.stringify(body)));
      return { ok: true, parcelamento: { id: parcId, ...body } };
    },
    async getConferenciaParcelas(companyId) {
      await delay(40);
      return { ok: true, items: [...estadoParcelamentoMock(companyId).baixasComGuia.values()]
        .filter(b => b.estado === "PAGA_A_CONFERIR").map(b => ({ ...b })) };
    },
    async aprovarConferenciaParcelas(companyId, guideIds) {
      await delay(40);
      let aprovadas = 0;
      const estado = estadoParcelamentoMock(companyId);
      for (const id of new Set(guideIds || [])) {
        const baixa = estado.baixasComGuia.get(id);
        if (baixa?.estado !== "PAGA_A_CONFERIR") continue;
        baixa.estado = "CONFIRMADA";
        aprovadas += 1;
      }
      return { ok: true, aprovadas };
    },
    async rescindirParcelamento(companyId, parcId) {
      await delay(80);
      const estado = estadoParcelamentoMock(companyId);
      estado.rescindidos.add(parcId);
      estado.mockRescisoesDesfeitas.delete(parcId);
      return { ok: true };
    },

    // ── OS ATOS DO CONTRATO ─────────────────────────────────────────────────────────────────────
    //
    // ⚠ O PREVIEW É A METADE QUE IMPORTA, e por isso o mock o monta de verdade a partir do contrato
    // (prestações, guias, quitadas), em vez de devolver uma fixture congelada: é ele que a tela
    // mostra antes do clique, e um mock que devolvesse números redondos esconderia exatamente o que
    // esta fase existe para provar — que a confirmação repete os DADOS, não um "tem certeza?".
    //
    // ⚠ O MOCK TAMBÉM CONHECE OS CAMINHOS DE RECUSA (mês fechado e motivo curto). Mock que só sabe o
    // caminho feliz deixa a recusa aparecer pela primeira vez em produção.
    async previewExclusaoParcelamento(companyId, parcId) {
      await delay(60);
      return construirPreviewExclusaoMock(companyId, parcId);
    },

    async excluirParcelamento(companyId, parcId, { motivo, totalConferido } = {}) {
      const { mockParcelamentosCriados, mockParcelamentosExcluidos } = estadoParcelamentoMock(companyId);
      await delay(120);
      if (String(motivo || "").trim().length < 5) {
        throw mockRecusa("MOTIVO_OBRIGATORIO", "Informe o motivo (mínimo 5 caracteres).");
      }
      const preview = construirPreviewExclusaoMock(companyId, parcId);
      // ⚠ A CONFERÊNCIA DO TOTAL É REAL NO MOCK, pelo mesmo motivo da baixa manual: ela é a guarda
      // que impede excluir algo diferente do que foi confirmado, e um mock permissivo deixaria a
      // divergência aparecer só em produção.
      if (totalConferido != null && Math.abs(Number(totalConferido) - preview.totalDesfeito) > 0.01) {
        throw mockRecusa("CONFERENCIA_DIVERGENTE", "O contrato mudou desde que a tela abriu — confira de novo.");
      }
      mockParcelamentosExcluidos.add(parcId);
      mockParcelamentosCriados.delete(parcId);
      return {
        ok: true, atoId: `mock-ato-${parcId}`, modo: preview.modo,
        cabecalhoRemovido: preview.cabecalhoRemovido,
        prestacoesRemovidas: preview.prestacoes.total,
        guiasDesvinculadas: preview.guias.total,
        lancamentosApagados: preview.lancamentos.apagados,
        lancamentosPreservados: preview.lancamentos.preservados,
        totalDesfeito: preview.totalDesfeito,
      };
    },

    async previewDesfazerRescisao(companyId, parcId) {

      await delay(60);
      const parc = contratosParcelamentoMock(companyId)
        .find((p) => p.id === parcId);
      if (!parc) throw mockRecusa("parcelamento_nao_encontrado", "Parcelamento não encontrado.");
      const bloqueios = parc.status === "RESCINDIDO" ? [] : [{
        code: "PARCELAMENTO_NAO_RESCINDIDO",
        message: `Este parcelamento está ${parc.status} — não há rescisão a desfazer.`,
      }];
      const fimDeHoje = new Date();
      fimDeHoje.setHours(23, 59, 59, 999);
      const voltamParaFila = (parc.parcelasContratadas || []).filter((c) => !c.guia && !c.origemBaixa
        && c.vencimento && new Date(c.vencimento).getTime() <= fimDeHoje.getTime()).length;
      return {
        parcelamento: {
          id: parc.id, label: parc.label, tipo: parc.tipo,
          numeroParcelamento: parc.numeroParcelamento, status: parc.status, numParcelas: parc.numParcelas,
        },
        modo: "DELECAO",
        competenciaContraLancamento: null,
        competenciasFechadas: [],
        // ⚠ ZERO LANÇAMENTO É O CASO REAL: os dois contratos rescindidos de produção são cascas
        // vazias — a rescisão não gerou lançamento nenhum porque não havia provisão a estornar.
        lancamentos: { total: 0, preservados: 0, lista: [] },
        totalDesfeito: 0,
        prestacoes: {
          total: (parc.parcelasContratadas || []).length,
          quitadas: 0,
          semEvidencia: parc.parcelasSemEvidencia ?? 0,
          voltamParaFila,
        },
        riscoAoReativar: { avaliavel: true, nivel: "rescindivel", emAtraso: voltamParaFila },
        motivoObrigatorio: true,
        bloqueios,
      };
    },

    async desfazerRescisaoParcelamento(companyId, parcId, { motivo } = {}) {
      const { mockRescisoesDesfeitas } = estadoParcelamentoMock(companyId);
      await delay(120);
      if (String(motivo || "").trim().length < 5) {
        throw mockRecusa("MOTIVO_OBRIGATORIO", "Informe o motivo (mínimo 5 caracteres).");
      }
      estadoParcelamentoMock(companyId).rescindidos.delete(parcId);
      mockRescisoesDesfeitas.add(parcId);
      return { ok: true, atoId: `mock-ato-${parcId}`, status: "ATIVO", modo: "DELECAO" };
    },
    async vincularEntryParcelamento() { await delay(40); return { ok: true }; },

    // ── Onboarding (funil pré-cadastro) ─────────────────────────────────
    async getOnboardingComercial(id) {
      const o = mockOnboardings.get(id); if (!o) throw new Error("Ficha não encontrada.");
      return { ok: true, faseComercial: o.faseComercial || "LEAD", proposta: o.proposta || null, analises: o.analises || [], eventos: o.eventos || [], links: [...mockLinksComerciais.values()].filter(l=>l.onboardingId===id).map(link => { const publico = { ...link }; delete publico.token; return publico; }) };
    },
    async salvarOnboardingComercial(id, patch) {
      const o=mockOnboardings.get(id);if(!o||o.status==="CONVERTIDO")throw new Error("Ficha indisponível para edição.");
      Object.assign(o,patch);o.eventos=[...(o.eventos||[]),{id:crypto.randomUUID(),tipo:"ATENDIMENTO_ATUALIZADO",createdAt:new Date().toISOString()}];persistirOnboardingsMock();return {ok:true};
    },
    async criarAnaliseOnboarding(id,{tipo}) {
      const o=mockOnboardings.get(id);if(!o)throw new Error("Ficha não encontrada.");
      const analise={id:crypto.randomUUID(),tipo,status:tipo==="SITFIS"?"BLOQUEADA":"CONCLUIDA",cnpj:o.cnpj,createdAt:new Date().toISOString(),resultado:{fonte:"Demonstração",mensagem:tipo==="SITFIS"?"Demonstração: configure procuração no serviço real. Nenhuma consulta fiscal foi executada.":"Dados simulados; nenhuma consulta externa foi executada."}};
      o.analises=[analise,...(o.analises||[])];persistirOnboardingsMock();return {ok:true,analise};
    },
    async criarLinkOnboarding(id,{diasValidade=7}={}) {
      if(!mockOnboardings.has(id))throw new Error("Ficha não encontrada.");
      const token=crypto.randomUUID()+crypto.randomUUID(),link={id:crypto.randomUUID(),onboardingId:id,expiresAt:new Date(Date.now()+diasValidade*86400000).toISOString(),revokedAt:null,submittedAt:null,versao:0};
      mockLinksComerciais.set(token,{...link,token});return {ok:true,link,token};
    },
    async revogarLinkOnboarding(id,linkId){const l=[...mockLinksComerciais.values()].find(l=>l.id===linkId&&l.onboardingId===id);if(!l)throw new Error("Link não encontrado.");l.revokedAt=new Date().toISOString();return {ok:true};},
    async consultarFormularioOnboarding(token){const l=mockLinksComerciais.get(token);if(!l||l.revokedAt||new Date(l.expiresAt)<new Date())throw new Error("Link expirado ou revogado.");if(l.submittedAt)return {ok:true,enviado:true};const o=mockOnboardings.get(l.onboardingId);return {ok:true,onboarding:{origem:o.origem,dados:o.dados,ultimoPasso:o.ultimoPasso,status:o.status,versao:l.versao}};},
    async salvarFormularioOnboarding(token,patch){const l=mockLinksComerciais.get(token);if(!l||l.revokedAt||new Date(l.expiresAt)<new Date())throw new Error("Link expirado ou revogado.");if(l.submittedAt)return {ok:true,enviado:true};if(patch.versao!==l.versao)throw new Error("O formulário foi alterado em outra janela. Reabra o link antes de salvar.");const o=mockOnboardings.get(l.onboardingId);const validacao=validarDadosOnboarding(o.origem,combinarColetaPublica(o.origem,o.dados,patch.dados),{coleta:true,finalizar:patch.finalizar===true&&o.status==="RASCUNHO"});if(!validacao.ok)throw Object.assign(new Error(Object.values(validacao.erros)[0]),{status:400,erros:validacao.erros});o.dados=preservarDadosPersistidos(o.origem,o.dados,validacao.dados);o.ultimoPasso=patch.ultimoPasso;o.origemPreenchimento="CLIENTE";l.versao++;if(patch.finalizar){l.submittedAt=new Date().toISOString();o.status="RECEBIDO";}persistirOnboardingsMock();return {ok:true,onboarding:{origem:o.origem,dados:o.dados,ultimoPasso:o.ultimoPasso,status:o.status,versao:l.versao}};},
    async criarDemandaOnboarding(id, { origem, versao, chaveSolicitacao }) {
      const anterior = mockOnboardings.get(id);
      if (!anterior) throw new Error("Atendimento não encontrado.");
      if (versao != null && versao !== (anterior.versao || 0)) throw new Error("A ficha foi atualizada. Reabra antes de continuar.");
      const repetida = [...mockOnboardings.values()].find(o => chaveSolicitacao && o.demandaOrigemId === id && o.chaveSolicitacao === chaveSolicitacao);
      if (repetida) return { ok: true, onboarding: await comProjecaoComercial({ ...repetida, etapas: mockEtapasDe(repetida.id) }) };
      const dados = Object.fromEntries(["responsavelNome", "responsavelEmail", "responsavelTelefone"].map(k => [k, anterior.dados?.[k] || anterior[k] || ""]));
      const registro = { id: `mock-onb-${++mockOnboardingSeq}`, origem, status: "RASCUNHO", dados, ...dados,
        versao: 0, origemPreenchimento: "ESCRITORIO", cnpj: null, razaoSocial: null, portalClientId: null,
        ultimoPasso: "identificacao", demandaOrigemId: id, chaveSolicitacao,
        demandasRelacionadas: [{ id, origem: anterior.origem, anterior: true }],
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      anterior.demandasRelacionadas = [...(anterior.demandasRelacionadas || []), { id: registro.id, origem, anterior: false }];
      mockOnboardings.set(registro.id, registro);
      mockOnboardingEtapas.set(registro.id, []);
      persistirOnboardingsMock();
      return { ok: true, onboarding: await comProjecaoComercial({ ...registro, etapas: [] }) };
    },
    async criarOnboarding(origem) {
      await delay(180);
      const registro = {
        id: `mock-onb-${++mockOnboardingSeq}`,
        versao: 0,
        origem: String(origem || "").toUpperCase(),
        status: "RASCUNHO",
        origemPreenchimento: "ESCRITORIO",
        cnpj: null, razaoSocial: null,
        responsavelNome: null, responsavelEmail: null, responsavelTelefone: null,
        emailJaCadastrado: false,
        dados: String(origem).toUpperCase() === 'PESSOA_FISICA' ? {} : { cartoesPessoas: 2 },
        ultimoPasso: null, enviadoEm: null, portalClientId: null,
        convertidoEm: null, desistiuEm: null, motivoDesistencia: null,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      };
      mockOnboardings.set(registro.id, registro);
      mockOnboardingEtapas.set(registro.id, []);
      persistirOnboardingsMock();
      return { ok: true, onboarding: await comProjecaoComercial({ ...registro, etapas: [] }) };
    },

    async listarOnboardings({ origem, status, q, incluirRascunhos } = {}) {
      await delay(120);
      const busca = String(q || "").trim().toLowerCase();
      const digitos = busca.replace(/\D+/g, "");
      const itens = [...mockOnboardings.values()]
        .filter((o) => (origem ? o.origem === origem : true))
        .filter((o) => (status ? o.status === status : (incluirRascunhos ? true : o.status !== "RASCUNHO")))
        .filter((o) => {
          if (!busca) return true;
          const alvo = [o.razaoSocial, o.responsavelNome, o.responsavelEmail].filter(Boolean).join(" ").toLowerCase();
          return alvo.includes(busca) || (digitos.length >= 3 && String(o.cnpj || "").includes(digitos));
        })
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
        .map((o) => {
          const etapas = mockEtapasDe(o.id);
          return { ...o, progresso: { total: etapas.length, concluidas: etapas.filter((e) => e.concluidaEm).length } };
        });
      return { ok: true, itens: await Promise.all(itens.map(comProjecaoComercial)) };
    },

    async getOnboarding(id) {
      await delay(120);
      const registro = mockOnboardingComEtapas(id);
      if (!registro) {
        const err = new Error("Onboarding não encontrado.");
        err.code = "onboarding_nao_encontrado";
        err.status = 404;
        throw err;
      }
      return { ok: true, onboarding: await comProjecaoComercial(registro) };
    },

    async salvarOnboarding(id, patch = {}) {
      await delay(180);
      const atual = mockOnboardings.get(id);
      if (!atual) throw Object.assign(new Error("Onboarding não encontrado."), { code: "onboarding_nao_encontrado", status: 404 });
      // ⚠ Convertido é SOMENTE LEITURA — o mock repete a trava do servidor, senão o único caminho
      // que a exercita fica offline.
      if (atual.status === "CONVERTIDO") {
        throw Object.assign(new Error("Este onboarding já virou empresa."), { code: "onboarding_convertido", status: 409 });
      }

      // Mesmo CAS da API real: ausência/tipo incorreto/revisão antiga não grava nem avança a ficha.
      if (!Number.isInteger(atual.versao) || !Number.isInteger(patch.versao) || patch.versao !== atual.versao) {
        throw Object.assign(new Error("A ficha mudou. Recarregue antes de salvar para preservar o atendimento."), { code: "formulario_alterado", status: 409 });
      }
      const validacao = validarDadosOnboarding(patch.origem || atual.origem,
        patch.origem && patch.origem !== atual.origem ? {} : patch.dados === undefined ? atual.dados : combinarFichaInterna(atual.dados, patch.dados),
        { coleta: true, finalizar: patch.finalizar === true && atual.status === 'RASCUNHO' });
      if (!validacao.ok) throw Object.assign(new Error(Object.values(validacao.erros)[0]), { code: 'dados_invalidos', status: 400, erros: validacao.erros });

      // ⚠ TROCAR DE ORIGEM ZERA `dados`, e o mock faz isso DE VERDADE. Se só o servidor zerasse, o
      // modo mock deixaria o rascunho antigo sobreviver e a regressão só apareceria em produção.
      if (patch.origem && patch.origem !== atual.origem) {
        atual.origem = patch.origem;
        atual.dados = {};
        atual.ultimoPasso = null;
        Object.assign(atual, mockColunasDoOnboarding({}));
      } else if (patch.dados !== undefined) {
        atual.dados = preservarDadosPersistidos(atual.origem, atual.dados, validacao.dados);
        Object.assign(atual, mockColunasDoOnboarding(atual.dados));
      }

      if (patch.ultimoPasso !== undefined && !patch.origem) {
        atual.ultimoPasso = patch.ultimoPasso || null;
      }

      if (patch.finalizar === true) {
        if (atual.status === "RASCUNHO") {
          atual.status = "RECEBIDO";
          atual.enviadoEm = new Date().toISOString();
        }
        mockMaterializarEtapas(atual.id, atual.origem);
      }

      atual.versao += 1;
      atual.updatedAt = new Date().toISOString();
      mockOnboardings.set(atual.id, atual);
      persistirOnboardingsMock();
      return { ok: true, onboarding: await comProjecaoComercial(mockOnboardingComEtapas(atual.id)) };
    },

    async salvarEtapaOnboarding(id, etapaId, patch = {}) {
      await delay(180);
      const registro = mockOnboardings.get(id);
      const etapas = mockOnboardingEtapas.get(id) || [];
      const etapa = etapas.find((e) => e.id === etapaId);
      if (!registro || !etapa) throw Object.assign(new Error("Etapa não encontrada."), { code: "etapa_nao_encontrada", status: 404 });
      if (patch.concluida !== undefined) {
        etapa.concluidaEm = patch.concluida ? new Date().toISOString() : null;
        etapa.concluidaPorId = patch.concluida ? "mock-user" : null;
      }
      if (patch.observacao !== undefined) etapa.observacao = patch.observacao || null;
      // A primeira etapa concluída promove sozinha.
      if (patch.concluida === true && registro.status === "RECEBIDO") registro.status = "EM_TRILHA";
      registro.updatedAt = new Date().toISOString();
      persistirOnboardingsMock();
      return { ok: true, etapa, onboarding: await comProjecaoComercial(mockOnboardingComEtapas(id)) };
    },

    async converterOnboarding(id, payload = {}) {
      await delay(180);
      const registro = mockOnboardings.get(id);
      if (!registro) throw Object.assign(new Error("Onboarding não encontrado."), { code: "onboarding_nao_encontrado", status: 404 });
      if (registro.status === "CONVERTIDO") {
        throw Object.assign(new Error("Este onboarding já foi convertido."), { code: "onboarding_convertido", status: 409 });
      }
      if (registro.origem === 'PESSOA_FISICA' || ['DESISTIU', 'CONCLUIDO_AVULSO'].includes(registro.status)) throw Object.assign(new Error('Esta solicitação não permite entrada na carteira.'), { code: 'conversao_indisponivel', status: 409 });
      const versao = registro.versao || 0;
      const estado = await comercialMock.comercial(`/onboardings/${id}`);
      if ((registro.versao || 0) !== versao || registro.status === 'CONVERTIDO') throw Object.assign(new Error('A ficha mudou. Atualize antes de converter.'), { code: 'formulario_alterado', status: 409 });
      const contratacao = estado.jornada.projecao.contratacao;
      if (payload.contratacaoExterna !== undefined) {
        const invalida = validarContratacaoExterna(payload.contratacaoExterna, versao);
        if (!contratacao.excecaoAplicavel || invalida) throw Object.assign(new Error(invalida || 'A exceção não substitui a contratação interna.'), { code: 'contratacao_externa_invalida', status: 409 });
      } else if (!contratacao.carteiraPermitida) throw Object.assign(new Error('Confira a contratação e o pagamento deste contrato.'), { code: 'contratacao_necessaria', status: 409 });
      const portalClientId = payload.vincularPortalClientId || `mock-portal-${++mockOnboardingSeq}`;
      registro.versao = versao + 1;
      registro.marcosComerciais = [...(registro.marcosComerciais || []), { tipo: 'CONVERTIDO', createdAt: new Date().toISOString(), dados: { contratacao: payload.contratacaoExterna ? { origem: 'EXTERNA', justificativa: payload.contratacaoExterna.justificativa.trim(), evidencia: payload.contratacaoExterna.evidencia.trim(), atorId: 'contador-demonstracao', registradaEm: new Date().toISOString(), onboardingId: id, portalClientId, versao } : { origem: 'INTERNA', propostaId: contratacao.propostaId, contratoId: contratacao.contratoId } } }];
      registro.portalClientId = portalClientId;
      registro.status = "CONVERTIDO";
      registro.convertidoEm = new Date().toISOString();
      persistirOnboardingsMock();
      registro.updatedAt = new Date().toISOString();
      return {
        ok: true,
        vinculado: Boolean(payload.vincularPortalClientId),
        portalClientId,
        regrasAplicadas: { regrasAvaliadas: 0, obrigacoesCriadas: 0 },
        onboarding: await comProjecaoComercial(mockOnboardingComEtapas(id)),
      };
    },

    async getElegibilidadeDescarteOnboarding(id) {
      const r = mockOnboardings.get(id);
      if (!r) throw Object.assign(new Error("Onboarding não encontrado."), { status: 404 });
      const impedimentos = [];
      if (r.status !== "RASCUNHO") impedimentos.push("A ficha não está em rascunho");
      if (r.portalClientId || r.convertidoEm) impedimentos.push("Empresa vinculada");
      if (r.proposta || r.enviadoEm || r.origemPreenchimento === "CLIENTE") impedimentos.push("Proposta ou preenchimento recebido");
      if (r.desistiuEm || (r.faseComercial && r.faseComercial !== "LEAD") || Object.keys(r.fontesDados || {}).length) impedimentos.push("Marcos ou origem dos dados registrados");
      if (r.demandaOrigemId || r.demandasRelacionadas?.length || [...mockOnboardings.values()].some(o => o.demandaOrigemId === id)) impedimentos.push("Demandas vinculadas");
      if (r.conversaId || r.conversaComercialId || r.atendimentoLeadId || r.atendimentosLead?.length) impedimentos.push("Conversa vinculada");
      if (r.eventos?.length || r.marcosComerciais?.length || r.diagnosticoDemonstracao || r.apresentacaoDemonstracao || r.analises?.length || r.trabalhosFiscais?.length) impedimentos.push("Histórico do atendimento");
      if (mockEtapasDe(id).length) impedimentos.push("Etapas de implantação");
      if ([...mockLinksComerciais.values()].some(l => l.onboardingId === id)) impedimentos.push("Link de preenchimento");
      for (const [chave, mapa] of Object.entries(mockContratacao)) {
        if (mapa.has(id) || [...mapa.values()].some(v => v.onboardingId === id)) impedimentos.push(`Vínculo comercial: ${chave}`);
      }
      return { ok: true, elegibilidade: { id, versao: r.versao || 0, status: r.status, podeExcluir: !impedimentos.length,
        podeEncerrar: !["CONVERTIDO", "CONCLUIDO_AVULSO", "DESISTIU"].includes(r.status), impedimentos } };
    },

    async desistirOnboarding(id, motivo, versao) {
      await delay(180);
      const registro = mockOnboardings.get(id);
      if (!registro) throw Object.assign(new Error("Onboarding não encontrado."), { code: "onboarding_nao_encontrado", status: 404 });
      if (["CONVERTIDO", "CONCLUIDO_AVULSO"].includes(registro.status)) throw Object.assign(new Error("Ficha encerrada."), { status: 409 });
      if (registro.status === "DESISTIU") return { ok: true, onboarding: await comProjecaoComercial(mockOnboardingComEtapas(id)) };
      if (!Number.isInteger(versao) || versao !== (registro.versao || 0)) throw Object.assign(new Error("A ficha mudou. Confira novamente."), { code: "formulario_alterado", status: 409 });
      const statusAnterior = registro.status;
      registro.versao = versao + 1;
      registro.status = "DESISTIU";
      registro.desistiuEm = new Date().toISOString();
      registro.motivoDesistencia = motivo || null;
      registro.updatedAt = new Date().toISOString();
      registro.eventos = [...(registro.eventos || []), { id: crypto.randomUUID(), tipo: "DESISTIU", dados: { motivo: motivo || null, statusAnterior }, createdAt: registro.updatedAt }];
      persistirOnboardingsMock();
      return { ok: true, onboarding: await comProjecaoComercial(mockOnboardingComEtapas(id)) };
    },

    async retomarAtendimentoOnboarding(id, motivo, versao) {
      const r = mockOnboardings.get(id);
      if (!r) throw Object.assign(new Error("Onboarding não encontrado."), { status: 404 });
      if (typeof motivo !== 'string' || !motivo.trim() || motivo.trim().length > 500) throw new Error("Informe o motivo da retomada.");
      const ultimo = [...(r.eventos || [])].reverse().find(e => e.tipo === 'ATENDIMENTO_RETOMADO');
      if (ultimo?.dados.versaoAnterior === versao && r.versao === versao + 1 && ultimo.dados.motivo === motivo.trim() && r.status === ultimo.dados.statusRestaurado) return { ok: true, onboarding: await comProjecaoComercial(mockOnboardingComEtapas(id)) };
      if (!Number.isInteger(versao) || versao !== r.versao || r.status !== 'DESISTIU' || r.portalClientId) throw Object.assign(new Error("A ficha mudou. Confira novamente."), { status: 409 });
      const auditado = [...(r.eventos || [])].reverse().find(e => e.tipo === 'DESISTIU')?.dados.statusAnterior;
      const anterior = ['RASCUNHO', 'RECEBIDO', 'EM_TRILHA'].includes(auditado) ? auditado : r.enviadoEm ? 'RECEBIDO' : 'RASCUNHO';
      r.eventos ||= [];
      for (const link of mockLinksComerciais.values()) if (link.onboardingId === id && !link.revokedAt) link.revokedAt = new Date().toISOString();
      r.eventos.push({ id: crypto.randomUUID(), tipo: 'ATENDIMENTO_RETOMADO', createdAt: new Date().toISOString(), dados: { motivo: motivo.trim(), versaoAnterior: versao, statusRestaurado: anterior, desistenciaAnterior: { motivo: r.motivoDesistencia, em: r.desistiuEm } } });
      Object.assign(r, { status: anterior, versao: versao + 1, desistiuEm: null, motivoDesistencia: null, updatedAt: new Date().toISOString() });
      persistirOnboardingsMock();
      return { ok: true, onboarding: await comProjecaoComercial(mockOnboardingComEtapas(id)) };
    },

    async descartarOnboarding(id, versao) {
      await delay(180);
      const registro = mockOnboardings.get(id);
      if (!registro) throw Object.assign(new Error("Onboarding não encontrado."), { status: 404 });
      if (registro && registro.status !== "RASCUNHO") {
        throw Object.assign(new Error("Só um rascunho pode ser descartado."), {
          code: "somente_rascunho_pode_ser_descartado", status: 409,
        });
      }
      if (!Number.isInteger(versao) || versao !== (registro.versao || 0)) throw Object.assign(new Error("A ficha mudou. Confira novamente."), { code: "formulario_alterado", status: 409 });
      const { elegibilidade } = await this.getElegibilidadeDescarteOnboarding(id);
      if (!elegibilidade.podeExcluir) throw Object.assign(new Error("Há histórico ou vínculos. Encerre como desistência."), { code: "atendimento_tem_historico", status: 409 });
      mockOnboardings.delete(id);
      mockOnboardingEtapas.delete(id);
      persistirOnboardingsMock();
      return { ok: true };
    },

    // ── O PORTÃO DA EMISSÃO PELO CLIENTE (18/08/2026) ───────────────────
    //
    // ⚠ Estado de VERDADE no mock, não retorno fixo: ligar e desligar é justamente a regra que só
    // dá para conferir mexendo, e um stub `{ ok: true }` faria o controle parecer funcionar sem
    // mudar nada na tela — o mock inerte que já escondeu bug duas vezes neste projeto.
    async setEmissaoClienteNfse(companyId, liberada) {
      await delay(120);
      // Mesma recusa do real: `Boolean("false")` é `true`, e ato de consequência não aceita
      // booleano de mentira.
      if (typeof liberada !== "boolean") {
        throw Object.assign(new Error("O campo `liberada` deve ser booleano."), {
          code: "liberada_invalida", status: 400,
        });
      }
      const index = mockCompanies.findIndex((item) => item.companyId === companyId);
      if (index < 0) {
        throw Object.assign(new Error("Empresa não encontrada."), {
          code: "portal_company_not_found", status: 404,
        });
      }
      // Revogar volta `Em`/`Por` a NULO — as duas respondem "quem autorizou", não "quem mexeu por
      // último". Igual ao real.
      const emissaoCliente = liberada
        ? {
            liberada: true,
            liberadaEm: new Date().toISOString(),
            liberadaPor: "mock-user-contador",
            liberadaPorNome: "Contador do escritório",
          }
        : { liberada: false, liberadaEm: null, liberadaPor: null, liberadaPorNome: null };
      mockCompanies[index] = { ...mockCompanies[index], emissaoCliente };
      return { ok: true, emissaoCliente };
    },

    // ── O SALVAR PRÓPRIO DA ABA DE EMISSÃO (dono, 19/08/2026) ─────────────────────────────────
    //
    // ⚠ MESMO CONTRATO DO REAL, inclusive nas recusas — é o que mantém o mock útil: a aba salva
    // SÓ os sete campos dela, campo ausente NÃO É TOCADO e campo vazio APAGA. Sem a recusa de
    // campo estranho aqui, o mock aceitaria em silêncio um `telefone` que o real devolve 400, e o
    // caminho offline "ensinaria" um comportamento que não existe.
    async updateEmissaoNfse(companyId, campos) {
      await delay(140);
      const corpo = campos && typeof campos === "object" ? campos : {};
      const aceitos = [
        "codigoServicoNacional", "codigosServicoNacional", "codigoServicoMunicipal", "rpsSerie",
        "pTotTribFed", "pTotTribEst", "pTotTribMun",
        "beneficioMunicipalNumero", "beneficioMunicipalTipoReducao", "beneficioMunicipalPRedBC",
      ];
      const intrusos = Object.keys(corpo).filter((k) => !aceitos.includes(k));
      if (intrusos.length) {
        throw Object.assign(new Error(`Esta rota salva apenas a configuração de emissão de NFS-e. Recebeu também: ${intrusos.join(", ")}.`), {
          code: "campos_nao_aceitos", status: 400,
        });
      }
      if (!aceitos.some((c) => Object.prototype.hasOwnProperty.call(corpo, c))) {
        throw Object.assign(new Error("Nenhum campo de configuração de emissão veio no corpo."), {
          code: "nenhum_campo_de_emissao", status: 400,
        });
      }
      const index = mockCompanies.findIndex((item) => item.companyId === companyId);
      if (index < 0) {
        throw Object.assign(new Error("Empresa não encontrada."), {
          code: "portal_company_not_found", status: 404,
        });
      }
      const atuais = mockCompanies[index].legacyCompany || {};
      // ⚠ A MESMA função que o `updateCompany` do mock usa. Ela já trata as três respostas
      // (ausente = não mexer, vazio = apagar, válido = gravar normalizado) e recusa com os MESMOS
      // códigos de erro do backend — uma segunda normalização aqui divergiria da primeira.
      let normalizados;
      try {
        normalizados = normalizarCamposEmissaoNfseMock(corpo, atuais);
      } catch (err) {
        throw Object.assign(new Error(err.message), { code: err.message, status: 400 });
      }
      mockCompanies[index] = {
        ...mockCompanies[index],
        legacyCompany: { ...atuais, ...normalizados },
      };
      return { ok: true, emissaoNfse: normalizados };
    },

    // ── Q11.1: stubs Suspender/Reativar/Excluir ─────────────────────────
    async suspendCompany() { await delay(80); return { ok: true }; },
    async resumeCompany() { await delay(80); return { ok: true }; },
    async deleteCompany() { await delay(80); return { ok: true }; },
    ...mockRelatorios,
    ...operationsDesignMock(mockGuidesByCompany),
  }, (id, comp) => ({ entries: (mockEntriesByCompany.get(id) || []).filter(e => e.competencia === comp), fechadoEm: getCircularRecord(id, comp)?.fechadoContabilEm || null, numeroDeclaracaoRfb: getCircularRecord(id, comp)?.pgdasNumeroDeclaracao || null })),id=>mockEntriesByCompany.get(id) || []);
}
