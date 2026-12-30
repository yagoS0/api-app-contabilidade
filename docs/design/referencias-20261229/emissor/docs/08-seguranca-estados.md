# Segurança e estados
Decisões relatadas como aprovadas na conversa: administrador mestre condicionado ao vínculo empresarial; permissões cliente/escritório separadas quando vínculo duplo; histórico completo da empresa autorizada; autorização de recorrência revalidada antes da transmissão. Segurança cobre login e sistema de emissão, não só interface.

**Relato do agente, não revalidado aqui:** 143 suítes, 2.247 testes aprovados, zero falhas/ignorados, PostgreSQL isolado, fase 1 aberta, implementação local sem publicação. Não equivale a aceite visual nem autorização de PR.

## Estados previstos para validação visual futura (P)
| Estado | Comportamento esperado, não layout aprovado |
|---|---|
| Carregamento | informar processamento, impedir repetição involuntária |
| Cadastro/perfil insuficiente | mensagem específica, orientar contato/correção |
| Retenção não aplicável | não bloquear só pela ausência de edição manual |
| Retenção aplicável ou dúvida | resolver conforme regra e autorização antes do envio |
| Credencial expirada | aviso claro e impedir transmissão inválida |
| Sessão expirada / acesso revogado | pedir autenticação ou informar falta de acesso, não exibir dados de terceiros |
| Rascunho | distinguir de documento emitido |
| Rejeição confirmada | informar erro inteligível e correção possível |
| Resultado incerto | não afirmar falha/sucesso; consultar/conciliar antes de reenviar |
| Emitida/cancelada/substituída | mostrar estado confirmado e ações válidas |

Idempotência, segurança no servidor, autorização humana de operações produtivas relevantes e isolamento entre empresas são princípios do produto. Não criar simulação desses fluxos como se fosse funcional.
