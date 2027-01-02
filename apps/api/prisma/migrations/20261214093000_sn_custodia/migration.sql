-- Additive custody hardening. No role grants, backfill or activation.
-- Provision EXECUTE only to the trusted server role, never the table/function owner.
-- Context settings must be derived from authenticated server identity per transaction.
-- Rollback: stop structured writes; retain immutable documents and fiscal evidence.
BEGIN;
REVOKE ALL ON FUNCTION public.sn_membro_ativo(uuid,boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sn_acesso_portal(uuid,text,boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sn_acesso_carteira(uuid,uuid,boolean) FROM PUBLIC;

-- FORCE RLS remains enabled. Only the definer may inspect participation metadata;
-- sn_grupos_contexto masks the manifest when the caller lost any member access.
DO $$
DECLARE dono text; t text;
BEGIN
 SELECT pg_get_userbyid(proowner) INTO STRICT dono FROM pg_proc
 WHERE oid='public.sn_grupos_contexto(uuid,text[],date)'::regprocedure;
 FOREACH t IN ARRAY ARRAY['sn_composicao','sn_participante'] LOOP
  EXECUTE format('CREATE POLICY sn_metadados_definidor ON public.%I FOR SELECT TO %I USING (public.sn_membro_ativo(org_id) AND current_user = %L)',t,dono,dono);
 END LOOP;
END $$;

CREATE FUNCTION public.sn_proteger_custodia() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE d public.sn_declaracao; f public.documents;
BEGIN
 IF TG_TABLE_NAME='documents' THEN
  -- The row lock serializes this change with a concurrent custody attachment.
  IF EXISTS(SELECT 1 FROM public.sn_documento WHERE documento_id=OLD.id) AND
    (TG_OP='DELETE' OR NEW.id IS DISTINCT FROM OLD.id
     OR NEW."portalClientId" IS DISTINCT FROM OLD."portalClientId"
     OR NEW."guideId" IS DISTINCT FROM OLD."guideId"
     OR NEW."contentHash" IS DISTINCT FROM OLD."contentHash") THEN
   RAISE EXCEPTION 'SN_DOCUMENTO_IMUTAVEL';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
 END IF;
 SELECT * INTO STRICT d FROM public.sn_declaracao WHERE id=NEW.declaracao_id;
 PERFORM pg_advisory_xact_lock(hashtextextended('sn_custodia_posicao:'||d.posicao_id,0));
 SELECT * INTO STRICT f FROM public.documents WHERE id=NEW.documento_id FOR UPDATE;
 IF f."portalClientId" IS DISTINCT FROM NEW.portal_id
   OR f."contentHash" IS NULL OR f."contentHash" !~ '^[0-9a-f]{64}$'
   OR f."contentHash" IS DISTINCT FROM NEW.hash::text
   OR f."guideId" IS DISTINCT FROM NEW.guia_id
   OR EXISTS(SELECT 1 FROM public.sn_documento x WHERE x.documento_id=NEW.documento_id
     AND (x.org_id<>NEW.org_id OR x.carteira_id<>NEW.carteira_id OR x.declaracao_id<>NEW.declaracao_id)) THEN
  RAISE EXCEPTION 'SN_CUSTODIA_INCOMPATIVEL';
 END IF;
 IF NEW.guia_id IS NOT NULL AND EXISTS(
   SELECT 1 FROM public.sn_documento x JOIN public.sn_declaracao y ON y.id=x.declaracao_id
   WHERE y.posicao_id=d.posicao_id AND x.tipo='DAS' AND x.guia_id IS NOT NULL
     AND x.guia_id<>NEW.guia_id) THEN RAISE EXCEPTION 'SN_DAS_CONTABILIZAVEL_UNICO'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.sn_proteger_custodia() FROM PUBLIC;
CREATE TRIGGER sn_15_custodia BEFORE INSERT ON public.sn_documento
 FOR EACH ROW EXECUTE FUNCTION public.sn_proteger_custodia();
CREATE TRIGGER sn_custodia_imutavel BEFORE UPDATE OR DELETE ON public.documents
 FOR EACH ROW EXECUTE FUNCTION public.sn_proteger_custodia();

CREATE FUNCTION public.sn_custodiar_documento(p_portal text,p_autor text,p_pa date,
 p_digest text,p_tipo text,p_hash text,p_local text,p_guia text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE ctx record; d public.sn_declaracao; anterior public.sn_documento;
 existente public.sn_documento; arquivo text:=gen_random_uuid()::text; resultado uuid;
BEGIN
 SELECT * INTO STRICT ctx FROM public.sn_contexto(p_portal,p_autor,p_pa);
 IF ctx.org_id::text IS DISTINCT FROM current_setting('altan.org_id',true)
  OR ctx.papel<>'MATRIZ' OR NOT public.sn_acesso_carteira(ctx.org_id,ctx.carteira_id,true)
  OR p_digest IS NULL OR p_digest !~ '^[0-9a-f]{64}$'
  OR p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$'
  OR p_local IS NULL OR p_local !~ '^(kms-v1|v1):'
  OR p_tipo IS NULL OR p_tipo NOT IN ('DECLARACAO','RECIBO','DAS') THEN
  RAISE EXCEPTION 'SN_CUSTODIA_INELEGIVEL';
 END IF;
 SELECT x.* INTO STRICT d FROM public.sn_declaracao x JOIN public.sn_posicao p ON p.id=x.posicao_id
 WHERE x.org_id=ctx.org_id AND x.carteira_id=ctx.carteira_id AND x.portal_id=p_portal
   AND x.pa=p_pa AND x.matriz_id=ctx.vinculo_id AND p.digest_protocolo=p_digest;
 PERFORM pg_advisory_xact_lock(hashtextextended('sn_custodia_posicao:'||d.posicao_id,0));
 SELECT * INTO existente FROM public.sn_documento WHERE declaracao_id=d.id AND tipo=p_tipo AND hash=p_hash;
 IF FOUND THEN
  IF existente.guia_id IS DISTINCT FROM p_guia THEN RAISE EXCEPTION 'SN_CUSTODIA_INCOMPATIVEL'; END IF;
  RETURN existente.id;
 END IF;
 SELECT * INTO anterior FROM public.sn_documento WHERE declaracao_id=d.id AND tipo=p_tipo ORDER BY rev DESC LIMIT 1;
 INSERT INTO public.documents(id,"portalClientId","guideId","contentHash","updatedAt")
 VALUES(arquivo,p_portal,p_guia,p_hash,transaction_timestamp());
 INSERT INTO public.sn_documento(org_id,carteira_id,declaracao_id,documento_id,guia_id,pa,portal_id,
  empresa_id,cnpj_completo,tipo,rev,anterior_id,identificador_oficial,hash,localizacao_protegida,
  origem,validado_em,prova_validacao,autor_id,correlacao,hash_fonte)
 VALUES(d.org_id,d.carteira_id,d.id,arquivo,p_guia,d.pa,d.portal_id,d.empresa_id,d.cnpj_completo,
  p_tipo,coalesce(anterior.rev,0)+1,anterior.id,p_digest,p_hash,p_local,'RETORNO_OFICIAL',
  transaction_timestamp(),p_hash,p_autor,gen_random_uuid(),p_hash) RETURNING id INTO resultado;
 RETURN resultado;
END $$;
REVOKE ALL ON FUNCTION public.sn_custodiar_documento(text,text,date,text,text,text,text,text) FROM PUBLIC;
COMMIT;
