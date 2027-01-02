-- Resolucao minima de titularidade. Sem seed, backfill ou concessao de grants.
BEGIN;
CREATE FUNCTION public.sn_contexto(p_portal text, p_autor text, p_pa date)
RETURNS TABLE (org_id uuid, carteira_id uuid, vinculo_id uuid, papel text, identidade_fiscal text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE quantidade bigint;
BEGIN
 IF current_setting('transaction_isolation') <> 'serializable'
   OR p_autor IS DISTINCT FROM nullif(current_setting('altan.user_id',true),'')
   OR p_pa IS NULL OR NOT isfinite(p_pa) OR extract(day FROM p_pa) <> 1 THEN
  RAISE EXCEPTION 'SN_CONTEXTO_INVALIDO';
 END IF;
 RETURN QUERY
 SELECT v.org_id,v.carteira_id,v.id,v.papel,k.identidade_fiscal::text
 FROM public.sn_vinculo v
 JOIN public.sn_carteira k ON k.org_id=v.org_id AND k.id=v.carteira_id AND k.estado='ATIVA'
 JOIN public.sn_organizacao g ON g.id=v.org_id AND g.estado='ATIVA'
 JOIN public.sn_membro m ON m.org_id=v.org_id AND m.usuario_id=p_autor
 JOIN public."User" u ON u.id=m.usuario_id AND u.status='active' AND u."accountType"='FIRM'
 JOIN public."CompanyFirmAccess" a ON a."companyId"=v.portal_id AND a."userId"=p_autor
 JOIN public."PortalClient" pc ON pc.id=v.portal_id AND pc."companyId"=v.empresa_id
 JOIN public."Company" co ON co.id=v.empresa_id
 WHERE v.portal_id=p_portal AND daterange(v.inicio,v.fim,'[)') @> p_pa
   AND m.estado='ATIVO' AND m.inicio<=transaction_timestamp()
   AND (m.fim IS NULL OR transaction_timestamp()<m.fim)
   AND a.status='ACTIVE' AND a.role IN ('FIRM_ADMIN','ACCOUNTANT')
   AND regexp_replace(pc.cnpj,'[^0-9]','','g')=v.cnpj_completo
   AND regexp_replace(co.cnpj,'[^0-9]','','g')=v.cnpj_completo;
 GET DIAGNOSTICS quantidade = ROW_COUNT;
 IF quantidade <> 1 THEN RAISE EXCEPTION 'SN_CONTEXTO_AUSENTE_OU_AMBIGUO'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.sn_contexto(text,text,date) FROM PUBLIC;
-- Retorna metadados minimos mesmo quando RLS oculta uma composicao protegida.
-- Nunca entrega o manifesto a nao participantes ou a quem perdeu acesso a membro.
CREATE FUNCTION public.sn_grupos_contexto(p_org uuid, p_portais text[], p_pa date)
RETURNS TABLE (id uuid, carteira_id uuid, rev bigint, portal_id text,
 manifesto jsonb, autorizado boolean, participante boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
 IF NOT public.sn_membro_ativo(p_org) OR current_setting('transaction_isolation') <> 'serializable' THEN
  RAISE EXCEPTION 'SN_CONTEXTO_INVALIDO';
 END IF;
 RETURN QUERY
 SELECT c.id,c.carteira_id,c.rev,origem.portal_id,
   CASE WHEN acesso.participa AND acesso.permitido THEN c.manifesto ELSE '{}'::jsonb END,
   acesso.permitido,acesso.participa
 FROM public.sn_vinculo origem
 JOIN public.sn_composicao c ON c.org_id=origem.org_id AND c.carteira_id=origem.carteira_id AND c.pa=p_pa
 CROSS JOIN LATERAL (
   SELECT EXISTS (SELECT 1 FROM public.sn_participante sp
     WHERE sp.org_id=p_org AND sp.carteira_id=c.carteira_id AND sp.composicao_id=c.id
       AND sp.vinculo_id=origem.id AND sp.participacao='INCLUIDO') AS participa,
     public.sn_acesso_carteira(p_org,c.carteira_id) AS permitido
 ) acesso
 WHERE origem.org_id=p_org AND origem.portal_id=ANY(p_portais)
   AND daterange(origem.inicio,origem.fim,'[)') @> p_pa
   AND public.sn_acesso_portal(p_org,origem.portal_id,true)
   AND EXISTS (SELECT 1 FROM public."PortalClient" pc JOIN public."Company" co ON co.id=pc."companyId"
     WHERE pc.id=origem.portal_id AND co.id=origem.empresa_id
       AND regexp_replace(pc.cnpj,'[^0-9]','','g')=origem.cnpj_completo
       AND regexp_replace(co.cnpj,'[^0-9]','','g')=origem.cnpj_completo);
END $$;
REVOKE ALL ON FUNCTION public.sn_grupos_contexto(uuid,text[],date) FROM PUBLIC;
-- EXECUTE pelo runtime depende de provisionamento autorizado, separado desta migration.
COMMIT;
