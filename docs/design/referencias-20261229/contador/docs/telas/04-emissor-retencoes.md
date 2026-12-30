# Emissor NFS-e — Valores e Retenções

**Referência:** [base enviada](../../assets/originais/retencoes-base.webp). Tema claro desta área preservado. D15: retenções não devem criar obstáculo desnecessário; proposta de refinamento pendente de validação visual.

Estrutura atual: valor bruto do serviço; descontos, deduções/reduções e retenções expansíveis; tabela tributo, base, alíquota, retido. Proposta: manter valor bruto e acesso aos demais grupos; exibir retenções de forma condicional, com valor resumido e somente tributos aplicáveis; evitar linhas de tributos sem incidência. Quando necessário, revelar base, alíquota e valor de ISS, IRRF, INSS, PIS, COFINS, CSLL conforme perfil/operação. Mostrar valor bruto, total retido e líquido. A proposta da conversa usa controle Sim/Não e seleção de tributos, não um requisito aprovado para forçar resposta manual em toda nota.

Regras de experiência: aproveitar perfil fiscal quando determinado com segurança; informação desconhecida não é zero; quando faltarem elementos indispensáveis, pedir confirmação/conferência, não presumir ausência de retenção. Cliente não precisa preencher seis tributos em cada nota. A lógica tributária, as condições de incidência e bases variáveis não são validadas neste design.

Jornada: valor → retenções, se pertinentes → revisão do líquido → emissão existente. O exemplo R$ 4.500 é sintético. Nenhuma emissão ou API real.
