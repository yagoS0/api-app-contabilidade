-- Contexto minimo da recuperacao mensal pela rotina existente (43.8).
-- Somente leitura. Sem mandato novo, autoria humana, seed ou GRANT automatico.
BEGIN;
CREATE FUNCTION public.sn_contexto_das_rotina(p_claim text,p_owner text,p_portal text,p_pa date)
RETURNS TABLE (org_id uuid,carteira_id uuid,vinculo_id uuid,identidade_fiscal text,portais text[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE reserva jsonb; configuracao jsonb; matriz public.sn_vinculo; quantidade bigint;
BEGIN
 IF current_setting('transaction_isolation')<>'serializable'
   OR p_claim IS NULL OR p_claim NOT LIKE 'fiscal_schedule:das:%'
   OR nullif(p_owner,'') IS NULL OR nullif(p_portal,'') IS NULL
   OR p_pa IS NULL OR NOT isfinite(p_pa) OR extract(day FROM p_pa)<>1 THEN
  RAISE EXCEPTION 'SN_DAS_ROTINA_NAO_AUTORIZADA';
 END IF;
 SELECT s.value INTO reserva FROM public."AppSetting" s WHERE s.key=p_claim FOR SHARE;
 SELECT jsonb_build_object('enabled',s.value->'enabled','agenda',s.value->'rotinas'->'das')
 INTO configuracao FROM public."AppSetting" s WHERE s.key='serpro_runtime_settings' FOR SHARE;
 configuracao:=coalesce(configuracao,'{"enabled":null,"agenda":null}'::jsonb);
 IF reserva IS NULL OR reserva->>'routine' IS DISTINCT FROM 'das'
   OR reserva->>'status' IS DISTINCT FROM 'RUNNING' OR reserva->>'owner' IS DISTINCT FROM p_owner
   OR reserva->>'competencia' IS DISTINCT FROM to_char(p_pa,'YYYY-MM')
   OR coalesce((reserva->>'leaseUntil')::timestamptz,'-infinity')<=clock_timestamp()
   OR reserva->'configuracaoDas' IS DISTINCT FROM configuracao
   OR reserva->'agendaResolvidaDas'->>'enabled' IS DISTINCT FROM 'true'
   OR reserva->'agendaResolvidaDas'->'agenda'->>'enabled' IS DISTINCT FROM 'true'
   OR NOT EXISTS(SELECT 1 FROM public.company_rotinas r
     WHERE r."portalClientId"=p_portal AND r.rotina='das' AND r.enabled) THEN
  RAISE EXCEPTION 'SN_DAS_ROTINA_NAO_AUTORIZADA';
 END IF;
 -- O caller interno tambem revalida pausas global/empresarial e agenda resolvida.
 -- Portal identifica a selecao ja autorizada; nunca procura pela raiz do CNPJ.
 SELECT count(*) INTO quantidade FROM public.sn_vinculo v
 WHERE v.portal_id=p_portal AND daterange(v.inicio,v.fim,'[)') @> p_pa;
 IF quantidade<>1 THEN RAISE EXCEPTION 'SN_DAS_VINCULO_NAO_COMPROVADO'; END IF;
 SELECT v.* INTO matriz FROM public.sn_vinculo v
 JOIN public.sn_organizacao o ON o.id=v.org_id AND o.estado='ATIVA'
 JOIN public.sn_carteira k ON k.org_id=v.org_id AND k.id=v.carteira_id AND k.estado='ATIVA'
 JOIN public."PortalClient" pc ON pc.id=v.portal_id AND pc."companyId"=v.empresa_id
 JOIN public."Company" co ON co.id=v.empresa_id
 WHERE v.portal_id=p_portal AND v.papel='MATRIZ' AND v.situacao='ATIVO'
   AND pc.status IS DISTINCT FROM 'SUSPENSA'
   AND daterange(v.inicio,v.fim,'[)') @> p_pa
   AND upper(btrim(coalesce(nullif(co."regimeTributario",''),co."tipoTributario",'')))='SIMPLES';
 IF matriz.id IS NULL THEN RAISE EXCEPTION 'SN_DAS_VINCULO_NAO_COMPROVADO'; END IF;
 SELECT count(*) INTO quantidade FROM public.sn_vinculo v
 WHERE v.org_id=matriz.org_id AND v.carteira_id=matriz.carteira_id AND v.papel='MATRIZ'
   AND daterange(v.inicio,v.fim,'[)') @> p_pa;
 IF quantidade<>1 OR EXISTS(SELECT 1 FROM public.sn_vinculo v
   WHERE v.org_id=matriz.org_id AND v.carteira_id=matriz.carteira_id AND daterange(v.inicio,v.fim,'[)') @> p_pa
     AND NOT EXISTS(SELECT 1 FROM public."PortalClient" pc JOIN public."Company" co ON co.id=pc."companyId"
       WHERE pc.id=v.portal_id AND co.id=v.empresa_id
         AND regexp_replace(pc.cnpj,'[^0-9]','','g')=v.cnpj_completo
         AND regexp_replace(co.cnpj,'[^0-9]','','g')=v.cnpj_completo)) THEN
  RAISE EXCEPTION 'SN_DAS_VINCULO_NAO_COMPROVADO';
 END IF;
 RETURN QUERY SELECT matriz.org_id,matriz.carteira_id,matriz.id,k.identidade_fiscal::text,
   array_agg(v.portal_id ORDER BY v.portal_id)
 FROM public.sn_carteira k JOIN public.sn_vinculo v ON v.org_id=k.org_id AND v.carteira_id=k.id
 WHERE k.org_id=matriz.org_id AND k.id=matriz.carteira_id AND daterange(v.inicio,v.fim,'[)') @> p_pa
 GROUP BY k.identidade_fiscal;
END $$;
REVOKE ALL ON FUNCTION public.sn_contexto_das_rotina(text,text,text,date) FROM PUBLIC;
-- EXECUTE somente para runtime confiavel em provisionamento separado/revisado.
COMMIT;
