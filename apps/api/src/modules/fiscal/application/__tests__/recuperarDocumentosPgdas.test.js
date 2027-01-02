import { recuperarDocumentosPgdas, consultarDocumentosPgdas } from '../recuperarDocumentosPgdas.js';
const entrada = { portalClientId: 'p1', competencia: '2026-10', confirmCompetencia: '2026-10' };
function fixture() {
  const estado = { company: { id: 'p1', cnpj: '12345678000199' } };
  const portas = { autorizar: jest.fn(async () => {}), ler: jest.fn(async () => estado),
    registrarConsulta: jest.fn(async dados => { estado.consulta = dados; }),
    consultarIndice: jest.fn(async () => ({ status: 200, dados: JSON.stringify([{ numeroDeclaracao: 'oficial' }]) })),
    recuperarExtrato: jest.fn(async () => { estado.disponibilidade = { declaracao: { ok: true }, recibo: { ok: true } }; estado.circular = { portalClientId:'p1', competencia:'2026-10', pgdasNumeroDeclaracao: 'oficial', pgdasDeclaracaoFileId: 'd', pgdasReciboFileId: 'r', dasTotal: 100 }; }),
    recuperarGuia: jest.fn(async () => { estado.disponibilidade.guia = { ok:true, guiaId:'g', hash:'hash-validado', portalClientId:'p1', competencia:'2026-10', numeroDeclaracao:'oficial' }; estado.guide = { id: 'g', hash:'hash-validado', portalClientId:'p1', competencia:'2026-10', extracted: { pgdasNumeroDeclaracao: 'oficial' }, pdfBytes: Buffer.from('%PDF'), valor: 100 }; }) };
  return { estado, portas };
}
test('consulta não recebe nem executa efeitos', async () => { const { portas } = fixture(); await consultarDocumentosPgdas(entrada, portas); expect(portas.consultarIndice).not.toHaveBeenCalled(); expect(portas.recuperarGuia).not.toHaveBeenCalled(); });
test('negação ocorre antes de ler ou consultar', async () => {
  const { portas } = fixture(); portas.autorizar.mockRejectedValue(Object.assign(new Error('negado'), { code: 'ACESSO_NEGADO' }));
  await expect(recuperarDocumentosPgdas(entrada, portas)).rejects.toThrow(); expect(portas.ler).not.toHaveBeenCalled();
});
test('recupera documentos depois da prova oficial sem calcular ou transmitir', async () => {
  const { portas } = fixture(); const out = await recuperarDocumentosPgdas(entrada, portas);
  expect(out.completos).toBe(true); expect(out.origem).toBe('DESCONHECIDA'); expect(out.numeroDeclaracao).toBe('oficial');
});
test('falha documental preserva confirmação oficial e impede outro despacho', async () => {
  const { portas } = fixture(); portas.recuperarExtrato.mockRejectedValue(new Error('falha'));
  const out = await recuperarDocumentosPgdas(entrada, portas); expect(out.partial).toBe(true); expect(out.transmissao.confirmada).toBe(true); expect(portas.recuperarGuia).not.toHaveBeenCalled();
});
test('índice ambíguo não despacha nem persiste documentos', async () => {
  const { portas } = fixture(); portas.consultarIndice.mockResolvedValue({ dados: '[{"numeroDeclaracao":"1"},{"numeroDeclaracao":"2"}]' });
  await expect(recuperarDocumentosPgdas(entrada, portas)).rejects.toThrow(); expect(portas.recuperarExtrato).not.toHaveBeenCalled();
});
test('repetição com documentos completos só lê', async () => {
  const { portas } = fixture(); await recuperarDocumentosPgdas(entrada, portas); portas.consultarIndice.mockClear();
  expect((await recuperarDocumentosPgdas(entrada, portas)).completos).toBe(true); expect(portas.consultarIndice).not.toHaveBeenCalled();
});

test('reconciliação explícita confere versão mesmo completa e reutiliza os mesmos documentos', async () => {
  const { portas } = fixture();
  await recuperarDocumentosPgdas(entrada, portas);
  portas.consultarIndice.mockClear(); portas.recuperarExtrato.mockClear(); portas.recuperarGuia.mockClear();
  const out = await recuperarDocumentosPgdas({ ...entrada, reconciliarVersao: true }, portas);
  expect(out.completos).toBe(true);
  expect(portas.consultarIndice).toHaveBeenCalledTimes(1);
  expect(portas.recuperarExtrato).not.toHaveBeenCalled();
  expect(portas.recuperarGuia).not.toHaveBeenCalled();
});

test('reconciliação de versão diferente não atribui declaração externa ao cálculo local', async () => {
  const { estado, portas } = fixture();
  await recuperarDocumentosPgdas(entrada, portas);
  estado.snapshot = { numeroDeclaracao: 'local', estado: 'transmitida' };
  const snapshot = estado.snapshot;
  portas.consultarIndice.mockResolvedValue({ dados: [{ numeroDeclaracao: 'outra-versao' }] });
  portas.recuperarExtrato.mockImplementation(async () => { estado.circular.pgdasNumeroDeclaracao = 'outra-versao'; });
  const out = await recuperarDocumentosPgdas({ ...entrada, reconciliarVersao: true }, portas);
  expect(out.numeroDeclaracao).toBe('outra-versao');
  expect(out.origem).toBe('DESCONHECIDA');
  expect(portas.recuperarExtrato).toHaveBeenLastCalledWith(expect.objectContaining({ numeroDeclaracao: 'outra-versao' }));
  expect(estado.snapshot).toBe(snapshot);
});
test('revogação durante consulta interrompe antes da persistência', async () => {
  const { portas } = fixture(); portas.autorizar.mockResolvedValueOnce().mockRejectedValue(Object.assign(new Error('revogado'), { code: 'ACESSO_NEGADO' }));
  await expect(recuperarDocumentosPgdas(entrada, portas)).rejects.toThrow(); expect(portas.recuperarExtrato).not.toHaveBeenCalled();
});

test('prova persistida precede documentos e sobrevive à reabertura após falha', async () => {
  const { estado, portas } = fixture(); portas.recuperarExtrato.mockRejectedValue(new Error('storage'));
  await recuperarDocumentosPgdas(entrada, portas);
  expect(portas.registrarConsulta).toHaveBeenCalledWith(expect.objectContaining({ numeroDeclaracao: 'oficial', cnpj: estado.company.cnpj }));
  const reaberto = await consultarDocumentosPgdas(entrada, portas);
  expect(reaberto.transmissao.confirmada).toBe(true); expect(reaberto.origem).toBe('DESCONHECIDA'); expect(reaberto.partial).toBe(true);
});
test('falha ao persistir evidência impede próximo despacho', async () => {
  const { portas } = fixture(); portas.registrarConsulta.mockRejectedValue(new Error('db'));
  await expect(recuperarDocumentosPgdas(entrada, portas)).rejects.toThrow('db'); expect(portas.recuperarExtrato).not.toHaveBeenCalled();
});

describe('revalidação explícita de valores da mesma declaração', () => {
  async function divergente(campo) {
    const f = fixture(); await recuperarDocumentosPgdas(entrada, f.portas);
    Object.assign(f.estado.circular, { portalClientId: 'p1', competencia: '2026-10', receitaBruta: 1000 });
    f.estado.snapshot = { portalClientId: 'p1', competencia: '2026-10', estado: 'transmitida', numeroDeclaracao: 'oficial', receitaInterna: 1000, receitaExterna: 0, dasRetornadoSerpro: 100 };
    f.estado.circular[campo === 'receita' ? 'receitaBruta' : 'dasTotal'] += 1;
    f.portas.recuperarExtrato.mockClear(); f.portas.recuperarGuia.mockClear(); f.portas.consultarIndice.mockClear();
    return f;
  }
  test.each(['receita', 'das'])('revalida %s sem alterar snapshot e sem segunda consulta de índice', async campo => {
    const { estado, portas } = await divergente(campo); const snapshot = JSON.stringify(estado.snapshot);
    portas.recuperarExtrato.mockImplementation(async () => { estado.circular.receitaBruta = 1000; estado.circular.dasTotal = 100; });
    const out = await recuperarDocumentosPgdas({ ...entrada, reconciliarVersao: true }, portas);
    expect(portas.recuperarExtrato).toHaveBeenCalledTimes(1);
    expect(portas.recuperarExtrato).toHaveBeenCalledWith(expect.objectContaining({ atualizar: true, numeroDeclaracao: 'oficial', indiceExistente: expect.any(Object) }));
    expect(portas.consultarIndice).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({ completos: true, partial: false, origem: 'DESCONHECIDA' });
    expect(JSON.stringify(estado.snapshot)).toBe(snapshot);
  });
  test.each(['persiste', 'ausente', 'falha'])('não anuncia reconciliação quando %s', async modo => {
    const { estado, portas } = await divergente('receita');
    portas.recuperarExtrato.mockImplementation(async () => {
      if (modo === 'ausente') estado.circular.receitaBruta = null;
      if (modo === 'falha') throw Error('storage');
    });
    const out = await recuperarDocumentosPgdas({ ...entrada, reconciliarVersao: true }, portas);
    expect(out).toMatchObject({ completos: false, partial: true });
    expect(out.pendencias.length).toBeGreaterThan(0); expect(portas.recuperarGuia).not.toHaveBeenCalled();
  });
  test('sem pedido explícito não atualiza cópia completa divergente', async () => {
    const { portas } = await divergente('das'); await recuperarDocumentosPgdas(entrada, portas);
    expect(portas.recuperarExtrato).not.toHaveBeenCalled(); expect(portas.consultarIndice).not.toHaveBeenCalled();
  });
  test('revogação após índice impede revalidação e qualquer outro despacho', async () => {
    const { portas } = await divergente('das');
    portas.autorizar.mockResolvedValueOnce().mockResolvedValueOnce().mockRejectedValue(Object.assign(Error('revogado'), { status: 403 }));
    await expect(recuperarDocumentosPgdas({ ...entrada, reconciliarVersao: true }, portas)).rejects.toMatchObject({ status: 403 });
    expect(portas.recuperarExtrato).not.toHaveBeenCalled(); expect(portas.recuperarGuia).not.toHaveBeenCalled();
  });
});

test.each(['indice','documento'])('010 consumidor preserva fatos e mensagem literal na falha de %s',async modo=>{
  const {estado,portas}=fixture();
  estado.circular={portalClientId:'p1',competencia:'2026-10',pgdasNumeroDeclaracao:'A',dasTotal:0,metadata:{declaracaoConfirmadaEm:'2026-10-31',declaracaoPendente:'B'}};
  const antes=JSON.stringify(estado.circular);
  if(modo==='indice') {
    portas.consultarIndice.mockResolvedValue({dados:[]});
    await expect(recuperarDocumentosPgdas(entrada,portas)).rejects.toThrow('Não foi possível concluir a consulta. Tente novamente.');
    expect(portas.registrarConsulta).not.toHaveBeenCalled();
  } else {
    portas.recuperarExtrato.mockRejectedValue(Error('incomplete'));
    const out=await recuperarDocumentosPgdas(entrada,portas);
    expect(out.pendencias.some(p=>p.mensagem==='Não foi possível concluir a consulta. Tente novamente.')).toBe(true);
  }
  expect(JSON.stringify(estado.circular)).toBe(antes);
  expect(portas.recuperarGuia).not.toHaveBeenCalled();
});
