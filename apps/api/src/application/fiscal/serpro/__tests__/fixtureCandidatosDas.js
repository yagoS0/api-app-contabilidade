// Old unit fixtures describe one candidate. Preserve that candidate while modelling findMany.
// Does not call findFirst or change its invocation counts; multi-candidate behavior has separate tests.
export function adaptarGuias(db) {
  db.guide.findMany=jest.fn(async args=>{
    const read=db.guide.findFirst.getMockImplementation?.() || db.guide.findFirst;
    const value=read?await read(args):null;return value && (!args.where.source?.in || args.where.source.in.includes(value.source))?[value]:[];
  });
  return db;
}
