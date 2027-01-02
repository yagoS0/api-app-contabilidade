import fs from "node:fs";
import path from "node:path";

const FONTE = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");


describe('Listagem de visita do escritório', () => {
  it('mantém vínculo ativo por empresa e perfil de visita', () => {
    expect(FONTE).toContain('prisma.companyFirmAccess.findMany');
    expect(FONTE).toContain('where: { userId, status: "ACTIVE" }');
    expect(FONTE).toContain('role: "FINANCEIRO"');
    expect(FONTE).not.toContain('ehMestre');
  });
  it('a visita não concede emissão e o cliente depende da liberação', () => {
    expect(FONTE).toContain('emissaoNfseLiberada: !ehVisitaDoEscritorio && link.company.emissaoClienteLiberada === true');
  });
});
