import { papelEscritorio } from '../../modules/identity/public.js';
export async function autorizarEscritaUpload(db, guia, autorId, destino, cnpjExtraido) {
  if (!autorId) throw Object.assign(new Error('Acesso não confirmado.'), {code:'forbidden',status:403});
  if (guia && !guia.portalClientId && (guia.source !== 'UPLOAD' || !autorId || guia.extracted?.uploadAutorId !== autorId))
    throw Object.assign(new Error('Autoria do upload não comprovada.'),{code:'forbidden',status:403});
  await db.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${autorId} FOR SHARE`;
  const user=await db.user.findUnique({where:{id:autorId}});
  if (user?.id !== autorId || !papelEscritorio(user))
    throw Object.assign(new Error('Acesso não confirmado.'),{code:'forbidden',status:403});
  const conhecidos = [cnpjExtraido,guia?.cnpj,guia?.extracted?.cnpj,guia?.extracted?.fields?.cnpj].filter(Boolean).map(c=>String(c).replace(/\D/g,''));
  if (destino && conhecidos.length) {
    const portal = await db.portalClient.findUnique({where:{id:destino},select:{cnpj:true}});
    if (conhecidos.some(c=>c !== String(portal?.cnpj || '').replace(/\D/g,'')))
      throw Object.assign(new Error('O CNPJ desta guia não corresponde à empresa selecionada.'),{code:'GUIDE_CNPJ_MISMATCH',status:409});
  }
}
