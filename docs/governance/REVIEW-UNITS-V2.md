# Governança incremental v2 — candidata de implementação

Estado: não adotada. Impacto exclusivamente na governança; produto e journals históricos intactos.

A ordem de 15/12/2026 substitui a execução monolítica, sem remover cobertura. R1/R2/R3/R4 correspondem a baixo/moderado/alto/crítico. Catálogo aprovado deve derivar do diff cumulativo e consumidores reais; o gerador review-units-plan.mjs é somente rascunho verificável e não substitui análise de contratos. O agrupamento inicial não comprova capacidade de leitura.

O núcleo review-units.mjs valida catálogo, contratos obrigatórios, dependências acíclicas, identidade e assinatura dos resultados. Consolidação conserva aprovações independentes e distingue evidência insuficiente, defeito e falha ambiental. O journal é append-only e exige âncora em custódia externa. Sem âncora não há retomada. Resultados anteriores inconclusivos nunca são importados como aprovações.

O runner review-units-run.mjs utiliza createCodexAdapter e a verificação GitHub existentes. Reserva despacho antes da chamada e limita a 24 reservas por journal. A adoção assinada é requisito; não é produzida pelo executor. O coordenador deve vincular seu orçamento acumulado 28/52 ao único journal desta fase. Nenhum novo journal renova orçamento. Receipts incluem base/candidato/política/escopo/revisor/competência/data/prova e riscos. Mudança de identidade atualmente exige nova atestação; reuso entre SHAs ainda não implementado.

## Adoção e reversão

Antes de adotar: revisão independente do runtime e da política, catálogo real validado com os12domínios e cinco especialidades/72combinações, prova de domínio complexo com múltiplas revisões independentes reais, integridade das evidências e orçamento canônico. Registrar SHA da governança, catálogo/hash, prova e autor da adoção fora do produto. Código do produto não escolhe sua própria âncora.

Não há adoção automática pelo sucesso dos testes. A homologação humana e as autorizações de integração/publicação permanecem separadas. Revisão humana técnica precisa de identidade verificável, independência, competência, escopo, evidências e assinatura; autorização administrativa não substitui parecer. Ingestão humana ainda não implementada no runner.

Reversão: interromper novos despachos, conservar journal e âncora, retirar adoção do runtime e manter estado bloqueado. Não retornar ao ciclo monolítico sem nova decisão. Não apagar evidências ou transformar falhas em passes.

## Limitações conhecidas que impedem adoção

- Catálogo gerado é mapa de combinações, não decomposição final dos contratos concretos/consumidores.
- Prova real de domínio complexo e revisões independentes pendentes.
- Revalidação autenticada entre SHAs e CLI de despacho/gestão segura de chave pendentes.
- Runner exige testes adicionais de integração, identidade do revisor e independência, reserva interrompida, orçamento global, autenticação de cobertura por contrato e pré-requisitos de adoção.

Essas limitações são bloqueadores de entrega; não confundir este checkpoint com Governança2 pronta.

## Checkpoint técnico 15/12

O runner agora reconcilia identidade com thread.started do stdout oficial, exige segmentos com contrato/fonte/consumidor/evidência/avaliação/veredito e trava exclusiva por journal. Essas verificações ainda requerem testes de integração independentes. O estado continua não adotado. Não usar catálogo gerado para despacho oficial: ele ainda agrupa obrigações de domínio e não representa a decomposição concreta pedida.
