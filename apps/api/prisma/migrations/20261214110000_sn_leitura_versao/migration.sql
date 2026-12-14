-- Additive read boundary; no backfill, activation or runtime grants.
-- Rollback: disable structured mode; retain immutable custody and history.
BEGIN;
CREATE OR REPLACE FUNCTION public.sn_autorizar_leitura(p_portal text,p_autor text,p_pa date,p_digest text)
RETURNS TABLE ("declaracaoId" text,"posicaoId" text,digest text,"documentoId" text,
 tipo text,hash text,localizacao text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE ctx record; d record;
BEGIN
 SELECT * INTO STRICT ctx FROM public.sn_contexto(p_portal,p_autor,p_pa);
 IF ctx.papel IS DISTINCT FROM 'MATRIZ'
  OR ctx.org_id::text IS DISTINCT FROM current_setting('altan.org_id',true)
  OR NOT public.sn_acesso_carteira(ctx.org_id,ctx.carteira_id,true)
  OR (p_digest IS NOT NULL AND p_digest !~ '^[0-9a-f]{64}$') THEN
  RAISE EXCEPTION 'SN_LEITURA_NEGADA';
 END IF;
 IF p_digest IS NULL THEN RETURN; END IF;
 IF NOT EXISTS (SELECT 1 FROM public.sn_declaracao x JOIN public.sn_posicao p
   ON p.id=x.posicao_id AND p.obrigacao_id=x.obrigacao_id
   WHERE x.org_id=ctx.org_id AND x.carteira_id=ctx.carteira_id AND x.pa=p_pa
     AND x.portal_id=p_portal AND p.digest_protocolo=p_digest) THEN
  RAISE EXCEPTION 'SN_LEITURA_SEM_PROVA';
 END IF;
 -- Validate only the requested immutable position and ALL its original members. No metadata is
 -- returned before this check, including for declarations without documents.
 FOR d IN SELECT x.*,e.composicao_id FROM public.sn_declaracao x
  JOIN public.sn_posicao pos ON pos.id=x.posicao_id AND pos.obrigacao_id=x.obrigacao_id
  LEFT JOIN public.sn_envio e ON e.id=x.envio_id AND e.org_id=x.org_id AND e.carteira_id=x.carteira_id
  WHERE x.org_id=ctx.org_id AND x.carteira_id=ctx.carteira_id AND x.pa=p_pa AND x.portal_id=p_portal AND pos.digest_protocolo=p_digest
 LOOP
  IF d.composicao_id IS NULL THEN RAISE EXCEPTION 'SN_LEITURA_SEM_PROVA'; END IF;
  IF d.matriz_id<>ctx.vinculo_id
   OR NOT EXISTS(SELECT 1 FROM public.sn_composicao c WHERE c.id=d.composicao_id
     AND c.org_id=d.org_id AND c.carteira_id=d.carteira_id AND c.pa=d.pa AND c.matriz_id=d.matriz_id)
   OR NOT EXISTS(SELECT 1 FROM public.sn_participante s WHERE s.composicao_id=d.composicao_id
     AND s.vinculo_id=d.matriz_id AND s.papel='MATRIZ' AND s.participacao='INCLUIDO')
   OR EXISTS(SELECT 1 FROM public.sn_participante s
     LEFT JOIN public.sn_vinculo v ON v.id=s.vinculo_id AND v.org_id=s.org_id AND v.carteira_id=s.carteira_id
     LEFT JOIN public."PortalClient" pc ON pc.id=v.portal_id AND pc."companyId"=v.empresa_id
     LEFT JOIN public."Company" co ON co.id=v.empresa_id
     WHERE s.composicao_id=d.composicao_id AND
       (s.org_id<>d.org_id OR s.carteira_id<>d.carteira_id OR s.pa<>d.pa
        OR v.id IS NULL OR pc.id IS NULL OR co.id IS NULL
        OR s.papel IS DISTINCT FROM v.papel
        OR NOT public.sn_acesso_portal(d.org_id,v.portal_id,true)
        OR regexp_replace(pc.cnpj,'[^0-9]','','g') IS DISTINCT FROM v.cnpj_completo
        OR regexp_replace(co.cnpj,'[^0-9]','','g') IS DISTINCT FROM v.cnpj_completo)) THEN
   RAISE EXCEPTION 'SN_LEITURA_NEGADA';
  END IF;
 END LOOP;
 SELECT x.id INTO STRICT d FROM public.sn_declaracao x JOIN public.sn_posicao p
  ON p.id=x.posicao_id AND p.obrigacao_id=x.obrigacao_id
 WHERE x.org_id=ctx.org_id AND x.carteira_id=ctx.carteira_id AND x.portal_id=p_portal
  AND x.pa=p_pa AND x.matriz_id=ctx.vinculo_id AND p.digest_protocolo=p_digest;
 RETURN QUERY SELECT x.id::text,x.posicao_id::text,p.digest_protocolo::text,
  a.id::text,a.tipo,a.hash::text,a.localizacao_protegida
 FROM public.sn_declaracao x JOIN public.sn_posicao p ON p.id=x.posicao_id AND p.obrigacao_id=x.obrigacao_id
 LEFT JOIN (public.sn_documento a JOIN public.documents f ON f.id=a.documento_id
   AND f."portalClientId"=a.portal_id AND f."contentHash"=a.hash::text
   AND f."guideId" IS NOT DISTINCT FROM a.guia_id)
 ON a.declaracao_id=x.id AND a.org_id=x.org_id AND a.carteira_id=x.carteira_id
  AND a.pa=x.pa AND a.portal_id=x.portal_id AND a.empresa_id=x.empresa_id AND a.cnpj_completo=x.cnpj_completo
  AND a.identificador_oficial=p_digest AND a.prova_validacao=a.hash AND a.validado_em IS NOT NULL
 WHERE x.id=d.id ORDER BY a.tipo,a.rev,a.id;
END $$;
REVOKE ALL ON FUNCTION public.sn_autorizar_leitura(text,text,date,text) FROM PUBLIC;
-- EXECUTE provisioning for the trusted server role is a separate authorized step.
COMMIT;
