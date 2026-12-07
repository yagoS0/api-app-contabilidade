// Q15.4 — RBT12 (receita bruta dos 12 meses anteriores) + receitasBrutasAnteriores.
//
// Usa evidências PGDAS armazenadas pela composição histórica comum.
// Notas parciais e cache de simulação não completam lacunas.

import { prisma } from "../../../../infrastructure/db/prisma.js";
import { consultarComposicaoRbt12 } from "../../../../composition/composicaoRbt12.js";
import { prepararConsumoRbt12 } from "../../../../modules/fiscal/domain/composicaoHistoricaRbt12.js";
import { hashCalculo } from './CalculoConfirmado.js';

// Só os casos de uso internos constroem esta projeção; nunca é lida do corpo HTTP.
export function comprovarReceitaAtual({ portalClientId, competencia, formulario, contexto, coleta = null }) {
  if (!/^[a-f0-9]{64}$/.test(contexto?.hash || '') || !Array.isArray(formulario?.atividades)) return null;
  if (coleta && (coleta.complete !== true || !coleta.checkedAt)) return null;
  const valido = v => v != null && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0;
  if (formulario.atividades.some(a => !valido(a.valorInterno) || !valido(a.valorExterno))) return null;
  const interno = formulario.atividades.reduce((s,a) => s + Math.round(Number(a.valorInterno) * 100), 0);
  const externo = formulario.atividades.reduce((s,a) => s + Math.round(Number(a.valorExterno) * 100), 0);
  if (!Number.isSafeInteger(interno + externo) || (interno + externo === 0 && formulario.semMovimento !== true)) return null;
  return { portalClientId, competencia, valorInterno: interno / 100, valorExterno: externo / 100,
    origem: coleta ? 'COLETA_ADN_CONFERIDA' : 'FORMULARIO_ATUAL', contextoHash: contexto.hash,
    revisao: hashCalculo({ formulario, contexto, coleta }) };
}

function paFromCompetencia(comp) { return String(comp || "").replace("-", ""); }
function round2(n) { return +Number(n || 0).toFixed(2); }

/** Lista os 12 PAs anteriores à competência (YYYY-MM), do mais antigo ao mais recente. */
export function pasAnteriores(competencia, n = 12) {
  const [y, m] = String(competencia).split("-").map(Number);
  const out = [];
  for (let i = n; i >= 1; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

/** Reutiliza a composição histórica; cache/simulação não comprovam receitas. */
export async function getRbt12({ portalClientId, competencia, persistir = true, db = prisma, consultar = consultarComposicaoRbt12, receitaAtual = null }) {
  const composicao = await consultar({ portalClientId, competencia }, db);
  const base = prepararConsumoRbt12(composicao, { receitaAtual });
  // Não persistir total parcial como zero. A evidência completa é revalidada a cada uso.
  if (persistir && base.rbt12 !== null) await upsertCache({ portalClientId, competencia,
    rbt12: base.rbt12, detalhePorMes: base.detalhePorMes, origem: base.origem, db });
  return { ...base, manifesto: composicao.manifesto, capturadoEm: null };
}

/**
 * Grava no cache o RBT12 oficial vindo da simulação SERPRO (fonte preferida).
 * Chamado pelo endpoint [Calcular] quando a simulação retorna rbt12/receitasBrutasAnteriores.
 */
// ⚠ SEM CHAMADORES, de propósito — e é a história inteira do desperdício.
//
// Ela existia para guardar o RBT12 "oficial" da simulação, e o `FechamentoService` a chamava atrás
// de `if (resultado.rbt12 != null)`. Só que `PgdasSimulacaoService` devolve `rbt12: null` SEMPRE —
// a RFB não retorna esse número, o que o próprio comentário de lá diz. A guarda nunca podia ser
// verdadeira: a lista aceita era calculada, devolvida pelo laço e descartada, e o [Calcular]
// redescobria tudo por tentativa e erro na chamada seguinte.
//
// Quem guarda a memória agora é `gravarPeriodosAceitos`, abaixo: só os PERÍODOS, sem mexer no
// `rbt12` nem em `origem`. Esta fica como registro do que não funcionou — se um dia a RFB passar a
// devolver RBT12, é aqui que ele entra.
export async function gravarDaSimulacao({ portalClientId, competencia, rbt12, receitasBrutasAnteriores }) {
  const detalhe = Array.isArray(receitasBrutasAnteriores) && receitasBrutasAnteriores.length
    ? receitasBrutasAnteriores.map((r) => ({
        pa: r.pa, valorInterno: round2(r.valorInterno), valorExterno: round2(r.valorExterno),
      }))
    : [];
  return upsertCache({
    portalClientId, competencia,
    rbt12: round2(rbt12),
    detalhePorMes: detalhe,
    origem: "SIMULACAO",
  });
}

/**
 * Os PAs que a RFB ACEITOU na última simulação — a memória que faltava.
 *
 * ⚠ Isto NÃO é `gravarDaSimulacao`. Aquela grava o RBT12 com `origem: "SIMULACAO"` e está atrás de
 * `if (resultado.rbt12 != null)` no `FechamentoService` — condição que nunca é verdadeira, porque a
 * RFB não devolve RBT12 (`PgdasSimulacaoService` retorna `null` sempre, com comentário explicando).
 * Ou seja: a lista aceita era calculada pelo laço, devolvida, e descartada. Toda vez.
 *
 * Aqui guardamos SÓ os períodos, sem tocar em `rbt12` nem em `origem`: o valor continua sendo nosso
 * e não pode ser promovido a "veio da simulação". Quais meses ela aceita, sim, é informação dela.
 */
export async function gravarPeriodosAceitos({ portalClientId, competencia, receitas, folhas }) {
  const paDe = (lista) => [...new Set((lista || []).map((r) => String(r?.pa ?? r)).filter(Boolean))];
  const periodosAceitos = { receitas: paDe(receitas), folhas: paDe(folhas) };
  const existing = await prisma.rbtExtratoCache.findUnique({
    where: { portalClientId_competencia: { portalClientId, competencia } },
    select: { id: true },
  });
  // Sem linha no cache não há o que anexar — o `getRbt12` cria uma no fallback local antes de
  // qualquer simulação, então na prática ela existe. Não criar aqui evita inventar um RBT12.
  if (!existing) return null;
  return prisma.rbtExtratoCache.update({
    where: { id: existing.id },
    data: { periodosAceitos, periodosAceitosEm: new Date() },
  });
}

/**
 * Lê os períodos aceitos guardados. `null` quando nunca houve simulação bem-sucedida.
 *
 * Quem usa deve tratar isto como PALPITE BOM, não como verdade: se a empresa transmitir uma
 * declaração retroativa, o conjunto de períodos "necessários" muda e a lista envelhece. Aí a RFB
 * rejeita de novo, o laço reconverge e regrava — o pior caso volta a ser o de hoje.
 */
export async function lerPeriodosAceitos({ portalClientId, competencia, db = prisma }) {
  const c = await db.rbtExtratoCache.findUnique({
    where: { portalClientId_competencia: { portalClientId, competencia } },
    select: { periodosAceitos: true, periodosAceitosEm: true },
  });
  const p = c?.periodosAceitos;
  if (!p || typeof p !== "object") return null;
  return {
    receitas: Array.isArray(p.receitas) ? p.receitas : [],
    folhas: Array.isArray(p.folhas) ? p.folhas : [],
    em: c.periodosAceitosEm || null,
  };
}

async function upsertCache({ portalClientId, competencia, rbt12, detalhePorMes, origem, db = prisma }) {
  const existing = await db.rbtExtratoCache.findUnique({
    where: { portalClientId_competencia: { portalClientId, competencia } },
  });
  if (existing && Number(existing.rbt12) === rbt12 && existing.origem === origem
    && JSON.stringify(existing.detalhePorMes) === JSON.stringify(detalhePorMes)) return existing;
  const data = { rbt12, detalhePorMes, origem, capturadoEm: new Date() };
  return existing
    ? db.rbtExtratoCache.update({ where: { id: existing.id }, data })
    : db.rbtExtratoCache.create({ data: { ...data, portalClientId, competencia } });
}
