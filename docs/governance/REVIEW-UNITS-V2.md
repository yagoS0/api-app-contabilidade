# Revisões incrementais v2

Candidata técnica, ainda não adotada. Impacto apenas na governança. Produto e journals históricos preservados. Autorização: ordem definitiva de 15/12/2026 e seção 39 canônica.

## Catálogo

O catálogo vigente é `catalog335-v2-final.json`, candidato 64b66f2 e base 181ce1e: 72 obrigações, 16 contratos com subcontratos, interfaces, recortes cumulativos, consumidores e dependências; 24 unidades. Drafts anteriores não são adotáveis.

Transversais recebem conclusões autenticadas dos domínios e examinam suas fronteiras pertinentes. Recortes são índices, não limites à investigação. Inconclusão nunca vira aprovação por quantidade de testes. O plano automatizado exige revisão independente de cobertura, capacidade de leitura e não impacto. R1/R2/R3/R4 correspondem a baixo/moderado/alto/crítico; a apuração conserva R4.

Planejamento sem despacho: `review-units-plan.mjs plan <produto> <base> <indice.tsv> <recortes> <saida> <consumidores.tsv>`.

## Entrada e confiança

Entrada oficial: `node scripts/governance/review-units-cli.mjs review <SHA-runtime-revisado> <config.json> <ancora-externa>`, na árvore limpa do runtime. Chave pública fixa; chave privada correspondente protegida pelo DPAPI do coordenador. A CLI não aceita adaptadores, verificadores ou chaves arbitrárias; essas portas existem apenas na API interna para testes.

A adoção assinada vincula catálogo, runtime, âncora CI, autores, único journal e orçamento. O máximo é 24 reservas nesta fase, acumulado 28/52, sem renovação por sessão. Runtime e governança confiável da CI são identidades distintas. Nenhum JSON assinado substitui mérito: a prova independente conserva o conteúdo observado da execução nativa, identidade, SHA, escopo, data, resultado e hash. Esse protocolo pressupõe integridade da conta e do host do coordenador.

Journal append-only assinado, trava exclusiva, posição, cadeia e âncora externa. Reserva antecede despacho. Resultado corresponde à reserva única em unidade/contexto/base/candidato/prefixo. Interrupção sem resultado bloqueia até conciliação; não há redispatch automático. Cada append emite sua âncora para custódia externa.

## Piloto e adoção geral

Adoção assinada `pilot-only`, após revisão independente favorável do runtime, restringe execução às duas unidades do domínio operacional DAS/custódia: captura/contabilização e custódia/recuperação. Inclui identidade, versão, isolamento e consumidores; não aprova todo guides. Conclusão fica `awaiting_adoption`. Fixtures nunca substituem piloto real.

Adoção `adopted` exige prova assinada do piloto real: escopo e unidades exatos, hashes dos receipts, âncora de prefixo íntegro e contextos vigentes. O prefixo pode preceder a âncora atual, permitindo retomada. Provas são revalidadas contra CLI/GitHub e catálogo antes da consolidação.

## Revisão humana

Admitida via review real do GitHub, API autenticada existente, commit exato, estado APPROVED, identidade, qualificação registrada na adoção e independência dos autores. Corpo JSON: unitId, verdict, summary, findings, segments e reviewedDomains. Cada segmento inclui contract, source, consumer, evidence, assessment e verdict. Aplicam-se os mesmos contratos e critérios automatizados. A revisão é reconsultada na reutilização. Nenhuma revisão humana real foi produzida neste desenvolvimento.

## Retomada e invalidação

A união das unidades preserva aprovações válidas sem promover ausências ou inconclusões. Defeito material e falha ambiental são estados distintos. Fingerprints incluem arquivos, consumidores, evidências e dependências pertinentes. `attestEquivalentUnit` exige original autenticado e aprovado, contexto/fontes equivalentes e prova válida; a nova atestação identifica o original e os dois SHAs. Não há atribuição silenciosa de evidência antiga ao candidato novo.

Estados executáveis incluem planning, review, partially_reviewed, insufficient_evidence, correction_required, environment_blocked, awaiting_adoption e awaiting_homologation. Integração e publicação permanecem decisões do proprietário, nunca autorizações do runtime.

## Validação e reversão

Testes novos integram o gate governance-engine sem remover anteriores. Resultados ficam em `.altan-governance/units-*.log`. Falhas iniciais da árvore esparsa foram corrigidas materializando exatamente AGENTS e workflows versionados, sem alterar asserções. Registrar o SHA e o log final; testes de uma versão anterior não certificam alterações posteriores.

DAS 64b66f2: os 11 testes focais usam portas simuladas e ledger stub; não comprovam integração financeira PostgreSQL nem ausência global de duplicidade. Revisão contábil oficial deve examinar persistência, idempotência, isolamento e provas próprias.

Rollback: suspender despachos, preservar journal/âncoras/receipts, retirar adoção e manter bloqueio até correção. Não voltar automaticamente ao modelo monolítico nem apagar evidências. Merge, deploy, migrations, dados e atos fiscais reais continuam sem autorização.
