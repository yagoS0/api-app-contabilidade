// Synthetic PostgreSQL identity only; no routine authorization or declaration is invented.
import { randomUUID, createHash } from 'node:crypto';

export async function criarEmpresaFiscalDas(db, { papel = 'MATRIZ', portalId = null, autorId = null } = {}) {
  const id = portalId || randomUUID();
  const raiz = BigInt('0x' + id.replace(/-/g, '').slice(0, 6)).toString().padStart(8, '0');
  let cnpj = raiz + '0001';
  for (const pesos of ['543298765432', '6543298765432']) {
    const resto = [...cnpj].reduce((s, d, i) => s + Number(d) * Number(pesos[i]), 0) % 11;
    cnpj += resto < 2 ? '0' : String(11 - resto);
  }
  const actor = autorId || randomUUID(), org = randomUUID(), carteira = randomUUID();
  const hash = createHash('sha256').update(id).digest('hex');
  const portal = await db.$transaction(async tx => {
    if (!autorId) await tx.user.create({ data: { id: actor, email: actor + '@example.test', passwordHash: 'SYNTHETIC', role: 'contador', status: 'active', accountType: 'FIRM' } });
    const client = await tx.client.create({ data: { name: 'SYNTHETIC', login: id, email: id + '@example.test', passwordHash: 'SYNTHETIC' } });
    const co = await tx.company.create({ data: { clientId: client.id, razaoSocial: 'SYNTHETIC', cnpj, atividades: [] } });
    const row = portalId
      ? await tx.portalClient.update({ where: { id }, data: { companyId: co.id, cnpj } })
      : await tx.portalClient.create({ data: { id, companyId: co.id, razao: 'DAS44 SYNTHETIC ' + id, cnpj } });
    if (!portalId) await tx.companyFirmAccess.create({ data: { companyId: id, userId: actor, role: 'ACCOUNTANT', status: 'ACTIVE' } });
    await tx.$queryRaw`SELECT set_config('altan.user_id',${actor},true), set_config('altan.org_id',${org},true)`;
    await tx.$executeRaw`INSERT INTO sn_organizacao (id,referencia_admin,nome,estado,prova_titularidade,origem_titularidade,verificada_por,verificada_em,autor_id,correlacao,hash_fonte)
      VALUES (${org}::uuid,${id},'SYNTHETIC','ATIVA',${hash},'QA',${actor},now(),${actor},gen_random_uuid(),${hash})`;
    await tx.$executeRaw`INSERT INTO sn_membro (org_id,usuario_id,papel,inicio,estado,autor_id,correlacao,hash_fonte)
      VALUES (${org}::uuid,${actor},'ADMIN',now()-interval '1 day','ATIVO',${actor},gen_random_uuid(),${hash})`;
    await tx.$executeRaw`INSERT INTO sn_carteira (id,org_id,raiz,identidade_fiscal,jurisdicao,prova_titularidade,origem_titularidade,estado,autor_id,correlacao,hash_fonte)
      VALUES (${carteira}::uuid,${org}::uuid,${raiz},${hash},'BR',${hash},'QA','ATIVA',${actor},gen_random_uuid(),${hash})`;
    await tx.$executeRaw`INSERT INTO sn_vinculo (id,org_id,carteira_id,portal_id,empresa_id,cnpj_completo,papel,situacao,inicio,prova_titularidade,origem_titularidade,autor_id,correlacao,hash_fonte)
      VALUES (gen_random_uuid(),${org}::uuid,${carteira}::uuid,${id},${co.id},${cnpj},${papel},'ATIVO','2026-01-01',${hash},'QA',${actor},gen_random_uuid(),${hash})`;
    return row;
  }, { isolationLevel: 'Serializable' });
  portal.fixtureActor = actor;
  portal.fixtureAction = randomUUID();
  return portal;
}
