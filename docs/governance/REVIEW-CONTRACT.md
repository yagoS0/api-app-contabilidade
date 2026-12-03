# Contrato de tarefa e parecer

No modo remoto D052, o Principal fornece base e candidata commitadas, a âncora de
governança revisada independentemente, identificação GitHub de run/attempt/artefato,
digest autenticado e evidências verificadas pelo controlador. O revisor lê fontes
baseline/atuais e resultados brutos, inclusive discovery e pending/todo. Não executa
novamente regressões, nem aceita somente o resumo do executor. O parecer continua
obrigatório por domínio, técnico e sistêmico; remoto não dispensa nenhum deles.
Ausência, divergência ou expiração de prova significa inconclusivo/bloqueado.
O commit do registro derivado não muda retroativamente o SHA declarado como testado.

Orquestrador fornece: objetivo, domínio, base/HEAD e diff (incluindo alterações locais),
caminhos permitidos, regras aprovadas, critérios de aceite, dependências, comandos
isolados e proibições de efeitos externos. Revisor recebe acesso ao código completo
necessário, não somente o resumo do autor.

Parecer obrigatório:
- Identidade da execução/revisor e domínio; não inventar execução independente.
- Base, HEAD e descrição do diff local revisado; data e escopo.
- Resultado: aprovado tecnicamente, mudanças necessárias ou inconclusivo.
- Achados com severidade, arquivo/linha, cenário, consequência e correção sugerida.
- Testes/evidências realmente observados e limitações.
- Consumidores afetados e revisões adicionais necessárias.
- Pendências humanas e risco residual.

Sem achados não significa ausência de risco. Inconclusivo não equivale a aprovado.
Revisor sistêmico confere completude e conflitos entre pareceres; não substitui
especialista fiscal humano nem autorização para executar operações reais.
