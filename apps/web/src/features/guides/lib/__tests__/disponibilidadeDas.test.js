import { conferirDasSalvo, pendenciaEnvioDas } from '../disponibilidadeDas';
test('conferência usa exatamente revisão/hash exibidos, sem adotar releitura concorrente', async () => {
  const api = { conferirDas: jest.fn(async () => ({ok:true,guiaId:'g'})), getCompanyGuides:jest.fn() };
  await conferirDasSalvo(api,'c',{guideId:'g',hash:'h',updatedAt:'rev'});
  expect(api.conferirDas).toHaveBeenCalledWith('g',{revisao:'rev',hash:'h',confirmado:true});
  expect(api.getCompanyGuides).not.toHaveBeenCalled();
});
test.each([{}, {guideId:'g'}, {guideId:'g',hash:'h'}])('sem revisão não confirma %j', async guia => {
 const api={conferirDas:jest.fn()}; await expect(conferirDasSalvo(api,'c',guia)).rejects.toThrow(); expect(api.conferirDas).not.toHaveBeenCalled();
});
test('recusa e identidade diferente não viram sucesso', async () => {
 for(const resposta of [{ok:false},{ok:true,guiaId:'outra'},undefined]) await expect(conferirDasSalvo({conferirDas:async()=>resposta},'c',{guideId:'g',hash:'h',updatedAt:'r'})).rejects.toThrow();
});
test('estado desconhecido permanece pendente; legado e outros tributos preservados', () => {
 expect(pendenciaEnvioDas({envioDas:{estado:'NOVO'}})).toBe('Atualizar DAS');
 expect(pendenciaEnvioDas({envioDas:{estado:'ENVIAR'}})).toBeNull();
 expect(pendenciaEnvioDas({tipo:'INSS'})).toBeNull();
});
