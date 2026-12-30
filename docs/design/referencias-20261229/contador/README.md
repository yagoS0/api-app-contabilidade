# ALTAN — referência de design preservada

**Data de corte: 29/12/2026 · Edição de acervo R1 · Ambiente de prévia, dados demonstrativos.**

Este pacote preserva as telas, decisões e propostas da conversa de UI/UX do ALTAN. Não é código de produção, não é entrega de uma versão final renderizada pelo agente Codex e não afirma que alterações foram implementadas. Nenhuma alteração foi feita nas imagens originais.

## Abrir localmente

Abra `prototipo/index.html` em um navegador (sem internet, instalação ou servidor). É um **navegador de referência por imagens**, com áreas clicáveis que remetem aos fluxos e às especificações, seleção das imagens históricas e modais de documentação. Ele não executa operações fiscais ou contábeis.

- `docs/INDICE.md`: consulta seletiva por funcionalidade.
- `docs/DECISOES.md`: decisões expressas pelo usuário e relação com propostas.
- `docs/VERSOES.md`: versões, evidências, pendências e critérios para integração.
- `docs/PADROES_E_FIDELIDADE.md`: componentes, linguagem visual, critérios de aceitação.
- `docs/telas/`: fichas isoladas das cinco áreas.
- `assets/originais/`: 14 imagens preservadas, sem alterações.
- `assets/inventario.json`: nomes originais, identificadores de arquivo, origem, dimensões, SHA-256 e classificação.
- `prototipo/`: arquivos-fonte **do navegador de referência criado para este acervo** (HTML/CSS/JS). Não são os arquivos-fonte React/Codex originais.
- `capturas/desktop/` e `capturas/mobile/`: desktop: cópias das seis capturas-base originais, algumas de tela parcial; mobile: pendência documentada (não há capturas reais disponíveis). A geração de novas capturas do navegador de referência foi bloqueada.
- `validacao/`: checklist e evidências de integridade e navegação.
- `SHA256SUMS.txt`: integridade dos arquivos do acervo.

## O que é definitivo?

Aprovação de uma decisão de UX não equivale a aprovação visual de uma implementação. As decisões explicitamente definidas pelo usuário são normativas; as imagens anexadas são bases de comparação; as imagens geradas e refinamentos ainda não vistos são históricos/propostas. Não há evidência nesta conversa de uma versão final Codex renderizada após os últimos comandos. Não promover imagem histórica a versão final.

O código-fonte original, o protótipo independente efetivamente implementado pelo agente Codex e as capturas mobile do produto não foram localizados no workspace desta tarefa ou na busca pertinente da Library. A versão externa permanece pendente de entrega pelo agente responsável. Não substituímos esses elementos por um novo design.

## Integração pelo coordenador

Importar o pacote como referência, não como alteração de aplicação. Conferir SHA-256 (a partir da pasta raiz: `sha256sum -c SHA256SUMS.txt`). Priorizar as decisões do usuário mais recentes em caso de divergência com uma imagem. Solicitar ao agente de design a pasta original, a revisão/commit exato e screenshots finais desktop/mobile. Comparar o resultado original com as fichas antes de declarar fidelidade. O caminho local pertence ao workspace atual, não ao computador Windows do usuário. Nenhum push, merge, deploy ou alteração de produção foi realizado.
