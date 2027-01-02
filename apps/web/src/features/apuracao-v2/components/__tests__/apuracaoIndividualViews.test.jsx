import { render, screen, fireEvent, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ResumoIndividual, AnexosIndividual, RevisaoIndividual } from '../ApuracaoIndividualViews';

const calculo = { calculoId: 'revisao-validada', rbt12: 300000 };
const das = { label: 'DAS simulado', valor: 0 };

test('grade agrupa receitas salvas e mostra bases do Fator R uma única vez', () => {
  render(<AnexosIndividual competencia="2026-11" folha12m={144000} rbt12={480000}
    referencia={{ anexoDecidido: 'III', fatorR: 0.3, receitaJanela: 120000 }}
    atividades={[{ anexoImplicito: 'I', valorInterno: 0, valorExterno: 0 },
      { sujeitoFatorR: true, valorInterno: 48000, valorExterno: 0 },
      { sujeitoFatorR: true, valorInterno: 600, valorExterno: 0 }]} />);
  const linha = screen.getByRole('button', { name: 'Anexo III' }).closest('dl');
  expect(linha).toHaveTextContent('48.600,00');
  expect(linha).toHaveTextContent('144.000,00');
  expect(linha).toHaveTextContent('480.000,00');
  expect(linha).toHaveTextContent('30%');
  expect(screen.getAllByText('FS12')).toHaveLength(1);
  expect(screen.getAllByText('RBT12')).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Anexo I' }).closest('dl')).toHaveTextContent('0,00');
  expect(screen.queryByText('Alíquota efetiva')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Anexo III' }));
  expect(screen.queryByText('Atual')).toBeNull();
});

test('ausência não vira zero nem usa base de faixa como receita do Fator R', () => {
  const tela = render(<AnexosIndividual competencia="2026-11" />);
  expect(screen.getByText('Receita do anexo').nextElementSibling).toHaveTextContent('A conferir');
  tela.rerender(<AnexosIndividual competencia="2026-11" atividades={[{ sujeitoFatorR: true, valorInterno: 10 }]}
    baseEnquadramento={{ valor: 480000, competencia: '2026-11', politica: { competencia: '2026-11' } }} />);
  expect(screen.getByText('RBT12').nextElementSibling).toHaveTextContent('A conferir');
  expect(screen.getByText('Receita do anexo').nextElementSibling).toHaveTextContent('A conferir');
  expect(screen.queryByRole('button', { name: 'Anexo III' })).toBeNull();
});

test('referência residual não exibe Fator R sem atividade sujeita, inclusive na revisão', () => {
  const referencia = { fatorR: 0.3, receitaJanela: 480000, anexoDecidido: 'III' };
  const atividades = [{ anexoImplicito: 'I', valorInterno: 0, valorExterno: 0 }];
  const tela = render(<AnexosIndividual atividades={atividades} referencia={referencia} competencia="2026-11" />);
  expect(screen.queryByText('Fator R')).toBeNull();
  expect(screen.queryByText('FS12')).toBeNull();
  tela.rerender(<RevisaoIndividual formulario={{ atividades }} dados={{ referenciaFatorR: referencia }} resultado={{}} />);
  expect(screen.queryByText(/^Fator R:/)).toBeNull();
  tela.rerender(<RevisaoIndividual formulario={{ atividades: [{ sujeitoFatorR: true }] }} dados={{ referenciaFatorR: referencia }} resultado={{}} />);
  expect(screen.getByText('Fator R: 30%')).toBeVisible();
});

test('revisão conserva suspensão, fundamento e destino do formulário persistido', () => {
  render(<RevisaoIndividual resultado={{ dasValor: 10 }} dados={{}} formulario={{ atividades: [{ idAtividade: 10, descricao: 'Serviço salvo', valorInterno: 100, valorExterno: 0, codigoOutroMunicipio: '00123', outraUf: 'SP',
    exigibilidadesSuspensas: [{ codTributo: 1010, numeroProcesso: '12345', uf: 'SP', vara: '2ª Vara', motivo: 1, existeDeposito: false }],
    referenciasTributarias: [{ codigoTributo: 1010, tipo: 'exigibilidadesSuspensas', referencia: 'Fundamento salvo' }] }] }} />);
  expect(screen.getByText(/Exigibilidades suspensas:/)).toHaveTextContent('2ª Vara');
  expect(screen.getByText(/Referências locais:/)).toHaveTextContent('Fundamento salvo');
  expect(screen.getByText('Município de destino do ISS: 00123')).toBeVisible();
  expect(screen.getByText('UF de destino: SP')).toBeVisible();
});

test('revisão mostra grupo efetivamente salvo e transmissão mantém resumo enxuto', () => {
  const formulario = { atividades: [], grupoEstabelecimentos: { competencia: '2026-10', revisao: 4, matrizPortalClientId: 'p', estabelecimentos: [{ portalClientId: 'p', cnpj: '12345678000200' }] },
    totaisEstabelecimentos: [{ cnpj: '12345678000200', valorInterno: 0, valorExterno: 0 }], totaisConsolidados: { valorInterno: 0, valorExterno: 0 } };
  const tela = render(<RevisaoIndividual formulario={formulario} resultado={{ dasValor: 0 }} dados={{}} />);
  expect(screen.getByRole('region', { name: 'Distribuição salva' })).toHaveTextContent('12345678000200 · Matriz');
  expect(screen.queryByRole('spinbutton')).toBeNull();
  tela.rerender(<RevisaoIndividual formulario={formulario} resultado={{ dasValor: 0 }} dados={{}} transmitir />);
  expect(screen.queryByRole('region', { name: 'Distribuição salva' })).toBeNull();
});

test.each([0, 123.45])('transmitida mostra formulário comprovado %s sem habilitar ações', valor => {
  const dados = { estado: 'transmitida', faturamento: { interno: 999, externo: 888 }, rbt12: 999,
    portalClientId: 'p1', snapshot: { idempotencyKey: 'r1', numeroDeclaracao: 'd1' },
    formularioTransmitido: { portalClientId: 'p1', competencia: '2026-11', revisao: 'r1', numeroDeclaracao: 'd1',
      formulario: { atividades: [{ valorInterno: valor, valorExterno: 0 }] }, rbt12: 300 } };
  const tela = render(<ResumoIndividual dados={dados} competencia="2026-11" das={das} />);
  expect(screen.getByText('Receita interna').nextElementSibling).toHaveTextContent(valor === 0 ? '0,00' : '123,45');
  expect(screen.getByText('Receita acumulada RBT12').nextElementSibling).toHaveTextContent('300,00');
  expect(screen.queryByText('R$ 999,00')).toBeNull();
  for (const b of screen.getAllByRole('button')) expect(b).toBeDisabled();
  tela.rerender(<ResumoIndividual dados={dados} competencia="2026-12" das={das} />);
  expect(screen.getByText('Receita interna').nextElementSibling).toHaveTextContent('A conferir');
  expect(screen.getByRole('status')).toHaveTextContent('Formulário transmitido indisponível');
  tela.rerender(<ResumoIndividual dados={dados} competencia="2026-11" das={das} desatualizado />);
  expect(screen.getByText('Receita interna').nextElementSibling).toHaveTextContent('A conferir');
  for (const alteracao of [{ portalClientId: 'p2' }, { snapshot: { idempotencyKey: 'r2', numeroDeclaracao: 'd1' } },
    { snapshot: { idempotencyKey: 'r1', numeroDeclaracao: 'd2' } }]) {
    tela.rerender(<ResumoIndividual dados={{ ...dados, ...alteracao }} competencia="2026-11" das={das} />);
    expect(screen.getByText('Receita interna').nextElementSibling).toHaveTextContent('A conferir');
  }
});

test('transmitida sem prova não sugere faturamento das notas ou cálculo antigo', () => {
  render(<ResumoIndividual dados={{ estado: 'transmitida', faturamento: { interno: 999, externo: 888 }, rbt12: 999,
    calculoRecuperavel: { ...calculo, formulario: { atividades: [{ valorInterno: 777, valorExterno: 0 }] } } }} competencia="2026-11" das={das} />);
  expect(screen.getAllByText('A conferir')).toHaveLength(3);
  expect(screen.getByRole('status')).toHaveTextContent('Formulário transmitido indisponível');
  for (const b of screen.getAllByRole('button')) expect(b).toBeDisabled();
});

test('reabertura relida retoma cálculo sem liberar revisão ou transmissão anterior', () => {
  const dados = { estado: 'aberta', fluxoPgdas: { transmissao: { confirmada: true, declaracaoAnterior: true, reaberturaReferencia: 'reaberta:1' } } };
  const tela = render(<ResumoIndividual dados={dados} competencia="2026-11" das={das} />);
  expect(screen.getByRole('button', { name: 'Calcular' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Revisar / Fechar' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Transmitir' })).toBeDisabled();
  tela.rerender(<ResumoIndividual dados={{ ...dados, estado: 'erro_transmissao' }} competencia="2026-11" das={das} />);
  expect(screen.getByRole('button', { name: 'Calcular' })).toBeDisabled();
});

test.each([0, 123.45])('resumo e revisão usam receita salva %s, sem substituir pelas notas', valor => {
  const formulario = { atividades: [{ valorInterno: valor, valorExterno: 0 }] };
  const dados = { estado: 'calculada', faturamento: { interno: 999, externo: 888 }, calculoRecuperavel: { ...calculo, formulario } };
  const tela = render(<ResumoIndividual dados={dados} competencia="2026-11" das={das} />);
  const receita = () => screen.getByText('Receita interna').nextElementSibling.textContent;
  const salvo = receita();
  expect(salvo).toContain(valor === 0 ? '0,00' : '123,45');
  expect(screen.queryByText('R$ 999,00')).toBeNull();
  tela.rerender(<RevisaoIndividual formulario={formulario} dados={dados} resultado={calculo} />);
  expect(receita()).toBe(salvo);
  tela.rerender(<ResumoIndividual dados={dados} competencia="2026-11" das={das} desatualizado />);
  expect(receita()).toBe('A conferir');
  expect(screen.getByRole('button', { name: 'Revisar / Fechar' })).toBeDisabled();
});

test('revisão conserva tributo, tratamento e referências especiais por atividade', () => {
  render(<RevisaoIndividual resultado={{ dasValor: 10 }} formulario={{ atividades: [{
    idAtividade: 1, descricao: 'Atividade com tratamento', valorInterno: 100, valorExterno: 0,
    isencoes: [{ tributo: 'ISS', codigo: 'IS-1', referencia: 'Lei sintética 42', fundamento: 'Artigo 3' }],
  }] }} dados={{}} />);
  const tabela = within(screen.getByRole('region', { name: 'Classificações salvas' }));
  expect(tabela.getByText(/tributo: ISS/)).toHaveTextContent('referencia: Lei sintética 42');
  expect(tabela.getByText(/tributo: ISS/)).toHaveTextContent('fundamento: Artigo 3');
});

test('declaração anterior não bloqueia retificadora recuperada; transmissão atual continua bloqueada', () => {
  const dados = { estado: 'fechada', calculoRecuperavel: { ...calculo, intencao: 'RETIFICACAO' },
    fluxoPgdas: { transmissao: { confirmada: true, declaracaoAnterior: true } } };
  const { rerender } = render(<ResumoIndividual dados={dados} competencia="2026-11" das={das} />);
  expect(screen.getByRole('button', { name: 'Transmitir' })).toBeEnabled();
  rerender(<ResumoIndividual dados={{ ...dados, estado: 'transmitida' }} competencia="2026-11" das={das} />);
  expect(screen.getByRole('button', { name: 'Transmitir' })).toBeDisabled();
});
test('separa cálculo, confirmação e transmissão; zero permanece explícito', () => {
  const onEtapa = jest.fn();
  const { rerender } = render(<ResumoIndividual dados={{ estado: 'calculada', calculoRecuperavel: calculo }} competencia="2026-11" das={das} onEtapa={onEtapa} />);
  expect(screen.getByRole('button', { name: 'Transmitir' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Revisar / Fechar' }));
  expect(onEtapa).toHaveBeenCalledWith('revisar');
  expect(screen.getByText('R$ 0,00')).toBeVisible();
  expect(screen.getAllByText('A conferir')).toHaveLength(2);
  rerender(<ResumoIndividual dados={{ estado: 'fechada', calculoRecuperavel: calculo }} competencia="2026-11" das={das} onEtapa={onEtapa} />);
  expect(screen.getByRole('button', { name: 'Transmitir' })).toBeEnabled();
});
test.each([
  { estado: 'erro_transmissao' }, { estado: 'transmitindo' },
  { estado: 'fechada', fluxoPgdas: { transmissao: { tentativaLocalIncerta: true } } },
  { estado: 'calculada', fluxoPgdas: { transmissao: { confirmada: true } } },
])('incerteza ou confirmação fiscal não autoriza novo cálculo/entrega: %j', dados => {
  render(<ResumoIndividual dados={{ calculoRecuperavel: calculo, ...dados }} competencia="2026-11" das={das} />);
  for (const b of screen.getAllByRole('button')) expect(b).toBeDisabled();
});
test('não transforma III/V indefinido em dois anexos utilizados', () => {
  render(<AnexosIndividual atividades={[{ sujeitoFatorR: true, anexoImplicito: 'III' }]} competencia="2026-11" />);
  expect(screen.queryByRole('button', { name: 'Anexo III' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Anexo V' })).toBeNull();
  expect(screen.getByText(/Anexo III \/ V a conferir/)).toBeVisible();
});
test('cada anexo abre referência, sem fabricar faixa atual', () => {
  render(<AnexosIndividual atividades={[{ anexoImplicito: 'I' }, { sujeitoFatorR: true }]} referencia={{ fatorR: 0.3, anexoDecidido: 'III' }} folha12m={90000} competencia="2026-11" />);
  expect(screen.getByText('30%')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Anexo I' }));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getAllByRole('row')).toHaveLength(7);
  expect(dialog.getByText(/nenhuma linha foi presumida/)).toBeVisible();
});

test('destaca a faixa da base proporcional do domínio, sem usar receita efetiva', () => {
  render(<AnexosIndividual atividades={[{ anexoImplicito: 'I' }]} competencia="2026-11"
    baseEnquadramento={{ valor: 480000, competencia: '2026-11', politica: { competencia: '2026-11', fase: 'INICIO_ATIVIDADE' }, fundamento: 'Referência do domínio' }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Anexo I' }));
  const atual = screen.getByText('Atual').closest('tr');
  expect(atual).toHaveClass('ap-ind-faixa-atual');
  expect(atual).toHaveTextContent('3ª');
  expect(screen.getByText('Referência do domínio')).toBeVisible();
});

test('não destaca base de outra competência', () => {
  render(<AnexosIndividual atividades={[{ anexoImplicito: 'I' }]} competencia="2026-11"
    baseEnquadramento={{ valor: 480000, competencia: '2026-10', politica: { competencia: '2026-10' } }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Anexo I' }));
  expect(screen.queryByText('Atual')).toBeNull();
});
test('revisão usa formulário salvo; composições são independentes e somente leitura', () => {
  render(<RevisaoIndividual resultado={{ dasValor: 12, rbt12: 300, rbt12Base: { detalhePorMes: [{ pa: '2026-10', valorInterno: 300, valorExterno: 0 }] } }} formulario={{ atividades: [{ descricao: 'Serviço', anexoImplicito: 'III', valorInterno: 200, valorExterno: 0 }], folhaMensal12: [{ pa: '2026-10', valor: 0 }] }} dados={{ faturamento: { interno: 999 }, rbt12Consumido: { detalhePorMes: [{ pa: '2026-10', valorInterno: 300, valorExterno: 0 }] } }} />);
  expect(screen.queryByText('R$ 999,00')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /^FS12/ }));
  expect(screen.getByRole('region', { name: 'FS12 do cálculo salvo' })).toHaveTextContent('R$ 0,00');
  fireEvent.click(screen.getByRole('button', { name: 'Composição da RBT12' }));
  expect(screen.queryByRole('region', { name: 'FS12 do cálculo salvo' })).toBeNull();
  expect(screen.getByRole('dialog', { name: 'Composição da RBT12' })).toHaveTextContent('R$ 300,00');
  expect(screen.queryByRole('spinbutton')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
  expect(screen.getByText('Repartição dos tributos')).toBeVisible();
  expect(screen.getByText(/nenhum valor foi estimado/)).toBeVisible();
});

test('declaração oficial distinta não exibe formulário e DAS locais como vigentes', () => {
  render(<ResumoIndividual competencia="2026-11" das={{ label: 'DAS transmitido', valor: 777 }} dados={{ estado: 'transmitida', portalClientId: 'p1', snapshot: { idempotencyKey: 'r1', numeroDeclaracao: 'd1' }, fluxoPgdas: { transmissao: { confirmada: true, numeroDeclaracao: 'd2' } }, formularioTransmitido: { portalClientId: 'p1', competencia: '2026-11', revisao: 'r1', numeroDeclaracao: 'd1', formulario: { atividades: [{ valorInterno: 999, valorExterno: 0 }] } } }} />);
  expect(screen.queryByText('R$ 999,00')).toBeNull();
  expect(screen.queryByText('R$ 777,00')).toBeNull();
  for (const b of screen.getAllByRole('button')) expect(b).toBeDisabled();
});
test.each([[200, 12, '6%'], [0, 0, '—'], [null, 12, '—']])('percentual efetivo usa receita conhecida e positiva %s', (receita, dasValor, esperado) => {
  render(<RevisaoIndividual resultado={{ dasValor }} formulario={{ atividades: [{ valorInterno: receita, valorExterno: 0 }] }} />);
  expect(screen.getByText(/Percentual efetivo sobre a receita:/)).toHaveTextContent(esperado);
});
test('transmissão apresenta apenas total, DAS e anexos sem duplicar revisão', () => {
  render(<RevisaoIndividual transmitir resultado={{ dasValor: 12 }} formulario={{ atividades: [{ anexoImplicito: 'III', valorInterno: 200, valorExterno: 0 }] }} />);
  expect(screen.getByText('Receita total')).toBeVisible();
  expect(screen.queryByText('Repartição dos tributos')).toBeNull();
  expect(screen.queryByText('Receita interna')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});
test('nominal exige prova do domínio vinculada ao cálculo', () => {
  const props = { resultado: { calculoId: 'c1', dasValor: 12 }, formulario: { atividades: [{ anexoImplicito: 'III', valorInterno: 200, valorExterno: 0 }] }, dados: { competencia: '2026-10', aliquotasNominais: { competencia: '2026-10', calculoId: 'c1', valores: { III: 0.113 } } } };
  const tela = render(<RevisaoIndividual {...props} />);
  expect(screen.getByText('11,3%')).toBeVisible();
  tela.rerender(<RevisaoIndividual {...props} resultado={{ ...props.resultado, calculoId: 'c2' }} />);
  expect(screen.queryByText('11,3%')).toBeNull();
});

test('revisão prioriza a composição do resultado sobre a base anterior', () => {
  render(<RevisaoIndividual resultado={{ rbt12Base: { detalhePorMes: [{ pa: '2026-10', valorInterno: 0, valorExterno: 0 }] } }}
    dados={{ rbt12Consumido: { detalhePorMes: [{ pa: '2026-09', valorInterno: 999, valorExterno: 0 }] } }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Composição da RBT12' }));
  expect(screen.getByRole('dialog', { name: 'Composição da RBT12' })).toHaveTextContent('10/2026');
  expect(screen.queryByText('09/2026')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

test.each([
  ['c1', 'ORIGINAL', true],
  ['c2', 'ORIGINAL', false],
  ['', 'ORIGINAL', false],
  ['c1', 'RETIFICACAO', false],
  ['c1', undefined, false],
])('composição recuperada exige mesmo cálculo e intenção: %s %s', (calculoId, intencao, aceita) => {
  render(<RevisaoIndividual resultado={{ calculoId, intencao, rbt12: 999 }} dados={{
    calculoRecuperavel: { calculoId: 'c1', intencao: 'ORIGINAL', rbt12: 144.36 },
    rbt12Consumido: { detalhePorMes: [{ pa: '2026-10', valorInterno: 36.09, valorExterno: 0 }] },
  }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Composição da RBT12' }));
  const dialog = screen.getByRole('dialog');
  expect(dialog).not.toHaveTextContent('999,00');
  if (aceita) {
    expect(dialog).toHaveTextContent('10/2026');
    expect(dialog).toHaveTextContent('36,09');
    expect(within(dialog).getByText('Total RBT12').closest('tr')).toHaveTextContent('144,36');
  } else {
    expect(dialog).not.toHaveTextContent('10/2026');
    expect(dialog).not.toHaveTextContent('144,36');
    expect(dialog).toHaveTextContent('A conferir');
  }
});

test('composição vazia fornecida no resultado não recupera série anterior', () => {
  render(<RevisaoIndividual resultado={{ calculoId: 'c1', intencao: 'ORIGINAL', rbt12Base: { detalhePorMes: [] } }} dados={{
    calculoRecuperavel: { calculoId: 'c1', intencao: 'ORIGINAL', rbt12: 999 },
    rbt12Consumido: { rbt12: 999, detalhePorMes: [{ pa: '2026-09', valorInterno: 999, valorExterno: 0 }] },
  }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Composição da RBT12' }));
  expect(screen.getByRole('dialog')).toHaveTextContent('A conferir');
  expect(screen.getByRole('dialog')).not.toHaveTextContent('999');
  expect(screen.queryByText('09/2026')).toBeNull();
});

test('situação e referência continuam legíveis na etapa bloqueada sem promover tentativa incerta', () => {
  render(<ResumoIndividual dados={{ estado: 'transmitindo', fluxoPgdas: { transmissao: {
    confirmada: true, origem: 'EXTERNA', numeroDeclaracao: 'historica-1', tentativaLocalIncerta: true,
  } } }} competencia="2026-11" das={das} onEtapa={jest.fn()} />);
  const etapa = screen.getByRole('button', { name: 'Transmitir' }).closest('.ap-ind-etapa');
  expect(within(etapa).getByRole('button')).toBeDisabled();
  expect(etapa).toHaveTextContent('origem da transmissão não comprovada');
  expect(etapa).toHaveTextContent('historica-1');
  expect(etapa).toHaveTextContent('não comprova o resultado dessa tentativa');
  expect(etapa).toHaveTextContent('Transmissão aguardando confirmação.');
});

test('RBT12 do anexo usa base entregue, não receita da janela', () => {
  const props = { atividades: [{ sujeitoFatorR: true }], referencia: { anexoDecidido: 'III', receitaJanela: 36.09 }, rbt12: 144.36 };
  const { rerender } = render(<AnexosIndividual {...props} />);
  expect(screen.getByText('RBT12').parentElement).toHaveTextContent('144,36');
  rerender(<AnexosIndividual {...props} rbt12={undefined} />);
  expect(screen.getByText('RBT12').parentElement).toHaveTextContent('A conferir');
  rerender(<AnexosIndividual {...props} rbt12={0} />);
  expect(screen.getByText('RBT12').parentElement).toHaveTextContent('0,00');
});
test('composição não usa série de outra revisão e Escape retorna à revisão', () => {
  render(<RevisaoIndividual resultado={{ rbt12: 144.36 }} formulario={{}} dados={{ rbt12Consumido: { detalhePorMes: [{ pa: '2026-10', valorInterno: 36.09, valorExterno: 0 }] } }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Composição da RBT12' }));
  expect(screen.getByRole('dialog')).toHaveTextContent('A conferir');
  expect(screen.getByRole('dialog')).not.toHaveTextContent('36,09');
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByText('Repartição dos tributos')).toBeVisible();
});

test('consulta FS12 salva em diálogo sem campos de gravação', () => {
  render(<RevisaoIndividual resultado={{}} dados={{}} formulario={{ atividades: [], folhaMensal12: [{ pa: '2026-10', valor: 20 }, { pa: '2026-09', valor: 10 }] }} />);
  fireEvent.click(screen.getByRole('button', { name: /FS12/ }));
  const dialogo = screen.getByRole('dialog', { name: 'FS12' });
  expect(within(dialogo).queryByRole('textbox')).not.toBeInTheDocument();
  expect(within(dialogo).getByText(/Total da FS12/)).toHaveTextContent('30,00');
  const linhas = within(dialogo).getAllByRole('row');
  expect(linhas[1]).toHaveTextContent('2026-09');
  expect(linhas[2]).toHaveTextContent('2026-10');
  fireEvent.keyDown(dialogo, { key: 'Escape' });
  expect(screen.queryByRole('dialog', { name: 'FS12' })).not.toBeInTheDocument();
});

test('filial preserva receita local e bloqueia ações centrais', () => {
  const { container } = render(<ResumoIndividual competencia="2026-11" dados={{ estado: 'aberta', faturamento: { interno: 999, externo: 999 } }} local={{ grupo: true, papel: 'FILIAL', formulario: { semMovimento: true } }} das={{ label: 'DAS', valor: 999 }} onEtapa={jest.fn()} />);
  expect(screen.getByRole('button', { name: 'Transmitir' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Revisar / Fechar' })).toBeDisabled();
  expect(container.textContent).not.toContain('999');
});
