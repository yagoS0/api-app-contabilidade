# Decisão técnica pendente · Persistência do Simples · Fase 4

13/12/2026 · Referência f0e282c e §43.2 · Proposta física para PostgreSQL, sem DDL executado no produto. A aprovação solicitada abrange a estrutura e a política de mandato. A execução das migrations exige autorização específica.

## Recomendação

Manter `PortalClient.id` como referência operacional do estabelecimento e `Company.id` como vínculo cadastral. Separar carteiras por organização e vincular a obrigação a um identificador fiscal opaco independente do escritório. Um núcleo restrito arbitra o mandato, a posição da declaração e a reserva. Ele não armazena a escrituração compartilhada. Sem mandato verificável, permitir o trabalho interno autorizado e impedir despacho. Não usar `Client`, usuário, e-mail, primeiro acesso ou CNPJ do portal como prova de escritório.

### Grafo proposto

```mermaid
erDiagram
  User ||--o{ sn_membro : integra
  sn_organizacao ||--o{ sn_membro : autoriza
  sn_organizacao ||--o{ sn_carteira : administra
  sn_carteira ||--o{ sn_vinculo : identifica
  PortalClient ||--o{ sn_vinculo : estabelecimento
  Company o|--o| PortalClient : cadastro
  sn_vinculo ||--o{ sn_apuracao_local : revisoes
  sn_apuracao_local ||--o{ sn_parcela : detalha
  sn_carteira ||--o{ sn_base_mensal : fontes
  sn_carteira ||--o{ sn_composicao : consolida
  sn_composicao ||--|{ sn_participante : inclui
  sn_apuracao_local o|--o{ sn_participante : fixa
  sn_vinculo ||--o{ sn_participante : pertence
  sn_composicao ||--o{ sn_insumo : fixa
  sn_base_mensal ||--o{ sn_insumo : fornece
  sn_carteira ||--o{ sn_mandato : recebe
  sn_mandato ||--o{ sn_envio : habilita
  sn_obrigacao ||--o{ sn_envio : serializa
  sn_composicao ||--o{ sn_envio : fundamenta
  sn_envio o|--o{ sn_declaracao : origina
  sn_obrigacao ||--o{ sn_posicao : versiona
  sn_posicao ||--o{ sn_declaracao : custodia
  sn_declaracao ||--o{ sn_documento : comprova
  Guide o|--o{ sn_documento : referencia
  sn_carteira ||--o{ sn_evento : audita
```

## Dicionário físico

Convenções aplicáveis a **cada linha**. Nomes existentes são os nomes físicos do Prisma na base. PK é a chave primária, U é unicidade, I é índice adicional proposto ou mantido. A seta indica FK com exclusão restrita no desenho novo. Onde a tabela já existe, preservar vínculos e exclusões atuais até validar dependentes. PK/U já fornecem índices. Os índices das FKs novas incluem o escopo. IDs novos UUID, FKs legadas com o tipo original. Valores em centavos bigint, alíquotas numeric, PA e mês como date do primeiro dia, conversão estrita de YYYY-MM, vigência em intervalo semiaberto, instante timestamptz, hashes SHA-256. Distinguir valor nulo de zero afirmado. Usar checks de formato, sinais por natureza, enums e consistência de estado.

**Escopo e escrita.** O significa org_id → sn_organizacao, C significa (O, carteira_id) → sn_carteira. Cada filho C inclui ambos os campos e referencia o pai por U(C,id), acrescentando PA e estabelecimento nas relações que exigem igualdade. Não aceitar chaves soltas do navegador. Escopo vem da sessão e do vínculo ativo. Política de isolamento por linha com negação padrão, inclusive jobs e conexões reutilizadas, contexto local à transação e papel sem bypass. ACL efetiva é a interseção de membro, CompanyFirmAccess, vínculo e permissão da ação. Linhas de coordenação central não são consultáveis pela carteira diretamente.

**Histórico e concorrência.** A = somente inclusão, U por revisão e versão anterior referenciada no mesmo escopo, revisão esperada e lock da chave de negócio em transação serializável, nova revisão em vez de edição. V = validade temporal, lock, exclusão de intervalos incompatíveis e encerramento auditado. L = linha com versão bigint e atualização condicional, evento antes/depois na mesma transação. Toda linha nova inclui autor → User ou principal de serviço identificado, instante, correlação e hash da fonte. Eventos com sequência sob lock e identificador de requisição único por ação. Sem cascata destrutiva. No legado, os controles indicados são requisitos de integração, não garantias já verificadas em produção.

### Reutilizar, sem duplicar os fatos

| Tabela e finalidade | PK, campos e ligações | Unicidade e índices | Escopo, concorrência e trilha |
|---|---|---|---|
| User · identidade | id, email, status, accountType, role | U email, I status | Identidade global sem acesso fiscal implícito. L e auditoria de concessões |
| Company · cadastro | id, clientId → Client, cnpj | U cnpj textual atual, I clientId | C por vínculo, L, conservar ID e versões cadastrais |
| PortalClient · estabelecimento | id, companyId → Company opcional, cnpj, razao | U companyId e cnpj atuais, I CNPJ normalizado no escopo após saneamento | O por vínculo, L. Vínculo fiscal exige par completo |
| CompanyFirmAccess · permissão individual | id, companyId → PortalClient, userId → User, role, status | U(companyId,userId), I(userId,status) | Portal e membro de O, V com auditoria de revogações |
| PortalInvoice · nota | id, clientId → PortalClient, competencia, chaveAcesso, idDps, idNfse | U(clientId,cada chave aplicável), I(clientId,competencia) | Portal em C, L, fixar hash e papel na parcela |
| accounting_entries · lançamento | id, portalClientId → PortalClient, competencia, sourceGuideId, eventType | U(sourceGuideId,eventType), I(portalClientId,competencia) | Portal em C, manter estornos e controle da origem, sem nova provisão consolidada |
| company_monthly_circulars · estado mensal | id, portalClientId → PortalClient, competencia | U(portalClientId,competencia) | Portal, L. Referência de fechamento, sem substituir a revisão |
| apuracoes e apuracao_snapshots · projeções locais | cada PK id, portalClientId → PortalClient, competencia, idempotencyKey, estado | cada U(portalClientId,competencia), U idempotencyKey | Portal, L, preservar legado congelado. Referenciar revisão exata sem copiar consolidado para o faturamento próprio |
| apuracao_fs12_revisoes · folha confirmada | id, portalClientId → PortalClient, companyId → Company, competencia, revisao, chaveIdempotencia | U(portal,company,PA,revisao), U(portal,PA,chaveIdempotencia) | Portal, A. Fonte comprovada da série |
| apuracao_fs12_calculos · elo do cálculo | id, calculoId, FK composta para revisão FS12 | U calculoId, I(portal,company,PA,revisaoFs12) | Portal, A, manter prova e fatos originais |
| fs12_comandos · comando FS12 | id, tentativaId, intenção, FK composta para revisão FS12 | U tentativaId e U(portal,PA,chaveIdempotencia) | Portal, A. Reusar reserva e resposta existentes quando aplicáveis. Não exigir FS12 para todos os envios |
| Guide · guia e estado do pagamento | id, portalClientId → PortalClient, competencia, hash, status, sourceFileId | U hash e sourceFileId atuais, I(portalClientId,competencia) | Matriz em C, L. Preservar histórico de pagamento por evento e revisar colisões de hash entre carteiras |
| documents · arquivo fiscal | id, portalClientId → PortalClient, guideId → Guide, contentHash | I contentHash, guideId, portalClientId. Sem U global nova | Portal em C. Referência imutável e validação de custódia, sem exclusão física durante retenção |
| AppSetting · origem de transição | PK key, value, updatedAt | PK key | Sem isolamento nativo de carteira. Leitura restrita no adaptador, hash, lock por chave e reconciliação. Não receber novos fatos definitivos |

### Criar somente após aprovação

Cada tabela nova abaixo tem PK id salvo indicação expressa. Em cada linha, a primeira coluna descreve a finalidade e a última complementa as regras gerais de escopo, versionamento e auditoria.

| Tabela | Campos essenciais e FKs | U, I e outras restrições | Escopo e escrita |
|---|---|---|---|
| sn_organizacao · escritório | referencia_admin, nome, estado | U referencia_admin verificada, I estado | O próprio, L. Antes de criar confirmar ausência de cadastro organizacional equivalente no destino |
| sn_membro · vínculo com escritório | O, usuario → User, papel, vigencia, estado | U(O,usuario,inicio), I(usuario,estado), sem sobreposição de vínculo ativo | O, V. Não substitui ACL do portal |
| sn_carteira · pessoa jurídica no escritório | O, raiz normalizada, identidade_fiscal, estado | U(O,raiz), U(O,identidade_fiscal), I(O,estado) | O, L. Identidade opaca calculada por serviço restrito sobre raiz validada e jurisdição, sem índice global de CNPJ em cadastro |
| sn_vinculo · sociedade e papel | C, portal → PortalClient, empresa → Company, cnpj_completo, papel, situacao, vigencia | U(C,portal,inicio), I(C,cnpj_completo), excluir sobreposições por O e CNPJ e por C e matriz. Validar raiz, par portal/empresa e normalização | C, V. Registro anterior continua referenciável |
| sn_apuracao_local · memória interna | C, vinculo → sn_vinculo, PA, rev, anterior, movimento, suficiência, política, memória jsonb, hash_fontes, snapshot → apuracao_snapshots opcional | U(C,vinculo,PA,rev), I(C,PA,movimento). O snapshot mutável não é a prova | C, A. Sem movimento requer confirmação. Ausência de acesso é calculada, nunca armazenada como valor fiscal |
| sn_parcela · segregação | C, apuracao → sn_apuracao_local, item, nota → PortalInvoice opcional, origem, mercado, atividade, anexo, tratamento, valor, hash_origem | U(C,apuracao,item), I(C,nota), I(C,apuracao,atividade,mercado) | C, A junto da revisão, validar papel da nota e rateio integral |
| sn_base_mensal · série da PJ | C, mes, natureza, mercado, rev, cobertura, valor, estado, fonte, memoria_fontes, fs12 → apuracao_fs12_revisoes opcional | U(C,mes,natureza,mercado,rev), I(C,natureza,mes). Mercado obrigatório para receita, valor fixo NÃO_APLICÁVEL para folha | C, A. Zero manual de RBT12 com autoria, sem documento obrigatório. Total e parcelas conciliados sem somar duas vezes |
| sn_composicao · revisão consolidada | C, PA, rev, anterior, matriz → sn_vinculo, estado, manifesto, regra, memória, totais, hash | U(C,PA,rev), I(C,PA,estado). Conferência diferida da matriz e dos totais | C, A. Alteração material invalida a confirmação para novo despacho |
| sn_participante · membros e ausências | C, PA, composicao → sn_composicao, vinculo → sn_vinculo, local → sn_apuracao_local opcional, papel, participação, motivo | U(C,composicao,vinculo), I(C,vinculo,PA), FK local também por vínculo e PA, uma matriz participante | C, A. Sem revisão só em rascunho ou exclusão motivada. Vínculo vigente sem movimento permanece |
| sn_insumo · bases congeladas | C, composicao → sn_composicao, base → sn_base_mensal, mes, natureza, mercado | PK(C,composicao,mes,natureza,mercado), FK da base inclui dimensões, I(C,base) | C, A. Janela da política vigente, inclusive início de atividade |
| sn_mandato · autorização de representação | C, identidade_fiscal, ações, intervalo_PA, vigência de execução, concedente, hash_prova, revogação | U(C,id), I(identidade_fiscal,ações), exclusão por identidade e interseção de ambos intervalos para mandato exclusivo de despacho | C e árbitro, V. Não confundir consulta, envio e retificação |
| sn_obrigacao · posição fiscal mínima | identidade_fiscal, PA, espécie, versao, sequencia_confirmada, estado_reserva | U(identidade_fiscal,PA,espécie), U(id,identidade_fiscal,espécie,PA), I(estado_reserva). Sem FK a uma única carteira, identidade derivada verificada no mandato | Núcleo restrito, L. Sem CNPJ legível, documentos, números de receita ou acesso por busca de raiz |
| sn_envio · intento e reserva intercarteiras | C, identidade_fiscal, espécie, PA, obrigacao → sn_obrigacao, mandato → sn_mandato, composicao → sn_composicao, comando_fs12 → fs12_comandos opcional, tipo, sequência alvo, chave, hash_payload, estado, recibo técnico | U(C,chave), U parcial(obrigacao) para reservado, enviado ou incerto, I(C,composicao). FK composta garante mesma identidade, espécie e PA | C e árbitro, L. Repetir chave com payload diferente é conflito. Não substituir comandos de folha |
| sn_posicao · sequência oficial sem conteúdo | obrigacao → sn_obrigacao, sequência, digest protegido do protocolo, tipo, instante | U(obrigacao,sequência), U(obrigacao,digest), U(id,obrigacao), I(obrigacao,instante) | Núcleo restrito, A. Uma posição por versão comprovada, sem arquivos ou dados de carteira |
| sn_declaracao · evidência local da versão | C, identidade_fiscal, espécie, PA, obrigacao → sn_obrigacao, posicao → sn_posicao, envio → sn_envio opcional, origem, protocolo protegido, hash_oficial, instante, antecessora lógica | U(C,posicao), FK(posicao,obrigacao), U parcial(envio) quando presente, I(C,obrigacao). Pai por posição central, sem FK navegável para carteira alheia | C, A. Consulta externa comprovada pode originar versão sem atribuir envio local. Resultados divergentes ficam em conciliação |
| sn_documento · custódia e revisões | C, declaracao → sn_declaracao, documento → documents, guia → Guide opcional, tipo, rev, identificador oficial, hash, localização protegida | U(C,declaracao,tipo,rev), U(C,declaracao,tipo,hash), I(C,guia), validar titular do portal e PA | C, A. Versões de extrato, recibo e DAS sem cópia por filial. Guia paga só por prova própria |
| sn_evento · auditoria e conciliação | C quando aplicável, O para eventos de organização, ator, ação, tipo, chave interna, seq, antes_hash, depois_hash, motivo, origem, correlação, sistema_origem, chave_origem, revisao_origem, hash_origem, destino | U(O,correlação,ação,seq), U parcial(O,sistema_origem,chave_origem,revisao_origem) em importações com campos obrigatórios, I(O,tipo,chave,seq), I(O,instante). FK de organização e ator, referência histórica tipada validada pelo gravador | O ou C, A. Papel de leitura segregado, sem payload fiscal em logs |

**Integridade do despacho.** sn_carteira expõe U(C,identidade_fiscal), sn_mandato expõe U(C,id,identidade_fiscal) e sn_composicao U(C,id,PA). sn_envio referencia essas três chaves pelos campos de mesmo nome e IDs respectivos e liga (obrigacao,identidade_fiscal,espécie,PA) a sn_obrigacao. sn_declaracao liga carteira e obrigação pelas mesmas chaves, posição à obrigação, e envio opcional por U(C,id,obrigacao) de sn_envio. Não atravessar carteiras para preencher um envio ausente. Conferir ação e vigências na reserva e no despacho. A transferência cria uma nova evidência local com a mesma posição oficial apenas quando houver prova de acesso, sem duplicar a versão oficial.

A composição aceita rascunho incompleto, mas o fechamento confere sob lock a janela, todos os participantes, a cobertura, a soma e as permissões. Adotar FK composta com chaves candidatas correspondentes nos pais e controles diferidos nas relações temporais. Verificar suporte a exclusões no destino antes de DDL. Na falta do recurso, serializar por chave estável e validar sobreposição dentro da transação.

### Mesmo CNPJ em dois escritórios

1. A identidade fiscal é a mesma para o árbitro, as carteiras A e B são distintas. Usar token estável com HMAC e segredo do serviço, índice de equivalência restrito para rotação controlada, sem emitir o token ao cliente. Não inferir autorização do conhecimento da raiz. Um administrador de carteira não obtém acesso global por esse papel.
2. As restrições textuais globais de Company.cnpj, PortalClient.cnpj e PortalClient.companyId já existem. Não duplicar escrituração em um portal compartilhado. Antes de habilitar duplicidade, preencher e validar O em Company e PortalClient e propagar a fronteira aos acessos, consultas, caches, jobs, índices e armazenamento. Substituir U global de CNPJ por U(O,cnpj_normalizado) somente após migrar todos os consumidores de busca única e revisar outros identificadores globais, inclusive Guide.hash, sourceFileId e chaves de idempotência. Cada escritório terá portal próprio e vínculos segregados. Se persistir dependência de busca global, bloquear o segundo cadastro nesse caminho.
3. Leitura local depende de concessão própria ativa. Consulta externa requer mandato para consultar, finalidade e autorização de custo. Despacho exige matriz vigente, permissão individual e mandato exclusivo para o PA e a ação. Ordem de lock estável por obrigação, mandato, composição e revisões. Revalidar antes do envio. Uma transação reserva a posição, a chamada externa ocorre fora dela. Outra transação anexa o retorno. Timeout gera estado incerto, sem repetição automática, inclusive após troca de escritório. Apenas conciliação conclusiva libera nova tentativa.
4. Transferência exige prova de outorga, data e competências cobertas. Encerrar a permissão antiga e ativar a nova atomicamente. Proibir mudança concorrente com reserva em curso ou incerta até reconciliação. A conserva os originais e a trilha conforme retenção e direitos vigentes, sem poder enviar após revogação. B não herda os arquivos, lançamentos ou logins de A. Importação seletiva exige título de acesso, manifesto, recibo, integridade e origem, criando cópia sob custódia de B. A posição central impede segunda original. Permitir retificação de período anterior somente com mandato explícito e base anterior comprovada. Erro genérico para conflitos entre organizações, sem revelar carteira ou valores.
5. Um único DAS contabilizável por posição vigente. Reemissão anexa nova versão na mesma declaração. Retificação preserva a anterior e os pagamentos associados. Consulta, cálculo, confirmação, transmissão, emissão e quitação possuem fatos distintos. Mesmo motor e mesmos IDs de insumos para lote e individual.

## Migração e reversão propostas

**Inventário demonstrado.** Entre a referência reconciliada 181ce1e e f0e282c não há delta em apps/api/prisma. A referência já contém AppSetting, apurações, snapshots, FS12, notas, guias e acessos e usa operations:v1 e operations_calculation. Nem 181ce1e nem a referência local origin/main 10e438d demonstram escritor de pgdas_grupo na API. A candidata local tem `pgdas_grupo:<raiz>:<PA>` e `pgdas_grupo_historico:<portalMatriz>:<PA>:<rev>`. A primeira chave não inclui organização e a segunda muda com a matriz. Isto identifica formatos de código. Não se consultou produção, não há contagem produtiva nem prova do SHA instalado. Os dois bancos de teste reproduziram 216 migrations existentes, sem dados reais.

| Etapa futura | Conteúdo e condição para avançar |
|---|---|
| M0 · inventário autorizado | Confirmar SHA publicado, catálogo, migrations, volumes por prefixo e dependências. Exportar cópia cifrada e restaurar em isolamento. Separar dados de ensaio. Sem linhas de grupo, fazer somente corte dos escritores. Nunca importar fixtures locais. |
| M1 · escopo | Additive, introduzir organização e vínculos inicialmente opcionais no legado. Mapear por contrato verificável. Quarentena para titular ausente, dupla atribuição, CNPJ malformado, raiz divergente, matriz ambígua ou vínculo temporal impossível. Bloquear somente a obrigação afetada. |
| M2 · tabelas paralelas | Criar tabelas, índices e FKs em etapas. Conferir locks, plano de consultas, permissões e retenção. Manter índices antigos até todos os leitores serem compatíveis. Ensaiar troca de escritório, duas reservas concorrentes, retomada e restauração. |
| M3 · carga idempotente | Congelar todos os escritores de cada chave global legada e da obrigação correspondente, incluindo todas as carteiras, em ordem determinística. Capturar alterações desde o marcador até a barreira de corte. Ordenar os históricos por origem, PA, matriz e revisão. Manter chave, payload original protegido, hash, versão, autor e hora originais no arquivo de migração. Na mesma transação registrar a origem, revisão, hash e destino no evento. Repetição de identidade e hash reutiliza o destino. Mesmo identificador com hash diferente exige quarentena. Sem revisão explícita usar o marcador imutável da captura e conservar a ausência de revisão no fato. Só materializar a versão corrente uma vez. Se não existir histórico, importar como observação inicial sem inventar autoria ou versões. Se houver colisão, revisão ausente, lacuna, duplicidade ou divergência, preservar ambas as provas e encaminhar para conciliação. |
| M4 · reconciliação | Classificar snapshots, tentativas e documentos existentes como locais ou consolidados pela composição comprovada. Migrar apenas o que não existe em fonte idônea. Vincular, não duplicar, notas, folha, guias e pagamentos. Não migrar AppSetting inteiro. Manter as chaves de Operações em seus contratos. Comparar por escopo contagens, membros, hashes, centavos, autor, datas, revisões, documentos e posições oficiais. Diferença inexplicada impede corte. |
| M5 · publicação compatível | Primeiro publicar leitor compatível em todas as instâncias. Um único escritor por chave global legada e obrigação em todas as carteiras, com bloqueio do escritor anterior, leitura paralela sem efeito externo, log transacional e reconciliação do atraso. Espelho legado só para chaves representáveis sem colisão. Não misturar instâncias que escrevam a mesma obrigação. Habilitar progressivamente após testes de isolamento e equivalência, sem disparar envios no ensaio. |
| M6 · contração posterior | Validar FKs, tornar escopo obrigatório, substituir unicidades incompatíveis após auditoria de consumidores. Arquivar legado em modo leitura pelo prazo aprovado. Remoção em lote exige autorização própria. |

**Rollback.** Pausar reserva e despacho, drenar escritores e fixar marcador. Preservar o banco novo e o diário desde o marcador, sem down destrutivo. Voltar ao leitor compatível anterior por carteira somente se o espelho estiver íntegro e sem colisões. Para múltiplas carteiras ou revisão sem representação antiga, manter leitura segura no modelo novo e escrita bloqueada até correção. Reconciliar posições incertas, recibos, guias e pagamentos com provas já disponíveis antes de retomar. Nunca restaurar backup por cima de fatos posteriores nem repetir uma transmissão. Testar restauração e reexecução idempotente antes do corte.

**Aceite para autorização.** Aprovar o escopo por escritório e o árbitro com mandato exclusivo por intervalo, preservando uma única posição fiscal e histórico sob custódia de origem. Condicionar a primeira migration à identificação verificável do escritório, ao inventário autorizado do destino e ao ensaio do plano. A proposta não aprova execução, compartilhamento, contratação de consultas nem publicação.
