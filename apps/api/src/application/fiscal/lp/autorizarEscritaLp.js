import { contextoSerproAtual } from '../serpro/serproCallContext.js';
import { autorizarCustodiaInss } from '../serpro/SerproDctfwebService.js';
const recusar=()=>Object.assign(new Error('Acesso atual à guia não confirmado.'),{code:'forbidden',status:403});
export async function autorizarEscritaLp(db, portalClientId, {guia, contatoId} = {}) {
  const userId=contextoSerproAtual().userId;
  if (contatoId) {
    await db.$queryRaw`SELECT "id" FROM "contatos_whatsapp" WHERE "id" = ${contatoId} FOR SHARE`;
    const contato=await db.contatoWhatsapp.findUnique({where:{id:contatoId}});
    if (!contato || contato.portalClientId!==portalClientId || !contato.ativo || !contato.optInEm || !guia?.liberadaCliente || guia.status!=='PROCESSED') throw recusar();
    if (!userId && !contato.userId) return;
    if (contato.userId!==userId) throw recusar();
  }
  if (userId && guia) {
    await db.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR SHARE`;
    const user=await db.user.findUnique({where:{id:userId}});
    if (user?.status!=='active') throw recusar();
    if (user.accountType==='CLIENT') {
      await db.$queryRaw`SELECT "id" FROM "CompanyClientUser" WHERE "companyId" = ${portalClientId} AND "userId" = ${userId} FOR SHARE`;
      const link=await db.companyClientUser.findUnique({where:{companyId_userId:{companyId:portalClientId,userId}}});
      if (link?.status!=='ACTIVE' || !guia.liberadaCliente || guia.portalClientId!==portalClientId || guia.status!=='PROCESSED') throw recusar();
      return;
    }
  }
  return autorizarCustodiaInss(db,portalClientId,'presumido');
}
