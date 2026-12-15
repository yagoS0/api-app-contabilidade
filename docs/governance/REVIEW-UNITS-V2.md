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

## Operação pelo coordenador após parecer independente

1. Capturar o parecer nativo realmente observado em JSON protegido: `source: "collaboration"`, `reviewer` (identidade da sessão independente), `reviewedCommit` (SHA completo do runtime), `result`, `summary`, `scope` (arquivos examinados) e `executedAt`. Preservar junto a transcrição original e seu hash. Isso é observação selada pelo coordenador/host, não assinatura criptográfica emitida pela plataforma. `source=collaboration` isolado não autentica nada.
2. Preparar receipt independente com `result: "approved"` somente se esse foi o parecer, `governance`, `reviewer` e `executionProof: {path, hash}` do conteúdo observado. Selar conforme o código abaixo; não é tarefa do implementador assinar a própria aprovação.
3. Preparar adoção piloto: `state: "pilot-only"`, `governance`, `ciGovernance`, `catalog` (digest JSON do catálogo), `authors` (identidades efetivas dos autores), `journalDirectory` absoluto único, `budget: {previousConsumed:28, accumulatedMaximum:52, phaseMaximum:24}`, `independentReview:{path,hash}`, `pilotScope:"das-custody"`, `pilotUnits:["domain-das-capture-accounting","domain-das-custody-recovery"]`. `humanReviewers`, se utilizado, contém login, competences e qualificationEvidence verificável. Selar sem despachar.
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
