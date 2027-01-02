import express from 'express';
import request from 'supertest';
import { createAdminRouter } from '../admin.js';
import { createEnsureAuthorized, serializeUser } from '../middlewares/auth.js';

const admin = {id:'mestre',role:'admin',accountType:'FIRM',status:'active'};
function montar(user) {
  const app = express();
  const log = {warn:jest.fn(),error:jest.fn()};
  const AuthService = { isEnabled:()=>true, verifyToken:()=>({sub:user.id}), resolveUserFromPayload:async()=>user };
  const repo = {listByStatus:jest.fn(async()=>[]),updateUser:jest.fn(async(id,data)=>({id,...data}))};
  const ensureAuthorized = createEnsureAuthorized({AuthService,log});
  app.use(express.json(),createAdminRouter({ensureAuthorized, UserRepository:repo, log,
    USER_ROLES:['user','admin','contador'], USER_STATUSES:['active'], serializeUser}));
  return {app,repo};
}
test('mestre ativo pode listar e aprovar usuário com papel funcional',async()=>{
  const {app,repo}=montar(admin);
  await request(app).get('/users').set('Authorization','Bearer sintetico').expect(200);
  await request(app).patch('/users/novo/approve').set('Authorization','Bearer sintetico')
    .send({role:'contador',accountType:'CLIENT'}).expect(200);
  expect(repo.updateUser).toHaveBeenCalledWith('novo',{role:'contador',status:'active',accountType:'FIRM'});
});
test.each([{role:'contador'},{role:'assistente'},{accountType:'CLIENT'},{status:'inactive'}])(
  'perfil %j não administra usuários por declaração do navegador',async delta=>{
    const {app,repo}=montar({...admin,...delta});
    await request(app).patch('/users/novo/approve').set('Authorization','Bearer sintetico')
      .send({role:'admin',accountType:'FIRM',user:admin}).expect(403);
    expect(repo.updateUser).not.toHaveBeenCalled();
  });
test('sessão obrigatória para gerir usuários',async()=>{
  const {app,repo}=montar(admin);
  await request(app).get('/users').expect(401);
  expect(repo.listByStatus).not.toHaveBeenCalled();
});
