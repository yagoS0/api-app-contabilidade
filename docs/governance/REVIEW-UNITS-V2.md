# Revisões incrementais v2

Candidata técnica, ainda não adotada. Impacto apenas na governança. Produto e journals históricos preservados. Autorização: ordem definitiva de 15/12/2026 e seção 39 canônica.

## Catálogo

O catálogo vigente é `catalog335-v2-final.json`, candidato 0257c5b e base 181ce1e: 72 obrigações, 16 contratos com subcontratos, interfaces, recortes cumulativos, consumidores e dependências; 24 unidades. Drafts anteriores não são adotáveis.

Transversais recebem conclusões autenticadas dos domínios e examinam suas fronteiras pertinentes. Recortes são índices, não limites à investigação. Inconclusão nunca vira aprovação por quantidade de testes. O plano automatizado exige revisão independente de cobertura, capacidade de leitura e não impacto. R1/R2/R3/R4 correspondem a baixo/moderado/alto/crítico; a apuração conserva R4.

Planejamento sem despacho: `review-units-plan.mjs plan <produto> <base> <indice.tsv> <recortes> <saida> <consumidores.tsv>`.

## Entrada e confiança

Entrada oficial: `node scripts/governance/review-units-cli.mjs review <SHA-runtime-revisado> <config.json> <ancora-externa>`, na árvore limpa do runtime. Chave pública fixa; chave privada correspondente protegida pelo DPAPI do coordenador. A CLI não aceita adaptadores, verificadores ou chaves arbitrárias; essas portas existem apenas na API interna para testes.

A adoção assinada vincula catálogo, runtime, âncora CI, autores, único journal e orçamento. O limite complementar aprovado é 25 reservas nesta fase e 53 acumuladas, incluindo as 28 anteriores e a primeira tentativa já reservada. Não há renovação por sessão. Runtime e governança confiável da CI são identidades distintas. Nenhum JSON assinado substitui mérito: a prova independente conserva o conteúdo observado da execução nativa, identidade, SHA, escopo, data, resultado e hash. Esse protocolo pressupõe integridade da conta e do host do coordenador.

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

## Operação pelo coordenador após parecer independente

1. Capturar o parecer nativo realmente observado em JSON protegido: `source: "collaboration"`, `reviewer` (identidade da sessão independente), `reviewedCommit` (SHA completo do runtime), `result`, `summary`, `scope` (arquivos examinados) e `executedAt`. Preservar junto a transcrição original e seu hash. Isso é observação selada pelo coordenador/host, não assinatura criptográfica emitida pela plataforma. `source=collaboration` isolado não autentica nada.
2. Preparar receipt independente com `result: "approved"` somente se esse foi o parecer, `governance`, `reviewer` e `executionProof: {path, hash}` do conteúdo observado. Selar conforme o código abaixo; não é tarefa do implementador assinar a própria aprovação.
3. Preparar adoção piloto: `state: "pilot-only"`, `governance`, `ciGovernance`, `catalog` (digest JSON do catálogo), `authors` (identidades efetivas dos autores), `journalDirectory` absoluto único, `budget: {previousConsumed:28, accumulatedMaximum:53, phaseMaximum:25}`, `independentReview:{path,hash}`, `pilotScope:"das-custody"`, `pilotUnits:["domain-das-capture-accounting","domain-das-custody-recovery"]`. `humanReviewers`, se utilizado, contém login, competences e qualificationEvidence verificável. Selar sem despachar.
4. Configuração da CLI: `governance`, `root` do produto limpo, `catalog` (caminho), `adoption` (caminho do objeto selado), `journalDirectory`, `runDir`, `authors`, `budget` idênticos à adoção; `remote:{repository,runId,trustedGovernance}` conforme CI autenticada do candidato; `maxNewCalls:2` no piloto. A âncora `initial` serve apenas para journal vazio autorizado; custodiar cada âncora emitida fora da árvore.
5. Executar a CLI review documentada. Piloto concluído não autoriza massa. Para adoção geral, examinar os dois pareceres reais e seus consumidores. Preparar prova complexa assinada com `kind:"complex-domain"`, `scope:"das-custody"`, `governance`, `reviewer`, `result:"approved"`, `anchor` do prefixo, `units` exatas e `receipts` (hashes dos receipts originais nessa ordem). Nova adoção `state:"adopted"` referencia `complexDomainProof:{path,hash}`. Preservar o mesmo journal e orçamento; utilizar a última âncora, não reiniciar em initial.

Selagem administrativa explícita, executada apenas pelo coordenador após conferir o conteúdo. O script lê a chave existente em memória e não a imprime:

```javascript
import {readFileSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createPrivateKey,createPublicKey,sign} from 'node:crypto';
const [input,output]=process.argv.slice(2);
const path='C:/Users/yagoa/Documents/Codex/altan-fase6/adendo/confirmacao-409/transicao335/assinatura.dpapi';
const command="Add-Type -AssemblyName System.Security;[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes('"+path+"'),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))";
const key=createPrivateKey({format:'der',type:'pkcs8',key:Buffer.from(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{encoding:'utf8'}).trim(),'base64')});
const expected='MCowBQYDK2VwAyEAveWj3Ph3KTm9vI/ulr1Vmhd/Dzjb2v4PQIZG9Zwjs78=';
if(createPublicKey(key).export({format:'der',type:'spki'}).toString('base64')!==expected)throw Error('Unexpected coordinator key');
const data=JSON.parse(readFileSync(input,'utf8').replace(/^\uFEFF/,''));
writeFileSync(output,JSON.stringify({data,signature:sign(null,Buffer.from(JSON.stringify(data)),key).toString('base64')},null,2),{flag:'wx'});
```

Conciliação de interrupção: a CLI aceita `reconciliations` como caminhos de observações assinadas. Cada registro exige `decision:"terminated_without_result"`, `source:"coordinator-observation"`, prefix/context da reserva, observedAt, reason e evidence `{path,hash}`. A evidência contém executionPrefix, processTerminated:true e observer; PID conhecido é conferido contra processo ainda vivo. O coordenador só sela após comprovar término real. Resultado efetivamente existente deve ser conciliado como tal, nunca descartado como interrupção. Evento `interruption-resolved` conserva a reserva consumida e permite nova tentativa dentro do teto. Sem essa prova o runner permanece bloqueado.

Revalidação entre SHAs é automática na entrada review, com adoção/catálogo atualizados e o mesmo journal: contextos antigos assinados, prova original e fingerprints são comparados; eventos `equivalence` não consomem novas reservas e conservam identidade semântica das dependências. Mudança pertinente invalida a unidade; não se reatribui aprovação incompatível.

## Estabilização complementar e conciliação de resultado concluído

A primeira tentativa real foi rejeitada com quatro P1. Seu JSON declarou quatro segmentos com IDs compostos para um único contrato; a asserção recusou a ingestão antes do receipt. A reprodução anterior está em `output/governanca2-335/repro-schema-before.log` no workspace. O bruto permanece integral, sem normalização: o teste contém cópia exata para caracterizar a incompatibilidade, não para validar mérito ou aprovar o produto.

O schema passa a enumerar os IDs exatos e exigir cardinalidade igual ao número de contratos da unidade. O prompt exige um segmento por contrato, com seus subcontratos discutidos em assessment/evidence. Não acrescentar título ao ID. Validação de execução/humana recusa duplicata, ausência, ID decorado, domínio omitido ou aprovação com segmento inconclusivo. Unidades independentes diferentes podem revisar o mesmo contrato; isso não admite duplicatas dentro da mesma resposta.

Para o resultado concluído incompatível existente, o coordenador usa **reconcile**, não review nem terminated_without_result. Pré-condição: revisão independente favorável do novo runtime. A adoção anterior continua suspensa; esse comando não a reativa e não consulta CI nem despacha revisor.

1. Preservar a adoção suspensa assinada e todos os arquivos originais da tentativa. Conferir a âncora externa vigente e a reserva no journal único. Não criar outro journal.
2. Criar observação JSON com `decision:"completed_incompatible_result"`, `source:"coordinator-observation"`, `observer`, `observedAt`, `reason`, `prefix` absoluto da tentativa, `context` exato da reserva, `governance` igual ao SHA completo do novo runtime revisado, `suspendedAdoption` igual a `digest(objetoAssinadoDaAdocaoSuspensa)` do módulo review-units.mjs. Campo `artifacts` é mapa dos sufixos `.schema.json`, `.stdout.log`, `.stderr.log`, `.result.json`, `.scope.json`, `.prompt.txt` para SHA256 dos bytes de cada arquivo prefix+suffix.
3. Selar essa observação com a chave DPAPI existente conforme procedimento anterior, somente após observar os arquivos reais. `config.governance` é o novo runtime; `config.adoption` continua apontando para a adoção suspensa anterior; `config.authors` deve coincidir com ela; `config.budget` registra 28/53/25 conforme autorização complementar. `config.reconciliations` aponta para a observação selada. Os demais caminhos conservam o journal único. Não alterar a adoção histórica para trocar seu runtime ou orçamento.
4. Executar `node scripts/governance/review-units-cli.mjs reconcile <novo-SHA-revisado> <config.json> <ancora-externa>`. A saída preserva `status:suspended`, `complete:false`, consumed e nova âncora a custodiar. O comando apenas acrescenta `completed-incompatible`: bruto, veredito, identidade e observação assinada. Não gera receipt aprovado, não devolve consumo e não altera os seis arquivos. Repetir com a nova âncora e mesma observação é idempotente.
5. O runner revalida esses arquivos a cada retomada. Mesmo candidato fica correction_required se o bruto rejeitou; qualquer aparência de aprovação com cobertura inválida fica insufficient_evidence. Depois das correções, catálogo/candidato, CI e nova adoção piloto precisam ser revisados/autenticados; preserva-se o mesmo journal e a primeira reserva consumida. Resultado compatível não é aceito por esse caminho: deve cumprir a ingestão normal. Nunca usar a conciliação de interrupção para um result.json existente.

Esta conciliação registra evidência observada sob confiança explícita no coordenador/host. Não emite assinatura do provedor nem presume que campos JSON demonstram mérito. O piloto real continua pendente e a massa continua proibida até prova real completa e adoção própria.

## Mapa reproduzível G201–G213

Comando focal: `node --test scripts/governance/review-units.test.mjs scripts/governance/review-units-run.test.mjs`.

| Aceite | Testes comportamentais |
| --- | --- |
| G201 acumulação; G202 domínio complexo completo | two independent units complete one domain; runner persists two synthetic independent executions; mass adoption requires actual pilot receipts |
| G203 contrato ausente; G204 duplicata | required contract omission; duplicate receipt; exact segment coverage |
| G205 evidência incompatível | evidence mismatch; completed stdout/result divergence; real pilot fixture |
| G206 desatualizado; G207 não autenticado | stale candidate; tampering; forged observation; author cannot review own work |
| G208 retomada | interrupted reserved execution; signed reconciliation; completed incompatible rejection; corrected candidate can resume |
| G209 preservação; G210 invalidação seletiva | inconclusive does not erase; selective input invalidation; runner reattests unchanged; semantic dependency identity |
| G211 transversal | missing specialty; transversal is required even after all domain contracts approve |
| G212 defeito; G213 cobertura incompleta | material defect blocks; incompatible apparent approval; exact segment coverage |

Fixtures exercitam o mecanismo e suas recusas. Nenhum ensaio é parecer oficial, homologação fiscal ou piloto real. Os gates anteriores permanecem obrigatórios e os testes novos continuam no governance-engine existente.

Reprovação material conciliada não é liberada por novo SHA, política ou formato. A nova adoção piloto assinada deve conter `materialCorrections:[{prefix,previousCandidate,candidate,unit,findings:[{finding,sources,explanation}]}]`, com cada finding original exato, na ordem original, explicação concreta e fontes produtivas pertinentes realmente alteradas desde o manifesto original. Testes, documentação e políticas isoladamente não bastam. Sem isso, `material_correction_required` impede despacho. O novo parecer recebe integralmente a rejeição e as correções alegadas; só sua análise independente pode aprovar. Essa indicação administrativa não constitui comprovação automática do mérito da correção.

Catálogo estabilizado: diff cumulativo 181ce1e..0257c5b recomputado, interfaces/recortes e consumidores diretos dos nove caminhos alterados atualizados; fontes financeiras e transporte explicitadas no contrato DAS. Mantém 16 contratos, 24 unidades e 72 obrigações. Campo stabilization conserva os quatro achados e hashes dos blobs. Delimitação operacional completa do piloto inclui principal/acréscimos, identidade/versão, custódia/fallback, concorrência/competência fechada e HTTP202 entre serviços. Não representa parecer favorável.

Fonte descoberta pelo parecer original fora do índice antigo pode fundamentar correção somente se citada no bruto preservado e incluída no contrato do catálogo atual autenticado. Mudança é confirmada pelo diff de blobs Git entre candidatos, sem confundir CRLF ou trocar silenciosamente fingerprints históricos. A prova antiga continua intacta e o mérito exige nova revisão.

Correspondência de fonte exige caminho completo com limites de token, ou basename sem qualificador inequívoco na união dos arquivos Git originais e catálogo atual. Separadores são normalizados. Colisão de basename, substring e caminho qualificado diferente não autorizam substituição da fonte. Impacto operacional: nenhum; endurecimento da verificação administrativa, sem aprovação automática.

Candidato consolidado3b86d6d: sucessor de0257 apenas com adaptação do dublê441 e snapshots da persistênciaCAS. Interpretação, DTO e demais efeitos comparados estruturalmente;43testes e42snapshots,30traços alterados e12intactos. Catálogo cumulativo recalculado; nenhuma aprovação global ou herança automática de gateAPI.

### Retomada autorizada em 16/12/2026

Limites internos: 13 chamadas próprias, 26 remotas na fase e 54 acumuladas; consumo preservado 12/2/30 antes da revisão independente deste incremento. O candidato de produto permanece f3f6a8a e o checkpoint anterior da governança 9a75c752 permanece no histórico.

Um result.json existente só admite conciliação de interrupção se vazio, com observação assinada de processo terminado, PID inteiro positivo já inexistente e hashes idênticos dos seis artefatos preservados (.schema.json, .stdout.log, .stderr.log, .result.json, .scope.json e .prompt.txt). O stdout deve conter thread.started, sem turn.completed e sem mensagem de agente em fase distinta de commentary. Conteúdo não vazio, conclusão registrada, processo ativo ou bytes alterados bloqueiam a retomada. Ausência de parecer não é aprovação nem reprovação técnica. A reserva anterior continua consumida; nenhum artefato é removido e o journal recebe evento autenticado de conciliação.

G208/G209: teste positivo de placeholder vazio e quatro recusas focais; teste de orçamento recusa 27/55 e aceita somente o teto autorizado26/54. O gate existente não foi reduzido. Adoção permanece suspensa até revisão independente favorável do novo runtime. Sem alterações no produto, atos fiscais, merge ou deploy. Rollback: suspender despachos e preservar journal/âncoras/artefatos, sem retorno automático ao controlador monolítico.
