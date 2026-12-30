# Validação do acervo

- 14 imagens recuperadas: verificar integridade em assets/inventario.json.
- Seis capturas-base desktop duplicadas sem alteração para facilitar entrega.
- Navegador de referência: HTML/CSS/JS offline e read-only, com navegação por hash e seleção de imagens. Não modifica o produto.
- Validação estática de sintaxe JS, IDs e links locais, correspondência de ativos, inventário e cópias.
- Validação visual/funcional no navegador **não concluída**: o executável Chromium local não estava disponível (launcher presente, binário ausente); a alternativa de browser bloqueou a abertura do arquivo local. Não foi produzida captura nova desktop/mobile.
- O script verificar.cjs é um roteiro de teste opcional do acervo (requer Node, Playwright e Chromium). Pode produzir capturas de documentação quando executado em ambiente autorizado e com navegador instalado. Não testa o ALTAN original. Capturas oriundas desse teste devem ficar em diretório separado das originais.
- Não executados testes fiscais, código de produto ou integrações. Não houve push/merge/deploy.
