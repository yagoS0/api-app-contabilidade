import PDFDocument from 'pdfkit';
import { randomUUID } from 'node:crypto';
import { prisma as db } from '../../../../infrastructure/db/prisma.js';
import { comContextoSerpro } from '../../serpro/serproCallContext.js';
import { provisionarLpDaDeclaracao } from '../LucroPresumidoProvisaoService.js';
import { evidenciaDeclaracaoLp } from '../provaDeclaracaoLp.js';
import { diagnosticarCircularesLp, generateProvisionsFromGuide } from '../../../accounting/GuideToProvisionService.js';

const competencia = '2026-08';
const suite = process.env.ALTAN_TESTE_POSTGRES === '1' ? describe : describe.skip;
const pdf = texto => new Promise(resolve => {
  const doc = new PDFDocument({ compress:false }), chunks = [];
  doc.on('data', b => chunks.push(b));
  doc.on('end', () => resolve(Buffer.concat(chunks)));
  doc.text(texto);
  doc.end();
});

suite('LP70 proteção das partidas por declaração comprovada', () => {
  let portalClientId, cnpj, userId;
  beforeAll(() => {
    const url = new URL(process.env.DATABASE_URL);
    if (url.hostname !== '127.0.0.1' || url.port !== '55490' || url.pathname !== '/altan_piloto_governance_test') throw Error('isolated PG required');
  });
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    const u = await db.user.create({ data:{ email:randomUUID()+'@example.test', passwordHash:'SYNTHETIC', status:'active', accountType:'FIRM', role:'contador' } });
    userId = u.id;
    cnpj = (BigInt('0x'+randomUUID().replace(/-/g,''))%100000000000000n).toString().padStart(14,'0');
    const client = await db.client.create({ data:{ name:'SYNTHETIC', email:u.email, login:randomUUID(), passwordHash:'SYNTHETIC' } });
    const company = await db.company.create({ data:{ clientId:client.id, razaoSocial:'LP70 SYNTHETIC', cnpj, atividades:[], regimeTributario:'LUCRO_PRESUMIDO' } });
    portalClientId = (await db.portalClient.create({ data:{ razao:'LP70 SYNTHETIC', cnpj, companyId:company.id } })).id;
    await db.companyFirmAccess.create({ data:{ companyId:portalClientId, userId, status:'ACTIVE', role:'ACCOUNTANT' } });
  });
  const declarar = async (versao=1, retirar=false) => {
    const linhas = ['Relatório da Declaração Completa - DCTFWeb','CNPJ',cnpj,'Período apuração','08/2026',
      'Número do Recibo','SYNTHETIC'+versao,...(versao > 1 ? ['Número do Recibo da Declaração Retificada','SYNTHETIC'+(versao-1)] : []),
      'Transmissão','0'+versao+'/09/2026'];
    for (const [codigo, nome] of [['2172','COFINS'],...(retirar ? [] : [['8109','PIS']])]) {
      linhas.push('Código da Receita',codigo,'Descrição',nome,'Débito Apurado',versao+'00,00','Saldo a Pagar','0,00');
    }
    const evidencia = evidenciaDeclaracaoLp(await pdf(linhas.join('\n')));
    return comContextoSerpro({ userId, origem:'LP70_SYNTHETIC' }, () => provisionarLpDaDeclaracao({ portalClientId,cnpj,competencia,evidencia }));
  };
  const pis = () => db.accountingEntry.findFirst({ where:{portalClientId,eventType:'DARF_PIS'},include:{lines:{orderBy:{ordem:'asc'}}} });
  const posicao = async () => (await diagnosticarCircularesLp(db,{portalClientId,competencias:[competencia,'2026-09']}))[competencia];
  test.each(['conta','valor','historico','manual','desvinculada','confirmada'])('alteração de %s resiste à substituição, replay e remoção', async modo => {
    await declarar();
    const inicial = await pis();
    if (modo === 'conta' || modo === 'valor') {
      await db.accountingEntryLine.updateMany({ where:{ entryId:inicial.id }, data:modo === 'conta' ? {conta:'CONTA DO CONTADOR'} : {valor:87} });
    } else {
      const data = { historico:{historico:'Manual do contador'}, manual:{origem:'MANUAL'}, desvinculada:{sourceGuideId:null}, confirmada:{status:'CONFIRMADO'} }[modo];
      await db.accountingEntry.update({where:{id:inicial.id},data});
    }
    const antes = await pis();
    const aviso = modo === 'desvinculada' ? 'LP_VINCULO_NAO_COMPROVADO' : 'LP_LANCAMENTO_MANUAL';
    for (const [versao,remover] of [[2,false],[2,false],[3,true]]) {
      const r = await declarar(versao,remover);
      expect(await pis()).toEqual(antes);
      expect(r.warnings).toContainEqual(expect.objectContaining({companyId:portalClientId,competencia,code:aviso}));
      const vista = await posicao();
      expect(vista.principais).toMatchObject({ PIS:remover?0:200, COFINS:versao*100 });
      expect(vista.warnings).toContainEqual(expect.objectContaining({code:aviso}));
      const circular = await db.companyMonthlyCircular.findUnique({where:{portalClientId_competencia:{portalClientId,competencia}}});
      expect(circular.acrescimos.PIS?.principal ?? 0).toBe(remover ? 0 : 200);
      const cofins = await db.accountingEntry.findFirst({where:{portalClientId,eventType:'DARF_COFINS'},include:{lines:true}});
      expect(cofins.lines.map(x=>Number(x.valor))).toEqual([versao*100,versao*100]);
    }
  });
  test('fechada preserva lançamentos e expõe principal vigente sem bytes do PDF',async()=>{
    await declarar();
    const antes = await pis();
    await db.companyMonthlyCircular.update({where:{portalClientId_competencia:{portalClientId,competencia}},data:{fechadoContabilEm:new Date()}});
    await declarar(2);
    expect(await pis()).toEqual(antes);
    const vista = await posicao();
    expect(vista.principais.PIS).toBe(200);
    expect(vista.warnings.map(w=>w.code)).toEqual(expect.arrayContaining(['MES_FECHADO','LP_DIVERGENCIA_CONTABIL']));
    expect(JSON.stringify(vista)).not.toMatch(/pdfBase64|sha256|assinatura/);
  });
  test('a leitura recusa prova adulterada ou sem vínculo da própria empresa',async()=>{
    const {guideId} = await declarar();
    const guia = await db.guide.findUnique({where:{id:guideId}});
    const extr = guia.extracted;
    await db.guide.update({where:{id:guideId},data:{extracted:{...extr,declaracaoLp:{...extr.declaracaoLp,pdfBase64:'AAAA'}}}});
    expect(await posicao()).toMatchObject({principais:null,warnings:[{code:'LP_DECLARACAO_NAO_COMPROVADA'}]});
  });

  test('lançamento avulso não bloqueia atualização da partida automática comprovada',async()=>{
    const {guideId}=await declarar();
    const manual=await db.accountingEntry.create({data:{portalClientId,competencia,eventType:'DARF_PIS',tipo:'PROVISAO',subtipo:'PIS',data:new Date('2026-08-31T00:00:00Z'),historico:'Manual',origem:'MANUAL'}});
    const r=await declarar(2);
    expect(r.warnings.map(w=>w.code)).toContain('LP_LANCAMENTO_MANUAL');
    expect(await db.accountingEntry.findUnique({where:{id:manual.id}})).toEqual(manual);
    const auto=await db.accountingEntry.findFirst({where:{sourceGuideId:guideId,eventType:'DARF_PIS'},include:{lines:true}});
    expect(auto.lines.map(x=>Number(x.valor))).toEqual([200,200]);
  });
  test('provisão legada sem prova é preservada e avisada',async()=>{
    await declarar();
    const antes=await pis();
    await db.appSetting.update({where:{key:'lp:provisao:'+encodeURIComponent(portalClientId)+':'+competencia},data:{value:{}}});
    const r=await declarar(2);
    expect(r.warnings.map(w=>w.code)).toContain('LP_VINCULO_NAO_COMPROVADO');
    expect(await pis()).toEqual(antes);
    expect((await posicao()).principais.PIS).toBe(200);
  });
  test('ordem incerta conserva o último principal e não autoriza reprocessamento',async()=>{
    const {guideId}=await declarar();
    const antes=await pis();
    const guia=await db.guide.findUnique({where:{id:guideId}});
    await db.guide.update({where:{id:guideId},data:{extracted:{...guia.extracted,ordemDeclaracaoLpPendente:true}}});
    await expect(generateProvisionsFromGuide({guideId})).rejects.toThrow('Não foi possível identificar a declaração vigente.');
    expect(await posicao()).toMatchObject({principais:{PIS:100},warnings:[{code:'LP_ORDEM_DECLARACAO_INDEFINIDA'}]});
    expect(await pis()).toEqual(antes);
  });
});
