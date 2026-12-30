# Frontend · escritório e Portal

[Índice](../README.md) · [Critérios de design](../../../docs/design-review.md) · [Login](../seguranca/login.md) · [Erros](../engenharia/erros.md)

Antes de implementar, siga o link da tela no CONTEXTO do módulo ou use o [índice visual](../../design/referencias-20261229/README.md). Confira decisões e pendências. Se a tela não tiver aprovação, preserve a interface vigente e peça a decisão de design.

## Escolher o aplicativo

O escritório usa `apps/web` e o cliente usa `apps/portal-cliente-web`. Ambos têm `src/features`, `src/components`, `src/styles` e `src/api/real/realApi.js`. Localize o componente pela tela e siga a chamada até o endpoint. Verifique a versão da candidata e o CLAUDE.md aplicável. Um contrato compartilhado pode afetar os dois clientes.

## Da ideia à entrega

1. Confira o desenho aprovado, a permissão da ação e os dados da empresa selecionada. Alterações materiais de jornada precisam da decisão do proprietário. Para uma correção, preserve textos e ações que já funcionam.
2. Reutilize componentes, tokens e cliente HTTP existentes. Mantenha as regras fiscais no domínio. A interface reflete a decisão do servidor. Ocultar um botão não protege a rota.
3. Identifique a consulta por empresa, competência e filtros. Ao trocar empresa, descarte dados visíveis do contexto anterior e ignore respostas tardias. Não reutilize permissão de outra sessão.
4. Separe carregamento, falta de dado, zero confirmado, erro e sucesso parcial. Use texto e ícone além da cor. Preserve navegação por teclado, foco do modal, contraste e nome acessível das ações.
5. Bloqueie envio duplicado enquanto uma tentativa estiver em andamento. Se o resultado for incerto, consulte o estado autorizado antes de oferecer repetição. Não dispare operação fiscal durante renderização ou remontagem.
6. Valide computador e celular com os mesmos dados do desenho aprovado. Registre diferenças e limites da prévia. Use apenas dados fictícios nas capturas.

## Exemplos de aceite

| Cenário | Verificação |
|---|---|
| A carrega lentamente e o operador muda para B | A resposta de A não repõe valores, links ou botões |
| Guia salva sem provisão | O aviso de fechamento fica completo e legível |
| Valor ausente e imposto zero | O primeiro aparece como traço e o segundo como valor zero |
| Sessão expira durante emissão | O aplicativo não retransmite ao voltar do login |
| Modal com teclado e zoom ampliado | Foco visível, aviso legível e ações alcançáveis |

## Comandos locais

Execute no diretório do aplicativo escolhido, com dependências instaladas e API simulada ou isolada. Consulte `npm run` antes de usar os scripts. Para teste focal, substitua o caminho pelo arquivo real.

```powershell
npm run
npm test -- --runInBand --runTestsByPath "caminho/real/da/suite.test.jsx"
npm run build
npm run dev
```

O caminho de teste é um marcador. Confira se o Jest executou a suíte esperada, pois os scripts observados aceitam zero testes. O build gera arquivos locais. A prévia deve usar somente serviços permitidos, sem apontar para produção.
