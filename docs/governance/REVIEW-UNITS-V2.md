# Revisões incrementais v2

Candidata técnica, ainda não adotada. Impacto apenas na governança; produto e journals históricos preservados. Fonte de autorização: ordem definitiva de15/12/2026 e seção39 canônica.

## Catálogo e execução

O catálogo atual é `catalog335-v2-final.json`, candidato64b66f2, base181ce1e. Conserva72obrigações em16contratos operacionais com subcontratos, interfaces, recortes cumulativos, consumidores, dependências e critérios.24unidades:12de domínio e12transversais. Cada transversal recebe conclusões autenticadas dos domínios e examina suas fronteiras pertinentes; não presume mérito por contagem de testes. Recortes são índice de leitura, não limite para examinar comportamento completo. Falta de prova ou escopo excessivo continua inconclusivo; orçamento não autoriza agrupar artificialmente nem omitir contratos. Drafts anteriores são históricos, não catálogo vigente.

O plano é gerado sem despacho por `review-units-plan.mjs plan <produto> <base> <indice.tsv> <recortes> <saida> <consumidores.tsv>`. Deve ser revisado independentemente; mapa automatizado não prova cobertura. R1/R2/R3/R4 são baixo/moderado/alto/crítico; esta apuração conservaR4.

Entrada oficial: `node scripts/governance/review-units-cli.mjs review <SHA-runtime-revisado> <config.json> <ancora-externa>` na árvore limpa do runtime. CLI fixa chave pública histórica e carrega a correspondente privada viaDPAPI do coordenador. A API interna oferece portas para ensaios sintéticos; configuraçãoCLI não aceita adaptadores,verificadores ou chaves arbitrárias. Configuração vincula produto, catálogo, diretórios, autores, evidênciasCI e orçamento à adoção assinada. Âncora deCI e SHAdo runtime são identidades distintas explicitamente vinculadas.

Journal append-only assinado, trava exclusiva, posição/encadeamento e âncora externa. Reserva antecede despacho e conta conservadoramente. Resultado deve corresponder à reserva única emunidade/contexto/base/candidato/prefixo. Interrupção sem resultado exige conciliação; não há redispatch automático. Cadaappend emite âncora para custódiaexterna. Umúnicojournal autorizado porfase; máximo24reservas e acumulado28/52, semrenovação por novasessão.

## Piloto e adoção geral

Adoção `pilot-only`, assinada após revisão independente favorável do runtime, restringe execução às duasunidades do domínio operacionalDAS/custódia definido no catálogo: captura/contabilização e custódia/recuperação. Abrange identidade,versão,isolamento,recuperação e consumidores. Não aprova todo guides. Resultado completo fica `awaiting_adoption`; fixtures nunca substituem piloto real.

A adoção `adopted` exige provaassinada do piloto: escopo/unidades exatos, hashes dosreceipts reais, âncora de prefixo íntegro do journal e contextos vigentes. Aprovações são revalidadas emfonteCLI/GitHub e contrapostas ao catálogo. O prefixo pode ser anterior à âncora atual, permitindo retomada sem apagar prova. Parecer independente do runtime conserva conteúdo da execução nativa comidentidade,SHA,escopo,data,resumo ehash; assinatura do coordenador sela a evidência observada, não produz mérito.

O coordenador custodia assinatura/evidência sob integridade da conta ehost. Perfis não são sandbox individual. Autorizações administrativas não substituem pareceres independentes nem cobertura.

## Revisão humana

Admitida viaGitHub review real, APIautenticada existente, commitcandidato exato, estadoAPPROVED, identidade verificada, qualificação registrada na adoção e independência dosautores. CorpoJSON identificaunitId,verdict,summary,findings,segments e reviewedDomains. Cada segmento contémcontract,source,consumer,evidence,assessment,verdict. Mesmos contratos e critérios dasrevisõesCLI. Resultado remoto é reconsultado nareutilização; edição/revogação incompatível bloqueia. Nenhum parecerhumano real foi produzido neste desenvolvimento.

## Retomada e invalidação

União dasunidades aprovadas não promove ausências/inconclusões. Defeito material bloqueia; falhaambiental é distinta. Fingerprints incluem arquivos,consumidores,evidências e dependências relevantes; alterações invalidam unidades pertinentes. `attestEquivalentUnit` permite atestaçãoassinada de equivalência entreSHAs somente com original autenticado, fontes/contextos idênticos e proofválido; o original permanece referenciado. Não hárelabelling silencioso nem autoconversão de inconclusivo.

Estados efetivos: planning, review, partially_reviewed, insufficient_evidence, correction_required, environment_blocked, awaiting_adoption e awaiting_homologation. Integração/publicação continuam decisões separadas do proprietário; nunca são autorizadas pelo runtime.

## Validação e reversão

Testes novos incluídos nogate governance-engine existente semremover testes anteriores. Gate ampliado passou124/124 na versão anterior ao último endurecimento; testes focais posteriores têm evidências separadas e não reatribuem automaticamente o gate aoSHAfinal. Falhas ambientaisiniciais por árvoreesparsa foram resolvidas materializando exatamente arquivosAGENTS/workflows versionados, sem alterar asserções.

DAS produto64b66f2:11testes focais com portas simuladas eledgerstub não comprovam integração financeiraPostgreSQL nem ausência global de duplicidade. Revisão contábil oficial deve conferir persistência/idempotência/isolamento e respectivas provas.

Rollback: suspenderdespachos, preservar journal/âncoras/receipts, retiraradoção e manter bloqueio até correção. Não restaurar modelo monolítico automaticamente nem apagar evidências. Merge/deploy/migrations/dados/atosfiscais reais continuam semautorização.
